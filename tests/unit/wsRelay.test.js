import test from "node:test";
import assert from "node:assert/strict";
import {
  createRelayReceiver,
  encodeRelayFrame,
} from "../../src/utils/wsRelay.js";

test("relay receiver reconstructs valid out-of-order framed chunks", () => {
  const completed = [];
  const receiver = createRelayReceiver({
    onComplete: (result) => completed.push(result),
  });

  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "t1", fileName: "a.txt", mimeType: "text/plain",
    fileSize: 5, wireSize: 5, nChunks: 2, compressed: false,
  });
  receiver.handleBinaryFrame(encodeRelayFrame(
    { transferId: "t1", chunkIndex: 1, offset: 3 }, new Uint8Array([100, 101])
  ));
  receiver.handleBinaryFrame(encodeRelayFrame(
    { transferId: "t1", chunkIndex: 0, offset: 0 }, new Uint8Array([97, 98, 99])
  ));

  assert.equal(completed.length, 1);
  assert.deepEqual([...new Uint8Array(completed[0].buffer)], [97, 98, 99, 100, 101]);
});

test("relay receiver rejects oversized metadata before allocation", () => {
  const errors = [];
  const receiver = createRelayReceiver({ onError: (id, error) => errors.push({ id, error }) });
  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "bad", fileSize: 1,
    wireSize: Number.MAX_SAFE_INTEGER, nChunks: 1,
  });

  assert.equal(errors.length, 1);
  assert.match(errors[0].error.message, /invalid transfer metadata/);
});

test("relay receiver rejects duplicate chunks", () => {
  const errors = [];
  const receiver = createRelayReceiver({
    onError: (id, error) => errors.push({ id, error }),
  });
  receiver.handleRelayMessage({
    type: "relay-meta", transferId: "dup", fileSize: 4, wireSize: 4, nChunks: 2,
  });
  const frame = encodeRelayFrame(
    { transferId: "dup", chunkIndex: 0, offset: 0 }, new Uint8Array([1, 2])
  );
  receiver.handleBinaryFrame(frame);
  receiver.handleBinaryFrame(frame);

  assert.equal(errors.length, 1);
  assert.match(errors[0].error.message, /duplicate chunk/);
});