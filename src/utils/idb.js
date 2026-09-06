/**
 * idb.js — LanShare IndexedDB persistence layer
 *
 * Stores:
 *   - "received"  : completed inbound file blobs (for offline re-download)
 *   - "shares"    : outbound share metadata (name/size/mimeType — NOT the File object)
 *
 * The File object cannot be serialised; we store a flag so the UI knows
 * which shares need to be re-added from disk after a page reload.
 */

const DB_NAME    = "lanshare-v3";
const DB_VERSION = 2;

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
