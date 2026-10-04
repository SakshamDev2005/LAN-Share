/**
 * LanShare Signaling Server (v3)
 * Pure WebSocket signaling — no static files.
 * Deploy this on Railway. Frontend goes on Vercel.
 */

const http = require("http");
const { WebSocketServer } = require("ws");
const { randomUUID, createHash } = require("crypto");

const PORT = process.env.PORT || 4000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || null; // set to your Vercel URL in prod

// ─── Security constants ────────────────────────────────────────────────────────
const MAX_PAYLOAD_BYTES   = 64 * 1024;   // 64 KB — rejects oversized messages
const MAX_NAME_LENGTH     = 64;
const MAX_DEVICE_NAME_LENGTH = 128;
const MAX_UA_LENGTH       = 256;
const MAX_SHARED_FILES    = 100;
const MAX_FILENAME_LENGTH = 255;
const RATE_LIMIT_WINDOW   = 10_000;      // ms
const RATE_LIMIT_MAX      = 200;         // max mutating messages per window per client

// ─── Helpers ──────────────────────────────────────────────────────────────────

function str(val, maxLen) {
  if (typeof val !== "string") return "";
  return val.slice(0, maxLen);
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'");
}

// ─── HTTP server (health check only) ─────────────────────────────────────────

const httpServer = http.createServer((req, res) => {
  securityHeaders(res);

  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "GET" });
    res.end(JSON.stringify({ error: "Method Not Allowed" }));
    return;
  }

  // Only expose peer count — not the full peer map
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status: "ok", peers: peers.size }));
});

// ─── WebSocket server ─────────────────────────────────────────────────────────

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: MAX_PAYLOAD_BYTES,
  verifyClient: ({ origin }, cb) => {
    if (!ALLOWED_ORIGIN) return cb(true); // no restriction set
    if (!origin) return cb(true);         // no origin header — allow (server-side clients)
    cb(origin === ALLOWED_ORIGIN, 403, "Forbidden");
  },
});

const peers = new Map();

function extractClientIP(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return fwd.split(",")[0].trim();
  if (req.headers["x-real-ip"]) return req.headers["x-real-ip"].trim();
  return (req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function broadcastPeerList(roomId) {
  if (!roomId) return;
  const list = Array.from(peers.entries())
    .filter(([_, p]) => p.roomId === roomId)
    .map(([id, { meta }]) => ({
      id,
      ...meta,
      deviceId:       meta.deviceId       ?? "",
      identityKeyB64: meta.identityKeyB64 ?? null,
    }));
  const msg = JSON.stringify({ type: "peer-list", peers: list });
  for (const { ws, roomId: peerRoomId } of peers.values()) {
    if (peerRoomId === roomId && ws.readyState === 1) ws.send(msg);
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

// In-memory rate limiter keyed by client IP (survives reconnections)
const rateLimiters = new Map(); // IP → { count, windowStart }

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

// ─── Connection handler ───────────────────────────────────────────────────────

wss.on("connection", (ws, req) => {
  const peerId = randomUUID();
  const serverSeenIP = extractClientIP(req);
  // Rate limiter is now keyed by IP, not per-connection — see isRateLimited(ip)

  peers.set(peerId, {
    ws,
    meta: {
      name: "Unknown", deviceName: "", userAgent: "", serverSeenIP,
      os: null, browser: null, deviceType: null,
      localIPs: [], screen: null, hardware: null, sharedFiles: [],
      publicKeyB64: null, // ← ECDH P-256 public key, set on register
    },
  });

  send(ws, { type: "welcome", peerId, serverSeenIP });

  ws.on("message", (raw, isBinary) => {
    // ── Binary frame: relay forwarding ────────────────────────────────────────
    // When the peer sends a relay-chunk JSON header, we store pendingRelayTo.
    // The VERY NEXT message (which is a raw binary ArrayBuffer) is then
    // forwarded verbatim to that target peer.
    if (isBinary) {
      const p = peers.get(peerId);
      if (p?.pendingRelayTargets?.length) {
        const target = peers.get(p.pendingRelayTargets.shift());
        if (p._pendingRelayTimer) { clearTimeout(p._pendingRelayTimer); p._pendingRelayTimer = null; }
        if (target && target.ws.readyState === 1) {
          target.ws.send(raw); // forward raw binary
        }
      }
      return;
    }

    // ── Text/JSON frame ───────────────────────────────────────────────────────
    // raw is already capped to MAX_PAYLOAD_BYTES by maxPayload option
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (typeof msg !== "object" || msg === null) return;

    try {
    switch (msg.type) {
      case "ping":
        send(ws, { type: "pong" });
        break;

      case "register": {
        if (isRateLimited(serverSeenIP)) return;
        const p = peers.get(peerId);
        if (p) {
          // Validate publicKeyB64: P-256 raw key = 65 bytes = 88 base64 chars
          const rawPubKey = str(msg.publicKeyB64, 92);
          const validPubKey = rawPubKey && /^[A-Za-z0-9+/]{87}=?$/.test(rawPubKey)
            ? rawPubKey : null;

          // Validate deviceId: hex string, 1–64 chars
          const rawDeviceId = str(msg.deviceId, 64);
          const deviceId = /^[0-9a-f]{1,64}$/.test(rawDeviceId) ? rawDeviceId : "";

          // Validate identityKeyB64: base64 string, max 92 chars
          const rawIdentityKey = str(msg.identityKeyB64, 92);
          const identityKeyB64 = rawIdentityKey && /^[A-Za-z0-9+/=]{1,92}$/.test(rawIdentityKey)
            ? rawIdentityKey : null;

          // Determine roomId
          let roomId = msg.roomId ? str(msg.roomId, 64) : null;
          if (!roomId) {
             roomId = createHash("sha256").update(serverSeenIP).digest("hex").slice(0, 16);
          }
          p.roomId = roomId;

          p.meta = {
            ...p.meta,
            v:            typeof msg.v === "number" ? msg.v : 0,
            name:         str(msg.name, MAX_NAME_LENGTH)       || "Unknown",
            deviceName:   str(msg.deviceName, MAX_DEVICE_NAME_LENGTH),
            userAgent:    str(msg.userAgent, MAX_UA_LENGTH),
            // Accept only plain objects for structured fields; drop anything suspicious
            os:           (msg.os         && typeof msg.os === "object"         && !Array.isArray(msg.os))         ? { name: str(msg.os.name, 64), short: str(msg.os.short, 16), icon: str(msg.os.icon, 8) }         : null,
            browser:      (msg.browser    && typeof msg.browser === "object"    && !Array.isArray(msg.browser))    ? { name: str(msg.browser.name, 64), short: str(msg.browser.short, 16), icon: str(msg.browser.icon, 8) } : null,
            deviceType:   ["phone","tablet","desktop"].includes(msg.deviceType) ? msg.deviceType : null,
            localIPs:     Array.isArray(msg.localIPs) ? msg.localIPs.slice(0, 8).map((ip) => str(ip, 45)).filter((ip) => /^[\d.a-f:]+$/.test(ip)) : [],
            screen:         null,   // not forwarded — no need to expose to other peers
            hardware:       null,   // not forwarded — no need to expose to other peers
            publicKeyB64:   validPubKey,    // ← safe to broadcast (this IS the public key)
            deviceId,                       // ← validated hex device fingerprint
            identityKeyB64,                 // ← validated base64 identity key
          };
        }
        broadcastPeerList(p?.roomId);
        send(ws, { type: "your-ip", ip: serverSeenIP });
        break;
      }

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
        }
        broadcastPeerList(p?.roomId);
        break;
      }

      case "offer":
      case "answer":
      case "ice-candidate":
      case "file-request":
      case "file-not-found":
        if (typeof msg.to === "string" && msg.to.length === 36) {
          route(peerId, msg.to, msg);
        }
        break;

      case "clipboard-request":
      case "chat-seen":
        if (isRateLimited(serverSeenIP)) return;
        if (typeof msg.to === "string" && msg.to.length === 36) {
          route(peerId, msg.to, msg);
        }
        break;

      // ── WebSocket relay (fallback when WebRTC P2P fails) ──────────────────
      // relay-meta: JSON header describing a relay transfer
      // relay-chunk: JSON chunk descriptor (followed immediately by a binary frame)
      // relay-cancel: abort signal
      case "relay-meta":
      case "relay-cancel":
        if (isRateLimited(serverSeenIP)) return;
        if (typeof msg.to === "string" && msg.to.length === 36) {
          route(peerId, msg.to, msg);
        }
        break;

      // relay-chunk: exempt from rate limiter — bounded by file size,
      // and each chunk is followed by a binary frame that's forwarded separately.
      case "relay-chunk":
        if (typeof msg.to === "string" && msg.to.length === 36) {
          route(peerId, msg.to, msg);
          // Set a flag so the NEXT binary frame from this peer is forwarded too
          const p = peers.get(peerId);
          if (p) {
            // Clear any previous pending relay timer (handles rapid-fire chunk headers)
            if (p._pendingRelayTimer) clearTimeout(p._pendingRelayTimer);
            p.pendingRelayTargets ??= [];
            p.pendingRelayTargets.push(msg.to);
            // Safety: auto-clear if no binary frame follows within 5 seconds
            p._pendingRelayTimer = setTimeout(() => {
              p.pendingRelayTargets?.shift();
              p._pendingRelayTimer = null;
            }, 5000);
          }
        }
        break;

      // Silently ignore unknown message types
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

// ─── Start ────────────────────────────────────────────────────────────────────

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 LanShare signaling server on port ${PORT}\n`);
});
