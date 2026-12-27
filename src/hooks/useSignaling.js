import { useEffect, useRef, useCallback, useState } from "react";
import { collectDeviceInfo } from "../utils/deviceInfo.js";
import { generateKeyPair, keyFingerprint } from "../utils/crypto.js";
import { getOrCreateIdentity } from "../utils/identity.js";
import { onNetworkChange } from "../utils/capacitor.js";

const PING_INTERVAL_MS        = 20_000; // 20 s — matches server heartbeat expectation
const RECONNECT_BASE_DELAY_MS =  1_000;
const RECONNECT_MAX_DELAY_MS  =  8_000; // 1 → 2 → 4 → 8 s cap

export function useSignaling(serverUrl, preferredName, onMessage, onBinaryMessage) {
  const wsRef               = useRef(null);
  const pingRef             = useRef(null);
  const reconnectTimerRef   = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const mountedRef          = useRef(false);
  const identityRef         = useRef(null);

  const [status,        setStatus]        = useState("disconnected");
  const [myId,          setMyId]          = useState(null);
  const [myIP,          setMyIP]          = useState(null);
  const [deviceInfo,    setDeviceInfo]    = useState(null);
  const [myKeyPair,     setMyKeyPair]     = useState(null);
  const [myFingerprint, setMyFingerprint] = useState(null);
  const [myDeviceId,    setMyDeviceId]    = useState(null);

  // ── Invite state ──────────────────────────────────────────────────────────
  // invite = null | { token, roomId, expiresAt, url }
  const [invite,        setInvite]        = useState(null);
  // pendingInvite callbacks keyed by token so callers can await resolution
  const inviteCallbacksRef = useRef(new Map()); // token → { resolve, reject }

  // Keep latest callbacks in refs so the connect() closure never goes stale
  const onMessageRef       = useRef(onMessage);       onMessageRef.current       = onMessage;
  const onBinaryMessageRef = useRef(onBinaryMessage); onBinaryMessageRef.current = onBinaryMessage;
  const serverUrlRef       = useRef(serverUrl);       serverUrlRef.current       = serverUrl;
  const preferredNameRef   = useRef(preferredName);   preferredNameRef.current   = preferredName;
  const myKeyPairRef       = useRef(null);
  const deviceInfoRef      = useRef(null);

  // ── Keepalive ─────────────────────────────────────────────────────────────
  const stopPing = useCallback(() => {
    if (pingRef.current) { clearInterval(pingRef.current); pingRef.current = null; }
  }, []);

  const stopReconnect = useCallback(() => {
    if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
  }, []);

  // ── sendRegister ──────────────────────────────────────────────────────────
  // roomId = null  → server assigns IP-hash room (LAN auto-discovery)
  // roomId = string → join named private room (cross-network)
  const sendRegister = useCallback((roomId) => {
    const ws   = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const kp   = myKeyPairRef.current;
    const info = deviceInfoRef.current;
    if (!kp || !info) return;

    const finalName = preferredNameRef.current && preferredNameRef.current !== "Unknown"
      ? preferredNameRef.current
      : info.displayName;

    ws.send(JSON.stringify({
      type:           "register",
      v:              1,
      roomId,
      name:           finalName,
      deviceName:     info.displayName,
      userAgent:      info.userAgent,
      os:             info.os,
      browser:        info.browser,
      deviceType:     info.deviceType,
      localIPs:       info.localIPs,
      screen:         info.screen,
      hardware:       info.hardware,
      publicKeyB64:   kp.publicKeyB64,
      deviceId:       identityRef.current?.deviceId ?? "",
      identityKeyB64: identityRef.current?.publicKeyB64 ?? "",
    }));
  }, []);

  // ── enterPrivateRoom ──────────────────────────────────────────────────────
  // Re-registers the client into a specific room.
  // If the roomId looks like a user-entered short code (no prefix) it gets
  // prefixed with "wan:" so it lands in the cross-network namespace and can
  // never collide with an auto-generated "lan:" LAN room.
  const enterPrivateRoom = useCallback((roomId) => {
    let id = roomId;
    if (id && !id.startsWith("lan:") && !id.startsWith("wan:") && id.length < 36) {
      id = `wan:${id}`;
    }
    sendRegister(id);
  }, [sendRegister]);

  // ── createInvite ──────────────────────────────────────────────────────────
  // Sends invite-create to the server and returns a Promise that resolves with
  // { token, roomId, expiresAt, url } once the server responds.
  const createInvite = useCallback(() => {
    return new Promise((resolve, reject) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Not connected to signaling server"));
        return;
      }
      // We use a one-shot callback — the response handler below resolves it.
      // Store under a sentinel key since we don't know the token yet.
      const sentinelKey = `pending-${Date.now()}`;
      inviteCallbacksRef.current.set(sentinelKey, { resolve, reject, type: "create" });
      ws.send(JSON.stringify({ type: "invite-create" }));
    });
  }, []);

  // ── joinInvite ────────────────────────────────────────────────────────────
  // Sends invite-join with a token and returns a Promise that resolves with
  // { roomId } on success, or rejects with the server's reason on failure.
  const joinInvite = useCallback((token) => {
    return new Promise((resolve, reject) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Not connected to signaling server"));
        return;
      }
      inviteCallbacksRef.current.set(token, { resolve, reject, type: "join" });
      ws.send(JSON.stringify({ type: "invite-join", token }));
    });
  }, []);

  // ── connect ───────────────────────────────────────────────────────────────
  const connect = useCallback(async () => {
    stopPing();
    stopReconnect();
    if (!mountedRef.current) return;
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
    }
    setStatus("connecting");

    if (!identityRef.current) {
      identityRef.current = await getOrCreateIdentity();
      setMyDeviceId(identityRef.current.deviceId);
    }
    if (!mountedRef.current) return;

    const ws = new WebSocket(serverUrlRef.current);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
      setStatus("connected");
      pingRef.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
      }, PING_INTERVAL_MS);
    };

    ws.onclose = () => {
      if (wsRef.current !== ws || !mountedRef.current) return;
      stopPing();
      setStatus("disconnected");
      setMyId(null);
      onMessageRef.current?.({ type: "peer-list", peers: [] });

      // Reject any pending invite callbacks
      for (const [, cb] of inviteCallbacksRef.current) cb.reject(new Error("Disconnected"));
      inviteCallbacksRef.current.clear();

      const delay = Math.min(
        RECONNECT_MAX_DELAY_MS,
        RECONNECT_BASE_DELAY_MS * (2 ** reconnectAttemptRef.current)
      );
      reconnectAttemptRef.current += 1;
      reconnectTimerRef.current = setTimeout(() => { reconnectTimerRef.current = null; connect(); }, delay);
    };

    ws.onerror = () => { stopPing(); setStatus("error"); };

    ws.onmessage = async (event) => {
      // ── Binary relay frame ───────────────────────────────────────────────
      if (event.data instanceof Blob) {
        const ab = await event.data.arrayBuffer();
        onBinaryMessageRef.current?.(ab);
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        onBinaryMessageRef.current?.(event.data);
        return;
      }

      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === "ping" || msg.type === "pong") return;

      // ── welcome ──────────────────────────────────────────────────────────
      if (msg.type === "welcome") {
        setMyId(msg.peerId);
        setMyIP(msg.serverSeenIP ?? null);

        const keyPair = await generateKeyPair();
        setMyKeyPair(keyPair);
        myKeyPairRef.current = keyPair;

        const fp = await keyFingerprint(keyPair.publicKeyB64);
        setMyFingerprint(fp);

        const info = await collectDeviceInfo();
        if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || !mountedRef.current) return;
        deviceInfoRef.current = info;

        // ── Room assignment ───────────────────────────────────────────────
        // Priority (highest first):
        //  1. ?room=<code> query param  → cross-network "wan:" room
        //  2. #room=<id>  hash param    → explicit named room (legacy)
        //  3. #receive=<peerId>         → private receive-mode room
        //  4. No param                 → server assigns "lan:<ip_hash>"
        const searchParams  = new URLSearchParams(window.location.search);
        const hashParams    = new URLSearchParams(window.location.hash.slice(1));

        const queryRoom     = searchParams.get("room");   // ?room=<code>
        const hashRoom      = hashParams.get("room");     // #room=<id>
        const receiveTarget = hashParams.get("receive");  // #receive=<peerId>

        let roomId = null;
        if (queryRoom) {
          // Prefix with wan: so the server knows it's a cross-network room
          roomId = queryRoom.startsWith("wan:") ? queryRoom : `wan:${queryRoom}`;
        } else if (hashRoom) {
          roomId = hashRoom;
        } else if (receiveTarget) {
          roomId = receiveTarget === msg.peerId ? msg.peerId : receiveTarget;
        }

        ws.send(JSON.stringify({
          type:           "register",
          v:              1,
          roomId,
          name:           preferredNameRef.current && preferredNameRef.current !== "Unknown"
                            ? preferredNameRef.current : info.displayName,
          deviceName:     info.displayName,
          userAgent:      info.userAgent,
          os:             info.os,
          browser:        info.browser,
          deviceType:     info.deviceType,
          localIPs:       info.localIPs,
          screen:         info.screen,
          hardware:       info.hardware,
          publicKeyB64:   keyPair.publicKeyB64,
          deviceId:       identityRef.current?.deviceId ?? "",
          identityKeyB64: identityRef.current?.publicKeyB64 ?? "",
        }));

        setDeviceInfo(info);
        return;
      }

      // ── your-ip ───────────────────────────────────────────────────────────
      if (msg.type === "your-ip") { setMyIP(msg.ip); return; }

      // ── invite-created ────────────────────────────────────────────────────
      // Server responded to our invite-create request.
      if (msg.type === "invite-created") {
        // Build the shareable URL from the current page URL + token
        const base = `${window.location.protocol}//${window.location.host}${window.location.pathname}`;
        const url  = `${base}#join=${msg.token}`;
        const inviteData = { token: msg.token, roomId: msg.roomId, expiresAt: msg.expiresAt, url };

        setInvite(inviteData);

        // Resolve the pending create callback (sentinel key)
        for (const [key, cb] of inviteCallbacksRef.current) {
          if (cb.type === "create") {
            cb.resolve(inviteData);
            inviteCallbacksRef.current.delete(key);
            break;
          }
        }
        return;
      }

      // ── invite-joined ─────────────────────────────────────────────────────
      // Server confirmed we joined the room for a received token.
      if (msg.type === "invite-joined") {
        // The server already moved us into the room. Re-register so the room
        // gets our full metadata and broadcasts the updated peer list.
        sendRegister(msg.roomId);

        // Resolve pending join callback (keyed by token — but we don't store
        // the token in the response, so resolve any pending join callback)
        for (const [key, cb] of inviteCallbacksRef.current) {
          if (cb.type === "join") {
            cb.resolve({ roomId: msg.roomId });
            inviteCallbacksRef.current.delete(key);
            break;
          }
        }
        return;
      }

      // ── invite-error ──────────────────────────────────────────────────────
      if (msg.type === "invite-error") {
        for (const [key, cb] of inviteCallbacksRef.current) {
          if (cb.type === "join") {
            cb.reject(new Error(msg.reason || "invite-error"));
            inviteCallbacksRef.current.delete(key);
            break;
          }
        }
        return;
      }

      // All other messages go to the app-level handler
      onMessageRef.current(msg);
    };
  }, [stopPing, stopReconnect, sendRegister]);

  useEffect(() => {
    mountedRef.current = true;
    connect();
    return () => {
      mountedRef.current = false;
      stopReconnect();
      stopPing();
      if (wsRef.current) wsRef.current.onclose = null;
      wsRef.current?.close();
    };
  }, [connect, stopPing, stopReconnect]);

  // ── Capacitor network-change → auto-reconnect ──────────────────────────────
  // On Android, switching Wi-Fi ↔ mobile data closes the WebSocket silently.
  // The existing onclose handler already triggers exponential-backoff reconnect,
  // but it may take several seconds to notice. This listener fires immediately
  // on a network change and kicks off a fresh connect() call when the new
  // interface is up — skipping the first backoff delay.
  //
  // Guard: only reconnect if currently disconnected/errored to avoid
  // interrupting an active session when Android briefly switches interfaces.
  useEffect(() => {
    const cleanup = onNetworkChange(({ connected }) => {
      if (!connected) return; // went offline — the onclose handler will retry
      const ws = wsRef.current;
      const isDown = !ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING;
      if (isDown && mountedRef.current) {
        console.info("[Network] Came back online — reconnecting signaling WebSocket");
        connect();
      }
    });
    return cleanup;
  }, [connect]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback((obj) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(obj));
  }, []);

  return {
    status,
    myId,
    myIP,
    deviceInfo,
    myKeyPair,
    myFingerprint,
    myDeviceId,
    send,
    reconnect:        connect,
    wsRef,
    enterPrivateRoom,
    sendRegister,     // exposed so App can re-register with null for LAN mode
    // Invite API
    createInvite,
    joinInvite,
    invite,
    clearInvite:      () => setInvite(null),
  };
}
