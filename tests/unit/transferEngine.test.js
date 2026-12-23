/**
 * tests/unit/transferEngine.test.js
 *
 * Unit tests for src/utils/transferEngine.js.
 *
 * What is tested
 * ──────────────
 *  A. streamCount  — parallel stream count heuristic for all transport types
 *  B. maybeCompress — compression decision logic (skip/apply, threshold)
 *  C. decompress    — decompresses gzip data produced by maybeCompress
 *  D. makeSpeedTracker — 1-second rolling window speed measurement
 *  E. sendSegment   — event-driven backpressure sender (via a mock DataChannel)
 *
 * Why parallel stream counts matter
 * ──────────────────────────────────
 * streamCount() decides how many RTCDataChannels to open in parallel for a
 * single transfer.  Too few → underutilised bandwidth.  Too many → channel
 * overhead dominates.  The heuristic is tuned per transport type (direct LAN
 * can use more streams than TURN relay).
 */

import test   from "node:test";
import assert  from "node:assert/strict";
import {
  streamCount,
  maybeCompress,
  decompress,
  makeSpeedTracker,
  sendSegment,
  CHUNK_SIZE,
} from "../../src/utils/transferEngine.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

const KB = 1024;
const MB = 1024 * KB;

// ═════════════════════════════════════════════════════════════════════════════
// A. streamCount
// ═════════════════════════════════════════════════════════════════════════════

test("A1 — streamCount returns 1 stream for files smaller than 1 MB on any transport", () => {
  /*
   * Very small files don't benefit from parallel channels — the channel
   * setup overhead would exceed the transfer time.
   */
  for (const transport of ["unknown", "stun", "turn", "relay", "direct"]) {
    const count = streamCount(512 * KB, transport);
    assert.equal(count, 1,
      `Files < 1 MB should use 1 stream regardless of transport. Transport: ${transport}, got: ${count}`);
  }
});

test("A2 — conservative profile (non-direct) uses fewer streams than direct LAN", () => {
  /*
   * STUN/TURN/relay paths have higher per-channel overhead than a direct
   * LAN connection. Using fewer streams avoids head-of-line blocking on the
   * relay server and respects the lower bandwidth headroom of cellular links.
   */
  const sizes = [2 * MB, 8 * MB, 15 * MB, 30 * MB];
  for (const size of sizes) {
    const conservative = streamCount(size, "unknown");
    const direct       = streamCount(size, "direct");
    assert.ok(
      direct >= conservative,
      `Direct transport should use >= streams vs conservative. Size: ${size / MB} MB. direct=${direct}, conservative=${conservative}`
    );
  }
});

test("A3 — conservative profile matches the documented thresholds", () => {
  /*
   * Document: < 1 MB → 1, < 6 MB → 2, < 12 MB → 4, < 18 MB → 6, else 8.
   * Any change to these values should be intentional, so they are tested
   * explicitly.
   */
  assert.equal(streamCount(512  * KB), 1, "< 1 MB: 1 stream");
  assert.equal(streamCount(2    * MB), 2, "1–6 MB: 2 streams");
  assert.equal(streamCount(8    * MB), 4, "6–12 MB: 4 streams");
  assert.equal(streamCount(14   * MB), 6, "12–18 MB: 6 streams");
  assert.equal(streamCount(30   * MB), 8, "> 18 MB: 8 streams");
});

test("A4 — direct LAN profile matches the documented thresholds", () => {
  /*
   * Document: < 1 MB → 1, < 6 MB → 4, < 12 MB → 6, < 18 MB → 8, else 12.
   */
  assert.equal(streamCount(512  * KB, "direct"), 1,  "< 1 MB: 1 stream");
  assert.equal(streamCount(2    * MB, "direct"), 4,  "1–6 MB: 4 streams");
  assert.equal(streamCount(8    * MB, "direct"), 6,  "6–12 MB: 6 streams");
  assert.equal(streamCount(14   * MB, "direct"), 8,  "12–18 MB: 8 streams");
  assert.equal(streamCount(30   * MB, "direct"), 12, "> 18 MB: 12 streams");
});

test("A5 — STUN and TURN transports use the conservative profile", () => {
  /*
   * STUN and TURN are both non-direct; they should behave like the
   * "unknown" conservative profile.
   */
  for (const size of [2 * MB, 10 * MB, 25 * MB]) {
    assert.equal(
      streamCount(size, "stun"),
      streamCount(size, "unknown"),
      `STUN should match conservative profile at ${size / MB} MB`
    );
    assert.equal(
      streamCount(size, "turn"),
      streamCount(size, "unknown"),
      `TURN should match conservative profile at ${size / MB} MB`
    );
  }
});

test("A6 — streamCount never returns 0 or a negative number", () => {
  /*
   * Zero or negative streams would cause divide-by-zero errors when
   * computing segment sizes.
   */
  const edgeCases = [0, 1, KB, MB, 100 * MB, Number.MAX_SAFE_INTEGER];
  for (const size of edgeCases) {
    const count = streamCount(size);
    assert.ok(count >= 1,
      `streamCount must always return at least 1. Got ${count} for size=${size}`);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// B. maybeCompress
// ═════════════════════════════════════════════════════════════════════════════

test("B1 — maybeCompress compresses compressible text content", async () => {
  /*
   * Plain text with high entropy compression ratios should be compressed.
   * This reduces the amount of data sent over the DataChannel / TURN relay.
   */
  if (typeof CompressionStream === "undefined") {
    // Skip gracefully in environments without CompressionStream (Node < 18)
    return;
  }
  // A large repetitive string compresses very well
  const repetitive = new TextEncoder().encode("abcdefg ".repeat(50_000)).buffer;
  const { data, compressed } = await maybeCompress(repetitive, "data.txt", "text/plain");

  assert.equal(compressed, true,
    "Highly repetitive text must be flagged as compressed=true");
  assert.ok(data.byteLength < repetitive.byteLength,
    `Compressed size (${data.byteLength}) must be smaller than original (${repetitive.byteLength})`);
});

test("B2 — maybeCompress skips compression for JPEG images", async () => {
  /*
   * JPEG files are already compressed. Attempting to gzip them wastes CPU
   * and can produce a slightly larger output.
   */
  const fakeJpeg = new Uint8Array(10_000).fill(0xFF).buffer;
  const { compressed } = await maybeCompress(fakeJpeg, "photo.jpg", "image/jpeg");

  assert.equal(compressed, false,
    "JPEG files must not be gzip-compressed (already compressed format)");
});

test("B3 — maybeCompress skips compression for ZIP archives", async () => {
  const fakeZip = new Uint8Array(10_000).fill(0x50).buffer;
  const { compressed } = await maybeCompress(fakeZip, "archive.zip", "application/zip");

  assert.equal(compressed, false,
    "ZIP files must not be re-compressed");
});

test("B4 — maybeCompress returns the original buffer unchanged when skipping", async () => {
  /*
   * When compression is skipped the original ArrayBuffer reference must be
   * returned, not a copy — this avoids an unnecessary memory allocation.
   */
  const original = new Uint8Array([1, 2, 3, 4, 5]).buffer;
  const { data, compressed } = await maybeCompress(original, "file.mp4", "video/mp4");

  assert.equal(compressed, false,
    "Video files must not be compressed");
  assert.equal(data, original,
    "maybeCompress must return the same ArrayBuffer reference when skipping compression");
});

// ═════════════════════════════════════════════════════════════════════════════
// C. decompress
// ═════════════════════════════════════════════════════════════════════════════

test("C1 — decompress recovers the original buffer after maybeCompress", async () => {
  if (typeof CompressionStream === "undefined" || typeof DecompressionStream === "undefined") return;

  const original   = new TextEncoder().encode("round-trip compression test ".repeat(1000)).buffer;
  const { data: compressed, compressed: wasCompressed } = await maybeCompress(original, "log.txt", "text/plain");

  if (!wasCompressed) return; // skip if content wasn't worth compressing

  const recovered = await decompress(compressed);
  assert.deepEqual(
    new Uint8Array(recovered),
    new Uint8Array(original),
    "decompress(maybeCompress(x)) must recover the original bytes exactly"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// D. makeSpeedTracker
// ═════════════════════════════════════════════════════════════════════════════

test("D1 — makeSpeedTracker.getSpeed() returns 0 before any data is recorded", () => {
  const tracker = makeSpeedTracker();
  assert.equal(tracker.getSpeed(), 0,
    "Speed must be 0 when no data has been recorded yet");
});

test("D2 — makeSpeedTracker.getSpeed() reflects bytes recorded in the last second", () => {
  /*
   * The tracker maintains a 1-second rolling window, identical to wget/curl.
   * Bytes recorded within the window must be summed correctly.
   */
  const tracker = makeSpeedTracker();
  tracker.record(100_000); // 100 KB
  tracker.record(200_000); // 200 KB

  const speed = tracker.getSpeed();
  assert.equal(speed, 300_000,
    `Speed must equal the sum of all bytes recorded within the window (300000). Got: ${speed}`);
});

test("D3 — makeSpeedTracker.reset() clears all recorded data", () => {
  const tracker = makeSpeedTracker();
  tracker.record(1_000_000);
  assert.ok(tracker.getSpeed() > 0, "Speed should be non-zero after recording");

  tracker.reset();
  assert.equal(tracker.getSpeed(), 0,
    "Speed must return 0 immediately after reset()");
});

// ═════════════════════════════════════════════════════════════════════════════
// E. sendSegment  (mock DataChannel)
// ═════════════════════════════════════════════════════════════════════════════

test("E1 — sendSegment sends every byte of the segment exactly once", (_, done) => {
  /*
   * sendSegment splits a byte range into CHUNK_SIZE pieces and calls
   * channel.send() for each.  This test verifies the total bytes sent equals
   * the declared segment length and that no byte is sent twice.
   */
  const totalData   = 3 * CHUNK_SIZE + 1000; // slightly more than 3 full chunks
  const fileBuffer  = new Uint8Array(totalData).map((_, i) => i % 256).buffer;
  const segStart    = 0;
  const segEnd      = totalData;

  const sentChunks  = [];

  // Minimal mock RTCDataChannel — synchronous, no backpressure
  const channel = {
    readyState:                  "open",
    bufferedAmount:              0,
    bufferedAmountLowThreshold:  0,
    onbufferedamountlow:         null,
    send(data) { sentChunks.push(new Uint8Array(data.slice(0))); },
  };

  const tracker = makeSpeedTracker();
  let   progressBytes = 0;

  sendSegment(channel, fileBuffer, segStart, segEnd, {
    isCancelled:  () => false,
    speedTracker: tracker,
    onProgress:   (bytes) => { progressBytes += bytes; },
    onDone: () => {
      const totalSent = sentChunks.reduce((s, c) => s + c.byteLength, 0);
      assert.equal(totalSent, totalData,
        `sendSegment must send exactly ${totalData} bytes. Sent: ${totalSent}`);
      assert.equal(progressBytes, totalData,
        `onProgress total must equal segment length. Got: ${progressBytes}`);

      // Verify byte values match the original buffer
      const reassembled = new Uint8Array(totalData);
      let offset = 0;
      for (const chunk of sentChunks) {
        reassembled.set(chunk, offset);
        offset += chunk.byteLength;
      }
      assert.deepEqual(
        reassembled,
        new Uint8Array(fileBuffer),
        "Reassembled chunks must match the original file buffer"
      );
      done();
    },
    onError: (err) => done(err),
  });
});

test("E2 — sendSegment calls onError when channel.readyState is not 'open'", (_, done) => {
  /*
   * If the DataChannel closes mid-transfer, sendSegment must report the
   * error via onError rather than silently dropping data.
   */
  const fileBuffer = new Uint8Array(CHUNK_SIZE).fill(1).buffer;
  let   callCount  = 0;

  const channel = {
    readyState: "closed", // already closed
    bufferedAmount: 0,
    send() { callCount++; },
  };

  sendSegment(channel, fileBuffer, 0, CHUNK_SIZE, {
    isCancelled:  () => false,
    speedTracker: makeSpeedTracker(),
    onProgress:   () => {},
    onDone: () => done(new Error("onDone must not be called when channel is closed")),
    onError: (err) => {
      assert.ok(err instanceof Error,
        "onError must receive an Error instance when the channel is not open");
      assert.equal(callCount, 0,
        "channel.send must not be called when readyState is 'closed'");
      done();
    },
  });
});

test("E3 — sendSegment stops sending when isCancelled() returns true", (_, done) => {
  /*
   * Cancellation is checked before each chunk. After isCancelled returns true
   * the channel should be closed and no further data sent.
   */
  const fileBuffer   = new Uint8Array(5 * CHUNK_SIZE).fill(0xAA).buffer;
  let   chunksSent   = 0;
  let   cancelAfter  = 1; // cancel after the first chunk

  const channel = {
    readyState:                 "open",
    bufferedAmount:             0,
    bufferedAmountLowThreshold: 0,
    onbufferedamountlow:        null,
    close() {},
    send() { chunksSent++; },
  };

  sendSegment(channel, fileBuffer, 0, 5 * CHUNK_SIZE, {
    isCancelled:  () => chunksSent >= cancelAfter,
    speedTracker: makeSpeedTracker(),
    onProgress:   () => {},
    onDone: () => done(new Error("onDone must not be called after cancellation")),
    onError: () => done(new Error("onError must not be called on clean cancellation")),
  });

  // After a tick the sender should have stopped
  setTimeout(() => {
    assert.ok(chunksSent <= cancelAfter + 1, // at most one extra chunk in-flight
      `After cancellation at most ${cancelAfter + 1} chunks should be sent. Got: ${chunksSent}`);
    done();
  }, 50);
});
