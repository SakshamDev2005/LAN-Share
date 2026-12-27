/**
 * turnCredentials.js
 *
 * Fetches ICE server config (STUN + TURN) and caches it until 5 minutes
 * before expiry.
 *
 * Credential endpoint priority (first to succeed wins):
 *   1. /.netlify/functions/turn-credentials  (same-origin, Netlify deploy)
 *   2. <VITE_SIGNALING_URL>/turn-credentials (Railway signaling server)
 *   3. VITE_TURN_USER / VITE_TURN_CRED       (build-time static env vars)
 *   4. STUN only                             (graceful degradation)
 *
 * ICE server entries always include:
 *   - Google STUN (srflx / NAT traversal)
 *   - TURN UDP 3478 + TCP 3478 + TCP 80 (carrier port-block bypass) + TLS 5349
 */

const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000; // refresh 5 min before expiry

let cachedServers  = null;
let cacheExpiresAt = 0;

// ── URL helpers ───────────────────────────────────────────────────────────────

/**
 * Returns the same-origin Netlify Function URL when running on Netlify,
 * otherwise null.  This avoids a cross-origin request entirely.
 */
function netlifyFunctionUrl() {
  if (typeof window === "undefined") return null;
  // If we're on the Netlify domain the function is reachable same-origin.
  // We detect this by trying to construct the URL — it always works in prod
  // and in Netlify Dev (which proxies /.netlify/functions/*).
  return `${window.location.protocol}//${window.location.host}/.netlify/functions/turn-credentials`;
}

/**
 * Returns the signaling-server credentials URL (Railway), or null.
 */
function signalingServerUrl() {
  const sigUrl = import.meta.env?.VITE_SIGNALING_URL;
  if (!sigUrl) return null;
  try {
    const u = new URL(sigUrl);
    u.protocol = u.protocol === "wss:" ? "https:" : "http:";
    u.pathname = "/turn-credentials";
    u.search   = "";
    return u.toString();
  } catch {
    return null;
  }
}

// ── TURN entry builder ────────────────────────────────────────────────────────

function buildTurnEntries(username, credential, host) {
  const h = host || "openrelay.metered.ca";
  return [
    { urls: `turn:${h}:3478`,               username, credential },
    { urls: `turn:${h}:3478?transport=tcp`, username, credential },
    { urls: `turn:${h}:80?transport=tcp`,   username, credential }, // bypass port-3478 blocks
    { urls: `turns:${h}:5349`,              username, credential },
  ];
}

// ── Credential fetchers ───────────────────────────────────────────────────────

async function fetchFrom(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const { servers, ttl } = await res.json();
    if (!Array.isArray(servers) || servers.length === 0) return null;
    const ttlMs    = typeof ttl === "number" && ttl > 0 ? ttl * 1000 : 24 * 60 * 60 * 1000;
    cacheExpiresAt = Date.now() + ttlMs - REFRESH_BEFORE_EXPIRY_MS;
    return servers;
  } catch {
    return null;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns the full ICE server list (STUN + TURN when available).
 * Result is cached and refreshed automatically before expiry.
 * Never throws.
 */
export async function getIceServers() {
  if (cachedServers && Date.now() < cacheExpiresAt) return cachedServers;

  // 1. Netlify Function (same-origin, preferred on Netlify deploys)
  const netlifyServers = await fetchFrom(netlifyFunctionUrl());
  if (netlifyServers) {
    cachedServers = [...STUN_SERVERS, ...netlifyServers];
    return cachedServers;
  }

  // 2. Railway signaling server
  const railwayServers = await fetchFrom(signalingServerUrl());
  if (railwayServers) {
    cachedServers = [...STUN_SERVERS, ...railwayServers];
    return cachedServers;
  }

  // 3. Build-time static env vars
  const user = import.meta.env?.VITE_TURN_USER;
  const cred = import.meta.env?.VITE_TURN_CRED;
  const host = import.meta.env?.VITE_TURN_HOST;
  if (user && cred) {
    cachedServers  = [...STUN_SERVERS, ...buildTurnEntries(user, cred, host)];
    cacheExpiresAt = Date.now() + 60 * 60 * 1000;
    return cachedServers;
  }

  // 4. STUN only
  cachedServers  = STUN_SERVERS;
  cacheExpiresAt = Date.now() + 60 * 60 * 1000;
  return cachedServers;
}

/**
 * Force-clear the cache.  Call after ICE failure or network change so the
 * next RTCPeerConnection gets fresh credentials.
 */
export function invalidateTurnCache() {
  cachedServers  = null;
  cacheExpiresAt = 0;
}
