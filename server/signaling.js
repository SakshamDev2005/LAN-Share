/**
 * LanShare Signaling Server (v3)
 * Pure WebSocket signaling — no static files.
 * Deploy this on Railway. Frontend goes on Vercel.
 */

const http = require("http");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");

const PORT = process.env.PORT || 4000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || null; // set to your Vercel URL in prod

const httpServer = http.createServer((req, res) => {
  // Health check — Railway uses this to confirm the service is alive
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status: "ok", peers: peers.size }));
});

const wss = new WebSocketServer({
  server: httpServer,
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

function broadcastPeerList() {
  const list = Array.from(peers.entries()).map(([id, { meta }]) => ({ id, ...meta }));
  const msg = JSON.stringify({ type: "peer-list", peers: list });
  for (const { ws } of peers.values()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function route(peerId, targetId, payload) {
  const target = peers.get(targetId);
  if (!target) return;
  const senderMeta = peers.get(peerId)?.meta ?? {};
  send(target.ws, { ...payload, from: peerId, fromName: senderMeta.name || "Unknown" });
}

wss.on("connection", (ws, req) => {
  const peerId = randomUUID();
  const serverSeenIP = extractClientIP(req);

  peers.set(peerId, {
    ws,
    meta: {
      name: "Unknown", userAgent: "", serverSeenIP,
      os: null, browser: null, deviceType: null,
      localIPs: [], screen: null, hardware: null, sharedFiles: [],
    },
  });

  send(ws, { type: "welcome", peerId, serverSeenIP });

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case "ping":
        send(ws, { type: "pong" });
        break;

      case "register": {
        const p = peers.get(peerId);
        if (p) {
          p.meta = {
            ...p.meta,
            name:       msg.name       || "Unknown",
            userAgent:  msg.userAgent  || "",
            os:         msg.os         || null,
            browser:    msg.browser    || null,
            deviceType: msg.deviceType || null,
            localIPs:   msg.localIPs   || [],
            screen:     msg.screen     || null,
            hardware:   msg.hardware   || null,
          };
        }
        broadcastPeerList();
        send(ws, { type: "your-ip", ip: serverSeenIP });
        break;
      }

      case "update-shares": {
        const p = peers.get(peerId);
        if (p) {
          p.meta.sharedFiles = (msg.files || []).map(({ id, name, size, mimeType }) => ({
            id, name, size, mimeType,
          }));
        }
        broadcastPeerList();
        break;
      }

      case "offer":
      case "answer":
      case "ice-candidate":
      case "file-request":
      case "file-not-found":
        if (msg.to) route(peerId, msg.to, msg);
        break;
    }
  });

  ws.on("close", () => { peers.delete(peerId); broadcastPeerList(); });
  ws.on("error", () => { peers.delete(peerId); });
});

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 LanShare signaling server on port ${PORT}\n`);
});
