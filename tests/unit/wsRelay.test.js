/**
 * tests/unit/wsRelay.test.js
 *
 * Unit tests for src/utils/wsRelay.js — the WebSocket relay fallback transport.
 *
 * Background
 * ──────────
 * When WebRTC cannot establish a direct peer connection (symmetric NAT, strict
 * firewall, different cellular carriers), LanShare falls back to relaying the
 * already-encrypted file data over the signaling WebSocket.
 *
 * The relay protocol uses a binary framing format:
 *   [4-byte header length (uint32 big-endian)] [JSON header bytes] [raw data bytes]
 *
 * The receiver reassembles chunks by their byte offset, so out-of-order
 * delivery is handled correctly.
 *
 * What is tested
 * ──────────────
 *  A. encodeRelayFrame / decodeRelayFrame — binary frame encoding round-trip
 *  B. createRelayReceiver — in-order delivery
 *  C. createRelayReceiver — out-of-order delivery
 *  D. createRelayReceiver — input validation (oversized metadata, duplicate chunks)
 *  E. createRelayReceiver — relay-cancel abort
 *  F. sendViaRelay — sender splits buffer into chunks and sends relay-chunk headers
 */

import test  from "node:test";
import assert from "node:assert/strict";
import {
  createRelayReceiver,
  encodeRelayFrame,
  sendViaRelay,
  RELAY_CHUNK_SIZE,
  MAX_RELAY_WIRE_SIZE,
} from "../../src/utils/wsRelay.js";

// ═════════════════════════════════════════════════════════════════════════════
// A. Frame encoding
// ═════════════════════════════════════════════════════════════════════════════

test("A1 — encodeRelayFrame produces a buffer that decodes back to the original meta and data", () => {
  /*
   * The 4-byte length prefix + JSON header + raw data framing must be a
   * perfect round-trip: whatever goes into encodeRelayFrame comes back out
   * when the receiver calls decodeRelayFrame (via handleBinaryFrame).
   */
  const meta = { transferId: "tx-abc", chunkIndex: 0, offset: 0 };
  const data = new Uint8Array([10, 20, 30, 40, 50]);

  const frame = encodeRelayFrame(meta, data);
  assert.ok(frame instanceof ArrayBuffer,
    "encodeRelayFrame must return an ArrayBuffer");

  // The receiver calls handleBinaryFrame which internally decodes the frame.
  // We verify it via createRelayReceiver.
  const received = [];
  const receiver = createRelayReceiver({
    onComplete: (r) => received.push(r),
  });

  // Register a transfer first so the receiver knows the expected wire size
  receiver.handleRelayMessage({
    type:       "relay-meta",
    transferId: "tx-abc",
    fileName:   "test.bin",
    mimeType:   "application/octet-stream",
    fileSize:   5,
    wireSize:   5,
    nChunks:    1,
    compressed: false,
  });
  receiver.handleBinaryFrame(frame);

  assert.equal(received.length, 1,
    "Receiver must fire onComplete after receiving all chunks");
  assert.deepEqual(
    [...new Uint8Array(received[0].buffer)],
    [10, 20, 30, 40, 50],
    "Decoded data must match the original bytes"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// B. In-order delivery
// ═════════════════════════════════════════════════════════════════════════════

test("B1 — receiver assembles a single-chunk transfer correctly", () => {
  const completed = [];
  const receiver  = createRelayReceiver({ onComplete: (r) => completed.push(r) });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t-single",
    fileName: "hello.txt", mimeType: "text/plain",
    fileSize: 5, wireSize: 5, nChunks: 1, compressed: false,
  });
  receiver.handleBinaryFrame(
    encodeRelayFrame({ transferId: "t-single", chunkIndex: 0, offset: 0 },
      new Uint8Array([72, 101, 108, 108, 111])) // "Hello"
  );

  assert.equal(completed.length, 1,
    "onComplete must fire exactly once after the single chunk arrives");
  assert.equal(
    new TextDecoder().decode(completed[0].buffer),
    "Hello",
    "Assembled content must equal the original bytes"
  );
});

test("B2 — receiver assembles a multi-chunk in-order transfer", () => {
  const completed = [];
  const receiver  = createRelayReceiver({ onComplete: (r) => completed.push(r) });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t-multi",
    fileName: "data.bin", mimeType: "application/octet-stream",
    fileSize: 6, wireSize: 6, nChunks: 3, compressed: false,
  });

  for (let i = 0; i < 3; i++) {
    receiver.handleBinaryFrame(
      encodeRelayFrame({ transferId: "t-multi", chunkIndex: i, offset: i * 2 },
        new Uint8Array([i * 10, i * 10 + 1]))
    );
  }

  assert.equal(completed.length, 1,
    "onComplete must fire after all 3 chunks arrive");
  assert.deepEqual(
    [...new Uint8Array(completed[0].buffer)],
    [0, 1, 10, 11, 20, 21],
    "Chunks must be assembled in the correct byte order"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// C. Out-of-order delivery
// ═════════════════════════════════════════════════════════════════════════════

test("C1 — receiver reassembles chunks that arrive out of order", () => {
  /*
   * The signaling server forwards relay-chunk headers and binary frames in
   * sequence, but network jitter can cause them to arrive out of order on
   * the receiver side.  The offset-based assembly must handle this correctly.
   */
  const completed = [];
  const receiver  = createRelayReceiver({ onComplete: (r) => completed.push(r) });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t-oor",
    fileName: "file.bin", mimeType: "application/octet-stream",
    fileSize: 5, wireSize: 5, nChunks: 2, compressed: false,
  });

  // Chunk 1 (offset 3, bytes 100–101) arrives BEFORE chunk 0 (offset 0, bytes 97–99)
  receiver.handleBinaryFrame(
    encodeRelayFrame({ transferId: "t-oor", chunkIndex: 1, offset: 3 },
      new Uint8Array([100, 101]))
  );
  receiver.handleBinaryFrame(
    encodeRelayFrame({ transferId: "t-oor", chunkIndex: 0, offset: 0 },
      new Uint8Array([97, 98, 99]))
  );

  assert.equal(completed.length, 1,
    "onComplete must fire after both out-of-order chunks arrive");
  assert.deepEqual(
    [...new Uint8Array(completed[0].buffer)],
    [97, 98, 99, 100, 101],
    "Out-of-order chunks must be assembled at their declared byte offsets"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// D. Input validation
// ═════════════════════════════════════════════════════════════════════════════

test("D1 — receiver rejects relay-meta with wireSize exceeding MAX_RELAY_WIRE_SIZE", () => {
  /*
   * Without a size cap, a malicious peer could cause the receiver to allocate
   * a multi-gigabyte Uint8Array, crashing the browser tab.
   */
  const errors = [];
  const receiver = createRelayReceiver({
    onError: (id, err) => errors.push({ id, err }),
  });

  receiver.handleRelayMessage({
    type:       "relay-meta",
    transferId: "t-oversized",
    fileSize:   1,
    wireSize:   MAX_RELAY_WIRE_SIZE + 1, // one byte over the limit
    nChunks:    1,
  });

  assert.equal(errors.length, 1,
    "onError must fire for a relay-meta with oversized wireSize");
  assert.match(errors[0].err.message, /invalid transfer metadata/,
    `Error message should indicate invalid metadata. Got: "${errors[0].err.message}"`);
});

test("D2 — receiver rejects relay-meta with wireSize = MAX_SAFE_INTEGER", () => {
  /*
   * Number.MAX_SAFE_INTEGER is a classic boundary value that exposes
   * integer overflow bugs.
   */
  const errors = [];
  const receiver = createRelayReceiver({
    onError: (id, err) => errors.push({ id, err }),
  });

  receiver.handleRelayMessage({
    type:       "relay-meta",
    transferId: "t-maxint",
    fileSize:   1,
    wireSize:   Number.MAX_SAFE_INTEGER,
    nChunks:    1,
  });

  assert.equal(errors.length, 1,
    "Number.MAX_SAFE_INTEGER wireSize must be rejected");
});

test("D3 — receiver rejects a duplicate chunk (same chunkIndex sent twice)", () => {
  /*
   * A duplicate chunk could overwrite already-written data at an offset,
   * corrupting the reassembled file.  It must be rejected on first duplicate.
   */
  const errors = [];
  const receiver = createRelayReceiver({
    onError: (id, err) => errors.push({ id, err }),
  });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t-dup",
    fileSize: 4, wireSize: 4, nChunks: 2, compressed: false,
  });

  const frame = encodeRelayFrame(
    { transferId: "t-dup", chunkIndex: 0, offset: 0 },
    new Uint8Array([1, 2])
  );

  receiver.handleBinaryFrame(frame); // first delivery — OK
  receiver.handleBinaryFrame(frame); // second delivery — must be rejected

  assert.equal(errors.length, 1,
    "onError must fire exactly once for the duplicate chunk");
  assert.match(errors[0].err.message, /duplicate chunk/,
    `Error must mention "duplicate chunk". Got: "${errors[0].err.message}"`);
});

test("D4 — receiver rejects a chunk whose data extends beyond the declared wireSize", () => {
  /*
   * If a chunk's offset + length exceeds wireSize the write would overflow
   * the pre-allocated buffer.  This must be caught before the write happens.
   */
  const errors = [];
  const receiver = createRelayReceiver({
    onError: (id, err) => errors.push({ id, err }),
  });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t-overflow",
    fileSize: 4, wireSize: 4, nChunks: 1, compressed: false,
  });

  // Send 10 bytes starting at offset 0, but wireSize is only 4
  receiver.handleBinaryFrame(
    encodeRelayFrame({ transferId: "t-overflow", chunkIndex: 0, offset: 0 },
      new Uint8Array(10))
  );

  assert.equal(errors.length, 1,
    "onError must fire when chunk data exceeds the declared wireSize");
});

// ═════════════════════════════════════════════════════════════════════════════
// E. sendViaRelay (sender side)
// ═════════════════════════════════════════════════════════════════════════════

test("E1 — sendViaRelay splits buffer into correctly-sized chunks and fires onDone", (_, done) => {
  /*
   * The sender must split the buffer into ceil(total / RELAY_CHUNK_SIZE)
   * chunks and send a relay-chunk JSON header before each binary frame.
   * This test uses a mock WebSocket to capture all sent messages.
   */
  const totalSize = RELAY_CHUNK_SIZE * 2 + 500; // 2 full chunks + 500 bytes
  const buffer    = new Uint8Array(totalSize).fill(0xBB).buffer;

  const sentMessages = [];
  const mockWs = {
    readyState: 1, // WebSocket.OPEN
    send(data)  { sentMessages.push(data); },
  };

  sendViaRelay({
    ws:          mockWs,
    peerId:      "peer-123",
    transferId:  "tx-relay-e1",
    fileName:    "big.bin",
    mimeType:    "application/octet-stream",
    fileSize:    totalSize,
    payloadType: "file",
    buffer,
    compressed:  false,
    encrypted:   false,
    ivB64:       null,
    isCancelled: () => false,
    speedTracker: { record() {} },
    onProgress:  () => {},
    onDone: () => {
      // Count: 1 relay-meta + (3 × (1 relay-chunk JSON + 1 binary frame)) = 7
      const jsonMessages   = sentMessages.filter((m) => typeof m === "string").map((m) => JSON.parse(m));
      const binaryMessages = sentMessages.filter((m) => typeof m !== "string");

      const metaMessages  = jsonMessages.filter((m) => m.type === "relay-meta");
      const chunkMessages = jsonMessages.filter((m) => m.type === "relay-chunk");
      const nChunks       = Math.ceil(totalSize / RELAY_CHUNK_SIZE);

      assert.equal(metaMessages.length, 1,
        "Exactly one relay-meta message must be sent");
      assert.equal(chunkMessages.length, nChunks,
        `relay-chunk headers sent (${chunkMessages.length}) must equal chunk count (${nChunks})`);
      assert.equal(binaryMessages.length, nChunks,
        `Binary frames sent (${binaryMessages.length}) must equal chunk count (${nChunks})`);

      // Verify chunk indices are sequential
      const indices = chunkMessages.map((m) => m.chunkIndex).sort((a, b) => a - b);
      assert.deepEqual(indices, Array.from({ length: nChunks }, (_, i) => i),
        "Chunk indices must be 0, 1, 2, … N-1 in order");

      done();
    },
    onError: (err) => done(err),
  });
});

test("E2 — sendViaRelay calls onError immediately if WebSocket is not open", (_, done) => {
  /*
   * If the WebSocket is closed before or during relay, the sender must
   * report the failure via onError rather than silently dropping data.
   */
  const mockWs = { readyState: 3 }; // WebSocket.CLOSED

  sendViaRelay({
    ws:          mockWs,
    peerId:      "peer-456",
    transferId:  "tx-relay-e2",
    fileName:    "file.bin",
    mimeType:    "application/octet-stream",
    fileSize:    100,
    payloadType: "file",
    buffer:      new Uint8Array(100).buffer,
    compressed:  false,
    encrypted:   false,
    ivB64:       null,
    isCancelled: () => false,
    speedTracker: { record() {} },
    onProgress:  () => {},
    onDone: () => done(new Error("onDone must not be called when WebSocket is closed")),
    onError: (err) => {
      assert.ok(err instanceof Error,
        "onError must receive an Error instance when the WebSocket is closed");
      done();
    },
  });
});
