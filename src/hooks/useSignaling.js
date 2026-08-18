import { useEffect, useRef, useCallback, useState } from "react";
import { collectDeviceInfo } from "../utils/deviceInfo.js";
import { generateKeyPair, keyFingerprint } from "../utils/crypto.js";

const PING_INTERVAL_MS = 25_000; // keep-alive ping every 25s

export function useSignaling(serverUrl, preferredName, onMessage, onBinaryMessage) {
  const wsRef = useRef(null);
  const pingRef = useRef(null);
  const [status, setStatus] = useState("disconnected");
  const [myId, setMyId] = useState(null);
  const [myIP, setMyIP] = useState(null);
  const [deviceInfo, setDeviceInfo] = useState(null);

  // ── Crypto state ──────────────────────────────────────────────────────────────
  const [myKeyPair, setMyKeyPair]         = useState(null); // { privateKey, publicKey, publicKeyB64 }
  const [myFingerprint, setMyFingerprint] = useState(null); // "A3F2 · 19BC · …"

  // Keep latest callbacks in refs so connect() closure never goes stale
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onBinaryMessageRef = useRef(onBinaryMessage);
  onBinaryMessageRef.current = onBinaryMessage;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;
  const preferredNameRef = useRef(preferredName);
  preferredNameRef.current = preferredName;

  const stopPing = useCallback(() => {
    if (pingRef.current) { clearInterval(pingRef.current); pingRef.current = null; }
  }, []);

  // connect is stable (no deps that change) — reads everything via refs
  const connect = useCallback(() => {
    stopPing();
    if (wsRef.current) {
      wsRef.current.onclose = null; // prevent stale handler firing
      wsRef.current.close();
    }
    setStatus("connecting");

    const ws = new WebSocket(serverUrlRef.current);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus("connected");
      // Send a ping frame every 25s to keep the connection alive through
      // proxies and cloud load balancers that close idle WebSockets
      pingRef.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
      }, PING_INTERVAL_MS);
    };

    ws.onclose = () => {
      stopPing();
      setStatus("disconnected");
      setMyId(null);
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

        const fp = await keyFingerprint(keyPair.publicKeyB64);
        setMyFingerprint(fp);

        // collectDeviceInfo is async (~2s). We deliberately do NOT call any
        // React state setters that would trigger a re-render until after we've
        // sent the register message, to avoid tearing down the WS mid-handshake.
        const info = await collectDeviceInfo();

        const finalName = preferredNameRef.current && preferredNameRef.current !== "Unknown"
          ? preferredNameRef.current
          : info.displayName;

        const hashParams = new URLSearchParams(window.location.hash.slice(1));
        const roomId = hashParams.get("room") || hashParams.get("receive") || null;

        // Only update deviceInfo state after registration is sent
        ws.send(JSON.stringify({
          type:         "register",
          v:            1,
          roomId:       roomId,
          name:         finalName,
          userAgent:    info.userAgent,
          os:           info.os,
          browser:      info.browser,
          deviceType:   info.deviceType,
          localIPs:     info.localIPs,
          screen:       info.screen,
          hardware:     info.hardware,
          publicKeyB64: keyPair.publicKeyB64, // ← broadcast to all peers (safe — public key)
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
  }, [stopPing]); // stable — no serverUrl/preferredName in deps

  // Only connect once on mount (or when connect ref changes, which it won't)
  useEffect(() => {
    connect();
    return () => {
      stopPing();
      wsRef.current?.close();
    };
  }, [connect, stopPing]);

  const send = useCallback((obj) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(obj));
    }
  }, []);

  return { status, myId, myIP, deviceInfo, myKeyPair, myFingerprint, send, reconnect: connect, wsRef };
}
