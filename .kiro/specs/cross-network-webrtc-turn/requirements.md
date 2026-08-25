# Requirements: Cross-Network File Transfer Foundation

## Introduction

LanShare currently works well on a local network but has several gaps that prevent reliable operation across different networks (e.g., home-to-home, behind corporate firewalls, or mobile hotspots). This feature closes those gaps by adding ICE failure recovery, transport type visibility in the UI, a developer testing escape hatch for TURN-only mode, a missing signaling route for clipboard requests, and deployment documentation for the Railway + Vercel setup.

The five areas of improvement are:
1. **ICE recovery** — detect and recover from ICE negotiation failures instead of silently hanging
2. **Transport visibility** — show users and developers which transport path is active (direct LAN, STUN-traversed, TURN-relayed, or WS relay)
3. **TURN-forced testing** — allow developers to force TURN-only ICE to verify credentials before deploying
4. **Signaling completeness** — route `clipboard-request` messages on the server the same way `file-request` is routed
5. **Deployment documentation** — provide a `.env.example` file documenting all environment variables

---

## Requirements

### 1. ICE Failure Recovery

**1.1** WHEN `iceConnectionState` transitions to `"failed"` THEN the system SHALL call `pc.restartIce()` once to attempt renegotiation.

**1.2** WHEN `pc.restartIce()` has been called THEN the system SHALL start a 10-second timeout; if `iceConnectionState` has not recovered to `"connected"` or `"completed"` within that window THEN the system SHALL mark all in-progress transfers on that peer connection as `"error"` status.

**1.3** WHEN a peer connection is marked as permanently failed (timeout expired after ICE restart) AND the WebSocket connection is open THEN the system SHALL automatically attempt the WS relay fallback for any pending transfer.

**1.4** WHEN ICE gathering begins THEN the system SHALL start a 15-second timeout; if `iceGatheringState` has not reached `"complete"` within that window THEN the system SHALL log a warning and proceed with whatever candidates have been gathered so far, unblocking the transfer.

**1.5** WHEN the 15-second ICE gathering timeout fires THEN the system SHALL NOT leave the transfer stuck in `"connecting"` status indefinitely.

---

### 2. Transport Type Detection

**2.1** WHEN `iceConnectionState` transitions to `"connected"` or `"completed"` THEN the system SHALL call `pc.getStats()` to identify the active candidate pair.

**2.2** WHEN the active candidate pair is identified via `pc.getStats()` THEN the system SHALL classify the connection type as one of:
- `"direct"` — both candidates are `host` type (local network)
- `"stun"` — at least one candidate is `srflx` or `prflx` type (STUN-traversed)
- `"turn"` — at least one candidate is `relay` type (TURN-relayed)

**2.3** WHEN the WS relay fallback is active THEN the connection type SHALL be `"relay"`.

**2.4** WHEN the connection type is determined THEN the system SHALL store it on the peer connection entry so it is available to the transfer state and UI.

---

### 3. Transport Badge in the Transfer UI

**3.1** WHEN a transfer is in progress or completed AND a connection type has been determined THEN the transfer UI SHALL display a transport badge indicating the active path.

**3.2** WHEN the connection type is `"direct"` THEN the badge SHALL read `P2P`.

**3.3** WHEN the connection type is `"stun"` THEN the badge SHALL read `STUN`.

**3.4** WHEN the connection type is `"turn"` THEN the badge SHALL read `TURN`.

**3.5** WHEN the connection type is `"relay"` THEN the badge SHALL read `Relay`.

**3.6** WHEN the connection type has not yet been determined (e.g., ICE still negotiating) THEN the badge SHALL NOT be displayed.

---

### 4. TURN-Forced Testing Mode

**4.1** WHEN the build-time environment variable `VITE_FORCE_RELAY` is set to `"true"` THEN the system SHALL configure every new `RTCPeerConnection` with `iceTransportPolicy: "relay"`.

**4.2** WHEN `iceTransportPolicy: "relay"` is active THEN only TURN relay candidates SHALL be used; all host and srflx candidates SHALL be ignored by the browser.

**4.3** WHEN `VITE_FORCE_RELAY` is absent or not `"true"` THEN the system SHALL NOT set `iceTransportPolicy`, preserving the default behaviour (all candidate types allowed).

---

### 5. Signaling Server: `clipboard-request` Routing

**5.1** WHEN a `clipboard-request` message arrives at the signaling server AND the message contains a valid `to` field (a 36-character UUID string) THEN the server SHALL route the message to the peer identified by `msg.to`, including `from` and `fromName` fields, consistent with how `file-request` is handled.

**5.2** WHEN the target peer identified by `msg.to` does not exist or is not connected THEN the server SHALL silently discard the message (same behaviour as other routed message types).

**5.3** WHEN a `clipboard-request` message arrives AND it is subject to rate limiting THEN the server SHALL apply the same per-peer rate limit as other mutating messages.

---

### 6. Deployment Documentation

**6.1** WHEN the project is cloned or a developer sets up a fresh deployment THEN a `.env.example` file SHALL exist at the project root documenting all environment variables needed for a complete Railway + Vercel deployment.

**6.2** WHEN documenting environment variables, the `.env.example` SHALL include:
- `VITE_SIGNALING_URL` — the Railway `wss://` WebSocket URL used by the Vite frontend build
- `VITE_TURN_USER` — TURN server username, injected at Vercel build time
- `VITE_TURN_CRED` — TURN server credential, injected at Vercel build time
- `VITE_FORCE_RELAY` — optional flag to force TURN-only ICE transport (for developer testing)
- `PORT` — TCP port for the Railway signaling server process
- `ALLOWED_ORIGIN` — allowed CORS/WebSocket origin for the Railway server (set to the Vercel deployment URL in production)

**6.3** WHEN documenting environment variables, the `.env.example` SHALL clearly distinguish which variables are frontend (Vite `VITE_*` prefix, set in Vercel) vs. server-side (set in Railway), and which are optional vs. required.
