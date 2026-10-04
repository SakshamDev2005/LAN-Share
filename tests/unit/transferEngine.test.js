import test from "node:test";
import assert from "node:assert/strict";
import { streamCount } from "../../src/utils/transferEngine.js";

test("uses conservative stream counts for non-direct connections", () => {
  assert.equal(streamCount(512 * 1024), 1);
  assert.equal(streamCount(2 * 1024 * 1024), 2);
  assert.equal(streamCount(8 * 1024 * 1024), 4);
  assert.equal(streamCount(20 * 1024 * 1024), 8);
});

test("uses more parallel streams after direct LAN classification", () => {
  assert.equal(streamCount(512 * 1024, "direct"), 1);
  assert.equal(streamCount(2 * 1024 * 1024, "direct"), 4);
  assert.equal(streamCount(8 * 1024 * 1024, "direct"), 6);
  assert.equal(streamCount(20 * 1024 * 1024, "direct"), 12);
});
