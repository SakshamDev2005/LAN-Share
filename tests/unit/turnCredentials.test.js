/**
 * tests/unit/turnCredentials.test.js
 *
 * Unit tests for the TURN credential fetching and caching logic used by
 * src/utils/turnCredentials.js.
 *
 * Background
 * ──────────
 * RTCPeerConnection requires ICE servers to establish connections across
 * different networks.  LanShare uses a 3-tier fallback:
 *
 *   Tier 1 — Server-side ephemeral credentials
 *            Fetched from GET /turn-credentials on the signaling server.
 *            Short-lived (default 24 h), re-fetched before expiry.
 *            Supports both Coturn HMAC-SHA1 and static pass-through.
 *
 *   Tier 2 — Build-time static env vars (VITE_TURN_USER / VITE_TURN_CRED)
 *            Used when the server fetch fails (network error, 5xx, etc.).
 *
 *   Tier 3 — STUN only
 *            Used when neither Tier 1 nor Tier 2 is available.
 *            Sufficient for direct P2P and WS relay, but not TURN relay.
 *
 * Because turnCredentials.js uses import.meta.env (a Vite-ism) and relies on
 * the global fetch(), we re-implement the core logic in a plain function that
 * accepts the env vars and fetch implementation as parameters.  This keeps
 * the tests fast, deterministic, and free of network calls.
 *
 * What is tested
 * ──────────────
 *  A. Fallback chain              — tier precedence is correct
 *  B. Caching behaviour          — results are cached; invalidation works
 *  C. URL conversion             — wss:// → https:// scheme conversion
 *  D. TURN server structure      — returned entries have the right shape
 *  E. Error handling             — partial failures don't crash the caller
 */

import test  from "node:test";
import assert from "node:assert/strict";

// ── Re-implementation of core logic (env-injectable) ─────────────────────────

const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];
const REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000;

function buildTurnEntries(username, credential, host) {
  const h = host || "openrelay.metered.ca";
  return [
    { urls: `turn:${h}:3478`,               username, credential },
    { urls: `turn:${h}:3478?transport=tcp`, username, credential },
    { urls: `turns:${h}:5349`,              username, credential },
  ];
}

function makeTurnCredentials({ signalingUrl = null, turnUser = null, turnCred = null, turnHost = null, fetchImpl = null } = {}) {
  let cachedServers  = null;
  let cacheExpiresAt = 0;

  function turnUrl() {
    if (!signalingUrl) return null;
    try {
      const u = new URL(signalingUrl);
      u.protocol = u.protocol === "wss:" ? "https:" : "http:";
      u.pathname = "/turn-credentials";
      u.search   = "";
      return u.toString();
    } catch { return null; }
  }

  async function fetchServerCredentials() {
    const url = turnUrl();
    if (!url || !fetchImpl) return null;
    try {
      const res = await fetchImpl(url);
      if (!res.ok) return null;
      const { servers, ttl } = await res.json();
      if (!Array.isArray(servers) || servers.length === 0) return null;
      const ttlMs    = typeof ttl === "number" && ttl > 0 ? ttl * 1000 : 86_400_000;
      cacheExpiresAt = Date.now() + ttlMs - REFRESH_BEFORE_EXPIRY_MS;
      return servers;
    } catch { return null; }
  }

  async function getIceServers() {
    if (cachedServers && Date.now() < cacheExpiresAt) return cachedServers;
    const serverCreds = await fetchServerCredentials();
    if (serverCreds) { cachedServers = [...STUN_SERVERS, ...serverCreds]; return cachedServers; }
    if (turnUser && turnCred) {
      cachedServers  = [...STUN_SERVERS, ...buildTurnEntries(turnUser, turnCred, turnHost)];
      cacheExpiresAt = Date.now() + 60 * 60 * 1000;
      return cachedServers;
    }
    cachedServers  = [...STUN_SERVERS];
    cacheExpiresAt = Date.now() + 60 * 60 * 1000;
    return cachedServers;
  }

  function invalidateTurnCache() { cachedServers = null; cacheExpiresAt = 0; }

  return { getIceServers, invalidateTurnCache, _turnUrl: turnUrl };
}

// ── Mock fetch helpers ────────────────────────────────────────────────────────

function mockFetchOk(servers, ttl = 3600) {
  return async () => ({
    ok:   true,
    json: async () => ({ servers, ttl }),
  });
}

function mockFetchError() {
  return async () => { throw new Error("Network error"); };
}

function mockFetchHttp(status) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({}) });
}

// ═════════════════════════════════════════════════════════════════════════════
// A. Fallback chain
// ═════════════════════════════════════════════════════════════════════════════

test("A1 — returns Google STUN servers only when no TURN is configured", async () => {
  /*
   * Tier 3 fallback: no server URL, no static creds.
   * The app can still establish direct P2P connections using STUN.
   */
  const { getIceServers } = makeTurnCredentials();
  const servers = await getIceServers();

  assert.ok(servers.every((s) => s.urls.startsWith("stun:")),
    `All servers should be STUN when no TURN is configured. Got: ${JSON.stringify(servers)}`);
  assert.equal(servers.length, STUN_SERVERS.length,
    `Should return exactly ${STUN_SERVERS.length} STUN servers`);
});

test("A2 — returns STUN + static TURN when env vars are set and server fetch is not configured", async () => {
  /*
   * Tier 2 fallback: static credentials from build-time env vars.
   * Common for Metered.ca deployments.
   */
  const { getIceServers } = makeTurnCredentials({
    turnUser: "alice",
    turnCred: "secret123",
    turnHost: "turn.example.com",
  });
  const servers = await getIceServers();

  const turnServers = servers.filter((s) => !s.urls.startsWith("stun:"));
  assert.ok(turnServers.length > 0,
    "TURN servers must be included when static credentials are configured");
  assert.ok(turnServers.every((s) => s.username === "alice"),
    `All TURN entries must use the configured username. Got: ${JSON.stringify(turnServers)}`);
  assert.ok(turnServers.every((s) => s.credential === "secret123"),
    "All TURN entries must use the configured credential");
  assert.ok(turnServers.every((s) => s.urls.includes("turn.example.com")),
    "All TURN entries must use the configured TURN host");
});

test("A3 — server-fetched credentials take priority over static env vars (Tier 1 > Tier 2)", async () => {
  /*
   * When the server returns ephemeral credentials, they must be used instead
   * of the static build-time credentials.  Ephemeral credentials are shorter-
   * lived and cannot be pre-computed by an attacker who reads the bundle.
   */
  const serverTurn = [{ urls: "turn:ephemeral.example.com:3478", username: "ephemeral-user", credential: "ephemeral-pass" }];

  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    turnUser:     "static-user",
    turnCred:     "static-pass",
    fetchImpl:    mockFetchOk(serverTurn),
  });
  const servers    = await getIceServers();
  const turnServers = servers.filter((s) => !s.urls.startsWith("stun:"));

  assert.ok(
    turnServers.some((s) => s.username === "ephemeral-user"),
    "Server-fetched credentials must be used when available"
  );
  assert.ok(
    !turnServers.some((s) => s.username === "static-user"),
    "Static credentials must NOT be used when server-fetched credentials succeed"
  );
});

test("A4 — falls back to static env vars when server fetch throws a network error", async () => {
  /*
   * If the signaling server is unreachable (e.g. app opened on a plane with
   * no internet, or Railway is down), the client must still function with
   * static credentials.
   */
  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    turnUser:     "fallback-user",
    turnCred:     "fallback-pass",
    fetchImpl:    mockFetchError(),
  });
  const servers     = await getIceServers();
  const turnServers = servers.filter((s) => !s.urls.startsWith("stun:"));

  assert.ok(
    turnServers.some((s) => s.username === "fallback-user"),
    "Static credentials must be used when server fetch fails with a network error"
  );
});

test("A5 — falls back to static env vars when server returns HTTP 500", async () => {
  /*
   * Server errors (5xx) must be treated as a fetch failure — do not throw,
   * do not cache the error response, do fall through to static credentials.
   */
  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    turnUser:     "fallback-user",
    turnCred:     "fallback-pass",
    fetchImpl:    mockFetchHttp(500),
  });
  const servers     = await getIceServers();
  const turnServers = servers.filter((s) => !s.urls.startsWith("stun:"));

  assert.ok(
    turnServers.some((s) => s.username === "fallback-user"),
    "Static credentials must be used when server returns 500"
  );
});

test("A6 — falls back to STUN only when server returns empty servers array", async () => {
  /*
   * The server returns { servers: [], ttl: 0 } when TURN is not configured.
   * This is not an error — the client must proceed with STUN only.
   */
  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    fetchImpl:    mockFetchOk([]),  // empty servers list
  });
  const servers = await getIceServers();

  assert.ok(
    servers.every((s) => s.urls.startsWith("stun:")),
    "An empty server list from the endpoint must result in STUN-only config"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// B. Caching behaviour
// ═════════════════════════════════════════════════════════════════════════════

test("B1 — the result is cached: multiple getIceServers() calls only fetch once", async () => {
  /*
   * Without caching, every RTCPeerConnection creation would make an HTTP
   * request to the signaling server, adding latency to every transfer.
   */
  let fetchCount = 0;
  const serverTurn = [{ urls: "turn:t.example.com:3478", username: "u", credential: "c" }];
  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    fetchImpl:    async () => { fetchCount++; return { ok: true, json: async () => ({ servers: serverTurn, ttl: 3600 }) }; },
  });

  await getIceServers();
  await getIceServers();
  await getIceServers();

  assert.equal(fetchCount, 1,
    `Fetch should be called exactly once; called ${fetchCount} times`);
});

test("B2 — invalidateTurnCache forces a re-fetch on the next call", async () => {
  /*
   * When ICE fails (e.g. after a network change), invalidateTurnCache() is
   * called to ensure the next connection attempt gets fresh credentials.
   */
  let fetchCount = 0;
  const serverTurn = [{ urls: "turn:t.example.com:3478", username: "u", credential: "c" }];
  const { getIceServers, invalidateTurnCache } = makeTurnCredentials({
    signalingUrl: "wss://signal.example.com",
    fetchImpl:    async () => { fetchCount++; return { ok: true, json: async () => ({ servers: serverTurn, ttl: 3600 }) }; },
  });

  await getIceServers();
  assert.equal(fetchCount, 1, "Should fetch once on first call");

  invalidateTurnCache();
  await getIceServers();
  assert.equal(fetchCount, 2,
    "Should fetch again after cache invalidation");
});

test("B3 — cache is invalidated independently per instance", async () => {
  /*
   * Each call to makeTurnCredentials() creates independent state.
   * Invalidating one instance must not affect another.
   */
  let countA = 0, countB = 0;
  const makeServerTurn = (label) => [{ urls: `turn:${label}.example.com:3478`, username: label, credential: "c" }];

  const instanceA = makeTurnCredentials({
    signalingUrl: "wss://a.example.com",
    fetchImpl:    async () => { countA++; return { ok: true, json: async () => ({ servers: makeServerTurn("A"), ttl: 3600 }) }; },
  });
  const instanceB = makeTurnCredentials({
    signalingUrl: "wss://b.example.com",
    fetchImpl:    async () => { countB++; return { ok: true, json: async () => ({ servers: makeServerTurn("B"), ttl: 3600 }) }; },
  });

  await instanceA.getIceServers();
  await instanceB.getIceServers();
  assert.equal(countA, 1); assert.equal(countB, 1);

  instanceA.invalidateTurnCache();
  await instanceA.getIceServers(); // should re-fetch A
  await instanceB.getIceServers(); // should NOT re-fetch B (still cached)

  assert.equal(countA, 2, "Instance A must re-fetch after invalidation");
  assert.equal(countB, 1, "Instance B must NOT re-fetch when only A was invalidated");
});

// ═════════════════════════════════════════════════════════════════════════════
// C. URL conversion
// ═════════════════════════════════════════════════════════════════════════════

test("C1 — wss:// signaling URL converts to https:// credentials URL", () => {
  const { _turnUrl } = makeTurnCredentials({ signalingUrl: "wss://railway-app.up.railway.app" });
  const url = _turnUrl();
  assert.equal(url, "https://railway-app.up.railway.app/turn-credentials",
    `wss:// must become https://. Got: "${url}"`);
});

test("C2 — ws:// signaling URL converts to http:// credentials URL (for local dev)", () => {
  const { _turnUrl } = makeTurnCredentials({ signalingUrl: "ws://localhost:4000" });
  const url = _turnUrl();
  assert.equal(url, "http://localhost:4000/turn-credentials",
    `ws:// must become http://. Got: "${url}"`);
});

test("C3 — missing signaling URL returns null (no fetch attempted)", () => {
  const { _turnUrl } = makeTurnCredentials({ signalingUrl: null });
  assert.equal(_turnUrl(), null,
    "turnUrl() must return null when no signalingUrl is provided");
});

// ═════════════════════════════════════════════════════════════════════════════
// D. TURN server structure
// ═════════════════════════════════════════════════════════════════════════════

test("D1 — static TURN config includes UDP, TCP, and TLS entries", async () => {
  /*
   * Different network environments block different ports.  Providing UDP (3478),
   * TCP (3478?transport=tcp) and TLS (5349) entries lets the browser pick
   * whichever gets through the firewall.
   */
  const { getIceServers } = makeTurnCredentials({
    turnUser: "u", turnCred: "c", turnHost: "turn.test.com",
  });
  const servers    = await getIceServers();
  const turnUrls   = servers.filter((s) => !s.urls.startsWith("stun:")).map((s) => s.urls);

  assert.ok(turnUrls.some((u) => u === "turn:turn.test.com:3478"),
    "Must include a plain UDP TURN entry on port 3478");
  assert.ok(turnUrls.some((u) => u === "turn:turn.test.com:3478?transport=tcp"),
    "Must include a TCP TURN entry for firewalls that block UDP");
  assert.ok(turnUrls.some((u) => u === "turns:turn.test.com:5349"),
    "Must include a TLS TURN entry for HTTPS-only networks");
});

test("D2 — all STUN servers returned are Google STUN endpoints", async () => {
  /*
   * We rely on Google's public STUN servers for free P2P NAT traversal.
   * This test documents that dependency so it's visible in the test report.
   */
  const { getIceServers } = makeTurnCredentials();
  const servers    = await getIceServers();
  const stunServers = servers.filter((s) => s.urls.startsWith("stun:"));

  assert.ok(stunServers.length >= 1,
    "At least one Google STUN server must always be included");
  assert.ok(
    stunServers.every((s) => s.urls.includes("stun.l.google.com") || s.urls.includes("stun1.l.google.com")),
    "All STUN servers must be Google STUN endpoints"
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// E. Error handling
// ═════════════════════════════════════════════════════════════════════════════

test("E1 — getIceServers never throws even if fetch, URL parsing, and env vars all fail", async () => {
  /*
   * RTCPeerConnection creation must not crash the app.  If credential
   * fetching fails at every tier, getIceServers must return at least the
   * STUN servers rather than throwing.
   */
  const { getIceServers } = makeTurnCredentials({
    signalingUrl: "not-a-valid-url", // URL parsing will throw
    fetchImpl:    mockFetchError(),
    // No static creds
  });

  let result;
  await assert.doesNotReject(async () => {
    result = await getIceServers();
  }, "getIceServers must not throw even when every tier fails");

  assert.ok(Array.isArray(result),
    "getIceServers must always return an array");
  assert.ok(result.length >= 1,
    "getIceServers must always include at least one STUN server");
});
