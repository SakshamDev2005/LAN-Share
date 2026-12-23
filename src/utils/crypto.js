/**
 * crypto.js — End-to-End Encryption for LanShare v3
 * ─────────────────────────────────────────────────
 * Algorithm stack:
 *   Key exchange : ECDH with P-256 curve
 *   KDF          : HKDF-SHA-256 (stretches ECDH shared secret → AES key)
 *   Encryption   : AES-256-GCM  (authenticated, 96-bit IV, 128-bit auth tag)
 *
 * All operations use window.crypto.subtle (available in all modern browsers,
 * including Safari 15+, Chrome 37+, Firefox 34+).
 */

// Lazy accessor — avoids evaluating window.crypto.subtle at module parse time,
// which crashes in non-browser environments (Vite pre-bundling, Node).
const subtle = () => window.crypto.subtle;

// ─── Key Generation ───────────────────────────────────────────────────────────

/**
 * Generate a fresh ECDH P-256 key pair for this session (ephemeral per session).
 * The private key is non-extractable — it never leaves the browser.
 *
 * @returns {{ privateKey: CryptoKey, publicKey: CryptoKey, publicKeyB64: string }}
 */
export async function generateKeyPair() {
  const pair = await subtle().generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,        // privateKey is NOT extractable
    ["deriveBits"]
  );

  // Export public key as raw bytes (65 bytes: 0x04 || X || Y)
  const rawPub = await subtle().exportKey("raw", pair.publicKey);
  const publicKeyB64 = bufToB64(rawPub);

  return {
    privateKey:   pair.privateKey,
    publicKey:    pair.publicKey,
    publicKeyB64,
  };
}

// ─── Shared Secret Derivation ─────────────────────────────────────────────────

/**
 * Derive a shared AES-256-GCM key from my ECDH private key and the peer's
 * base64-encoded raw public key via HKDF-SHA-256.
 *
 * @param {CryptoKey}  myPrivateKey
 * @param {string}     theirPublicKeyB64
 * @returns {CryptoKey}  AES-256-GCM key
 */
export async function deriveSharedKey(myPrivateKey, theirPublicKeyB64) {
  const s = subtle();

  const theirRaw = b64ToBuf(theirPublicKeyB64);
  const theirPub = await s.importKey(
    "raw",
    theirRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  // ECDH → raw shared secret. HKDF base keys must be non-extractable, so
  // derive the ECDH bytes directly instead of creating an extractable HKDF key.
  const ecdhRaw = await s.deriveBits(
    { name: "ECDH", public: theirPub },
    myPrivateKey,
    256
  );

  const hkdfKey = await s.importKey(
    "raw",
    ecdhRaw,
    { name: "HKDF" },
    false,
    ["deriveKey"]
  );

  const salt = new TextEncoder().encode("LanShare-v1");
  const info = new TextEncoder().encode("file-transfer");

  return s.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

// ─── Encryption ───────────────────────────────────────────────────────────────

/**
 * Encrypt an ArrayBuffer with AES-256-GCM using a fresh random 96-bit IV.
 *
 * @param {ArrayBuffer} plaintext
 * @param {CryptoKey}   key
 * @returns {{ ciphertext: ArrayBuffer, iv: Uint8Array, ivB64: string }}
 */
export async function encryptBuffer(plaintext, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const ciphertext = await subtle().encrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    plaintext
  );

  return { ciphertext, iv, ivB64: bufToB64(iv) };
}

/**
 * Decrypt an AES-256-GCM encrypted ArrayBuffer.
 *
 * @param {ArrayBuffer} ciphertext
 * @param {string}      ivB64
 * @param {CryptoKey}   key
 * @returns {ArrayBuffer}
 */
export async function decryptBuffer(ciphertext, ivB64, key) {
  const iv = b64ToBuf(ivB64);
  return subtle().decrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    ciphertext
  );
}

// ─── Key Fingerprint ──────────────────────────────────────────────────────────

/**
 * SHA-256 fingerprint of a public key, rendered as 8 groups of 4 hex chars.
 * Example: "A3F2 · 19BC · 7E4D · 0012 · 9AB1 · 3C8F · 4401 · DD92"
 *
 * @param {string} publicKeyB64
 * @returns {string}
 */
export async function keyFingerprint(publicKeyB64) {
  const raw  = b64ToBuf(publicKeyB64);
  const hash = await subtle().digest("SHA-256", raw);
  const hex  = Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex.slice(0, 32).toUpperCase().match(/.{4}/g).join(" · ");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** ArrayBuffer/Uint8Array → base64 string */
export function bufToB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** base64 string → ArrayBuffer */
export function b64ToBuf(b64) {
  const binary = atob(b64);
  const bytes  = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// ─── SHA-256 Integrity ────────────────────────────────────────────────────────

/**
 * Compute SHA-256 of an ArrayBuffer and return it as a lowercase hex string.
 * Used to verify file integrity end-to-end: sender computes hash over the
 * original plaintext; receiver recomputes after decrypt+decompress and compares.
 *
 * @param {ArrayBuffer} buffer
 * @returns {string}  64-char lowercase hex string
 */
export async function sha256Buffer(buffer) {
  const hash = await subtle().digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
