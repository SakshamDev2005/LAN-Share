/**
 * Netlify Function: /.netlify/functions/turn-credentials
 *
 * Returns short-lived TURN ICE server credentials to the browser.
 * Secrets (TURN_KEY_ID, TURN_API_TOKEN, TURN_SECRET) live in Netlify
 * Environment Variables — never exposed in the client bundle.
 *
 * Priority:
 *  1. TURN_KEY_ID + TURN_API_TOKEN  — Cloudflare Realtime or ExpressTURN API
 *  2. TURN_SECRET                   — Coturn HMAC-SHA1 (self-hosted)
 *  3. TURN_USER + TURN_CRED         — static pass-through
 *  4. Empty servers array           — STUN + WS relay only (graceful degradation)
 *
 * Deploy: add this file; Netlify auto-deploys it.
 * Set env vars in Netlify → Site settings → Environment variables.
 *
 * Usage from the browser (via turnCredentials.js):
 *   fetch("/.netlify/functions/turn-credentials")
 *   → { servers: RTCIceServer[], ttl: number }
 */

const https   = require("https");
const crypto  = require("crypto");

const TURN_KEY_ID    = process.env.TURN_KEY_ID    || null;
const TURN_API_TOKEN = process.env.TURN_API_TOKEN || null;
const TURN_SECRET    = process.env.TURN_SECRET    || null;
const TURN_USER      = process.env.TURN_USER      || null;
const TURN_CRED      = process.env.TURN_CRED      || null;
const TURN_HOST      = process.env.TURN_HOST      || "openrelay.metered.ca";
const TURN_TTL       = parseInt(process.env.TURN_TTL || "86400", 10);

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildTurnServers(username, credential) {
  return [
    { urls: `stun:${TURN_HOST}:3478` },
    { urls: `turn:${TURN_HOST}:3478`,               username, credential },
    { urls: `turn:${TURN_HOST}:3478?transport=tcp`, username, credential },
    { urls: `turn:${TURN_HOST}:80?transport=tcp`,   username, credential },
    { urls: `turns:${TURN_HOST}:5349`,              username, credential },
  ];
}

function fetchJson(url, options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      let data = "";
      res.on("data", (d) => { data += d; });
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(data)); } catch { reject(new Error("parse error")); }
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${data}`));
        }
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getApiKeyCredentials() {
  const body = JSON.stringify({ ttl: TURN_TTL });
  const urls = [
    `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate`,
    `https://api.expressturn.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate`,
  ];

  for (const apiUrl of urls) {
    try {
      const parsed = new URL(apiUrl);
      const result = await fetchJson(
        apiUrl,
        {
          hostname: parsed.hostname,
          path:     parsed.pathname + parsed.search,
          method:   "POST",
          headers:  {
            "Content-Type":   "application/json",
            "Content-Length": Buffer.byteLength(body),
            "Authorization":  `Bearer ${TURN_API_TOKEN}`,
          },
        },
        body
      );

      // Cloudflare shape: { iceServers: [...] }
      if (result.iceServers && Array.isArray(result.iceServers)) {
        return { servers: result.iceServers, ttl: TURN_TTL };
      }
      // ExpressTURN / generic shape: { username, password, uris: [...] }
      if (result.username && result.password && Array.isArray(result.uris)) {
        return {
          ttl: TURN_TTL,
          servers: result.uris.map((url) => ({
            urls: url, username: result.username, credential: result.password,
          })),
        };
      }
    } catch { /* try next */ }
  }
  return null;
}

function getCoturnCredentials() {
  const expiry   = Math.floor(Date.now() / 1000) + TURN_TTL;
  const username = `${expiry}:lanshare`;
  const password = crypto.createHmac("sha1", TURN_SECRET).update(username).digest("base64");
  return { servers: buildTurnServers(username, password), ttl: TURN_TTL };
}

// ── Handler ───────────────────────────────────────────────────────────────────

exports.handler = async (event) => {
  const headers = {
    "Content-Type":              "application/json",
    "Cache-Control":             "no-store",
    "Access-Control-Allow-Origin": "*",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Methods": "GET, OPTIONS" }, body: "" };
  }

  if (event.httpMethod !== "GET") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    // Priority 1: API-key
    if (TURN_KEY_ID && TURN_API_TOKEN) {
      const result = await getApiKeyCredentials();
      if (result) return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    // Priority 2: Coturn HMAC
    if (TURN_SECRET) {
      return { statusCode: 200, headers, body: JSON.stringify(getCoturnCredentials()) };
    }

    // Priority 3: Static pass-through
    if (TURN_USER && TURN_CRED) {
      return { statusCode: 200, headers, body: JSON.stringify({ servers: buildTurnServers(TURN_USER, TURN_CRED), ttl: TURN_TTL }) };
    }

    // Priority 4: No TURN configured
    return { statusCode: 200, headers, body: JSON.stringify({ servers: [], ttl: 0 }) };

  } catch (err) {
    console.error("[turn-credentials] Error:", err);
    return { statusCode: 200, headers, body: JSON.stringify({ servers: [], ttl: 0 }) };
  }
};
