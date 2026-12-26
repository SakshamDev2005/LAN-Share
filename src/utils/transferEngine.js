/**
 * transferEngine.js — LanShare high-performance transfer core
 *
 * Optimisations bundled here:
 *  1. Adaptive chunk size: 16 KB minimum, up to 64 KB.
 *     Smaller chunks mean finer backpressure granularity (the sender can
 *     pause sooner before the browser's SCTP buffer fills up).
 *  2. Event-driven flow control via bufferedAmountLowThreshold.
 *     Pause threshold: 1 MB (spec requirement).
 *     Resume threshold: 256 KB (spec recommendation).
 *  3. gzip compression for text-like files (native CompressionStream).
 *  4. Rolling 1-second speed telemetry (wget/curl/aria2 style).
 *
 *  Parallel-stream splitting and read-ahead live in useWebRTC.js because
 *  they need RTCPeerConnection access.
 */

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Default chunk size for DataChannel sends.
 *
 * We use 16 KB as the baseline — the original WebRTC SCTP spec safe size.
 * Chrome/Edge handle up to 256 KB unfragmented, but smaller chunks give
 * the backpressure check more opportunities to pause before we overshoot
 * the 1 MB high-water mark, which matters most for large video transfers.
 *
 * The effective chunk used in a given transfer is min(CHUNK_SIZE, wireSize).
 */
export const CHUNK_SIZE = 16_384; // 16 KB

/**
 * Maximum chunk size. sendSegment grows chunks up to this when the channel
 * buffer is healthy (bufferedAmount < BUFFER_LOW), keeping throughput high
 * while still being able to pause promptly.
 */
export const CHUNK_SIZE_MAX = 65_536; // 64 KB

/**
 * High-water mark: pause sending when bufferedAmount exceeds this.
 * Spec value used in the prompt: 1 MB.
 */
const BUFFER_HIGH = 1_048_576; // 1 MB

/**
 * Resume threshold passed to bufferedAmountLowThreshold.
 * We wait until the buffer drains well below the high mark before resuming.
 */
const BUFFER_LOW = 262_144; // 256 KB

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
 * Chunk sizing is adaptive:
 *  - Starts at CHUNK_SIZE (16 KB).
 *  - Grows by 2× on each unthrottled call, up to CHUNK_SIZE_MAX (64 KB).
 *  - Resets to CHUNK_SIZE after any backpressure pause.
 * This ramps throughput quickly on fast links while keeping pauses short
 * on slow ones.
 *
 * Backpressure logic (spec-compliant):
 *  - Before each send: if bufferedAmount > BUFFER_HIGH (1 MB), set
 *    bufferedAmountLowThreshold = BUFFER_LOW (256 KB) and wait for the
 *    bufferedamountlow event before sending the next chunk.
 *  - This is fully event-driven — no setTimeout polling.
 *
 * @param {RTCDataChannel} channel        - Already-open data channel.
 * @param {ArrayBuffer}    fileBuffer     - Full wire data for this segment.
 * @param {number}         segStart       - Byte offset within fileBuffer.
 * @param {number}         segEnd         - Exclusive end byte.
 * @param {object}         opts
 * @param {function}       opts.isCancelled  - () => bool
 * @param {function}       opts.onProgress   - (bytesSentThisCall) => void
 * @param {function}       opts.onDone       - () => void
 * @param {function}       opts.onError      - (err) => void
 * @param {object}         opts.speedTracker - from makeSpeedTracker()
 */
export function sendSegment(channel, fileBuffer, segStart, segEnd, opts) {
  const { isCancelled, onProgress, onDone, onError, speedTracker } = opts;

  if (channel.readyState !== "open") {
    onError(new Error(`DataChannel not open (state: ${channel.readyState})`));
    return;
  }

  let offset      = segStart;
  let currentChunk = CHUNK_SIZE; // adaptive — grows toward CHUNK_SIZE_MAX

  function sendNextChunk() {
    if (isCancelled()) { channel.close(); return; }
    if (offset >= segEnd) { onDone(); return; }

    // ── Backpressure check ────────────────────────────────────────────────
    // Pause when the SCTP send buffer exceeds the 1 MB high-water mark.
    // Reset chunk size so we approach the buffer edge conservatively after
    // resuming — avoids overshooting again on the first post-resume send.
    if (channel.bufferedAmount > BUFFER_HIGH) {
      currentChunk = CHUNK_SIZE; // conservative after a pause
      channel.bufferedAmountLowThreshold = BUFFER_LOW;
      channel.onbufferedamountlow = () => {
        channel.onbufferedamountlow = null;
        sendNextChunk();
      };
      return;
    }

    // ── Adaptive chunk growth ─────────────────────────────────────────────
    // Double the chunk size each step (TCP slow-start style) until we hit
    // the cap or reach the end of the segment.
    currentChunk = Math.min(currentChunk * 2, CHUNK_SIZE_MAX);

    const end   = Math.min(offset + currentChunk, segEnd);
    const chunk = fileBuffer.slice(offset, end);
    const len   = chunk.byteLength;

    try {
      if (channel.readyState !== "open") {
        onError(new Error("DataChannel closed mid-transfer"));
        return;
      }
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
