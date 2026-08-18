/**
 * wsRelay.js — WebSocket binary relay transport
 *
 * This is the FALLBACK transport when WebRTC cannot establish a direct P2P
 * connection (e.g., symmetric NAT, corporate firewall, different networks).
 *
 * Protocol: All messages are sent as text JSON except binary chunks which
 * are sent as a two-part sequence:
 *   1. JSON header  { type:"relay-chunk", to, transferId, segIndex, offset, total }
 *   2. Binary frame (ArrayBuffer) — the actual chunk bytes
 *
 * The signaling server must support the "relay" message type (see signaling.js).
 *
 * Usage:
 *   const relay = createWSRelay({ ws, peerId, transferId, onChunk, onDone, onError });
 *   relay.send(arrayBuffer, fileName, mimeType, fileSize);
 *   relay.cancel();
 */

export const RELAY_CHUNK_SIZE = 131_072; // 128 KB — WS is less tolerant of huge frames

// ─── Sender side ─────────────────────────────────────────────────────────────

/**
 * Stream an ArrayBuffer to a peer via WebSocket relay (signaling server).
 *
 * @param {object} opts
 * @param {WebSocket} opts.ws            - Open WebSocket to signaling server
 * @param {string}   opts.peerId         - Destination peer ID
 * @param {string}   opts.transferId     - Unique transfer ID
 * @param {string}   opts.fileName
 * @param {string}   opts.mimeType
 * @param {number}   opts.fileSize       - Original (uncompressed) file size
 * @param {ArrayBuffer} opts.buffer      - Wire buffer (possibly compressed)
 * @param {boolean}  opts.compressed     - Whether buffer is gzip-compressed
 * @param {function} opts.isCancelled    - () => bool
 * @param {function} opts.onProgress     - (bytesSent) => void
 * @param {function} opts.onDone         - () => void
 * @param {function} opts.onError        - (err) => void
 * @param {object}   opts.speedTracker   - makeSpeedTracker() instance
 */
export function sendViaRelay(opts) {
  const {
    ws, peerId, transferId,
    fileName, mimeType, fileSize, payloadType,
    buffer, compressed, encrypted, ivB64,
    isCancelled, onProgress, onDone, onError, speedTracker,
  } = opts;

  if (!ws || ws.readyState !== WebSocket.OPEN) {
    onError(new Error("relay: WebSocket not open"));
    return;
  }

  const total  = buffer.byteLength;
  const nChunks = Math.ceil(total / RELAY_CHUNK_SIZE);

  // Send meta header first
  ws.send(JSON.stringify({
    type:       "relay-meta",
    to:         peerId,
    transferId,
    fileName,
    mimeType,
    fileSize,
    payloadType,
    wireSize:   total,
    compressed,
    encrypted:  encrypted ?? false,
    ivB64:      ivB64 ?? null,
    nChunks,
  }));

  let chunkIndex = 0;

  function sendNext() {
    if (isCancelled()) return;
    if (chunkIndex >= nChunks) { onDone(); return; }

    const start  = chunkIndex * RELAY_CHUNK_SIZE;
    const end    = Math.min(start + RELAY_CHUNK_SIZE, total);
    const chunk  = buffer.slice(start, end);

    // Inject chunk header before binary frame so receiver can correlate
    ws.send(JSON.stringify({
      type:       "relay-chunk",
      to:         peerId,
      transferId,
      chunkIndex,
      offset:     start,
      total,
    }));
    ws.send(chunk);

    const len = chunk.byteLength;
    speedTracker?.record(len);
    onProgress(len);
    chunkIndex++;

    // Yield to event loop every 4 chunks to avoid blocking
    if (chunkIndex % 4 === 0) {
      setTimeout(sendNext, 0);
    } else {
      sendNext();
    }
  }

  sendNext();
}

// ─── Receiver side ────────────────────────────────────────────────────────────

/**
 * State-machine for receiving a relay transfer.
 * Call handleRelayMessage() for every signaling message coming from the server.
 *
 * Returns { handleRelayMessage, cleanup }
 */
export function createRelayReceiver({
  onMeta,       // ({ transferId, fileName, mimeType, fileSize, wireSize, compressed, nChunks }) => void
  onChunk,      // ({ transferId, chunkIndex, offset, total, data: ArrayBuffer }) => void
  onComplete,   // ({ transferId, buffer: ArrayBuffer, meta }) => void
  onError,      // (transferId, err) => void
}) {
  // transferId → { meta, buf, received, nextChunkBinary }
  const sessions = new Map();

  // Track which transferId is expecting the next binary frame
  let pendingBinaryTransferId = null;

  function handleRelayMessage(msg) {
    // msg is already parsed JSON from the WS onmessage handler
    if (msg.type === "relay-meta") {
      const {
        transferId, fileName, mimeType,
        fileSize, wireSize, compressed, nChunks,
        encrypted, ivB64,
        from, fromName, payloadType,
      } = msg;

      sessions.set(transferId, {
        meta: { transferId, fileName, mimeType, fileSize, wireSize, compressed, nChunks, encrypted, ivB64, from, fromName, payloadType },
        buf: new Uint8Array(wireSize),
        received: 0,
        pendingChunkMeta: null,
      });

      onMeta?.({ transferId, fileName, mimeType, fileSize, wireSize, compressed, nChunks, encrypted, ivB64, from, fromName, payloadType });
      return true; // consumed
    }

    if (msg.type === "relay-chunk") {
      const s = sessions.get(msg.transferId);
      if (s) {
        s.pendingChunkMeta = msg; // next binary frame belongs to this chunk
        pendingBinaryTransferId = msg.transferId;
        return true;
      }
    }
    return false; // not handled
  }

  /** Call this when a binary WebSocket frame arrives */
  function handleBinaryFrame(data) {
    if (!pendingBinaryTransferId) return;
    const tid = pendingBinaryTransferId;
    pendingBinaryTransferId = null;
    handleRelayBinary(data, tid);
  }

  function handleRelayBinary(data, transferId) {
    const s = sessions.get(transferId);
    if (!s || !s.pendingChunkMeta) return;

    const chunkMeta = s.pendingChunkMeta;
    const chunk = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer);
    const { offset } = chunkMeta;
    s.buf.set(chunk, offset);
    s.received += chunk.byteLength;
    s.pendingChunkMeta = null;

    onChunk?.({ transferId, chunkIndex: chunkMeta.chunkIndex, offset, total: s.meta.wireSize, data });

    if (s.received >= s.meta.wireSize) {
      const meta = s.meta;
      const buffer = s.buf.buffer;
      sessions.delete(transferId);
      onComplete?.({ transferId, buffer, meta });
    }
  }

  return { handleRelayMessage, handleRelayBinary, handleBinaryFrame };
}
