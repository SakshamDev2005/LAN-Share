/**
 * identity.js — Persistent Device Identity for LanShare
 * ──────────────────────────────────────────────────────
 * Provides a stable ECDSA P-256 keypair that survives page reloads.
 *
 * The identity keypair is used for device identification only.
 * Session-level encryption uses a separate ephemeral ECDH keypair
 * (see crypto.js / useSignaling.js).
 *
 * Algorithm: ECDSA P-256 (sign/verify)
 * Storage:   IndexedDB "identity" store via idb.js
 * deviceId:  hex(SHA-256(rawPublicKey)).slice(0, 64) — deterministic, stable
 */

import { loadIdentity, saveIdentity } from "./idb.js";
import { bufToB64 } from "./crypto.js";

// Lazy accessor — avoids evaluating window.crypto.subtle at module parse time.
const subtle = () => window.crypto.subtle;

/**
 * Get the device's persistent identity, creating and persisting it on first run.
 *
 * Flow:
 *   1. Try to load an existing identity from IndexedDB.
 *   2. If found: re-import the stored JWK private key into a live CryptoKey and return.
 *   3. If absent: generate a fresh ECDSA P-256 keypair, derive deviceId, persist, return.
 *
 * @returns {Promise<{
 *   privateKey:   CryptoKey,
 *   publicKey:    CryptoKey,
 *   publicKeyB64: string,
 *   deviceId:     string
 * }>}
 */
export async function getOrCreateIdentity() {
  const stored = await loadIdentity();

  if (stored) {
    // Re-hydrate the non-extractable private key from its stored JWK form.
    const privateKey = await subtle().importKey(
      "jwk",
      stored.privateKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,          // non-extractable once re-imported
      ["sign"]
    );

    // Re-hydrate the public key so callers have a live CryptoKey, not just JWK.
    const publicKey = await subtle().importKey(
      "jwk",
      stored.publicKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["verify"]
    );

    return {
      privateKey,
      publicKey,
      publicKeyB64: stored.publicKeyB64,
      deviceId:     stored.deviceId,
    };
  }

  // ── First run: generate a new persistent keypair ──────────────────────────

  const pair = await subtle().generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,             // extractable so we can export to JWK for storage
    ["sign", "verify"]
  );

  // Export private key as JWK for IndexedDB persistence.
  const privateKeyJwk = await subtle().exportKey("jwk", pair.privateKey);

  // Export public key as JWK (for storage) and raw bytes (for deviceId + B64).
  const publicKeyJwk = await subtle().exportKey("jwk", pair.publicKey);
  const rawPublicKey  = await subtle().exportKey("raw", pair.publicKey);

  // Base64-encode the raw public key (65 bytes: 0x04 || X || Y).
  const publicKeyB64 = bufToB64(rawPublicKey);

  // Derive a stable, human-opaque device identifier.
  // deviceId = first 64 hex chars of SHA-256(rawPublicKey) (= full 32-byte hash).
  const hashBuf = await subtle().digest("SHA-256", rawPublicKey);
  const deviceId = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 64);

  // Persist so the same identity is loaded on subsequent page loads.
  await saveIdentity({ privateKeyJwk, publicKeyJwk, publicKeyB64, deviceId });

  return {
    privateKey:  pair.privateKey,
    publicKey:   pair.publicKey,
    publicKeyB64,
    deviceId,
  };
}
