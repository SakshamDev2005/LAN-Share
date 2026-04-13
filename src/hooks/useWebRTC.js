import { useRef, useCallback, useState } from "react";

const CHUNK_SIZE = 65536;
const ICE_SERVERS = [
  // STUN — tried first, enables direct P2P or simple NAT traversal (free, no relay)
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  // TURN — fallback relay when STUN fails (different networks, strict NAT, VPN)
  // Credentials are read from build-time env vars (VITE_TURN_USER / VITE_TURN_CRED).
  // Fallback to the Open Relay free tier for local dev — replace with your own in production.
  ...((import.meta.env?.VITE_TURN_USER && import.meta.env?.VITE_TURN_CRED) ? [
    {
      urls: "turn:openrelay.metered.ca:80",
      username: import.meta.env.VITE_TURN_USER,
      credential: import.meta.env.VITE_TURN_CRED,
    },
    {
      urls: "turn:openrelay.metered.ca:443",
      username: import.meta.env.VITE_TURN_USER,
      credential: import.meta.env.VITE_TURN_CRED,
    },
    {
      urls: "turns:openrelay.metered.ca:443",
      username: import.meta.env.VITE_TURN_USER,
      credential: import.meta.env.VITE_TURN_CRED,
    },
  ] : [
    // Dev-only fallback: Open Relay free tier (not for production use)
    { urls: "turn:openrelay.metered.ca:80",  username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turns:openrelay.metered.ca:443",username: "openrelayproject", credential: "openrelayproject" },
  ]),
];

// Auto-clear completed/errored/cancelled transfers after this many ms
const AUTO_CLEAR_MS = 60_000;

export function useWebRTC(myId, signalingRef) {
  const pcsRef = useRef(new Map());          // peerId → RTCPeerConnection
  // Keyed by channelId (channel.label) — NOT peerId — so concurrent transfers
  // from the same peer each get their own independent receive state.
  const receiveStateRef = useRef(new Map()); // channelId → { meta, chunks, received, transferId }
  const sharedFilesRef = useRef(new Map());  // fileId → File
  const cancelledRef = useRef(new Set());    // set of cancelled transferIds

  const [transfers, setTransfers] = useState([]);

  const updateTransfer = useCallback((id, patch) =>
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t))), []);

  const addTransfer = useCallback((t) =>
    setTransfers((prev) => [t, ...prev]), []);

  const scheduleAutoClear = useCallback((id) => {
    setTimeout(() => setTransfers((prev) => prev.filter((t) => t.id !== id)), AUTO_CLEAR_MS);
  }, []);

  // ─── DataChannel setup ────────────────────────────────────────────────────────
  const setupDataChannel = useCallback((channel, peerId, peerName) => {
    channel.binaryType = "arraybuffer";
    // Use channel label as the per-transfer key (sender sets label = transferId)
    const channelId = channel.label || `ch-${Math.random().toString(36).slice(2)}`;

    channel.onclose = () => {
      const state = receiveStateRef.current.get(channelId);
      if (state && state.received < (state.meta?.size ?? Infinity)) {
        if (!cancelledRef.current.has(state.transferId)) {
          updateTransfer(state.transferId, { status: "error" });
          scheduleAutoClear(state.transferId);
        }
      }
      receiveStateRef.current.delete(channelId);
    };

    channel.onmessage = (event) => {
      if (typeof event.data === "string") {
        const meta = JSON.parse(event.data);
        if (meta.type !== "file-meta") return;
        const transferId = `recv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        receiveStateRef.current.set(channelId, { meta, chunks: [], received: 0, transferId });
        addTransfer({
          id: transferId, direction: "incoming",
          peerName, fileName: meta.name, fileSize: meta.size,
          progress: 0, status: "transferring", url: null, pendingSave: false,
        });
      } else {
        const state = receiveStateRef.current.get(channelId);
        if (!state) return;

        if (cancelledRef.current.has(state.transferId)) {
          receiveStateRef.current.delete(channelId);
          return;
        }

        state.chunks.push(event.data);
        state.received += event.data.byteLength;
        updateTransfer(state.transferId, {
          progress: Math.min(100, Math.round((state.received / state.meta.size) * 100)),
        });

        if (state.received >= state.meta.size) {
          const blob = new Blob(state.chunks, { type: state.meta.mimeType });
          const url = URL.createObjectURL(blob);
          // pendingSave=true → UI shows a Save button; no auto-download
          updateTransfer(state.transferId, { status: "done", progress: 100, url, pendingSave: true });
          scheduleAutoClear(state.transferId);
          receiveStateRef.current.delete(channelId);
        }
      }
    };

    channel.onerror = () => {
      const state = receiveStateRef.current.get(channelId);
      if (state) {
        updateTransfer(state.transferId, { status: "error" });
        scheduleAutoClear(state.transferId);
        receiveStateRef.current.delete(channelId);
      }
    };
  }, [addTransfer, updateTransfer, scheduleAutoClear]);

  // ─── RTCPeerConnection factory ────────────────────────────────────────────────
  const getOrCreatePC = useCallback((peerId, peerName) => {
    if (pcsRef.current.has(peerId)) return pcsRef.current.get(peerId);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcsRef.current.set(peerId, pc);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signalingRef.current?.({ type: "ice-candidate", to: peerId, candidate });
    };
    pc.ondatachannel = ({ channel }) => setupDataChannel(channel, peerId, peerName);
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState))
        pcsRef.current.delete(peerId);
    };
    return pc;
  }, [setupDataChannel, signalingRef]);

  // ─── Core file sender ─────────────────────────────────────────────────────────
  const sendFile = useCallback(async (peerId, peerName, file) => {
    const transferId = `send-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    addTransfer({
      id: transferId, direction: "outgoing",
      peerName, fileName: file.name, fileSize: file.size,
      progress: 0, status: "connecting", url: null,
    });

    const pc = getOrCreatePC(peerId, peerName);
    // Label = transferId so receiver's setupDataChannel keys state by it
    const channel = pc.createDataChannel(transferId, { ordered: true });
    setupDataChannel(channel, peerId, peerName);

    channel.onopen = () => {
      if (cancelledRef.current.has(transferId)) {
        channel.close();
        updateTransfer(transferId, { status: "cancelled" });
        scheduleAutoClear(transferId);
        return;
      }
      updateTransfer(transferId, { status: "transferring" });
      channel.send(JSON.stringify({
        type: "file-meta", name: file.name, size: file.size,
        mimeType: file.type || "application/octet-stream",
        totalChunks: Math.ceil(file.size / CHUNK_SIZE),
      }));

      let offset = 0;

      const sendNextChunk = () => {
        if (cancelledRef.current.has(transferId)) {
          channel.close();
          updateTransfer(transferId, { status: "cancelled" });
          scheduleAutoClear(transferId);
          return;
        }
        if (offset >= file.size) {
          updateTransfer(transferId, { status: "done", progress: 100 });
          scheduleAutoClear(transferId);
          return;
        }
        // Backpressure via bufferedamountlow event (no setTimeout polling)
        if (channel.bufferedAmount > CHUNK_SIZE * 8) {
          channel.bufferedAmountLowThreshold = CHUNK_SIZE * 2;
          channel.onbufferedamountlow = () => {
            channel.onbufferedamountlow = null;
            sendNextChunk();
          };
          return;
        }
        file.slice(offset, offset + CHUNK_SIZE).arrayBuffer().then((buf) => {
          if (channel.readyState !== "open") return;
          channel.send(buf);
          offset += buf.byteLength;
          updateTransfer(transferId, { progress: Math.min(100, Math.round((offset / file.size) * 100)) });
          sendNextChunk();
        });
      };

      sendNextChunk();
    };

    channel.onerror = () => {
      updateTransfer(transferId, { status: "error" });
      scheduleAutoClear(transferId);
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    signalingRef.current?.({ type: "offer", to: peerId, offer });
  }, [getOrCreatePC, setupDataChannel, addTransfer, updateTransfer, scheduleAutoClear, signalingRef]);

  // ─── Cancel a transfer ────────────────────────────────────────────────────────
  const cancelTransfer = useCallback((transferId) => {
    cancelledRef.current.add(transferId);
    updateTransfer(transferId, { status: "cancelled" });
    scheduleAutoClear(transferId);
  }, [updateTransfer, scheduleAutoClear]);

  // ─── Clear finished transfers ─────────────────────────────────────────────────
  const clearFinished = useCallback(() => {
    setTransfers((prev) =>
      prev.filter((t) => t.status === "transferring" || t.status === "connecting")
    );
  }, []);

  // ─── Shared files management ──────────────────────────────────────────────────
  const setSharedFiles = useCallback((files) => {
    sharedFilesRef.current = new Map(files.map((f) => [f.id, f.file]));
    signalingRef.current?.({
      type: "update-shares",
      files: files.map(({ id, name, size, mimeType }) => ({ id, name, size, mimeType })),
    });
  }, [signalingRef]);

  // ─── Request a file from another peer ────────────────────────────────────────
  const requestFile = useCallback((peerId, peerName, fileId, fileName, fileSize) => {
    const transferId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    addTransfer({
      id: transferId, direction: "incoming",
      peerName, fileName, fileSize,
      progress: 0, status: "connecting", url: null,
    });
    // Pass transferId so owner can echo it back in file-not-found
    signalingRef.current?.({ type: "file-request", to: peerId, fileId, transferId });
  }, [signalingRef, addTransfer]);

  // ─── Signaling message handler ────────────────────────────────────────────────
  const handleSignalingMessage = useCallback(async (msg) => {
    const { type, from, fromName } = msg;

    if (type === "offer") {
      const pc = getOrCreatePC(from, fromName || from);
      await pc.setRemoteDescription(new RTCSessionDescription(msg.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      signalingRef.current?.({ type: "answer", to: from, answer });

    } else if (type === "answer") {
      const pc = pcsRef.current.get(from);
      if (pc) await pc.setRemoteDescription(new RTCSessionDescription(msg.answer));

    } else if (type === "ice-candidate") {
      const pc = pcsRef.current.get(from);
      if (pc && msg.candidate) {
        try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch {}
      }

    } else if (type === "file-request") {
      const file = sharedFilesRef.current.get(msg.fileId);
      if (file) {
        sendFile(from, fromName || "Peer", file);
      } else {
        // File was removed — tell requester immediately so they don't hang
        signalingRef.current?.({ type: "file-not-found", to: from, transferId: msg.transferId });
      }

    } else if (type === "file-not-found") {
      if (msg.transferId) {
        updateTransfer(msg.transferId, { status: "error" });
        scheduleAutoClear(msg.transferId);
      }
    }
  }, [getOrCreatePC, signalingRef, sendFile, updateTransfer, scheduleAutoClear]);

  return {
    handleSignalingMessage,
    sendFile,
    requestFile,
    cancelTransfer,
    clearFinished,
    setSharedFiles,
    transfers,
  };
}
