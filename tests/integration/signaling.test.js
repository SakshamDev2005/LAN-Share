/**
 * tests/integration/signaling.test.js
 *
 * Integration tests for the LanShare signaling server (server/signaling.js).
 * Each test spins up a real Node.js server on a dedicated port and connects
 * real WebSocket clients to it, so the behaviour under test is identical to
 * production.
 *
 * Test groups
 * ───────────
 *  A. Room isolation          — messages must not cross room boundaries
 *  B. Peer list broadcasts    — joining/leaving updates all room members
 *  C. WebRTC signal routing   — offer/answer/ice-candidate forwarded correctly
 *  D. Invite token system     — create, join, reject invalid/expired tokens
 *  E. HTTP endpoints          — health check, TURN credentials
 *  F. Rate limiting           — excessive messages are dropped
 *  G. Relay routing           — relay-meta/relay-cancel forwarded in-room only
 */

import test  from "node:test";
import assert from "node:assert/strict";
import { spawn }        from "node:child_process";
import { fileURLToPath } from "node:url";
import WebSocket        from "ws";

// ── Shared port — each top-level test suite gets its own server instance ──────
const BASE_PORT  = 4400;
let   portOffset = 0;
function nextPort() { return BASE_PORT + portOffset++; }

const serverPath = fileURLToPath(new URL("../../server/signaling.js", import.meta.url));

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Start a signaling server child process on a given port. */
function startServer(port) {
  const child = spawn(process.execPath, [serverPath], {
    env:   { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const onData = (data) => {
      if (data.toString().includes("signaling server")) {
        child.stdout.off("data", onData);
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Server exited unexpectedly with code ${code}`))
    );
  });
}

/**
 * Open a WebSocket connection, wait for the "welcome" message, then send
 * a register message.  Returns { ws, id } where id is the assigned peerId.
 *
 * roomId = null → server assigns IP-hash room (same as not sending roomId)
 * roomId = string → join the named private room
 */
function connect(port, roomId, name = "TestPeer") {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.once("error", (err) =>
      reject(new Error(`WebSocket connection failed on port ${port}: ${err.message}`))
    );
    ws.once("message", (data) => {
      const welcome = JSON.parse(data);
      assert.equal(welcome.type, "welcome",
        "First message from server must be 'welcome' containing the assigned peerId");
      ws.send(JSON.stringify({ type: "register", roomId, name }));
      resolve({ ws, id: welcome.peerId });
    });
  });
}

/**
 * Wait for the next message of a given type, with an optional timeout.
 * Ignores messages of other types (they may arrive before the expected one).
 * Rejects with a descriptive error after `timeoutMs` milliseconds.
 */
function nextMessage(ws, expectedType, timeoutMs = 600) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeListener("message", onMessage);
      reject(new Error(
        `Timed out after ${timeoutMs}ms waiting for message type="${expectedType}"`
      ));
    }, timeoutMs);

    function onMessage(data) {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type !== expectedType) {
        // Keep listening — the expected message may still arrive
        ws.once("message", onMessage);
        clearTimeout(timer);
        // Reset timer
        const t2 = setTimeout(() => {
          reject(new Error(
            `Timed out after ${timeoutMs}ms waiting for message type="${expectedType}"`
          ));
        }, timeoutMs);
        timer._idRef = t2; // unused, just for reference
        return;
      }
      clearTimeout(timer);
      ws.removeListener("message", onMessage);
      resolve(msg);
    }
    ws.once("message", onMessage);
  });
}

/** Cleanly close an array of WebSocket connections and kill the server. */
async function cleanup(peers, server) {
  for (const p of peers) {
    try { p.ws.close(); } catch {}
  }
  server.kill();
  // Brief pause so the OS can release the port before the next test
  await new Promise((r) => setTimeout(r, 50));
}

// ═════════════════════════════════════════════════════════════════════════════
// A. ROOM ISOLATION
// ═════════════════════════════════════════════════════════════════════════════

test("A1 — offer sent to a peer in a different room is silently dropped", async () => {
  /*
   * Why this matters: the room boundary is the primary security primitive.
   * A peer in room-a must never receive WebRTC signals from room-b, even if
   * they know each other's peerId.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-a", "Alice");
    const peerB = await connect(port, "room-b", "Bob");
    peers.push(peerA, peerB);

    peerA.ws.send(JSON.stringify({
      type:  "offer",
      to:    peerB.id,
      offer: { type: "offer", sdp: "v=0..." },
    }));

    await assert.rejects(
      nextMessage(peerB.ws, "offer", 400),
      /Timed out/,
      "Peer B must NOT receive an offer from Peer A who is in a different room"
    );
  } finally { await cleanup(peers, server); }
});

test("A2 — offer within the same room is forwarded correctly", async () => {
  /*
   * Positive counterpart to A1: confirms that in-room routing works.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-same", "Alice");
    const peerC = await connect(port, "room-same", "Carol");
    peers.push(peerA, peerC);

    peerA.ws.send(JSON.stringify({
      type:  "offer",
      to:    peerC.id,
      offer: { type: "offer", sdp: "v=0..." },
    }));

    const routed = await nextMessage(peerC.ws, "offer", 600);
    assert.equal(routed.type, "offer",
      "Peer C should receive the offer sent by Peer A in the same room");
    assert.equal(routed.from, peerA.id,
      "The 'from' field should be populated with the sender's peerId");
  } finally { await cleanup(peers, server); }
});

test("A3 — relay-cancel does not cross room boundaries", async () => {
  /*
   * relay-cancel is used to abort in-flight transfers. If it crosses rooms it
   * could disrupt unrelated transfers on a shared signaling server.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "relay-room-a", "Alice");
    const peerB = await connect(port, "relay-room-b", "Bob");
    peers.push(peerA, peerB);

    peerA.ws.send(JSON.stringify({
      type:       "relay-cancel",
      to:         peerB.id,
      transferId: "tx-001",
    }));

    await assert.rejects(
      nextMessage(peerB.ws, "relay-cancel", 400),
      /Timed out/,
      "relay-cancel must not be forwarded across room boundaries"
    );
  } finally { await cleanup(peers, server); }
});

// ═════════════════════════════════════════════════════════════════════════════
// B. PEER LIST BROADCASTS
// ═════════════════════════════════════════════════════════════════════════════

test("B1 — peer-list updates when a new peer joins the same room", async () => {
  /*
   * Device discovery relies on peer-list being broadcast on every join.
   * Existing members must see the new peer immediately.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-list", "Alice");
    peers.push(peerA);

    const peerC = await connect(port, "room-list", "Carol");
    peers.push(peerC);

    // peerA should receive a peer-list update that now includes Carol
    const peerList = await nextMessage(peerA.ws, "peer-list", 800);
    const names    = peerList.peers.map((p) => p.name);

    assert.ok(
      names.includes("Carol"),
      `peer-list broadcast to Alice must contain Carol. Got: [${names.join(", ")}]`
    );
  } finally { await cleanup(peers, server); }
});

test("B2 — peer-list excludes peers from other rooms", async () => {
  /*
   * A peer who hasn't joined your room must never appear in your peer-list,
   * even though they're connected to the same signaling server.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-x", "Alice");
    const peerB = await connect(port, "room-y", "Bob");
    peers.push(peerA, peerB);

    // peerB joins their own room — peerA's peer-list must not change to include Bob
    // Allow a brief window for any stray broadcast
    await new Promise((r) => setTimeout(r, 300));

    // Send a fresh register to get the current peer-list for peerA
    peerA.ws.send(JSON.stringify({ type: "register", roomId: "room-x", name: "Alice" }));
    const peerList = await nextMessage(peerA.ws, "peer-list", 600);
    const names    = peerList.peers.map((p) => p.name);

    assert.ok(
      !names.includes("Bob"),
      `Alice's peer-list must NOT contain Bob who is in a different room. Got: [${names.join(", ")}]`
    );
  } finally { await cleanup(peers, server); }
});

// ═════════════════════════════════════════════════════════════════════════════
// C. WEBRTC SIGNAL ROUTING
// ═════════════════════════════════════════════════════════════════════════════

test("C1 — answer is forwarded to the original offerer", async () => {
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-webrtc", "Offerer");
    const peerB = await connect(port, "room-webrtc", "Answerer");
    peers.push(peerA, peerB);

    // A sends offer → B
    peerA.ws.send(JSON.stringify({ type: "offer", to: peerB.id, offer: { type: "offer" } }));
    const offer = await nextMessage(peerB.ws, "offer", 600);
    assert.equal(offer.from, peerA.id, "offer.from must be populated with peerA's id");

    // B sends answer → A
    peerB.ws.send(JSON.stringify({ type: "answer", to: peerA.id, answer: { type: "answer" } }));
    const answer = await nextMessage(peerA.ws, "answer", 600);
    assert.equal(answer.type,  "answer",   "peerA should receive the answer");
    assert.equal(answer.from,  peerB.id,   "answer.from must identify peerB");
  } finally { await cleanup(peers, server); }
});

test("C2 — ice-candidate is forwarded with correct from/fromName fields", async () => {
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peerA = await connect(port, "room-ice", "Alice");
    const peerB = await connect(port, "room-ice", "Bob");
    peers.push(peerA, peerB);

    peerA.ws.send(JSON.stringify({
      type:      "ice-candidate",
      to:        peerB.id,
      candidate: { candidate: "candidate:123", sdpMid: "0", sdpMLineIndex: 0 },
    }));

    const msg = await nextMessage(peerB.ws, "ice-candidate", 600);
    assert.equal(msg.from,     peerA.id, "ice-candidate.from should be peerA's id");
    assert.equal(msg.fromName, "Alice",  "ice-candidate.fromName should be 'Alice'");
    assert.ok(msg.candidate,             "ice-candidate payload should be forwarded");
  } finally { await cleanup(peers, server); }
});

// ═════════════════════════════════════════════════════════════════════════════
// D. INVITE TOKEN SYSTEM
// ═════════════════════════════════════════════════════════════════════════════

test("D1 — invite-create returns a valid 32-char hex token and future expiry", async () => {
  /*
   * The invite token is the primary mechanism for cross-network pairing.
   * It must be cryptographically random (32 hex chars = 128 bits) and
   * carry a future expiry timestamp so the client can show a countdown.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peer = await connect(port, "room-create-invite", "Creator");
    peers.push(peer);

    peer.ws.send(JSON.stringify({ type: "invite-create" }));
    const response = await nextMessage(peer.ws, "invite-created", 800);

    assert.equal(typeof response.token, "string",
      "invite-created.token must be a string");
    assert.equal(response.token.length, 32,
      `Token must be exactly 32 hex characters, got ${response.token.length}`);
    assert.ok(/^[0-9a-f]{32}$/.test(response.token),
      `Token must be lowercase hex. Got: "${response.token}"`);
    assert.equal(typeof response.roomId, "string",
      "invite-created.roomId must be a string");
    assert.equal(response.roomId.length, 32,
      "roomId must be 32 hex characters (128-bit random room identifier)");
    assert.ok(
      typeof response.expiresAt === "number" && response.expiresAt > Date.now(),
      `expiresAt must be a future unix timestamp in ms. Got: ${response.expiresAt}`
    );
  } finally { await cleanup(peers, server); }
});

test("D2 — invite-join places joiner in creator's room and broadcasts peer-list to creator", async () => {
  /*
   * This is the core cross-network pairing flow:
   *   1. Device A calls invite-create → gets token + roomId
   *   2. Device B calls invite-join with the token → lands in device A's room
   *   3. Device A's peer-list updates to include device B
   * Without this working, Share Anywhere cannot function.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const creator = await connect(port, "room-join-creator", "Creator");
    peers.push(creator);

    creator.ws.send(JSON.stringify({ type: "invite-create" }));
    const created = await nextMessage(creator.ws, "invite-created", 800);

    // Joiner starts in a completely different default room
    const joiner = await connect(port, "completely-different-room", "Joiner");
    peers.push(joiner);

    joiner.ws.send(JSON.stringify({ type: "invite-join", token: created.token }));
    const joined = await nextMessage(joiner.ws, "invite-joined", 800);

    assert.equal(joined.roomId, created.roomId,
      `Joiner must be placed in creator's room (${created.roomId}), got: ${joined.roomId}`);

    // Creator must receive a peer-list update that now includes the joiner
    const peerList = await nextMessage(creator.ws, "peer-list", 1000);
    const names    = peerList.peers.map((p) => p.name);
    assert.ok(
      names.includes("Joiner"),
      `Creator's peer-list must include "Joiner" after they join. Got: [${names.join(", ")}]`
    );
  } finally { await cleanup(peers, server); }
});

test("D3 — invite-join with unknown token returns invite-error: expired-or-not-found", async () => {
  /*
   * Any 32-char hex string that was never issued by this server must be
   * rejected.  This prevents brute-force room entry.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peer = await connect(port, "room-bad-token", "Attacker");
    peers.push(peer);

    // All-zeros is a valid hex string but was never issued
    peer.ws.send(JSON.stringify({ type: "invite-join", token: "0".repeat(32) }));
    const response = await nextMessage(peer.ws, "invite-error", 600);

    assert.equal(response.reason, "expired-or-not-found",
      `Expected reason "expired-or-not-found", got: "${response.reason}"`);
  } finally { await cleanup(peers, server); }
});

test("D4 — invite-join with malformed token (not 32 hex chars) returns invite-error: invalid-token", async () => {
  /*
   * Input validation must reject non-hex and wrong-length tokens before
   * they even reach the token lookup, preventing timing-based oracle attacks.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const peer = await connect(port, "room-malformed", "Attacker");
    peers.push(peer);

    for (const badToken of [
      "not-hex!!",           // non-hex characters
      "abc123",              // too short
      "z".repeat(32),        // right length but not hex
      "",                    // empty string
    ]) {
      peer.ws.send(JSON.stringify({ type: "invite-join", token: badToken }));
      const response = await nextMessage(peer.ws, "invite-error", 600);
      assert.equal(response.reason, "invalid-token",
        `Token "${badToken}" should return "invalid-token", got: "${response.reason}"`);
    }
  } finally { await cleanup(peers, server); }
});

test("D5 — peers in separate rooms cannot signal each other after invite-create moves creator", async () => {
  /*
   * invite-create moves the creator into a fresh private room.
   * A peer who is still in the original room must not be able to route
   * messages to the creator's new room.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const creator  = await connect(port, "room-isolation-orig", "Creator");
    const outsider = await connect(port, "room-isolation-orig", "Outsider");
    peers.push(creator, outsider);

    // Creator moves to a new private room via invite-create
    creator.ws.send(JSON.stringify({ type: "invite-create" }));
    await nextMessage(creator.ws, "invite-created", 800);

    // Outsider (still in room-isolation-orig) tries to signal the creator
    outsider.ws.send(JSON.stringify({
      type:  "offer",
      to:    creator.id,
      offer: { type: "offer" },
    }));

    await assert.rejects(
      nextMessage(creator.ws, "offer", 400),
      /Timed out/,
      "Creator must not receive an offer from Outsider after moving to a new room"
    );
  } finally { await cleanup(peers, server); }
});

test("D6 — two joiners using the same token both land in the creator's room", async () => {
  /*
   * Invite tokens are multi-use within their TTL window.
   * Both devices that scan the same QR code must end up in the same room.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const creator = await connect(port, "room-multi-join", "Creator");
    peers.push(creator);

    creator.ws.send(JSON.stringify({ type: "invite-create" }));
    const { token, roomId } = await nextMessage(creator.ws, "invite-created", 800);

    for (const name of ["Joiner1", "Joiner2"]) {
      const joiner = await connect(port, "other-room", name);
      peers.push(joiner);
      joiner.ws.send(JSON.stringify({ type: "invite-join", token }));
      const joined = await nextMessage(joiner.ws, "invite-joined", 800);
      assert.equal(joined.roomId, roomId,
        `${name} must be placed in creator's room (${roomId}), got: ${joined.roomId}`);
    }
  } finally { await cleanup(peers, server); }
});

// ═════════════════════════════════════════════════════════════════════════════
// E. HTTP ENDPOINTS
// ═════════════════════════════════════════════════════════════════════════════

test("E1 — GET / health check returns { status: 'ok', peers: <number> }", async () => {
  /*
   * Railway uses this endpoint as a health check. It must respond quickly
   * with a JSON body containing at least status and peer count.
   */
  const port   = nextPort();
  const server = await startServer(port);
  try {
    const res  = await fetch(`http://127.0.0.1:${port}/`);
    assert.ok(res.ok, `Health check must return 2xx, got HTTP ${res.status}`);

    const body = await res.json();
    assert.equal(body.status, "ok",
      `Health check body.status must be "ok", got: "${body.status}"`);
    assert.equal(typeof body.peers, "number",
      `Health check body.peers must be a number, got: ${typeof body.peers}`);
    assert.ok(body.peers >= 0,
      `Peer count must be non-negative, got: ${body.peers}`);
  } finally { server.kill(); }
});

test("E2 — GET /turn-credentials returns { servers: [], ttl: 0 } when TURN is not configured", async () => {
  /*
   * When no TURN env vars are set (the test environment), the endpoint must
   * return a valid JSON response with an empty servers array rather than
   * erroring.  The frontend gracefully falls back to STUN-only in this case.
   */
  const port   = nextPort();
  const server = await startServer(port);
  try {
    const res  = await fetch(`http://127.0.0.1:${port}/turn-credentials`);
    assert.ok(res.ok,
      `/turn-credentials must return 2xx, got HTTP ${res.status}`);

    const body = await res.json();
    assert.ok(Array.isArray(body.servers),
      `body.servers must be an array, got: ${typeof body.servers}`);
    assert.equal(body.servers.length, 0,
      `No TURN configured in test environment — servers must be empty. Got ${body.servers.length} entries`);
    assert.equal(typeof body.ttl, "number",
      `body.ttl must be a number, got: ${typeof body.ttl}`);
  } finally { server.kill(); }
});

test("E3 — GET /nonexistent returns a 2xx health-check response (catch-all)", async () => {
  /*
   * The HTTP server has a simple catch-all — any unknown GET path falls
   * through to the health check response rather than a 404 crash.
   */
  const port   = nextPort();
  const server = await startServer(port);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/nonexistent-path`);
    // The server returns 200 for all GETs that aren't explicitly handled
    assert.ok(res.ok || res.status === 200,
      `Unknown path must not cause a server error, got HTTP ${res.status}`);
  } finally { server.kill(); }
});

// ═════════════════════════════════════════════════════════════════════════════
// F. RATE LIMITING
// ═════════════════════════════════════════════════════════════════════════════

test("F1 — server stays alive and responsive after burst of messages from one client", async () => {
  /*
   * The rate limiter silently drops excess messages.  This test verifies
   * the server does not crash or close the connection after a burst — it
   * just stops processing for that IP within the window.
   * We also verify a different client on the same server is unaffected.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const spammer = await connect(port, "room-rate", "Spammer");
    const innocent = await connect(port, "room-rate", "Innocent");
    peers.push(spammer, innocent);

    // Send 250 messages — well above the 200/10s limit
    for (let i = 0; i < 250; i++) {
      spammer.ws.send(JSON.stringify({ type: "register", roomId: "room-rate", name: "Spammer" }));
    }

    // Give the server a moment to process
    await new Promise((r) => setTimeout(r, 300));

    // Server must still be up — verify via health check
    const res  = await fetch(`http://127.0.0.1:${port}/`);
    assert.ok(res.ok,
      "Server must remain responsive after a client exceeds the rate limit");

    // The innocent peer's WebSocket must still be open
    assert.equal(innocent.ws.readyState, WebSocket.OPEN,
      "An unrelated peer's WebSocket must not be closed because another peer hit the rate limit");
  } finally { await cleanup(peers, server); }
});

// ═════════════════════════════════════════════════════════════════════════════
// G. RELAY ROUTING
// ═════════════════════════════════════════════════════════════════════════════

test("G1 — relay-meta is forwarded to the target peer in the same room", async () => {
  /*
   * relay-meta initiates a WS relay transfer fallback.
   * It must be delivered to the target peer so they can prepare their
   * receiver state machine.
   */
  const port   = nextPort();
  const server = await startServer(port);
  const peers  = [];
  try {
    const sender   = await connect(port, "room-relay", "Sender");
    const receiver = await connect(port, "room-relay", "Receiver");
    peers.push(sender, receiver);

    sender.ws.send(JSON.stringify({
      type:        "relay-meta",
      to:          receiver.id,
      transferId:  "tx-relay-001",
      fileName:    "bigfile.zip",
      mimeType:    "application/zip",
      fileSize:    1024 * 1024,
      wireSize:    1024 * 1024,
      nChunks:     8,
      compressed:  false,
      encrypted:   false,
    }));

    const msg = await nextMessage(receiver.ws, "relay-meta", 600);
    assert.equal(msg.transferId, "tx-relay-001",
      "relay-meta must arrive with the correct transferId");
    assert.equal(msg.from, sender.id,
      "relay-meta.from must be the sender's peerId");
    assert.equal(msg.fileName, "bigfile.zip",
      "relay-meta.fileName must be preserved verbatim");
  } finally { await cleanup(peers, server); }
});
