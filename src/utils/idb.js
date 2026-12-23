/**
 * idb.js — LanShare IndexedDB persistence layer
 *
 * Stores:
 *   - "received"  : completed inbound file blobs (for offline re-download)
 *   - "shares"    : outbound share metadata (name/size/mimeType — NOT the File object)
 *   - "identity"  : persistent ECDSA P-256 device keypair
 *
 * Capacitor Android note:
 *   Android WebViews can store Blob objects in IDB, but on some older
 *   devices (Android 7–8) blob serialisation silently fails. When
 *   saveReceivedFile detects this, it falls back to saving the file via
 *   the Capacitor Filesystem plugin to the app's Documents directory.
 *   The fallback URI is stored in IDB so the file can still be listed
 *   and accessed later.
 */

import { isNative, saveFileNative, arrayBufferToBase64 } from "./capacitor.js";

const DB_NAME    = "lanshare-v3";
const DB_VERSION = 2;

let _db = null;

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains("received")) {
        const store = db.createObjectStore("received", { keyPath: "id" });
        store.createIndex("by_ts", "ts", { unique: false });
      }
      if (!db.objectStoreNames.contains("shares")) {
        db.createObjectStore("shares", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("identity")) {
        db.createObjectStore("identity");
      }
    };

    req.onsuccess  = (e) => { _db = e.target.result; resolve(_db); };
    req.onerror    = ()  => reject(req.error);
    req.onblocked  = ()  => reject(new Error("IDB blocked"));
  });
}

// ─── Generic helpers ──────────────────────────────────────────────────────────

function tx(storeName, mode, fn) {
  return openDB().then((db) => {
    return new Promise((resolve, reject) => {
      const t   = db.transaction(storeName, mode);
      const req = fn(t.objectStore(storeName));
      t.oncomplete = () => resolve(req?.result);
      t.onerror    = () => reject(t.error);
      t.onabort    = () => reject(t.error);
    });
  });
}

// ─── Received files ───────────────────────────────────────────────────────────

/**
 * Save a received file blob to IDB, with a Capacitor Filesystem fallback.
 *
 * On web:
 *   Saves the Blob directly in IDB. getReceivedFileURL() creates an object URL.
 *
 * On Android native:
 *   Attempts IDB first (works on Android 9+). If IDB blob storage throws,
 *   falls back to Capacitor Filesystem — saves to Documents/LanShare/<fileName>
 *   and stores the native URI in IDB instead of the blob.
 *
 * @param {{ id, fileName, mimeType, blob: Blob }} record
 */
export async function saveReceivedFile({ id, fileName, mimeType, blob }) {
  // Try IDB first on all platforms
  try {
    await tx("received", "readwrite", (store) =>
      store.put({ id, fileName, mimeType, blob, ts: Date.now() })
    );
    return; // success
  } catch (idbError) {
    // IDB blob storage failed — only attempt Filesystem fallback on native
    if (!isNative()) throw idbError;
    console.warn("[IDB] Blob storage failed, falling back to Filesystem:", idbError);
  }

  // Capacitor Filesystem fallback for Android 7/8
  try {
    const buffer = await blob.arrayBuffer();
    const b64    = arrayBufferToBase64(buffer);
    const result = await saveFileNative(fileName, b64, mimeType);

    if (result?.uri) {
      // Store the native URI in IDB so the file can be listed/found later
      await tx("received", "readwrite", (store) =>
        store.put({ id, fileName, mimeType, blob: null, nativeUri: result.uri, ts: Date.now() })
      );
    }
  } catch (fsError) {
    console.error("[IDB] Filesystem fallback also failed:", fsError);
  }
}

/**
 * List all stored received files (metadata only — no blob).
 * @returns {Promise<Array<{id, fileName, mimeType, ts, nativeUri?}>>}
 */
export async function listReceivedFiles() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t     = db.transaction("received", "readonly");
    const store = t.objectStore("received");
    const idx   = store.index("by_ts");
    const req   = idx.getAll();
    req.onsuccess = () =>
      resolve(
        (req.result || []).map(({ id, fileName, mimeType, ts, nativeUri }) => ({
          id, fileName, mimeType, ts, nativeUri,
        }))
      );
    req.onerror = () => reject(req.error);
  });
}

/**
 * Retrieve a single received file blob as an object URL.
 * On native, if the entry has a nativeUri (Filesystem fallback), returns it directly.
 */
export async function getReceivedFileURL(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t   = db.transaction("received", "readonly");
    const req = t.objectStore("received").get(id);
    req.onsuccess = () => {
      const record = req.result;
      if (!record) return resolve(null);
      // Native Filesystem path — return the file:// URI directly
      if (record.nativeUri) return resolve(record.nativeUri);
      if (!record.blob)     return resolve(null);
      resolve(URL.createObjectURL(record.blob));
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Delete a received file entry (and the native file if applicable).
 */
export async function deleteReceivedFile(id) {
  // Retrieve the record first to check for a native URI
  const db = await openDB();
  const record = await new Promise((resolve) => {
    const req = db.transaction("received", "readonly").objectStore("received").get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => resolve(null);
  });

  if (record?.nativeUri && isNative()) {
    // Delete from Filesystem too
    const { deleteNativeFile } = await import("./capacitor.js");
    await deleteNativeFile(record.fileName).catch(() => {});
  }

  await tx("received", "readwrite", (store) => store.delete(id));
}

/**
 * Clear all received files (and native files on Android).
 */
export async function clearReceivedFiles() {
  if (isNative()) {
    // Best-effort: delete all native files
    const files = await listReceivedFiles();
    const { deleteNativeFile } = await import("./capacitor.js");
    await Promise.allSettled(
      files.filter((f) => f.nativeUri).map((f) => deleteNativeFile(f.fileName))
    );
  }
  await tx("received", "readwrite", (store) => store.clear());
}

// ─── Share metadata stubs ─────────────────────────────────────────────────────

export async function saveSharesMeta(shares) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t     = db.transaction("shares", "readwrite");
    const store = t.objectStore("shares");
    store.clear();
    for (const s of shares) {
      store.put({ id: s.id, name: s.name, size: s.size, mimeType: s.mimeType });
    }
    t.oncomplete = () => resolve();
    t.onerror    = () => reject(t.error);
  });
}

export async function loadSharesMeta() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t   = db.transaction("shares", "readonly");
    const req = t.objectStore("shares").getAll();
    req.onsuccess = () =>
      resolve((req.result || []).map((s) => ({ ...s, offline: true })));
    req.onerror = () => reject(req.error);
  });
}

// ─── Identity ─────────────────────────────────────────────────────────────────

export async function saveIdentity(identity) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction("identity", "readwrite");
    t.objectStore("identity").put(identity, "keypair");
    t.oncomplete = () => resolve();
    t.onerror    = () => reject(t.error);
  });
}

export async function loadIdentity() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction("identity", "readonly").objectStore("identity").get("keypair");
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}


let _db = null;

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      // Store for received (downloaded) files
      if (!db.objectStoreNames.contains("received")) {
        const store = db.createObjectStore("received", { keyPath: "id" });
        store.createIndex("by_ts", "ts", { unique: false });
      }

      // Store for share metadata stubs
      if (!db.objectStoreNames.contains("shares")) {
        db.createObjectStore("shares", { keyPath: "id" });
      }

      // Store for persistent device identity (CryptoKey)
      if (!db.objectStoreNames.contains("identity")) {
        db.createObjectStore("identity");
      }
    };

    req.onsuccess  = (e) => { _db = e.target.result; resolve(_db); };
    req.onerror    = ()  => reject(req.error);
    req.onblocked  = ()  => reject(new Error("IDB blocked"));
  });
}

// ─── Generic helpers ─────────────────────────────────────────────────────────

function tx(storeName, mode, fn) {
  return openDB().then((db) => {
    return new Promise((resolve, reject) => {
      const t   = db.transaction(storeName, mode);
      const req = fn(t.objectStore(storeName));
      t.oncomplete = () => resolve(req?.result);
      t.onerror    = () => reject(t.error);
      t.onabort    = () => reject(t.error);
    });
  });
}

// ─── Received files ───────────────────────────────────────────────────────────

/**
 * Save a received file blob to IDB.
 * @param {{ id, fileName, mimeType, blob }} record
 */
export async function saveReceivedFile({ id, fileName, mimeType, blob }) {
  await tx("received", "readwrite", (store) =>
    store.put({ id, fileName, mimeType, blob, ts: Date.now() })
  );
}

/**
 * List all stored received files (metadata only — no blob).
 * @returns {Promise<Array<{id, fileName, mimeType, ts}>>}
 */
export async function listReceivedFiles() {
  const db  = await openDB();
  return new Promise((resolve, reject) => {
    const t     = db.transaction("received", "readonly");
    const store = t.objectStore("received");
    const idx   = store.index("by_ts");
    const req   = idx.getAll();
    req.onsuccess = () =>
      resolve(
        (req.result || []).map(({ id, fileName, mimeType, ts }) => ({
          id, fileName, mimeType, ts,
        }))
      );
    req.onerror = () => reject(req.error);
  });
}

/**
 * Retrieve a single received file blob as an object URL.
 */
export async function getReceivedFileURL(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t   = db.transaction("received", "readonly");
    const req = t.objectStore("received").get(id);
    req.onsuccess = () => {
      if (!req.result) return resolve(null);
      const url = URL.createObjectURL(req.result.blob);
      resolve(url);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Delete a received file entry.
 */
export async function deleteReceivedFile(id) {
  await tx("received", "readwrite", (store) => store.delete(id));
}

/**
 * Clear all received files.
 */
export async function clearReceivedFiles() {
  await tx("received", "readwrite", (store) => store.clear());
}

// ─── Share metadata stubs ─────────────────────────────────────────────────────
// We can't serialise the File object — only its metadata.
// On reload, the app shows these as "offline" shares (can't serve them).

/**
 * Persist share metadata list.
 * @param {Array<{id, name, size, mimeType}>} shares
 */
export async function saveSharesMeta(shares) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t     = db.transaction("shares", "readwrite");
    const store = t.objectStore("shares");
    store.clear();
    for (const s of shares) {
      store.put({ id: s.id, name: s.name, size: s.size, mimeType: s.mimeType });
    }
    t.oncomplete = () => resolve();
    t.onerror    = () => reject(t.error);
  });
}

/**
 * Load share metadata stubs from IDB (on startup).
 * @returns {Promise<Array<{id, name, size, mimeType, offline: true}>>}
 */
export async function loadSharesMeta() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t   = db.transaction("shares", "readonly");
    const req = t.objectStore("shares").getAll();
    req.onsuccess = () =>
      resolve((req.result || []).map((s) => ({ ...s, offline: true })));
    req.onerror = () => reject(req.error);
  });
}

// ─── Identity ─────────────────────────────────────────────────────────────────

/**
 * Persist the device identity under key "keypair" in the identity store.
 * @param {{ privateKeyJwk: object, publicKeyJwk: object, publicKeyB64: string, deviceId: string }} identity
 */
export async function saveIdentity(identity) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction("identity", "readwrite");
    const store = t.objectStore("identity");
    store.put(identity, "keypair");
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/**
 * Retrieve the stored device identity from the identity store.
 * @returns {Promise<{ privateKeyJwk: object, publicKeyJwk: object, publicKeyB64: string, deviceId: string } | undefined>}
 */
export async function loadIdentity() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction("identity", "readonly");
    const req = t.objectStore("identity").get("keypair");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
