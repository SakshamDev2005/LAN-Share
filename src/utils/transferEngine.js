/**
 * transferEngine.js — LanShare high-performance transfer core
 *
 * Optimisations bundled here:
 *  1. 256 KB chunk size  (4× larger than prior 64 KB → 4× fewer messages)
 *  2. Event-driven flow control via bufferedAmountLowThreshold
 *  3. gzip compression for text-like files (native CompressionStream)
 *  4. Rolling 1-second speed telemetry (wget/curl/aria2 style)
 *
 *  Parallel-stream splitting (opt 1 from aria2) and full read-ahead (opt 5)
 *  live in useWebRTC.js because they need RTCPeerConnection access.
 */

// ─── Constants ────────────────────────────────────────────────────────────────

/** Chrome SCTP max unfragmented message size.  4× the old 64 KB. */
export const CHUNK_SIZE = 262_144; // 256 KB

/** High-water mark: pause sending when buffer exceeds this. */
const BUFFER_HIGH = CHUNK_SIZE * 8; // 2 MB

/** Resume threshold passed to bufferedAmountLowThreshold. */
const BUFFER_LOW  = CHUNK_SIZE * 2; // 512 KB

// ─── Compression ──────────────────────────────────────────────────────────────

/**
 * Extensions that are already compressed — skip gzip for these.
 * Compressing them wastes CPU and can even make files larger.
 */
const COMPRESSED_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif",
  "mp4", "mov", "avi", "mkv", "webm", "m4v",
  "mp3", "aac", "ogg", "flac", "m4a", "wav", "opus",
  "zip", "gz", "xz", "bz2", "7z", "rar", "br",
  "pdf", "epub", "docx", "xlsx", "pptx",
]);

/**
 * MIME prefixes that are already compressed.
 */
const COMPRESSED_MIME_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "application/zip",
  "application/gzip",
  "application/x-bzip",
  "application/x-7z",
  "application/x-rar",
  "application/pdf",
  "application/vnd.openxmlformats",
];

function isAlreadyCompressed(fileName, mimeType) {
  const ext = (fileName.split(".").pop() ?? "").toLowerCase();
  if (COMPRESSED_EXTS.has(ext)) return true;
  if (mimeType && COMPRESSED_MIME_PREFIXES.some((p) => mimeType.startsWith(p))) return true;
  return false;
}

/**
 * Attempt gzip compression on an ArrayBuffer.
 * Returns { data: ArrayBuffer, compressed: boolean }.
 *
 * Rules:
 *  - Skip if file type is already compressed.
 *  - Skip if CompressionStream API isn't available (old browsers).
 *  - Skip if the compressed output is not at least 5 % smaller than the input.
 */
export async function maybeCompress(buffer, fileName, mimeType) {
  if (isAlreadyCompressed(fileName, mimeType)) {
    return { data: buffer, compressed: false };
  }
  if (typeof CompressionStream === "undefined") {
    return { data: buffer, compressed: false };
  }

  try {
    const cs = new CompressionStream("gzip");
    const writer = cs.writable.getWriter();
    writer.write(buffer);
    writer.close();

    const chunks = [];
    const reader = cs.readable.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    const totalLen = chunks.reduce((s, c) => s + c.byteLength, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.byteLength; }
    const compressed = out.buffer;

    // Only use compressed version if it's at least 5 % smaller
    if (compressed.byteLength >= buffer.byteLength * 0.95) {
      return { data: buffer, compressed: false };
    }
    return { data: compressed, compressed: true };
  } catch {
    return { data: buffer, compressed: false };
  }
}

/**
 * Decompress a gzip-compressed ArrayBuffer.
 */
export async function decompress(buffer) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream not supported");
  }
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  writer.write(buffer);
  writer.close();

  const chunks = [];
  const reader = ds.readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const totalLen = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.byteLength; }
  return out.buffer;
}

// ─── Event-driven segment sender ─────────────────────────────────────────────

/**
 * Send one segment (byte range) of a pre-read ArrayBuffer over a single
 * RTCDataChannel, with event-driven backpressure (no setTimeout polling).
 *
 * @param {RTCDataChannel} channel        - Already-open data channel.
 * @param {ArrayBuffer}    fileBuffer     - Full file data (read-ahead).
 * @param {number}         segStart       - Byte offset within fileBuffer.
 * @param {number}         segEnd         - Exclusive end byte (segStart + segLen).
 * @param {object}         opts
 * @param {function}       opts.isCancelled  - () => bool
 * @param {function}       opts.onProgress   - (bytesSentThisSegment) => void
 * @param {function}       opts.onDone       - () => void
 * @param {function}       opts.onError      - (err) => void
 * @param {object}         opts.speedTracker - from makeSpeedTracker()
 */
export function sendSegment(channel, fileBuffer, segStart, segEnd, opts) {
  const { isCancelled, onProgress, onDone, onError, speedTracker } = opts;
  let offset = segStart;

  function sendNextChunk() {
    if (isCancelled()) { channel.close(); return; }
    if (offset >= segEnd) { onDone(); return; }

    // Backpressure: wait for bufferedAmountLowThreshold event
    if (channel.bufferedAmount > BUFFER_HIGH) {
      channel.bufferedAmountLowThreshold = BUFFER_LOW;
      channel.onbufferedamountlow = () => {
        channel.onbufferedamountlow = null;
        sendNextChunk();
      };
      return;
    }

    const end  = Math.min(offset + CHUNK_SIZE, segEnd);
    const chunk = fileBuffer.slice(offset, end);
    const len  = chunk.byteLength;

    try {
      if (channel.readyState !== "open") { onError(new Error("channel closed")); return; }
      channel.send(chunk);
    } catch (e) {
      onError(e);
      return;
    }

    offset += len;
    if (speedTracker) speedTracker.record(len);
    onProgress(len);
    sendNextChunk();
  }

  sendNextChunk();
}

// ─── Rolling speed tracker ────────────────────────────────────────────────────

/**
 * 1-second rolling window speed tracker — identical to wget/curl/aria2.
 *
 * Usage:
 *   const tracker = makeSpeedTracker();
 *   tracker.record(bytes);      // call after each chunk is sent/received
 *   const bps = tracker.getSpeed();  // bytes per second over last 1000 ms
 */
export function makeSpeedTracker() {
  const window = []; // { ts: number, bytes: number }

  return {
    record(bytes) {
      const now = Date.now();
      window.push({ ts: now, bytes });
      // Trim entries older than 1 second
      const cutoff = now - 1000;
      while (window.length && window[0].ts < cutoff) window.shift();
    },

    getSpeed() {
      const now = Date.now();
      const cutoff = now - 1000;
      const recent = window.filter((e) => e.ts >= cutoff);
      return recent.reduce((s, e) => s + e.bytes, 0); // bytes/sec (1-s window)
    },

    reset() { window.length = 0; },
  };
}

// ─── Parallel-stream count heuristic ─────────────────────────────────────────

/**
 * Decide how many parallel RTCDataChannels to use for a transfer.
 * Directly inspired by aria2 --max-connection-per-server.
 *
 * Direct LAN connections can safely use more streams after ICE confirms a
 * direct path. STUN/TURN/unknown paths retain the conservative profile.
 *
 * Conservative: < 1 MB → 1, < 6 MB → 2, < 12 MB → 4, < 18 MB → 6, else 8.
 * Direct LAN:    < 1 MB → 1, < 6 MB → 4, < 12 MB → 6, < 18 MB → 8, else 12.
 */
export function streamCount(fileSize, transport = "unknown") {
  const direct = transport === "direct";
  if (fileSize <   1 * 1024 * 1024) return 1;
  if (fileSize <   6 * 1024 * 1024) return direct ? 4 : 2;
  if (fileSize <  12 * 1024 * 1024) return direct ? 6 : 4;
  if (fileSize <  18 * 1024 * 1024) return direct ? 8 : 6;
  return direct ? 12 : 8;
}
