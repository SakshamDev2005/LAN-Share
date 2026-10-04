import { useRef, useCallback, useState, useEffect } from "react";
import {
  CHUNK_SIZE,
  maybeCompress,
  decompress,
  sendSegment,
  makeSpeedTracker,
  streamCount,
} from "../utils/transferEngine.js";
import { sendViaRelay, createRelayReceiver } from "../utils/wsRelay.js";
import { saveReceivedFile } from "../utils/idb.js";
import { deriveSharedKey, encryptBuffer, decryptBuffer } from "../utils/crypto.js";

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

// When VITE_FORCE_RELAY=true, restrict ICE to TURN-only (useful for testing TURN credentials)
const FORCE_RELAY = import.meta.env?.VITE_FORCE_RELAY === "true";

// ─── Transport classification ─────────────────────────────────────────────────
/**
 * Inspect the active candidate-pair stats to determine how the connection
 * was established: direct LAN, STUN-assisted, TURN-relayed, or unknown.
 */
async function classifyTransport(pc) {
  try {
    const stats = await pc.getStats();
    for (const report of stats.values()) {
      if (report.type === "candidate-pair" && report.state === "succeeded") {
        const local  = stats.get(report.localCandidateId);
        const remote = stats.get(report.remoteCandidateId);
        if (local?.candidateType === "relay" || remote?.candidateType === "relay") return "turn";
        if (local?.candidateType === "srflx" || remote?.candidateType === "srflx") return "stun";
        if (local?.candidateType === "prflx" || remote?.candidateType === "prflx") return "stun";
        return "direct";
      }
    }
  } catch (e) {
    console.warn("[ICE] classifyTransport failed:", e);
  }
  return "unknown";
}

// Auto-clear completed/errored/cancelled transfers after this many ms
const AUTO_CLEAR_MS = 60_000;

// Speed UI tick interval (ms)
const SPEED_TICK_MS = 300;

export function useWebRTC(myId, signalingRef, wsRef, myKeyPair, onIncomingChat) {
  const pcsRef           = useRef(new Map()); // peerId → RTCPeerConnection
  // Receive state, keyed by base transferId (not channel label) so that all
  // parallel segments share the same pre-allocated Uint8Array.
  // Shape: transferId → {
  //   meta, buf: Uint8Array, received: number, streamsLeft: number,
  //   transferId, speedTracker
  // }
  const recvStateRef     = useRef(new Map());

  // ── Per-peer negotiation lock ─────────────────────────────────────────────
  // RTCPeerConnection has a strict signaling state machine: you cannot call
  // setRemoteDescription while a previous offer/answer exchange is still in
  // flight.  When multiple files are sent to the same peer simultaneously each
  // sendPayload call creates data channels on the SAME PC and then tries to
  // createOffer — the second one corrupts the first negotiation.
  //
  // Fix: serialize every offer/answer round-trip through a promise chain keyed
  // by peerId.  Each caller appends to the tail of the chain, so negotiations
  // run one at a time per peer.  Once the PC is fully connected (ICE "connected"
  // / "completed") no new offers are needed — new data channels open directly
  // on the existing connection, so we skip negotiation entirely.
  const negotiationLockRef = useRef(new Map()); // peerId → Promise (tail of chain)
  const sendQueueRef       = useRef(new Map()); // peerId → Promise (tail of transfer queue)
  const pcConnectedRef     = useRef(new Set());  // peerId's whose PC is connected
  const sharedFilesRef   = useRef(new Map()); // fileId → File
  const cancelledRef     = useRef(new Set()); // set of cancelled transferIds
  const peerKeysRef      = useRef(new Map()); // peerId → AES-256-GCM CryptoKey
  const peerTransportRef = useRef(new Map()); // peerId → "direct"|"stun"|"turn"|"relay"|"unknown"
  const myKeyPairRef     = useRef(myKeyPair);  // always current without re-creating callbacks
  const onIncomingChatRef = useRef(onIncomingChat);
  useEffect(() => { myKeyPairRef.current = myKeyPair; }, [myKeyPair]);
  useEffect(() => { onIncomingChatRef.current = onIncomingChat; }, [onIncomingChat]);

  const [transfers, setTransfers] = useState([]);

  const updateTransfer = useCallback((id, patch) =>
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t))), []);

  const addTransfer = useCallback((t) =>
    setTransfers((prev) => [t, ...prev]), []);

  const scheduleAutoClear = useCallback((id) => {
    setTimeout(() => setTransfers((prev) => prev.filter((t) => t.id !== id)), AUTO_CLEAR_MS);
  }, []);

  // ─── E2E key management ────────────────────────────────────────────────────
  /**
   * Derive and cache a shared AES-256-GCM key for peerId.
   * Safe to call multiple times — returns cached key on subsequent calls.
   */
  const ensurePeerKey = useCallback(async (peerId, theirPublicKeyB64) => {
    if (peerKeysRef.current.has(peerId)) return peerKeysRef.current.get(peerId);
    const kp = myKeyPairRef.current;
    if (!kp || !theirPublicKeyB64) return null;
    try {
      const key = await deriveSharedKey(kp.privateKey, theirPublicKeyB64);
      peerKeysRef.current.set(peerId, key);
      return key;
    } catch (e) {
      console.error("[Crypto] Key derivation failed for", peerId, e);
      return null;
    }
  }, []);

  /**
   * Called by App whenever the peer list changes.
   * Pre-derives shared keys so encryption is ready before the next transfer.
   */
  const onPeersUpdated = useCallback(async (peers) => {
    for (const peer of peers) {
      if (peer.publicKeyB64 && !peerKeysRef.current.has(peer.id)) {
        await ensurePeerKey(peer.id, peer.publicKeyB64);
      }
    }
  }, [ensurePeerKey]);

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
    const segIndex   = parts.length >= 4 ? parts[1] : "0";
    const segStart   = parts.length >= 4 ? parseInt(parts[2], 10) : 0;
    let segEnd       = parts.length >= 4 ? parseInt(parts[3], 10) : null;

    let segReceived = 0;

    channel.onclose = () => {
      const state = recvStateRef.current.get(transferId);
      if (!state) return; // already finalised — normal close
      // Only error if this segment closed before the full transfer completed
      if (state.received < state.meta.transferSize && !cancelledRef.current.has(transferId)) {
        // Decrement live stream count; only error when ALL streams are gone
        state.streamsLeft = Math.max(0, state.streamsLeft - 1);
        if (state.streamsLeft <= 0) {
          updateTransfer(transferId, { status: "error" });
          scheduleAutoClear(transferId);
          recvStateRef.current.delete(transferId);
        }
      }
    };

    channel.onmessage = async (event) => {
      try {
      if (typeof event.data === "string") {
        // ── Metadata packet ──────────────────────────────────────────────────
        const meta = JSON.parse(event.data);
        if (meta.type !== "file-meta") return;

        if (!recvStateRef.current.has(transferId)) {
          // First segment to arrive — initialise shared receive state
          const speedTracker = makeSpeedTracker();
          recvStateRef.current.set(transferId, {
            meta,
            // Pre-allocate for the WIRE size (encrypted+compressed or raw)
            buf: new Uint8Array(meta.transferSize),
            received: 0,
            streamsLeft: meta.numStreams ?? 1,
            segmentsDone: new Set(),
            transferId,
            speedTracker,
            peerId,  // ← needed to look up shared key on completion
          });
          addTransfer({
            id: transferId, direction: "incoming",
            peerName, fileName: meta.name,
            fileSize: meta.size,           // original (decompressed) size for UI
            progress: 0, status: "transferring", url: null, pendingSave: false,
            speed: 0,
            encrypted: meta.encrypted ?? false,
            _peerId: peerId,
          });
          if (segEnd === null) segEnd = meta.transferSize;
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
        const segmentSize = segEnd - segStart;
        if (segReceived + chunk.byteLength > segmentSize) {
          throw new Error("received data beyond segment boundary");
        }
        // Write chunk at its absolute byte offset (segStart + bytes-so-far-in-this-seg)
        state.buf.set(chunk, segStart + segReceived);
        segReceived   += chunk.byteLength;
        state.received += chunk.byteLength;
        state.speedTracker.record(chunk.byteLength);

        // Progress based on wire bytes received vs total wire size
        const progress = Math.min(100, Math.round((state.received / state.meta.transferSize) * 100));
        updateTransfer(transferId, { progress });

        if (segReceived === segmentSize) {
          state.segmentsDone.add(segIndex);
        }

        // Complete only after every declared segment has delivered its exact range.
        if (state.segmentsDone.size >= (state.meta.numStreams ?? 1) && state.received === state.meta.transferSize) {
          recvStateRef.current.delete(transferId);

          let finalBuffer = state.buf.buffer;

          // ── Step A: Decrypt (AES-256-GCM) ────────────────────────────────
          if (state.meta.encrypted) {
            updateTransfer(transferId, { status: "decrypting" });
            const sharedKey = peerKeysRef.current.get(state.peerId);
            if (!sharedKey) {
              console.error("[Crypto] No shared key for peer", state.peerId, "— cannot decrypt");
              updateTransfer(transferId, { status: "error" });
              scheduleAutoClear(transferId);
              return;
            }
            try {
              finalBuffer = await decryptBuffer(finalBuffer, state.meta.ivB64, sharedKey);
            } catch (e) {
              console.error("[Crypto] Decryption failed (tampered data?)", e);
              updateTransfer(transferId, { status: "error" });
              scheduleAutoClear(transferId);
              return;
            }
          }

          // ── Step B: Decompress ─────────────────────────────────────────
          if (state.meta.compressed) {
            try {
              finalBuffer = await decompress(finalBuffer);
            } catch {
              updateTransfer(transferId, { status: "error" });
              scheduleAutoClear(transferId);
              return;
            }
          }

          if (state.meta.payloadType === "clipboard" || state.meta.payloadType === "text" || state.meta.payloadType === "link" || state.meta.payloadType === "chat") {
            const text = new TextDecoder().decode(finalBuffer);
            updateTransfer(transferId, { 
              status: "done", progress: 100, textData: text, payloadType: state.meta.payloadType, speed: 0 
            });
            if (state.meta.payloadType === "chat") {
              onIncomingChatRef.current?.({
                id: transferId,
                peerId: state.peerId,
                peerName,
                text,
              });
            }
            scheduleAutoClear(transferId);
          } else {
            const blob = new Blob([finalBuffer], { type: state.meta.mimeType });
            const url  = URL.createObjectURL(blob);
            updateTransfer(transferId, { 
              status: "done", progress: 100, url, pendingSave: true, speed: 0, payloadType: state.meta.payloadType || "file"
            });
            scheduleAutoClear(transferId);
            // ── Persist to IndexedDB for offline re-download ──
            saveReceivedFile({
              id: transferId,
              fileName: state.meta.name,
              mimeType: state.meta.mimeType,
              blob,
            }).catch(() => {/* IDB errors are non-fatal */});
          }
        } // end else (binary chunk)
      }
      } catch (err) {
        console.error("[WebRTC] Unhandled error in channel.onmessage:", err);
        const state = recvStateRef.current.get(transferId);
        if (state) {
          updateTransfer(transferId, { status: "error" });
          scheduleAutoClear(transferId);
          recvStateRef.current.delete(transferId);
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

    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      ...(FORCE_RELAY ? { iceTransportPolicy: "relay" } : {}),
    });
    pcsRef.current.set(peerId, pc);

    // ── ICE gathering timeout: 15s max ────────────────────────────────────────
    // If the browser hasn't finished gathering candidates within 15s, log a
    // warning and let the connection proceed with whatever candidates exist.
    const gatheringTimer = setTimeout(() => {
      if (pc.iceGatheringState !== "complete") {
        console.warn(`[ICE] Gathering timeout for peer ${peerId} — proceeding with partial candidates`);
      }
    }, 15_000);

    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") clearTimeout(gatheringTimer);
    };

    // ── ICE candidate forwarding ──────────────────────────────────────────────
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signalingRef.current?.({ type: "ice-candidate", to: peerId, candidate });
    };

    // ── Incoming data channels (receiver side) ────────────────────────────────
    pc.ondatachannel = ({ channel }) => setupDataChannel(channel, peerId, peerName);

    // ── ICE connection state: failure recovery + transport classification ─────
    let iceRestartTimer = null;

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;

      if (state === "failed") {
        // Attempt ICE restart first
        console.warn(`[ICE] Connection failed for peer ${peerId} — attempting restartIce()`);
        try { pc.restartIce(); } catch (e) { console.warn("[ICE] restartIce() not supported:", e); }

        // If still failed after 10s, clean up and fall back to WS relay
        iceRestartTimer = setTimeout(() => {
          if (pc.iceConnectionState === "failed") {
            console.warn(`[ICE] Recovery timed out for peer ${peerId} — falling back to WS relay`);
            pcsRef.current.delete(peerId);
            clearTimeout(gatheringTimer);
            pc.close();

            // Mark any in-progress transfers for this peer as errored
            setTransfers((prev) =>
              prev.map((t) => {
                if (
                  t.peerName === peerName &&
                  (t.status === "transferring" || t.status === "connecting")
                ) {
                  scheduleAutoClear(t.id);
                  return { ...t, status: "error" };
                }
                return t;
              })
            );
          }
        }, 10_000);
      }

      if (state === "connected" || state === "completed") {
        // Clear any pending restart timer — connection recovered
        if (iceRestartTimer) { clearTimeout(iceRestartTimer); iceRestartTimer = null; }

        // Mark this PC as fully connected — subsequent sendPayload calls for
        // the same peer can skip offer/answer and open data channels directly.
        pcConnectedRef.current.add(peerId);

        // Classify the transport type and cache it
        classifyTransport(pc).then((type) => {
          peerTransportRef.current.set(peerId, type);
          console.info(`[ICE] Transport for peer ${peerId}: ${type}`);
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) {
        pcsRef.current.delete(peerId);
        pcConnectedRef.current.delete(peerId);
        negotiationLockRef.current.delete(peerId);
        clearTimeout(gatheringTimer);
        if (iceRestartTimer) clearTimeout(iceRestartTimer);
      }
    };

    return pc;
  }, [setupDataChannel, signalingRef, scheduleAutoClear]);

  // ─── Core payload sender (Files, Text, Links, Clipboard) ────────────────────────
  const sendPayloadNow = useCallback(async (peerId, peerName, payload, existingTransferId) => {
    // payload: { type: "file"|"text"|"link"|"clipboard", name: string, data: File|string }
    const transferId = existingTransferId || `send-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const speedTracker = makeSpeedTracker();

    const isFile = payload.type === "file";
    const fileName = isFile ? payload.data.name : payload.name;
    
    // We must encode strings to get the true byte size
    const stringBytes = !isFile ? new TextEncoder().encode(payload.data) : null;
    const fileSize = isFile ? payload.data.size : stringBytes.byteLength;
    const mimeType = isFile ? (payload.data.type || "application/octet-stream") : "text/plain";

    if (!existingTransferId) {
      addTransfer({
        id: transferId, direction: "outgoing",
        peerName, fileName, fileSize,
        progress: 0, status: "connecting", url: null, speed: 0,
        payloadType: payload.type,
        transport: peerTransportRef.current.get(peerId) ?? "unknown",
        _speedTracker: speedTracker, // store ref for speed UI tick
        _peerId: peerId,
      });
    } else {
      // Reusing an existing transfer entry (e.g. file-request flow):
      // update it with outgoing metadata so cancellation can find the peer
      updateTransfer(transferId, {
        status: "connecting",
        _speedTracker: speedTracker,
        _peerId: peerId,
      });
    }

    // ── 1. Full file read-ahead (opt 5) ─────────────────────────────────────
    // Reads the whole file into RAM once; all slices are O(1) ArrayBuffer.slice()
    let rawBuffer;
    try {
      if (isFile) {
        rawBuffer = await payload.data.arrayBuffer();
      } else {
        rawBuffer = stringBytes.buffer;
      }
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

    // ── 2. gzip compression ───────────────────────────────────────────────────────────
    const { data: compressedBuffer, compressed } =
      await maybeCompress(rawBuffer, fileName, mimeType);

    // ── 3. AES-256-GCM encryption ───────────────────────────────────────────────────
    updateTransfer(transferId, { status: "encrypting" });
    const sharedKey = peerKeysRef.current.get(peerId)
      ?? await ensurePeerKey(peerId, null); // returns null if no key — fallback to unencrypted
    let wireBuffer = compressedBuffer;
    let encrypted  = false;
    let ivB64      = null;

    if (sharedKey) {
      try {
        const result = await encryptBuffer(compressedBuffer, sharedKey);
        wireBuffer = result.ciphertext;
        ivB64      = result.ivB64;
        encrypted  = true;
      } catch (e) {
        console.warn("[Crypto] Encryption failed, sending unencrypted:", e);
        wireBuffer = compressedBuffer;
      }
    } else {
      console.warn("[Crypto] No shared key for", peerId, "— sending unencrypted");
    }

    const wireSize = wireBuffer.byteLength;

    // ── 4. Parallel streams ─────────────────────────────────────────────────────────────
    const transport = peerTransportRef.current.get(peerId) ?? "unknown";
    const nStreams = streamCount(wireSize, transport);
    const segSize  = Math.ceil(wireSize / nStreams);

    const pc = getOrCreatePC(peerId, peerName);

    // Meta object is the same for every segment; receivers key on transferId
    const meta = {
      type:         "file-meta",
      payloadType:  payload.type,
      name:         fileName,
      mimeType:     mimeType,
      size:         fileSize,           // original (decompressed) size
      transferSize: wireSize,           // wire (possibly compressed) size
      compressed,
      encrypted,
      ivB64,
      numStreams:   nStreams,
      totalChunks:  Math.ceil(wireSize / CHUNK_SIZE),
    };

    let totalSent   = 0;
    let doneStreams  = 0;
    let errored      = false;

    updateTransfer(transferId, {
      status: "transferring",
      transport: peerTransportRef.current.get(peerId) ?? "unknown",
    });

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

          // A data channel can only open after the peer connection is usable.
          // Mark it connected here so the next queued transfer reuses this
          // connection instead of starting a competing offer immediately.
          pcConnectedRef.current.add(peerId);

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

    // ── 5. Serialize WebRTC negotiation per peer ─────────────────────────────
    // Multiple simultaneous sendPayload calls share the same RTCPeerConnection.
    // If two offers are created in parallel, setRemoteDescription fails for the
    // second one because the signaling state machine is mid-negotiation.
    //
    // Fix: chain each offer/answer onto a per-peer promise tail.
    // Once the PC is already connected, skip offer/answer entirely — new data
    // channels open on the existing connection without re-negotiation.
    let rtcFailed = false;

    const negotiate = async () => {
      // If the PC is already connected, channels will open without a new offer.
      if (pcConnectedRef.current.has(peerId)) {
        const results = await Promise.allSettled(channelPromises);
        rtcFailed = results.every((r) => r.status === "rejected");
        return;
      }

      // Not yet connected — create an offer, wait for the answer, then wait
      // for channels. Any subsequent negotiate() call for the same peer waits
      // on this promise before starting its own offer/answer exchange.
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        signalingRef.current?.({ type: "offer", to: peerId, offer });
        const results = await Promise.allSettled(channelPromises);
        rtcFailed = results.every((r) => r.status === "rejected");
      } catch {
        rtcFailed = true;
      }
    };

    // Append to the per-peer negotiation chain so calls run sequentially.
    const prev = negotiationLockRef.current.get(peerId) ?? Promise.resolve();
    const next = prev.then(negotiate).catch(() => { rtcFailed = true; });
    negotiationLockRef.current.set(peerId, next);
    await next;

    // ── WS relay fallback ─────────────────────────────────────────────────────
    // If every WebRTC stream failed AND we have an open WS, relay the file.
    if (rtcFailed && wsRef?.current?.readyState === WebSocket.OPEN) {
      updateTransfer(transferId, { status: "transferring", transport: "relay" });
      const speedTracker2 = makeSpeedTracker();
      let relaySent = 0;
      sendViaRelay({
        ws:          wsRef.current,
        peerId,
        transferId,
        fileName,
        mimeType,
        fileSize,
        payloadType: payload.type,
        buffer:      wireBuffer,
        compressed,
        encrypted,
        ivB64,
        isCancelled: () => cancelledRef.current.has(transferId),
        speedTracker: speedTracker2,
        onProgress: (bytes) => {
          relaySent += bytes;
          const progress = Math.min(100, Math.round((relaySent / wireSize) * 100));
          updateTransfer(transferId, { progress });
        },
        onDone: () => {
          updateTransfer(transferId, { status: "done", progress: 100, speed: 0 });
          scheduleAutoClear(transferId);
        },
        onError: () => {
          updateTransfer(transferId, { status: "error" });
          scheduleAutoClear(transferId);
        },
      });
      return; // relay handles completion
    }

    if (rtcFailed && !errored) {
      errored = true;
      updateTransfer(transferId, { status: "error" });
      scheduleAutoClear(transferId);
    }
  }, [getOrCreatePC, setupDataChannel, addTransfer, updateTransfer, scheduleAutoClear, signalingRef]);

  // Serialize complete outbound transfers per peer. This keeps multiple files
  // selected together (or requested while a push is active) from sharing the
  // same negotiation/data-channel window.
  const sendPayload = useCallback((peerId, peerName, payload, existingTransferId) => {
    const previous = sendQueueRef.current.get(peerId) ?? Promise.resolve();
    const current = previous
      .catch((error) => {
        console.error("[WebRTC] Queued transfer failed:", error);
      })
      .then(() => sendPayloadNow(peerId, peerName, payload, existingTransferId));

    sendQueueRef.current.set(peerId, current);
    current.finally(() => {
      if (sendQueueRef.current.get(peerId) === current) {
        sendQueueRef.current.delete(peerId);
      }
    }).catch(() => {
      // The transfer itself reports its failure in the transfer list.
    });
    return current;
  }, [sendPayloadNow]);

  // ─── WebSocket relay receiver ─────────────────────────────────────────────
  // Handles relay-meta / relay-chunk signaling messages and binary frames.
  const relayReceiverRef = useRef(null);

  useEffect(() => {
    const receiver = createRelayReceiver({
      onMeta: ({ transferId, fileName, mimeType, fileSize, from, fromName }) => {
        addTransfer({
          id: transferId,
          direction: "incoming",
          peerName: fromName || from || "Relay",
          fileName,
          fileSize,
          progress: 0,
          status: "transferring",
          url: null,
          pendingSave: false,
          speed: 0,
          transport: "relay",
          _peerId: from,
        });
      },
      onChunk: ({ transferId, total, data: _data }) => {
        // Progress is updated inside createRelayReceiver via onComplete's buffer check
      },
      onComplete: async ({ transferId, buffer, meta }) => {
        let finalBuffer = buffer;

        // ── Step A: Decrypt (AES-256-GCM) ─────────────────────────────────
        if (meta.encrypted && meta.ivB64) {
          const sharedKey = peerKeysRef.current.get(meta.from);
          if (!sharedKey) {
            console.error("[Crypto] No shared key for relay peer", meta.from, "— cannot decrypt");
            updateTransfer(transferId, { status: "error" });
            scheduleAutoClear(transferId);
            return;
          }
          try {
            finalBuffer = await decryptBuffer(finalBuffer, meta.ivB64, sharedKey);
          } catch (e) {
            console.error("[Crypto] Relay decryption failed (tampered data?)", e);
            updateTransfer(transferId, { status: "error" });
            scheduleAutoClear(transferId);
            return;
          }
        }

        // ── Step B: Decompress ─────────────────────────────────────────────
        if (meta.compressed) {
          try { finalBuffer = await decompress(finalBuffer); } catch {
            updateTransfer(transferId, { status: "error" });
            scheduleAutoClear(transferId);
            return;
          }
        }

        if (meta.payloadType === "clipboard" || meta.payloadType === "text" || meta.payloadType === "link" || meta.payloadType === "chat") {
          const text = new TextDecoder().decode(finalBuffer);
          updateTransfer(transferId, { 
            status: "done", progress: 100, textData: text, payloadType: meta.payloadType, speed: 0 
          });
          if (meta.payloadType === "chat") {
            onIncomingChatRef.current?.({
              id: transferId,
              peerId: meta.from,
              peerName: meta.fromName || meta.from || "Peer",
              text,
            });
          }
          scheduleAutoClear(transferId);
        } else {
          const blob = new Blob([finalBuffer], { type: meta.mimeType });
          const url  = URL.createObjectURL(blob);
          updateTransfer(transferId, { status: "done", progress: 100, url, pendingSave: true, speed: 0, payloadType: meta.payloadType || "file" });
          scheduleAutoClear(transferId);
          saveReceivedFile({ id: transferId, fileName: meta.fileName, mimeType: meta.mimeType, blob })
            .catch(() => {});
        }
      },
      onError: (transferId) => {
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
      },
    });
    relayReceiverRef.current = receiver;
  }, [addTransfer, updateTransfer, scheduleAutoClear]);

  // ── Binary WS frame handler (relay) ───────────────────────────────────────
  const handleBinaryMessage = useCallback((data) => {
    relayReceiverRef.current?.handleBinaryFrame?.(data);
  }, []);

  // ─── Cancel a transfer ───────────────────────────────────────────────────────
  const cancelTransfer = useCallback((transferId) => {
    cancelledRef.current.add(transferId);
    updateTransfer(transferId, { status: "cancelled" });
    scheduleAutoClear(transferId);

    // Notify the remote peer about the cancellation
    setTransfers((prev) => {
      const t = prev.find((x) => x.id === transferId);
      if (t && t._peerId) {
        signalingRef.current?.({ type: "relay-cancel", to: t._peerId, transferId });
      }
      return prev; // no mutation needed
    });

    // Clean up receive state if we were receiving
    recvStateRef.current.delete(transferId);
  }, [updateTransfer, scheduleAutoClear, signalingRef]);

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

    // ── Relay-meta: incoming relay transfer metadata ──────────────────────────
    if (type === "relay-meta" || type === "relay-chunk") {
      relayReceiverRef.current?.handleRelayMessage({ ...msg, from, fromName });
      return;
    }

    if (type === "offer") {
      const pc = getOrCreatePC(from, fromName || from);

      // Serialize offer handling through the same per-peer lock used on the
      // sender side. Without this, two rapid offers from the same peer
      // (e.g. a file-request response racing an incoming push) can collide on
      // setRemoteDescription and leave the PC in a broken signaling state.
      const handleOffer = async () => {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        signalingRef.current?.({ type: "answer", to: from, answer });
      };

      const prev = negotiationLockRef.current.get(from) ?? Promise.resolve();
      const next = prev.then(handleOffer).catch((e) => {
        console.error("[WebRTC] offer handling failed for", from, e);
      });
      negotiationLockRef.current.set(from, next);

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
        sendPayload(from, fromName || "Peer", { type: "file", data: file }, msg.transferId);
      } else {
        signalingRef.current?.({ type: "file-not-found", to: from, transferId: msg.transferId });
      }

    } else if (type === "relay-cancel") {
      if (msg.transferId) {
        cancelledRef.current.add(msg.transferId);
        updateTransfer(msg.transferId, { status: "cancelled" });
        scheduleAutoClear(msg.transferId);
        recvStateRef.current.delete(msg.transferId);
      }

    } else if (type === "file-not-found") {
      if (msg.transferId) {
        updateTransfer(msg.transferId, { status: "error" });
        scheduleAutoClear(msg.transferId);
      }
    }
  }, [getOrCreatePC, signalingRef, sendPayload, updateTransfer, scheduleAutoClear]);

  return {
    handleSignalingMessage,
    handleBinaryMessage,
    sendPayload,
    requestFile,
    cancelTransfer,
    clearFinished,
    setSharedFiles,
    onPeersUpdated,
    transfers,
  };
}
