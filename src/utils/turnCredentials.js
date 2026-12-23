/**
 * turnCredentials.js
 *
 * Fetches ICE server config (STUN + TURN) from the signaling server's
 * GET /turn-credentials endpoint and caches it until 5 minutes before expiry.
 *
 * Falls back gracefully in order:
 *   1. Server-side ephemeral credentials  (GET /turn-credentials)
 *   2. Build-time static env vars         (VITE_TURN_USER / VITE_TURN_CRED)
 *   3. STUN only                          (no relay fallback)
 *
 * Usage:
 *   import { getIceServers } from "./turnCredentials.js";
 *   const iceServers = await getIceServers();
 *   const pc = new RTCPeerConnection({ iceServers });
 */

const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

// Refresh credentials this many ms before they expire.
const REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

// ── Cache ─────────────────────────────────────────────────────────────────────
let cachedServers   = null; // RTCIceServer[]
let cacheExpiresAt  = 0;    // unix ms

/**
 * Derive the /turn-credentials URL from the VITE_SIGNALING_URL by converting
 * the WebSocket scheme to HTTP(S).
 */
function turnCredentialsUrl() {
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

/**
 * Build TURN server entries from a username + credential pair.
 */
function buildTurnEntries(username, credential, host) {
  const h = host || "openrelay.metered.ca";
  return [
    { urls: `turn:${h}:3478`,               username, credential },
    { urls: `turn:${h}:3478?transport=tcp`, username, credential },
    { urls: `turns:${h}:5349`,              username, credential },
  ];
}

/**
 * Attempt to fetch ephemeral credentials from the signaling server.
 * Returns an array of RTCIceServer objects, or null on failure.
 */
async function fetchServerCredentials() {
  const url = turnCredentialsUrl();
  if (!url) return null;

  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const { servers, ttl } = await res.json();
    if (!Array.isArray(servers) || servers.length === 0) return null;

    // Cache until (now + ttl) - REFRESH_BEFORE_EXPIRY_MS
    const ttlMs = typeof ttl === "number" && ttl > 0 ? ttl * 1000 : 24 * 60 * 60 * 1000;
    cacheExpiresAt = Date.now() + ttlMs - REFRESH_BEFORE_EXPIRY_MS;
    return servers;
  } catch {
    return null;
  }
}

/**
 * Returns the full ICE server list to pass to RTCPeerConnection.
 * Always includes Google STUN. Adds TURN when available.
 * Result is cached and refreshed automatically before expiry.
 */
export async function getIceServers() {
  // Return cached value if still fresh
  if (cachedServers && Date.now() < cacheExpiresAt) {
    return cachedServers;
  }

  // 1. Try server-side ephemeral credentials
  const serverCreds = await fetchServerCredentials();
  if (serverCreds) {
    cachedServers = [...STUN_SERVERS, ...serverCreds];
    return cachedServers;
  }

  // 2. Fall back to build-time static env vars
  const user = import.meta.env?.VITE_TURN_USER;
  const cred = import.meta.env?.VITE_TURN_CRED;
  const host = import.meta.env?.VITE_TURN_HOST;

  if (user && cred) {
    cachedServers = [...STUN_SERVERS, ...buildTurnEntries(user, cred, host)];
    // Static creds don't have a server-side TTL — cache for 1 hour
    cacheExpiresAt = Date.now() + 60 * 60 * 1000;
    return cachedServers;
  }

  // 3. STUN only
  cachedServers  = STUN_SERVERS;
  cacheExpiresAt = Date.now() + 60 * 60 * 1000;
  return cachedServers;
}

/**
 * Force-clear the cache (call this after a network change or ICE failure
 * to ensure fresh credentials are fetched before the next connection).
 */
export function invalidateTurnCache() {
  cachedServers  = null;
  cacheExpiresAt = 0;
}
