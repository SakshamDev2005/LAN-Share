/**
 * LanShare SQLite persistence layer (Phase 2)
 * Uses better-sqlite3 (synchronous API) with WAL mode.
 */

"use strict";

// ─── Open database ────────────────────────────────────────────────────────────

let db;
try {
  const Database = require("better-sqlite3");
  db = new Database(process.env.DB_PATH || "./lanshare.db");
  db.pragma("journal_mode = WAL");
} catch (err) {
  console.error(
    "[db] Failed to load better-sqlite3. Run `npm install` in the server directory.\n" +
    "     Original error: " + err.message
  );
  // Export no-op stubs so the rest of the server can still start.
  const noop = () => undefined;
  module.exports = {
    upsertDevice:            noop,
    getDevice:               noop,
    insertQueuedMessage:     noop,
    getQueuedMessages:       () => [],
    deleteQueuedMessage:     noop,
    recordNetworkObservation: noop,
    insertTrustedPair:       noop,
    isTrusted:               () => false,
  };
  return; // CommonJS early exit — the module.exports above will be used
}

// ─── Schema ───────────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS devices (
    device_id   TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    public_key  TEXT NOT NULL DEFAULT '',
    last_seen   INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trusted_devices (
    device_id_a TEXT NOT NULL,
    device_id_b TEXT NOT NULL,
    paired_at   INTEGER NOT NULL,
    PRIMARY KEY (device_id_a, device_id_b)
  );

  CREATE TABLE IF NOT EXISTS queued_messages (
    id          TEXT PRIMARY KEY,
    from_device TEXT NOT NULL,
    to_device   TEXT NOT NULL,
    payload     TEXT NOT NULL,
    queued_at   INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS network_observations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   TEXT NOT NULL,
    ip_hash     TEXT NOT NULL,
    observed_at INTEGER NOT NULL
  );
`);

// ─── Prepared statements ──────────────────────────────────────────────────────

const stmts = {
  upsertDevice: db.prepare(`
    INSERT INTO devices (device_id, name, public_key, last_seen, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      name       = excluded.name,
      public_key = excluded.public_key,
      last_seen  = excluded.last_seen
  `),

  getDevice: db.prepare(`
    SELECT * FROM devices WHERE device_id = ?
  `),

  insertQueuedMessage: db.prepare(`
    INSERT OR IGNORE INTO queued_messages (id, from_device, to_device, payload, queued_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `),

  getQueuedMessages: db.prepare(`
    SELECT * FROM queued_messages
    WHERE to_device = ? AND expires_at > ?
    ORDER BY queued_at ASC
  `),

  deleteQueuedMessage: db.prepare(`
    DELETE FROM queued_messages WHERE id = ?
  `),

  recordNetworkObservation: db.prepare(`
    INSERT INTO network_observations (device_id, ip_hash, observed_at)
    VALUES (?, ?, ?)
  `),

  insertTrustedPairA: db.prepare(`
    INSERT OR IGNORE INTO trusted_devices (device_id_a, device_id_b, paired_at)
    VALUES (?, ?, ?)
  `),

  insertTrustedPairB: db.prepare(`
    INSERT OR IGNORE INTO trusted_devices (device_id_a, device_id_b, paired_at)
    VALUES (?, ?, ?)
  `),

  isTrusted: db.prepare(`
    SELECT 1 FROM trusted_devices
    WHERE device_id_a = ? AND device_id_b = ?
    LIMIT 1
  `),
};

// Wrap the bidirectional insert in a transaction so both rows land atomically
const insertTrustedPairTx = db.transaction((a, b, ts) => {
  stmts.insertTrustedPairA.run(a, b, ts);
  stmts.insertTrustedPairB.run(b, a, ts);
});

// ─── Exported functions ───────────────────────────────────────────────────────

/**
 * Upsert a device record. Updates name, public_key, and last_seen on conflict.
 * @param {string} deviceId
 * @param {string} name
 * @param {string} publicKey  Base64-encoded public key (may be empty string)
 */
function upsertDevice(deviceId, name, publicKey) {
  if (!deviceId) return;
  const now = Date.now();
  stmts.upsertDevice.run(
    String(deviceId),
    String(name || "Unknown"),
    String(publicKey || ""),
    now,
    now
  );
}

/**
 * Get a device by its ID.
 * @param {string} deviceId
 * @returns {object|undefined}
 */
function getDevice(deviceId) {
  if (!deviceId) return undefined;
  return stmts.getDevice.get(String(deviceId));
}

/**
 * Queue a message for offline delivery. TTL = 7 days.
 * @param {string} id           Unique message/transfer ID
 * @param {string} fromDevice   Sender's deviceId
 * @param {string} toDevice     Recipient's deviceId
 * @param {string} payload      JSON string
 */
function insertQueuedMessage(id, fromDevice, toDevice, payload) {
  if (!id || !fromDevice || !toDevice) return;
  const now = Date.now();
  const expiresAt = now + 7 * 86_400 * 1_000; // 7 days
  stmts.insertQueuedMessage.run(
    String(id),
    String(fromDevice),
    String(toDevice),
    typeof payload === "string" ? payload : JSON.stringify(payload),
    now,
    expiresAt
  );
}

/**
 * Fetch all non-expired queued messages for a recipient.
 * @param {string} toDevice
 * @returns {object[]}
 */
function getQueuedMessages(toDevice) {
  if (!toDevice) return [];
  return stmts.getQueuedMessages.all(String(toDevice), Date.now());
}

/**
 * Delete a single queued message by ID (call after successful delivery).
 * @param {string} id
 */
function deleteQueuedMessage(id) {
  if (!id) return;
  stmts.deleteQueuedMessage.run(String(id));
}

/**
 * Record a network observation. Caller should hash the raw IP before passing it.
 * @param {string} deviceId
 * @param {string} ipHash  SHA-256 hex of the client IP
 */
function recordNetworkObservation(deviceId, ipHash) {
  if (!deviceId || !ipHash) return;
  stmts.recordNetworkObservation.run(String(deviceId), String(ipHash), Date.now());
}

/**
 * Insert a trust relationship between two devices in both directions atomically.
 * @param {string} deviceIdA
 * @param {string} deviceIdB
 */
function insertTrustedPair(deviceIdA, deviceIdB) {
  if (!deviceIdA || !deviceIdB) return;
  insertTrustedPairTx(String(deviceIdA), String(deviceIdB), Date.now());
}

/**
 * Check whether deviceIdA trusts deviceIdB (unidirectional lookup; call twice for mutual).
 * @param {string} deviceIdA
 * @param {string} deviceIdB
 * @returns {boolean}
 */
function isTrusted(deviceIdA, deviceIdB) {
  if (!deviceIdA || !deviceIdB) return false;
  return !!stmts.isTrusted.get(String(deviceIdA), String(deviceIdB));
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
  upsertDevice,
  getDevice,
  insertQueuedMessage,
  getQueuedMessages,
  deleteQueuedMessage,
  recordNetworkObservation,
  insertTrustedPair,
  isTrusted,
};
