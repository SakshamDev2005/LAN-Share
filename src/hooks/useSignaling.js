import { useEffect, useRef, useCallback, useState } from "react";
import { collectDeviceInfo } from "../utils/deviceInfo.js";
import { generateKeyPair, keyFingerprint } from "../utils/crypto.js";
import { getOrCreateIdentity } from "../utils/identity.js";

const PING_INTERVAL_MS = 25_000; // keep-alive ping every 25s
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 10_000;

export function useSignaling(serverUrl, preferredName, onMessage, onBinaryMessage) {
  const wsRef = useRef(null);
  const pingRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const mountedRef = useRef(false);
  const identityRef = useRef(null);
  const [status, setStatus] = useState("disconnected");
  const [myId, setMyId] = useState(null);
  const [myIP, setMyIP] = useState(null);
  const [deviceInfo, setDeviceInfo] = useState(null);

  // ── Crypto state ──────────────────────────────────────────────────────────────
  const [myKeyPair, setMyKeyPair]         = useState(null); // { privateKey, publicKey, publicKeyB64 }
  const [myFingerprint, setMyFingerprint] = useState(null); // "A3F2 · 19BC · …"
  const [myDeviceId, setMyDeviceId]       = useState(null); // stable hex device ID from identity keypair

  // Keep latest callbacks in refs so connect() closure never goes stale
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onBinaryMessageRef = useRef(onBinaryMessage);
  onBinaryMessageRef.current = onBinaryMessage;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;
  const preferredNameRef = useRef(preferredName);
  preferredNameRef.current = preferredName;

  // Mutable refs used inside send-register so the callback stays stable
  const myKeyPairRef   = useRef(null);
  const deviceInfoRef  = useRef(null);

  const stopPing = useCallback(() => {
    if (pingRef.current) { clearInterval(pingRef.current); pingRef.current = null; }
  }, []);

  const stopReconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  // ── sendRegister: (re-)send a register message on the already-open socket ──
  // roomId = null  → server assigns IP-hash room (public LAN)
  // roomId = string → join the named private room
  const sendRegister = useCallback((roomId) => {
    const ws = wsRef.current;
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
  }, []); // stable — reads everything via refs

  // ── enterPrivateRoom: join a room by explicit ID (used by Receive Mode) ──────
  // Call this after myId is known to re-register into the private room so that
  // senders who open the receive link (#receive=<myId>) can discover you.
  const enterPrivateRoom = useCallback((roomId) => {
    sendRegister(roomId);
  }, [sendRegister]);

  // connect is stable (no deps that change) — reads everything via refs
  const connect = useCallback(async () => {
    stopPing();
    stopReconnect();
    if (!mountedRef.current) return;
    if (wsRef.current) {
      wsRef.current.onclose = null; // prevent stale handler firing
      wsRef.current.close();
    }
    setStatus("connecting");

    // Ensure the persistent device identity is loaded before opening the socket.
    // identityRef persists across reconnects so we only call getOrCreateIdentity once.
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
      // Send a ping frame every 25s to keep the connection alive through
      // proxies and cloud load balancers that close idle WebSockets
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

      const delay = Math.min(
        RECONNECT_MAX_DELAY_MS,
        RECONNECT_BASE_DELAY_MS * (2 ** reconnectAttemptRef.current)
      );
      reconnectAttemptRef.current += 1;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, delay);
    };

    ws.onerror = () => {
      stopPing();
      setStatus("error");
    };

    ws.onmessage = async (event) => {
      // ── Binary frame: relay forwarding ──────────────────────────────────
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

      // Ignore pong / ping echoes from server
      if (msg.type === "ping" || msg.type === "pong") return;

      if (msg.type === "welcome") {
        setMyId(msg.peerId);
        setMyIP(msg.serverSeenIP ?? null);

        // Generate ECDH key pair for this session (ephemeral — fresh per connect)
        const keyPair = await generateKeyPair();
        setMyKeyPair(keyPair);
        myKeyPairRef.current = keyPair;

        const fp = await keyFingerprint(keyPair.publicKeyB64);
        setMyFingerprint(fp);

        // collectDeviceInfo is async (~2s). We deliberately do NOT call any
        // React state setters that would trigger a re-render until after we've
        // sent the register message, to avoid tearing down the WS mid-handshake.
        const info = await collectDeviceInfo();
        if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || !mountedRef.current) {
          return;
        }
        deviceInfoRef.current = info;

        // ── Room assignment logic ────────────────────────────────────────
        //
        //  #room=X        → join private room X
        //  #receive=ID    → the *sender* opens this URL and joins room "ID".
        //                   The *receiver* who generated the link is running on
        //                   the plain URL (no hash param) and is in the IP-hash
        //                   room — so they NEVER see the sender.
        //
        //  Fix: when a receiver activates "Receive Mode" they call
        //  enterPrivateRoom(myId), which re-registers with roomId = their own
        //  peerId.  Senders who open #receive=<peerId> send roomId = peerId
        //  on registration and therefore land in the same room.
        //
        //  On initial page load we also check: if #receive=<id> is present and
        //  the id matches our own peerId, we are the receiver who accidentally
        //  refreshed their own link — re-register into that room immediately.
        const hashParams = new URLSearchParams(window.location.hash.slice(1));
        const explicitRoom   = hashParams.get("room") || null;
        const receiveTarget  = hashParams.get("receive") || null;

        let roomId = explicitRoom || receiveTarget || null;

        // If the receiveTarget equals our own peerId we are the receiver who
        // opened their own link → join the private room so senders find us.
        if (receiveTarget && receiveTarget === msg.peerId) {
          roomId = msg.peerId;
        }

        // Only update deviceInfo state after registration is sent
        ws.send(JSON.stringify({
          type:           "register",
          v:              1,
          roomId,
          name:           preferredNameRef.current && preferredNameRef.current !== "Unknown"
                            ? preferredNameRef.current
                            : info.displayName,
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

        setDeviceInfo(info); // safe to set state now — registration already sent
        return;
      }

      if (msg.type === "your-ip") {
        setMyIP(msg.ip);
        return;
      }

      onMessageRef.current(msg);
    };
  }, [stopPing, stopReconnect]); // stable — no serverUrl/preferredName in deps

  // Only connect once on mount (or when connect ref changes, which it won't)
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

  const send = useCallback((obj) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(obj));
    }
  }, []);

  return { status, myId, myIP, deviceInfo, myKeyPair, myFingerprint, myDeviceId, send, reconnect: connect, wsRef, enterPrivateRoom };
}
