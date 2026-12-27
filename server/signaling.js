/**
 * LanShare Signaling Server (v5)
 *
 * Changes from v4:
 *  - Explicit lan:/wan: room prefixes — LAN rooms become `lan:<ip_hash>`,
 *    WAN custom rooms become `wan:<code>` so they can never collide or
 *    leak cross-mode.
 *  - ?room=<code> query-param support: clients can pass roomId starting
 *    with "wan:" directly in the register message (set by the frontend
 *    reading the URL query param before connecting).
 *  - TURN credential endpoint now supports a third provider path:
 *    TURN_KEY_ID + TURN_API_TOKEN for Cloudflare Realtime / ExpressTURN
 *    API-key-based short-lived credential fetching.  Falls through to
 *    Coturn HMAC → static pass-through → empty as before.
 *  - TURN buildTurnServers adds port-80 TCP entry so carrier port blocks
 *    on port 3478 are bypassed.
 *  - Ping interval comment updated to match client's 20-second heartbeat.
 */

const http    = require("http");
const https   = require("https");
const { WebSocketServer } = require("ws");
const { randomUUID, createHash, createHmac, randomBytes } = require("crypto");

const PORT           = process.env.PORT           || 4000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || null;

// ── TURN configuration ────────────────────────────────────────────────────────
// Priority: TURN_KEY_ID (API-key path) > TURN_SECRET (Coturn HMAC) >
//           TURN_USER+TURN_CRED (static) > empty (STUN + WS relay only)
const TURN_KEY_ID    = process.env.TURN_KEY_ID    || null; // Cloudflare / ExpressTURN key ID
const TURN_API_TOKEN = process.env.TURN_API_TOKEN || null; // Cloudflare / ExpressTURN API token
const TURN_SECRET    = process.env.TURN_SECRET    || null; // Coturn static-auth-secret
const TURN_USER      = process.env.TURN_USER      || null;
const TURN_CRED      = process.env.TURN_CRED      || null;
const TURN_HOST      = process.env.TURN_HOST      || "openrelay.metered.ca";
const TURN_TTL       = parseInt(process.env.TURN_TTL || "86400", 10); // seconds

// ── Room prefix convention ────────────────────────────────────────────────────
// lan:<16-char-ip-hash>  — automatic same-network discovery
// wan:<32-char-hex>      — explicit cross-network invite room
const LAN_PREFIX = "lan:";
const WAN_PREFIX = "wan:";

// ── Invite token config ───────────────────────────────────────────────────────
const INVITE_TTL_MS      = 10 * 60 * 1000; // 10 minutes
const INVITE_GC_MS       = 5  * 60 * 1000; // GC every 5 minutes
const INVITE_TOKEN_BYTES = 16;              // 128-bit = 32 hex chars

// ── Security constants ────────────────────────────────────────────────────────
const MAX_PAYLOAD_BYTES      = 64 * 1024;
const MAX_NAME_LENGTH        = 64;
const MAX_DEVICE_NAME_LENGTH = 128;
const MAX_UA_LENGTH          = 256;
const MAX_SHARED_FILES       = 100;
const MAX_FILENAME_LENGTH    = 255;
const RATE_LIMIT_WINDOW      = 10_000;
const RATE_LIMIT_MAX         = 200;

// ── Helpers ───────────────────────────────────────────────────────────────────

function str(val, maxLen) {
  if (typeof val !== "string") return "";
  return val.slice(0, maxLen);
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN || "*");
}

// ── TURN credential generation ────────────────────────────────────────────────

/**
 * Fetch short-lived TURN credentials from Cloudflare Realtime or ExpressTURN
 * using an API key pair.  Both services expose a REST endpoint:
 *
 *   POST https://rtc.live.cloudflare.com/v1/turn/keys/<KEY_ID>/credentials/generate
 *   Authorization: Bearer <API_TOKEN>
 *   { "ttl": 86400 }
 *
 * ExpressTURN uses the same endpoint shape.  Returns the parsed JSON body or
 * null on failure.
 */
async function fetchApiKeyCredentials() {
  if (!TURN_KEY_ID || !TURN_API_TOKEN) return null;

  const body = JSON.stringify({ ttl: TURN_TTL });

  // Try Cloudflare Realtime first, fall back to ExpressTURN shape.
  const urls = [
    `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate`,
    `https://api.expressturn.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate`,
  ];

  for (const apiUrl of urls) {
    try {
      const result = await new Promise((resolve, reject) => {
        const req = https.request(apiUrl, {
          method:  "POST",
          headers: {
            "Content-Type":  "application/json",
            "Content-Length": Buffer.byteLength(body),
            "Authorization": `Bearer ${TURN_API_TOKEN}`,
          },
        }, (res) => {
          let data = "";
          res.on("data", (d) => { data += d; });
          res.on("end", () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try { resolve(JSON.parse(data)); } catch { reject(new Error("parse error")); }
            } else {
              reject(new Error(`HTTP ${res.statusCode}`));
            }
          });
        });
        req.on("error", reject);
        req.write(body);
        req.end();
      });

      // Cloudflare returns { iceServers: [...] }
      if (result.iceServers && Array.isArray(result.iceServers)) {
        return { servers: result.iceServers, ttl: TURN_TTL };
      }
      // ExpressTURN / generic shape returns { username, password, uris: [...] }
      if (result.username && result.password && Array.isArray(result.uris)) {
        return {
          ttl: TURN_TTL,
          servers: result.uris.map((url) => ({
            urls: url, username: result.username, credential: result.password,
          })),
        };
      }
    } catch {
      // Try the next URL
    }
  }
  return null;
}

/**
 * Generate Coturn-compatible ephemeral credentials using HMAC-SHA1.
 */
function generateCoturnCredentials(hint = "lanshare") {
  const expiry   = Math.floor(Date.now() / 1000) + TURN_TTL;
  const username = `${expiry}:${hint}`;
  const password = createHmac("sha1", TURN_SECRET).update(username).digest("base64");
  return { username, password, ttl: TURN_TTL };
}

/**
 * Build a TURN server entry array covering UDP 3478, TCP 3478, TCP 80 (carrier
 * port-block bypass), and TLS 5349.
 */
function buildTurnServers(username, credential) {
  return [
    { urls: `stun:${TURN_HOST}:3478` },
    { urls: `turn:${TURN_HOST}:3478`,               username, credential },
    { urls: `turn:${TURN_HOST}:3478?transport=tcp`, username, credential },
    { urls: `turn:${TURN_HOST}:80?transport=tcp`,   username, credential }, // carrier port-block bypass
    { urls: `turns:${TURN_HOST}:5349`,              username, credential },
  ];
}

// ── HTTP server ───────────────────────────────────────────────────────────────

const httpServer = http.createServer(async (req, res) => {
  securityHeaders(res);

  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.writeHead(204); res.end(); return;
  }

  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "GET" });
    res.end(JSON.stringify({ error: "Method Not Allowed" })); return;
  }

  // ── GET /turn-credentials ─────────────────────────────────────────────────
  if (req.url === "/turn-credentials") {
    // Priority 1: API-key based (Cloudflare Realtime / ExpressTURN)
    if (TURN_KEY_ID && TURN_API_TOKEN) {
      try {
        const result = await fetchApiKeyCredentials();
        if (result) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
          return;
        }
      } catch { /* fall through */ }
    }

    // Priority 2: Coturn HMAC
    if (TURN_SECRET) {
      const { username, password, ttl } = generateCoturnCredentials();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ servers: buildTurnServers(username, password), ttl }));
      return;
    }

    // Priority 3: Static pass-through
    if (TURN_USER && TURN_CRED) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ servers: buildTurnServers(TURN_USER, TURN_CRED), ttl: TURN_TTL }));
      return;
    }

    // Priority 4: No TURN configured
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ servers: [], ttl: 0 }));
    return;
  }

  // ── GET / (health check) ──────────────────────────────────────────────────
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status: "ok", peers: peers.size }));
});

// ── WebSocket server ──────────────────────────────────────────────────────────

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: MAX_PAYLOAD_BYTES,
  verifyClient: ({ origin }, cb) => {
    if (!ALLOWED_ORIGIN) return cb(true);
    if (!origin)         return cb(true);
    cb(origin === ALLOWED_ORIGIN, 403, "Forbidden");
  },
});

// peerId → { ws, roomId, meta, pendingRelayTargets, _pendingRelayTimer }
const peers = new Map();

// token → { roomId, createdAt, creatorPeerId }
const inviteTokens = new Map();

// ── Invite token GC ───────────────────────────────────────────────────────────
setInterval(() => {
  const now = Date.now();
  for (const [token, { createdAt }] of inviteTokens) {
    if (now - createdAt > INVITE_TTL_MS) inviteTokens.delete(token);
  }
}, INVITE_GC_MS).unref();

// ── Peer helpers ──────────────────────────────────────────────────────────────

function extractClientIP(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return fwd.split(",")[0].trim();
  if (req.headers["x-real-ip"]) return req.headers["x-real-ip"].trim();
  return (req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

/**
 * Build the LAN room ID for a given public IP.
 * Uses the lan: prefix so it can never collide with a wan: invite room.
 */
function lanRoomId(ip) {
  return LAN_PREFIX + createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

function broadcastPeerList(roomId) {
  if (!roomId) return;
  const list = Array.from(peers.entries())
    .filter(([, p]) => p.roomId === roomId)
    .map(([id, { meta }]) => ({
      id,
      ...meta,
      deviceId:       meta.deviceId       ?? "",
      identityKeyB64: meta.identityKeyB64 ?? null,
      // Surface the room prefix so the client can show LAN vs WAN badge
      roomMode: roomId.startsWith(LAN_PREFIX) ? "lan" : "wan",
    }));
  const msg = JSON.stringify({ type: "peer-list", peers: list });
  for (const { ws, roomId: r } of peers.values()) {
    if (r === roomId && ws.readyState === 1) ws.send(msg);
  }
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function route(peerId, targetId, payload) {
  const target = peers.get(targetId);
  if (!target) return;
  const sender = peers.get(peerId);
  if (!sender?.roomId || sender.roomId !== target.roomId) return;
  const senderMeta = sender.meta ?? {};
  send(target.ws, { ...payload, from: peerId, fromName: senderMeta.name || "Unknown" });
}

// ── Rate limiter ──────────────────────────────────────────────────────────────
const rateLimiters = new Map();

function getRateLimiter(ip) {
  if (rateLimiters.has(ip)) return rateLimiters.get(ip);
  const limiter = { count: 0, windowStart: Date.now() };
  rateLimiters.set(ip, limiter);
  return limiter;
}

function isRateLimited(ip) {
  const limiter = getRateLimiter(ip);
  const now = Date.now();
  if (now - limiter.windowStart > RATE_LIMIT_WINDOW) {
    limiter.count = 0;
    limiter.windowStart = now;
  }
  limiter.count++;
  return limiter.count > RATE_LIMIT_MAX;
}

// ── Connection handler ────────────────────────────────────────────────────────

wss.on("connection", (ws, req) => {
  const peerId       = randomUUID();
  const serverSeenIP = extractClientIP(req);

  peers.set(peerId, {
    ws,
    meta: {
      name: "Unknown", deviceName: "", userAgent: "", serverSeenIP,
      os: null, browser: null, deviceType: null,
      localIPs: [], screen: null, hardware: null, sharedFiles: [],
      publicKeyB64: null,
    },
  });

  send(ws, { type: "welcome", peerId, serverSeenIP });

  ws.on("message", (raw, isBinary) => {
    // ── Binary relay frame ────────────────────────────────────────────────────
    if (isBinary) {
      const p = peers.get(peerId);
      if (p?.pendingRelayTargets?.length) {
        const target = peers.get(p.pendingRelayTargets.shift());
        if (p._pendingRelayTimer) { clearTimeout(p._pendingRelayTimer); p._pendingRelayTimer = null; }
        if (target?.ws.readyState === 1) target.ws.send(raw);
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (typeof msg !== "object" || msg === null) return;

    try {
      switch (msg.type) {

        // ── Keepalive (client pings every 20 s) ───────────────────────────
        case "ping":
          send(ws, { type: "pong" });
          break;

        // ── Registration ──────────────────────────────────────────────────
        case "register": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (!p) break;

          const rawPubKey    = str(msg.publicKeyB64, 92);
          const validPubKey  = rawPubKey && /^[A-Za-z0-9+/]{87}=?$/.test(rawPubKey) ? rawPubKey : null;
          const rawDeviceId  = str(msg.deviceId, 64);
          const deviceId     = /^[0-9a-f]{1,64}$/.test(rawDeviceId) ? rawDeviceId : "";
          const rawIdentity  = str(msg.identityKeyB64, 92);
          const identityKeyB64 = rawIdentity && /^[A-Za-z0-9+/=]{1,92}$/.test(rawIdentity) ? rawIdentity : null;

          // ── Room assignment ──────────────────────────────────────────────
          // Priority:
          //  1. Client sends wan:<code>  — explicit cross-network custom room
          //  2. Client sends any other explicit roomId — honour it (legacy / invite tokens)
          //  3. No roomId — LAN auto-discovery using lan:<ip_hash>
          let roomId = msg.roomId ? str(msg.roomId, 72) : null;
          if (!roomId) {
            roomId = lanRoomId(serverSeenIP);
          } else if (!roomId.startsWith(LAN_PREFIX) && !roomId.startsWith(WAN_PREFIX)) {
            // Legacy invite-token rooms (32-char hex) — keep as-is for
            // backwards compatibility with existing invite links.
          }
          p.roomId = roomId;

          p.meta = {
            ...p.meta,
            v:            typeof msg.v === "number" ? msg.v : 0,
            name:         str(msg.name, MAX_NAME_LENGTH) || "Unknown",
            deviceName:   str(msg.deviceName, MAX_DEVICE_NAME_LENGTH),
            userAgent:    str(msg.userAgent, MAX_UA_LENGTH),
            os:           (msg.os && typeof msg.os === "object" && !Array.isArray(msg.os))
              ? { name: str(msg.os.name, 64), short: str(msg.os.short, 16), icon: str(msg.os.icon, 8) }
              : null,
            browser:      (msg.browser && typeof msg.browser === "object" && !Array.isArray(msg.browser))
              ? { name: str(msg.browser.name, 64), short: str(msg.browser.short, 16), icon: str(msg.browser.icon, 8) }
              : null,
            deviceType:   ["phone", "tablet", "desktop"].includes(msg.deviceType) ? msg.deviceType : null,
            localIPs:     Array.isArray(msg.localIPs)
              ? msg.localIPs.slice(0, 8).map((ip) => str(ip, 45)).filter((ip) => /^[\d.a-f:]+$/.test(ip))
              : [],
            screen:         null,
            hardware:       null,
            publicKeyB64:   validPubKey,
            deviceId,
            identityKeyB64,
          };

          broadcastPeerList(p.roomId);
          send(ws, { type: "your-ip", ip: serverSeenIP });
          break;
        }

        // ── Share list update ─────────────────────────────────────────────
        case "update-shares": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (p) {
            const files = Array.isArray(msg.files) ? msg.files : [];
            p.meta.sharedFiles = files
              .slice(0, MAX_SHARED_FILES)
              .filter((f) => f != null && typeof f === "object")
              .map(({ id, name, size, mimeType } = {}) => ({
                id:       str(id, 64),
                name:     str(name, MAX_FILENAME_LENGTH),
                size:     typeof size === "number" && size >= 0 ? Math.floor(size) : 0,
                mimeType: str(mimeType, 128),
              }));
            broadcastPeerList(p.roomId);
          }
          break;
        }

        // ── WebRTC signaling ──────────────────────────────────────────────
        case "offer":
        case "answer":
        case "ice-candidate":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        case "file-request":
        case "file-not-found":
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        case "clipboard-request":
        case "chat-seen":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        // ── WS relay ─────────────────────────────────────────────────────
        case "relay-meta":
        case "relay-cancel":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        case "relay-chunk": {
          if (typeof msg.to === "string" && msg.to.length === 36) {
            route(peerId, msg.to, msg);
            const p = peers.get(peerId);
            if (p) {
              if (p._pendingRelayTimer) clearTimeout(p._pendingRelayTimer);
              p.pendingRelayTargets ??= [];
              p.pendingRelayTargets.push(msg.to);
              p._pendingRelayTimer = setTimeout(() => {
                p.pendingRelayTargets?.shift();
                p._pendingRelayTimer = null;
              }, 5000);
            }
          }
          break;
        }

        // ── Invite token: create ──────────────────────────────────────────
        case "invite-create": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (!p) break;

          const token  = randomBytes(INVITE_TOKEN_BYTES).toString("hex");
          // WAN room ID gets the wan: prefix
          const roomId = WAN_PREFIX + randomBytes(INVITE_TOKEN_BYTES).toString("hex");
          const now    = Date.now();

          inviteTokens.set(token, { roomId, createdAt: now, creatorPeerId: peerId });

          p.roomId = roomId;
          broadcastPeerList(roomId);

          send(ws, { type: "invite-created", token, roomId, expiresAt: now + INVITE_TTL_MS });
          break;
        }

        // ── Invite token: join ────────────────────────────────────────────
        case "invite-join": {
          if (isRateLimited(serverSeenIP)) return;
          const rawToken = str(msg.token, 64);
          if (!/^[0-9a-f]{32}$/.test(rawToken)) {
            send(ws, { type: "invite-error", reason: "invalid-token" });
            break;
          }

          const invite = inviteTokens.get(rawToken);
          if (!invite) {
            send(ws, { type: "invite-error", reason: "expired-or-not-found" });
            break;
          }
          if (Date.now() - invite.createdAt > INVITE_TTL_MS) {
            inviteTokens.delete(rawToken);
            send(ws, { type: "invite-error", reason: "expired-or-not-found" });
            break;
          }

          const p = peers.get(peerId);
          if (p) {
            p.roomId = invite.roomId;
            broadcastPeerList(invite.roomId);
          }

          send(ws, { type: "invite-joined", roomId: invite.roomId });
          break;
        }

      }
    } catch (err) {
      console.error(`[WS] Error processing message from ${peerId}:`, err.message);
    }
  });

  ws.on("close", () => {
    const p = peers.get(peerId);
    const roomId = p?.roomId;
    peers.delete(peerId);
    if (roomId) broadcastPeerList(roomId);
  });

  ws.on("error", () => {
    const p = peers.get(peerId);
    const roomId = p?.roomId;
    peers.delete(peerId);
    if (roomId) broadcastPeerList(roomId);
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────

httpServer.listen(PORT, "0.0.0.0", () => {
  const turnMode = TURN_KEY_ID ? "API-key (Cloudflare/ExpressTURN)"
    : TURN_SECRET ? "Coturn HMAC"
    : TURN_USER   ? "static credentials"
    : "not configured";
  console.log(`\n🚀 LanShare signaling server v5 on port ${PORT}`);
  console.log(`   TURN: ${turnMode}`);
  console.log(`   Origin restriction: ${ALLOWED_ORIGIN || "none (open)"}\n`);
});

 *
 * Changes from v3:
 *  - Invite token system: invite-create / invite-join for cross-network pairing
 *  - TURN credential endpoint: GET /turn-credentials (Coturn HMAC-SHA1 or static passthrough)
 *  - ALLOWED_ORIGIN now enforced when set (was already present but noted as off)
 *  - Rate limiting extended to offer / answer / ice-candidate messages
 *  - Automatic invite token cleanup (10-minute TTL, GC every 5 minutes)
 */

const http    = require("http");
const { WebSocketServer } = require("ws");
const { randomUUID, createHash, createHmac, randomBytes } = require("crypto");

const PORT           = process.env.PORT           || 4000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || null;

// ── TURN configuration ────────────────────────────────────────────────────────
// Option A — Coturn HMAC (self-hosted): set TURN_SECRET + TURN_HOST
// Option B — Static pass-through: set TURN_USER + TURN_CRED + TURN_HOST
// If neither is set the endpoint returns an empty servers array (browser uses
// only STUN; direct P2P and WS relay still work, just no TURN fallback).
const TURN_SECRET = process.env.TURN_SECRET || null;
const TURN_USER   = process.env.TURN_USER   || null;
const TURN_CRED   = process.env.TURN_CRED   || null;
const TURN_HOST   = process.env.TURN_HOST   || "openrelay.metered.ca";
const TURN_TTL    = parseInt(process.env.TURN_TTL || "86400", 10); // seconds

// ── Invite token config ───────────────────────────────────────────────────────
const INVITE_TTL_MS  = 10 * 60 * 1000; // 10 minutes
const INVITE_GC_MS   = 5  * 60 * 1000; // GC every 5 minutes
const INVITE_TOKEN_BYTES = 16;          // 128-bit = 32 hex chars

// ── Security constants ────────────────────────────────────────────────────────
const MAX_PAYLOAD_BYTES      = 64 * 1024;
const MAX_NAME_LENGTH        = 64;
const MAX_DEVICE_NAME_LENGTH = 128;
const MAX_UA_LENGTH          = 256;
const MAX_SHARED_FILES       = 100;
const MAX_FILENAME_LENGTH    = 255;
const RATE_LIMIT_WINDOW      = 10_000;
const RATE_LIMIT_MAX         = 200;

// ── Helpers ───────────────────────────────────────────────────────────────────

function str(val, maxLen) {
  if (typeof val !== "string") return "";
  return val.slice(0, maxLen);
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  if (ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
}

// ── TURN credential generation ────────────────────────────────────────────────

/**
 * Generate Coturn-compatible ephemeral credentials using HMAC-SHA1.
 * Spec: https://github.com/coturn/coturn/wiki/turnserver#turn-rest-api
 *
 * username = "<expiry_unix_timestamp>:<user_hint>"
 * password  = base64(HMAC-SHA1(TURN_SECRET, username))
 */
function generateCoturnCredentials(hint = "lanshare") {
  const expiry   = Math.floor(Date.now() / 1000) + TURN_TTL;
  const username = `${expiry}:${hint}`;
  const password = createHmac("sha1", TURN_SECRET).update(username).digest("base64");
  return { username, password, ttl: TURN_TTL };
}

function buildTurnServers(username, credential) {
  return [
    { urls: `stun:${TURN_HOST}:3478` },
    { urls: `turn:${TURN_HOST}:3478`,  username, credential },
    { urls: `turn:${TURN_HOST}:3478?transport=tcp`, username, credential },
    { urls: `turns:${TURN_HOST}:5349`, username, credential },
  ];
}

// ── HTTP server ───────────────────────────────────────────────────────────────

const httpServer = http.createServer((req, res) => {
  securityHeaders(res);

  // OPTIONS pre-flight (CORS)
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.writeHead(204); res.end(); return;
  }

  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "GET" });
    res.end(JSON.stringify({ error: "Method Not Allowed" })); return;
  }

  // ── GET /turn-credentials ─────────────────────────────────────────────────
  if (req.url === "/turn-credentials") {
    let servers = [];

    if (TURN_SECRET) {
      // Coturn HMAC path — generate short-lived credentials
      const { username, password, ttl } = generateCoturnCredentials();
      servers = buildTurnServers(username, password);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ servers, ttl }));
    } else if (TURN_USER && TURN_CRED) {
      // Static credential pass-through
      servers = buildTurnServers(TURN_USER, TURN_CRED);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ servers, ttl: TURN_TTL }));
    } else {
      // No TURN configured — return empty list (STUN + WS relay still work)
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ servers: [], ttl: 0 }));
    }
    return;
  }

  // ── GET / (health check) ──────────────────────────────────────────────────
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status: "ok", peers: peers.size }));
});

// ── WebSocket server ──────────────────────────────────────────────────────────

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: MAX_PAYLOAD_BYTES,
  verifyClient: ({ origin }, cb) => {
    if (!ALLOWED_ORIGIN) return cb(true);
    if (!origin)         return cb(true); // server-side / native clients
    cb(origin === ALLOWED_ORIGIN, 403, "Forbidden");
  },
});

// peerId → { ws, roomId, meta, pendingRelayTargets, _pendingRelayTimer }
const peers = new Map();

// token → { roomId, createdAt, creatorPeerId }
const inviteTokens = new Map();

// ── Invite token GC ───────────────────────────────────────────────────────────
setInterval(() => {
  const now = Date.now();
  for (const [token, { createdAt }] of inviteTokens) {
    if (now - createdAt > INVITE_TTL_MS) inviteTokens.delete(token);
  }
}, INVITE_GC_MS).unref();

// ── Peer helpers ──────────────────────────────────────────────────────────────

function extractClientIP(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return fwd.split(",")[0].trim();
  if (req.headers["x-real-ip"]) return req.headers["x-real-ip"].trim();
  return (req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function broadcastPeerList(roomId) {
  if (!roomId) return;
  const list = Array.from(peers.entries())
    .filter(([, p]) => p.roomId === roomId)
    .map(([id, { meta }]) => ({
      id,
      ...meta,
      deviceId:       meta.deviceId       ?? "",
      identityKeyB64: meta.identityKeyB64 ?? null,
    }));
  const msg = JSON.stringify({ type: "peer-list", peers: list });
  for (const { ws, roomId: r } of peers.values()) {
    if (r === roomId && ws.readyState === 1) ws.send(msg);
  }
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function route(peerId, targetId, payload) {
  const target = peers.get(targetId);
  if (!target) return;
  const sender = peers.get(peerId);
  if (!sender?.roomId || sender.roomId !== target.roomId) return;
  const senderMeta = sender.meta ?? {};
  send(target.ws, { ...payload, from: peerId, fromName: senderMeta.name || "Unknown" });
}

// ── Rate limiter (keyed by IP) ────────────────────────────────────────────────
const rateLimiters = new Map();

function getRateLimiter(ip) {
  if (rateLimiters.has(ip)) return rateLimiters.get(ip);
  const limiter = { count: 0, windowStart: Date.now() };
  rateLimiters.set(ip, limiter);
  return limiter;
}

function isRateLimited(ip) {
  const limiter = getRateLimiter(ip);
  const now = Date.now();
  if (now - limiter.windowStart > RATE_LIMIT_WINDOW) {
    limiter.count = 0;
    limiter.windowStart = now;
  }
  limiter.count++;
  return limiter.count > RATE_LIMIT_MAX;
}

// ── Connection handler ────────────────────────────────────────────────────────

wss.on("connection", (ws, req) => {
  const peerId       = randomUUID();
  const serverSeenIP = extractClientIP(req);

  peers.set(peerId, {
    ws,
    meta: {
      name: "Unknown", deviceName: "", userAgent: "", serverSeenIP,
      os: null, browser: null, deviceType: null,
      localIPs: [], screen: null, hardware: null, sharedFiles: [],
      publicKeyB64: null,
    },
  });

  send(ws, { type: "welcome", peerId, serverSeenIP });

  ws.on("message", (raw, isBinary) => {
    // ── Binary relay frame ───────────────────────────────────────────────────
    if (isBinary) {
      const p = peers.get(peerId);
      if (p?.pendingRelayTargets?.length) {
        const target = peers.get(p.pendingRelayTargets.shift());
        if (p._pendingRelayTimer) { clearTimeout(p._pendingRelayTimer); p._pendingRelayTimer = null; }
        if (target?.ws.readyState === 1) target.ws.send(raw);
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (typeof msg !== "object" || msg === null) return;

    try {
      switch (msg.type) {

        // ── Keepalive ──────────────────────────────────────────────────────
        case "ping":
          send(ws, { type: "pong" });
          break;

        // ── Registration ───────────────────────────────────────────────────
        case "register": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (!p) break;

          const rawPubKey    = str(msg.publicKeyB64, 92);
          const validPubKey  = rawPubKey && /^[A-Za-z0-9+/]{87}=?$/.test(rawPubKey) ? rawPubKey : null;
          const rawDeviceId  = str(msg.deviceId, 64);
          const deviceId     = /^[0-9a-f]{1,64}$/.test(rawDeviceId) ? rawDeviceId : "";
          const rawIdentity  = str(msg.identityKeyB64, 92);
          const identityKeyB64 = rawIdentity && /^[A-Za-z0-9+/=]{1,92}$/.test(rawIdentity) ? rawIdentity : null;

          // Room priority: explicit roomId > IP-hash (LAN fallback)
          let roomId = msg.roomId ? str(msg.roomId, 64) : null;
          if (!roomId) {
            roomId = createHash("sha256").update(serverSeenIP).digest("hex").slice(0, 16);
          }
          p.roomId = roomId;

          p.meta = {
            ...p.meta,
            v:            typeof msg.v === "number" ? msg.v : 0,
            name:         str(msg.name, MAX_NAME_LENGTH) || "Unknown",
            deviceName:   str(msg.deviceName, MAX_DEVICE_NAME_LENGTH),
            userAgent:    str(msg.userAgent, MAX_UA_LENGTH),
            os:           (msg.os      && typeof msg.os === "object"      && !Array.isArray(msg.os))      ? { name: str(msg.os.name, 64),      short: str(msg.os.short, 16),      icon: str(msg.os.icon, 8) }      : null,
            browser:      (msg.browser && typeof msg.browser === "object" && !Array.isArray(msg.browser)) ? { name: str(msg.browser.name, 64), short: str(msg.browser.short, 16), icon: str(msg.browser.icon, 8) } : null,
            deviceType:   ["phone", "tablet", "desktop"].includes(msg.deviceType) ? msg.deviceType : null,
            localIPs:     Array.isArray(msg.localIPs)
              ? msg.localIPs.slice(0, 8).map((ip) => str(ip, 45)).filter((ip) => /^[\d.a-f:]+$/.test(ip))
              : [],
            screen:         null,
            hardware:       null,
            publicKeyB64:   validPubKey,
            deviceId,
            identityKeyB64,
          };

          broadcastPeerList(p.roomId);
          send(ws, { type: "your-ip", ip: serverSeenIP });
          break;
        }

        // ── Share list update ──────────────────────────────────────────────
        case "update-shares": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (p) {
            const files = Array.isArray(msg.files) ? msg.files : [];
            p.meta.sharedFiles = files
              .slice(0, MAX_SHARED_FILES)
              .filter((f) => f != null && typeof f === "object")
              .map(({ id, name, size, mimeType } = {}) => ({
                id:       str(id, 64),
                name:     str(name, MAX_FILENAME_LENGTH),
                size:     typeof size === "number" && size >= 0 ? Math.floor(size) : 0,
                mimeType: str(mimeType, 128),
              }));
            broadcastPeerList(p.roomId);
          }
          break;
        }

        // ── WebRTC signaling (rate-limited) ────────────────────────────────
        case "offer":
        case "answer":
        case "ice-candidate":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        // ── File / clipboard / chat routing ───────────────────────────────
        case "file-request":
        case "file-not-found":
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        case "clipboard-request":
        case "chat-seen":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        // ── WS relay ──────────────────────────────────────────────────────
        case "relay-meta":
        case "relay-cancel":
          if (isRateLimited(serverSeenIP)) return;
          if (typeof msg.to === "string" && msg.to.length === 36) route(peerId, msg.to, msg);
          break;

        case "relay-chunk": {
          if (typeof msg.to === "string" && msg.to.length === 36) {
            route(peerId, msg.to, msg);
            const p = peers.get(peerId);
            if (p) {
              if (p._pendingRelayTimer) clearTimeout(p._pendingRelayTimer);
              p.pendingRelayTargets ??= [];
              p.pendingRelayTargets.push(msg.to);
              p._pendingRelayTimer = setTimeout(() => {
                p.pendingRelayTargets?.shift();
                p._pendingRelayTimer = null;
              }, 5000);
            }
          }
          break;
        }

        // ── Invite token: create ───────────────────────────────────────────
        // Caller sends { type: "invite-create" }
        // Server responds { type: "invite-created", token, roomId, expiresAt }
        case "invite-create": {
          if (isRateLimited(serverSeenIP)) return;
          const p = peers.get(peerId);
          if (!p) break;

          const token  = randomBytes(INVITE_TOKEN_BYTES).toString("hex"); // 32 hex chars
          const roomId = randomBytes(INVITE_TOKEN_BYTES).toString("hex"); // fresh private room
          const now    = Date.now();

          inviteTokens.set(token, {
            roomId,
            createdAt:     now,
            creatorPeerId: peerId,
          });

          // Move the creator into the new room immediately so they're
          // visible to anyone who joins with this token.
          p.roomId = roomId;

          // Re-send registration data for the new room (keeps peer list current)
          broadcastPeerList(roomId);

          send(ws, {
            type:      "invite-created",
            token,
            roomId,
            expiresAt: now + INVITE_TTL_MS,
          });
          break;
        }

        // ── Invite token: join ─────────────────────────────────────────────
        // Caller sends { type: "invite-join", token }
        // Server responds { type: "invite-joined", roomId } or { type: "invite-error", reason }
        case "invite-join": {
          if (isRateLimited(serverSeenIP)) return;
          const rawToken = str(msg.token, 64);
          if (!/^[0-9a-f]{32}$/.test(rawToken)) {
            send(ws, { type: "invite-error", reason: "invalid-token" });
            break;
          }

          const invite = inviteTokens.get(rawToken);
          if (!invite) {
            send(ws, { type: "invite-error", reason: "expired-or-not-found" });
            break;
          }
          if (Date.now() - invite.createdAt > INVITE_TTL_MS) {
            inviteTokens.delete(rawToken);
            send(ws, { type: "invite-error", reason: "expired-or-not-found" });
            break;
          }

          const p = peers.get(peerId);
          if (p) {
            p.roomId = invite.roomId;
            broadcastPeerList(invite.roomId);
          }

          send(ws, { type: "invite-joined", roomId: invite.roomId });
          break;
        }

      } // end switch
    } catch (err) {
      console.error(`[WS] Error processing message from ${peerId}:`, err.message);
    }
  });

  ws.on("close", () => {
    const p = peers.get(peerId);
    const roomId = p?.roomId;
    peers.delete(peerId);
    if (roomId) broadcastPeerList(roomId);
  });

  ws.on("error", () => {
    const p = peers.get(peerId);
    const roomId = p?.roomId;
    peers.delete(peerId);
    if (roomId) broadcastPeerList(roomId);
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 LanShare signaling server v4 on port ${PORT}`);
  console.log(`   TURN: ${TURN_SECRET ? "Coturn HMAC" : TURN_USER ? "static credentials" : "not configured"}`);
  console.log(`   Origin restriction: ${ALLOWED_ORIGIN || "none (open)"}\n`);
});
