/**
 * tests/unit/crypto.test.js
 *
 * Unit tests for src/utils/crypto.js.
 *
 * What is tested
 * ──────────────
 *  A. sha256Buffer  — determinism, known hash, different-input sensitivity
 *  B. bufToB64 / b64ToBuf  — round-trip fidelity, edge cases
 *  C. generateKeyPair      — shape and format of the returned key pair
 *  D. encryptBuffer / decryptBuffer — round-trip, IV uniqueness, tamper detection
 *
 * Node 20+ exposes globalThis.crypto with the same SubtleCrypto API as the
 * browser, so no polyfill is needed.  The window.crypto stub below satisfies
 * the lazy-accessor pattern used in crypto.js.
 */

import test  from "node:test";
import assert from "node:assert/strict";

// ── Environment stubs ─────────────────────────────────────────────────────────

// crypto.js reads window.crypto.subtle via a lazy accessor.
// In Node there is no "window", so we provide a minimal stub.
if (typeof globalThis.window === "undefined") {
  globalThis.window = { crypto: globalThis.crypto };
}

// btoa / atob are built-in globals in Node 16+.
// Provide them for Node 14 environments just in case.
if (typeof globalThis.btoa === "undefined") {
  const { Buffer } = await import("node:buffer");
  globalThis.btoa = (s) => Buffer.from(s, "binary").toString("base64");
  globalThis.atob = (s) => Buffer.from(s, "base64").toString("binary");
}

import {
  sha256Buffer,
  bufToB64,
  b64ToBuf,
  generateKeyPair,
  encryptBuffer,
  decryptBuffer,
} from "../../src/utils/crypto.js";

// ═════════════════════════════════════════════════════════════════════════════
// A. sha256Buffer
// ═════════════════════════════════════════════════════════════════════════════

test("A1 — sha256Buffer returns a 64-character lowercase hex string", async () => {
  /*
   * SHA-256 always produces 32 bytes = 64 hex characters.
   * We use hex (not base64) so the hash is easy to display and compare.
   */
  const input = new TextEncoder().encode("hello lanshare").buffer;
  const hash  = await sha256Buffer(input);

  assert.equal(typeof hash, "string",
    "sha256Buffer must return a string");
  assert.equal(hash.length, 64,
    `SHA-256 hex output must be 64 characters, got ${hash.length}`);
  assert.ok(/^[0-9a-f]{64}$/.test(hash),
    `Hash must be lowercase hex. Got: "${hash}"`);
});

test("A2 — sha256Buffer is deterministic: same input always produces the same hash", async () => {
  /*
   * Determinism is required for integrity verification: sender and receiver
   * must compute the same hash independently and get the same result.
   */
  const input = new TextEncoder().encode("deterministic input").buffer;
  const h1    = await sha256Buffer(input);
  const h2    = await sha256Buffer(input);
  const h3    = await sha256Buffer(input);

  assert.equal(h1, h2, "First and second calls must return identical hashes");
  assert.equal(h2, h3, "Second and third calls must return identical hashes");
});

test("A3 — sha256Buffer produces different hashes for different inputs", async () => {
  /*
   * This guards against a trivially broken implementation that returns the
   * same hash regardless of input.
   */
  const h1 = await sha256Buffer(new TextEncoder().encode("input-one").buffer);
  const h2 = await sha256Buffer(new TextEncoder().encode("input-two").buffer);
  const h3 = await sha256Buffer(new TextEncoder().encode("INPUT-ONE").buffer); // case change

  assert.notEqual(h1, h2, "Different inputs must produce different hashes");
  assert.notEqual(h1, h3, "Case-different inputs must produce different hashes");
});

test("A4 — sha256Buffer matches the known SHA-256 hash of an empty buffer", async () => {
  /*
   * The SHA-256 of an empty input is a well-known constant defined in FIPS 180-4.
   * This test catches a wrong algorithm (e.g. MD5 or SHA-1 being used instead).
   */
  const hash    = await sha256Buffer(new ArrayBuffer(0));
  const known   = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

  assert.equal(hash, known,
    `SHA-256 of empty buffer must equal the FIPS 180-4 constant.\nGot:      ${hash}\nExpected: ${known}`);
});

test("A5 — sha256Buffer handles large buffers without throwing", async () => {
  /*
   * File transfers can be hundreds of MB. The hash function must not stack-
   * overflow or time out on large inputs.
   */
  const largeBuf = new Uint8Array(10 * 1024 * 1024).fill(0xAB).buffer; // 10 MB
  const hash     = await sha256Buffer(largeBuf);

  assert.equal(hash.length, 64,
    `sha256Buffer must return a 64-char hash for a 10 MB input, got length ${hash.length}`);
});

// ═════════════════════════════════════════════════════════════════════════════
// B. bufToB64 / b64ToBuf
// ═════════════════════════════════════════════════════════════════════════════

test("B1 — bufToB64 and b64ToBuf are perfect inverse operations", () => {
  /*
   * Public keys, IVs, and ciphertexts are transferred as base64 strings over
   * the signaling channel. Any corruption in the encode/decode cycle would
   * cause decryption failures on the receiver.
   */
  const original     = new Uint8Array([0, 1, 127, 128, 254, 255, 64, 32]);
  const encoded      = bufToB64(original);
  const decoded      = new Uint8Array(b64ToBuf(encoded));

  assert.deepEqual(
    [...decoded],
    [...original],
    "b64ToBuf(bufToB64(x)) must recover the original bytes exactly"
  );
});

test("B2 — bufToB64 accepts both Uint8Array and ArrayBuffer as input", () => {
  /*
   * Some callers pass a Uint8Array, others an ArrayBuffer.  Both must produce
   * the same base64 output.
   */
  const data     = new Uint8Array([10, 20, 30, 40]);
  const fromArr  = bufToB64(data);
  const fromBuf  = bufToB64(data.buffer);

  assert.equal(fromArr, fromBuf,
    "bufToB64 must produce the same string from a Uint8Array and its underlying ArrayBuffer");
});

test("B3 — bufToB64 produces standard base64 characters only", () => {
  /*
   * The signaling server validates publicKeyB64 against a base64 regex.
   * Our encoder must only produce characters in the standard base64 alphabet.
   */
  const data  = new Uint8Array(64).map((_, i) => i * 4);
  const b64   = bufToB64(data);

  assert.ok(/^[A-Za-z0-9+/]+=*$/.test(b64),
    `bufToB64 output must contain only standard base64 characters. Got: "${b64}"`);
});

test("B4 — round-trip preserves a zero-length buffer", () => {
  const encoded = bufToB64(new Uint8Array(0));
  const decoded = new Uint8Array(b64ToBuf(encoded));
  assert.equal(decoded.length, 0,
    "bufToB64 → b64ToBuf of an empty buffer must produce an empty buffer");
});

// ═════════════════════════════════════════════════════════════════════════════
// C. generateKeyPair
// ═════════════════════════════════════════════════════════════════════════════

test("C1 — generateKeyPair returns an object with the expected shape", async () => {
  /*
   * The key pair returned by generateKeyPair is used for ECDH key exchange.
   * The privateKey must be a non-extractable CryptoKey; the publicKeyB64 is
   * sent to peers via the signaling channel.
   */
  const kp = await generateKeyPair();

  assert.ok(kp.privateKey instanceof CryptoKey,
    "privateKey must be a CryptoKey instance");
  assert.ok(kp.publicKey instanceof CryptoKey,
    "publicKey must be a CryptoKey instance");
  assert.equal(typeof kp.publicKeyB64, "string",
    "publicKeyB64 must be a string");
  assert.ok(kp.publicKeyB64.length > 0,
    "publicKeyB64 must not be empty");
});

test("C2 — generateKeyPair publicKeyB64 is a valid P-256 raw public key (88 base64 chars)", async () => {
  /*
   * A P-256 raw public key is 65 bytes (0x04 || X || Y).
   * base64(65 bytes) = 88 characters with one padding char.
   * The signaling server validates this exact format.
   */
  const kp = await generateKeyPair();

  // base64 of 65 bytes = ceil(65/3)*4 = 88 chars
  assert.ok(
    kp.publicKeyB64.length >= 87 && kp.publicKeyB64.length <= 88,
    `P-256 raw public key base64 must be 87–88 chars. Got ${kp.publicKeyB64.length}`
  );
  assert.ok(/^[A-Za-z0-9+/]+=*$/.test(kp.publicKeyB64),
    "publicKeyB64 must be valid base64");
});

test("C3 — generateKeyPair produces different keys on each call", async () => {
  /*
   * Key pairs are ephemeral — a new one is generated on every session connect.
   * Two calls must not produce the same public key.
   */
  const kp1 = await generateKeyPair();
  const kp2 = await generateKeyPair();

  assert.notEqual(kp1.publicKeyB64, kp2.publicKeyB64,
    "Two calls to generateKeyPair must produce different public keys");
});

// ═════════════════════════════════════════════════════════════════════════════
// D. encryptBuffer / decryptBuffer
// ═════════════════════════════════════════════════════════════════════════════

test("D1 — encryptBuffer → decryptBuffer recovers the original plaintext", async () => {
  /*
   * This is the core of the E2E encryption system.  Every file, text, and
   * chat message goes through this round-trip.
   */
  const { deriveSharedKey } = await import("../../src/utils/crypto.js");

  const kpA = await generateKeyPair();
  const kpB = await generateKeyPair();
  const key  = await deriveSharedKey(kpA.privateKey, kpB.publicKeyB64);

  const plaintext  = new TextEncoder().encode("secret message for LanShare").buffer;
  const { ciphertext, ivB64 } = await encryptBuffer(plaintext, key);

  assert.ok(ciphertext instanceof ArrayBuffer,
    "encryptBuffer must return an ArrayBuffer as ciphertext");
  assert.notDeepEqual(
    new Uint8Array(ciphertext),
    new Uint8Array(plaintext),
    "Ciphertext must differ from plaintext"
  );

  const decrypted = await decryptBuffer(ciphertext, ivB64, key);
  assert.equal(
    new TextDecoder().decode(decrypted),
    "secret message for LanShare",
    "Decrypted plaintext must match the original input"
  );
});

test("D2 — each encryptBuffer call uses a unique IV", async () => {
  /*
   * AES-GCM requires a fresh IV for every encryption with the same key.
   * Reusing an IV with the same key catastrophically breaks confidentiality.
   */
  const { deriveSharedKey } = await import("../../src/utils/crypto.js");
  const kpA = await generateKeyPair();
  const kpB = await generateKeyPair();
  const key  = await deriveSharedKey(kpA.privateKey, kpB.publicKeyB64);

  const data = new TextEncoder().encode("test").buffer;
  const r1   = await encryptBuffer(data, key);
  const r2   = await encryptBuffer(data, key);

  assert.notEqual(r1.ivB64, r2.ivB64,
    "Each encryptBuffer call must generate a unique IV (nonce)");
});

test("D3 — decryptBuffer with a tampered ciphertext throws", async () => {
  /*
   * AES-GCM provides authenticated encryption: any modification to the
   * ciphertext (including truncation or bit flips) must cause decryption
   * to fail with an error, not silently produce garbage plaintext.
   */
  const { deriveSharedKey } = await import("../../src/utils/crypto.js");
  const kpA = await generateKeyPair();
  const kpB = await generateKeyPair();
  const key  = await deriveSharedKey(kpA.privateKey, kpB.publicKeyB64);

  const plaintext           = new TextEncoder().encode("authentic message").buffer;
  const { ciphertext, ivB64 } = await encryptBuffer(plaintext, key);

  // Flip a byte in the middle of the ciphertext
  const tampered = new Uint8Array(ciphertext.slice(0));
  tampered[Math.floor(tampered.length / 2)] ^= 0xFF;

  await assert.rejects(
    decryptBuffer(tampered.buffer, ivB64, key),
    "decryptBuffer must throw when ciphertext has been tampered with"
  );
});
