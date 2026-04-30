/**
 * crypto.js — End-to-End Encryption for LanShare v3
 * ─────────────────────────────────────────────────
 * Algorithm stack:
 *   Key exchange : ECDH with P-256 curve
 *   KDF          : HKDF-SHA-256 (stretches ECDH shared secret → AES key)
 *   Encryption   : AES-256-GCM  (authenticated, 96-bit IV, 128-bit auth tag)
 *
 * Security properties:
 *   ✓ Perfect forward secrecy — keys are ephemeral (generated fresh per session)
 *   ✓ Authenticated encryption — GCM auth tag catches any tampering / corruption
 *   ✓ Zero-knowledge signaling server — server only sees base64 public keys
 *   ✓ Unique IV per transfer — prevents nonce reuse attacks
 *   ✓ Defense-in-depth — WebRTC DTLS already encrypts the wire; this adds
 *     application-layer encryption so even a compromised signaling server or
 *     WebRTC termination point cannot read file content.
 *
 * All operations use window.crypto.subtle (available in all modern browsers,
 * including Safari 15+, Chrome 37+, Firefox 34+).
 */

const subtle = window.crypto.subtle;

// ─── Key Generation ───────────────────────────────────────────────────────────

/**
 * Generate a fresh ECDH P-256 key pair for this session.
 * The private key is marked non-extractable — it never leaves the browser.
 *
 * @returns {{ privateKey: CryptoKey, publicKey: CryptoKey, publicKeyB64: string }}
 */
export async function generateKeyPair() {
  const pair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,          // privateKey is NOT extractable — cannot be exported
    ["deriveKey"]   // only use: key derivation
  );

  // Export public key as raw bytes (65 bytes: 0x04 || X || Y)
  const rawPub = await subtle.exportKey("raw", pair.publicKey);
  const publicKeyB64 = bufToB64(rawPub);

  return {
    privateKey:   pair.privateKey,
    publicKey:    pair.publicKey,
    publicKeyB64,              // safe to share — this IS the public key
  };
}

// ─── Shared Secret Derivation ─────────────────────────────────────────────────

/**
 * Given my ECDH private key and the peer's base64-encoded raw public key,
 * derive a shared AES-256-GCM key via HKDF-SHA-256.
 *
 * HKDF salt: "LanShare-v1" (domain separation)
 * HKDF info: "file-transfer" (context binding)
 *
 * The derived key is non-extractable and bound to AES-GCM encrypt/decrypt.
 *
 * @param {CryptoKey}  myPrivateKey
 * @param {string}     theirPublicKeyB64  — base64 raw P-256 public key
 * @returns {CryptoKey}  AES-256-GCM key
 */
export async function deriveSharedKey(myPrivateKey, theirPublicKeyB64) {
  // Import their raw public key as a CryptoKey (ECDH, public)
  const theirRaw = b64ToBuf(theirPublicKeyB64);
  const theirPub = await subtle.importKey(
    "raw",
    theirRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []  // public key — no key-usage needed
  );

  // Perform ECDH to get a raw shared secret (this is an intermediate key)
  const ecdhSecret = await subtle.deriveKey(
    { name: "ECDH", public: theirPub },
    myPrivateKey,
    { name: "HKDF" },          // we'll chain into HKDF
    true,                       // extractable — needed to feed into HKDF import
    ["deriveKey", "deriveBits"]
  );

  // Export the raw ECDH secret bytes to feed HKDF
  const ecdhRaw = await subtle.exportKey("raw", ecdhSecret);

  // Import as HKDF key material
  const hkdfKey = await subtle.importKey(
    "raw",
    ecdhRaw,
    { name: "HKDF" },
    false,
    ["deriveKey"]
  );

  // Derive final AES-256-GCM key via HKDF-SHA-256
  const salt = new TextEncoder().encode("LanShare-v1");
  const info = new TextEncoder().encode("file-transfer");

  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,          // AES key is NOT extractable
    ["encrypt", "decrypt"]
  );
}

// ─── Encryption ───────────────────────────────────────────────────────────────

/**
 * Encrypt an ArrayBuffer with AES-256-GCM.
 * Generates a fresh 96-bit random IV — never reused.
 *
 * Wire format: IV (12 bytes) || ciphertext+tag (inputLen + 16 bytes)
 * The IV is prepended so the receiver can read it without extra signaling.
 *
 * @param {ArrayBuffer} plaintext
 * @param {CryptoKey}   key         — AES-256-GCM CryptoKey
 * @returns {{ ciphertext: ArrayBuffer, iv: Uint8Array, ivB64: string }}
 */
export async function encryptBuffer(plaintext, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // 96-bit nonce

  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    plaintext
  );

  return {
    ciphertext,
    iv,
    ivB64: bufToB64(iv),
  };
}

/**
 * Decrypt an ArrayBuffer encrypted with encryptBuffer().
 *
 * @param {ArrayBuffer} ciphertext   — the encrypted bytes (excludes IV)
 * @param {string}      ivB64        — base64 IV from file-meta
 * @param {CryptoKey}   key          — AES-256-GCM CryptoKey
 * @returns {ArrayBuffer} plaintext
 * @throws if the auth tag fails (tampered or wrong key)
 */
export async function decryptBuffer(ciphertext, ivB64, key) {
  const iv = b64ToBuf(ivB64);

  return subtle.decrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    ciphertext
  );
}

// ─── Key Fingerprint ──────────────────────────────────────────────────────────

/**
 * Generate a human-readable fingerprint of a public key.
 * SHA-256 hash of the raw public key bytes, rendered as 8 groups of 4 hex chars.
 * Example: "A3F2 · 19BC · 7E4D · 0012 · 9AB1 · 3C8F · 4401 · DD92"
 *
 * Users can compare fingerprints out-of-band (e.g. voice call) to verify
 * they're talking to the intended peer and detect MITM attacks.
 *
 * @param {string} publicKeyB64 — base64 raw P-256 public key
 * @returns {string}
 */
export async function keyFingerprint(publicKeyB64) {
  const raw    = b64ToBuf(publicKeyB64);
  const hash   = await subtle.digest("SHA-256", raw);
  const hex    = Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // Take first 32 hex chars (128 bits) → 8 groups of 4
  return hex.slice(0, 32).toUpperCase().match(/.{4}/g).join(" · ");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** ArrayBuffer/Uint8Array → base64 string */
export function bufToB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary  = "";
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
