import { useRef, useCallback, useState, useEffect } from "react";
import {
  CHUNK_SIZE,
  maybeCompress,
  decompress,
  sendSegment,
  makeSpeedTracker,
  streamCount,
} from "../utils/transferEngine.js";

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
    { urls: "turn:openrelay.metered.ca:80",   username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443",  username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turns:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  ]),
];

// Auto-clear completed/errored/cancelled transfers after this many ms
const AUTO_CLEAR_MS = 60_000;

// Speed UI tick interval (ms)
const SPEED_TICK_MS = 300;

export function useWebRTC(myId, signalingRef) {
  const pcsRef          = useRef(new Map()); // peerId → RTCPeerConnection
  // Receive state, keyed by base transferId (not channel label) so that all
  // parallel segments share the same pre-allocated Uint8Array.
  // Shape: transferId → {
  //   meta, buf: Uint8Array, received: number, streamsLeft: number,
  //   transferId, speedTracker
  // }
  const recvStateRef    = useRef(new Map());
  const sharedFilesRef  = useRef(new Map()); // fileId → File
  const cancelledRef    = useRef(new Set()); // set of cancelled transferIds

  const [transfers, setTransfers] = useState([]);

  const updateTransfer = useCallback((id, patch) =>
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t))), []);

  const addTransfer = useCallback((t) =>
    setTransfers((prev) => [t, ...prev]), []);

  const scheduleAutoClear = useCallback((id) => {
    setTimeout(() => setTransfers((prev) => prev.filter((t) => t.id !== id)), AUTO_CLEAR_MS);
  }, []);

  // ─── Speed UI tick ────────────────────────────────────────────────────────────
  // Every SPEED_TICK_MS we read all active trackers and push speed into state.
  useEffect(() => {
    const interval = setInterval(() => {
      setTransfers((prev) => {
        let anyActive = false;
        const next = prev.map((t) => {
          if (t.status !== "transferring") return t;
          anyActive = true;
          const state = recvStateRef.current.get(t.id);
          const speed = state?.speedTracker?.getSpeed() ?? t._speedTracker?.getSpeed() ?? 0;
          return speed !== t.speed ? { ...t, speed } : t;
        });
        return anyActive ? next : prev;
      });
    }, SPEED_TICK_MS);
    return () => clearInterval(interval);
  }, []);

  // ─── Single-channel receiver setup ──────────────────────────────────────────
  // For a parallel transfer, each segment arrives on its own channel.
  // The channel label encodes: "<transferId>:<segIndex>:<segStart>:<segEnd>"
  // For backwards-compatible single-stream sends the label is just transferId.
  const setupDataChannel = useCallback((channel, peerId, peerName) => {
    channel.binaryType = "arraybuffer";

    // Parse label
    const parts = channel.label.split(":");
    const transferId = parts[0];
    const segStart   = parts.length >= 4 ? parseInt(parts[2], 10) : 0;
    // segEnd will be overridden by meta.size for single-stream

    let segReceived = 0;

    channel.onclose = () => {
      const state = recvStateRef.current.get(transferId);
      if (!state) return;
      // Only fail if this segment didn't finish and transfer isn't done yet
      if (state.streamsLeft > 0 && state.received < state.meta.transferSize) {
        if (!cancelledRef.current.has(transferId)) {
          updateTransfer(transferId, { status: "error" });
          scheduleAutoClear(transferId);
          recvStateRef.current.delete(transferId);
        }
      }
    };

    channel.onmessage = async (event) => {
      if (typeof event.data === "string") {
        // ── Metadata packet ──────────────────────────────────────────────────
        const meta = JSON.parse(event.data);
        if (meta.type !== "file-meta") return;

        if (!recvStateRef.current.has(transferId)) {
          // First segment to arrive — initialise shared receive state
          const speedTracker = makeSpeedTracker();
          recvStateRef.current.set(transferId, {
            meta,
            // Pre-allocate for the WIRE size (compressed or raw)
            buf: new Uint8Array(meta.transferSize),
            received: 0,
            streamsLeft: meta.numStreams ?? 1,
            transferId,
            speedTracker,
          });
          addTransfer({
            id: transferId, direction: "incoming",
            peerName, fileName: meta.name,
            fileSize: meta.size,           // original (decompressed) size for UI
            progress: 0, status: "transferring", url: null, pendingSave: false,
            speed: 0,
          });
        }
      } else {
        // ── Data chunk ───────────────────────────────────────────────────────
        const state = recvStateRef.current.get(transferId);
        if (!state) return;

        if (cancelledRef.current.has(transferId)) {
          recvStateRef.current.delete(transferId);
          return;
        }

        const chunk = new Uint8Array(event.data);
        // Write chunk at its absolute byte offset (segStart + bytes-so-far-in-this-seg)
        state.buf.set(chunk, segStart + segReceived);
        segReceived   += chunk.byteLength;
        state.received += chunk.byteLength;
        state.speedTracker.record(chunk.byteLength);

        // Progress based on wire bytes received vs total wire size
        const progress = Math.min(100, Math.round((state.received / state.meta.transferSize) * 100));
        updateTransfer(transferId, { progress });

        // Segment done?
        if (state.received >= state.meta.transferSize) {
          state.streamsLeft = 0; // all segments accounted for
          recvStateRef.current.delete(transferId);

          let finalBuffer = state.buf.buffer;
          if (state.meta.compressed) {
            try {
              finalBuffer = await decompress(finalBuffer);
            } catch {
              updateTransfer(transferId, { status: "error" });
              scheduleAutoClear(transferId);
              return;
            }
          }

          const blob = new Blob([finalBuffer], { type: state.meta.mimeType });
          const url  = URL.createObjectURL(blob);
          updateTransfer(transferId, { status: "done", progress: 100, url, pendingSave: true, speed: 0 });
          scheduleAutoClear(transferId);
        }
      }
    };

    channel.onerror = () => {
      const state = recvStateRef.current.get(transferId);
      if (state) {
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
        recvStateRef.current.delete(transferId);
      }
    };
  }, [addTransfer, updateTransfer, scheduleAutoClear]);

  // ─── RTCPeerConnection factory ───────────────────────────────────────────────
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

  // ─── Core file sender ────────────────────────────────────────────────────────
  const sendFile = useCallback(async (peerId, peerName, file) => {
    const transferId = `send-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const speedTracker = makeSpeedTracker();

    addTransfer({
      id: transferId, direction: "outgoing",
      peerName, fileName: file.name, fileSize: file.size,
      progress: 0, status: "connecting", url: null, speed: 0,
      _speedTracker: speedTracker, // store ref for speed UI tick
    });

    // ── 1. Full file read-ahead (opt 5) ─────────────────────────────────────
    // Reads the whole file into RAM once; all slices are O(1) ArrayBuffer.slice()
    let rawBuffer;
    try {
      rawBuffer = await file.arrayBuffer();
    } catch {
      updateTransfer(transferId, { status: "error" });
      scheduleAutoClear(transferId);
      return;
    }

    if (cancelledRef.current.has(transferId)) {
      updateTransfer(transferId, { status: "cancelled" });
      scheduleAutoClear(transferId);
      return;
    }

    // ── 2. gzip compression (opt 2) ─────────────────────────────────────────
    const { data: wireBuffer, compressed } =
      await maybeCompress(rawBuffer, file.name, file.type || "application/octet-stream");

    const wireSize = wireBuffer.byteLength;

    // ── 3. Parallel streams (opt 1, aria2 style) ────────────────────────────
    const nStreams = streamCount(wireSize);
    const segSize  = Math.ceil(wireSize / nStreams);

    const pc = getOrCreatePC(peerId, peerName);

    // Meta object is the same for every segment; receivers key on transferId
    const meta = {
      type:         "file-meta",
      name:         file.name,
      mimeType:     file.type || "application/octet-stream",
      size:         file.size,          // original (decompressed) size
      transferSize: wireSize,           // wire (possibly compressed) size
      compressed,
      numStreams:   nStreams,
      totalChunks:  Math.ceil(wireSize / CHUNK_SIZE),
    };

    let totalSent   = 0;
    let doneStreams  = 0;
    let errored      = false;

    updateTransfer(transferId, { status: "transferring" });

    // Open N channels in parallel
    const channelPromises = Array.from({ length: nStreams }, (_, i) => {
      return new Promise((resolve, reject) => {
        const segStart = i * segSize;
        const segEnd   = Math.min(segStart + segSize, wireSize);
        // Label encodes segment info so receiver can write at correct offset
        const label    = `${transferId}:${i}:${segStart}:${segEnd}`;
        const channel  = pc.createDataChannel(label, { ordered: true });
        setupDataChannel(channel, peerId, peerName);

        channel.onopen = () => {
          if (cancelledRef.current.has(transferId)) {
            channel.close();
            updateTransfer(transferId, { status: "cancelled" });
            scheduleAutoClear(transferId);
            reject(new Error("cancelled"));
            return;
          }

          // Send metadata first
          channel.send(JSON.stringify(meta));

          // ── Event-driven segment send (opt 3) ──
          sendSegment(channel, wireBuffer, segStart, segEnd, {
            isCancelled: () => cancelledRef.current.has(transferId),
            speedTracker,
            onProgress: (bytes) => {
              totalSent += bytes;
              const progress = Math.min(100, Math.round((totalSent / wireSize) * 100));
              updateTransfer(transferId, { progress });
            },
            onDone: () => {
              channel.close();
              doneStreams++;
              if (doneStreams === nStreams && !errored) {
                updateTransfer(transferId, { status: "done", progress: 100, speed: 0 });
                scheduleAutoClear(transferId);
                resolve();
              }
            },
            onError: (err) => {
              if (!errored) {
                errored = true;
                updateTransfer(transferId, { status: "error" });
                scheduleAutoClear(transferId);
              }
              reject(err);
            },
          });
        };

        channel.onerror = () => {
          if (!errored) {
            errored = true;
            updateTransfer(transferId, { status: "error" });
            scheduleAutoClear(transferId);
          }
          reject(new Error("channel error"));
        };
      });
    });

    // Kick off WebRTC negotiation (parallel with channel setup)
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      signalingRef.current?.({ type: "offer", to: peerId, offer });
      // Channel promises resolve/reject independently; we don't need to await them here
      Promise.allSettled(channelPromises); // suppress unhandled-rejection warning
    } catch {
      if (!errored) {
        errored = true;
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
      }
    }
  }, [getOrCreatePC, setupDataChannel, addTransfer, updateTransfer, scheduleAutoClear, signalingRef]);

  // ─── Cancel a transfer ───────────────────────────────────────────────────────
  const cancelTransfer = useCallback((transferId) => {
    cancelledRef.current.add(transferId);
    updateTransfer(transferId, { status: "cancelled" });
    scheduleAutoClear(transferId);
  }, [updateTransfer, scheduleAutoClear]);

  // ─── Clear finished transfers ────────────────────────────────────────────────
  const clearFinished = useCallback(() => {
    setTransfers((prev) =>
      prev.filter((t) => t.status === "transferring" || t.status === "connecting")
    );
  }, []);

  // ─── Shared files management ─────────────────────────────────────────────────
  const setSharedFiles = useCallback((files) => {
    sharedFilesRef.current = new Map(files.map((f) => [f.id, f.file]));
    signalingRef.current?.({
      type: "update-shares",
      files: files.map(({ id, name, size, mimeType }) => ({ id, name, size, mimeType })),
    });
  }, [signalingRef]);

  // ─── Request a file from another peer ───────────────────────────────────────
  const requestFile = useCallback((peerId, peerName, fileId, fileName, fileSize) => {
    const transferId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    addTransfer({
      id: transferId, direction: "incoming",
      peerName, fileName, fileSize,
      progress: 0, status: "connecting", url: null, speed: 0,
    });
    signalingRef.current?.({ type: "file-request", to: peerId, fileId, transferId });
  }, [signalingRef, addTransfer]);

  // ─── Signaling message handler ───────────────────────────────────────────────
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
