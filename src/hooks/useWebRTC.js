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
import { deriveSharedKey, encryptBuffer, decryptBuffer, sha256Buffer } from "../utils/crypto.js";
import { getIceServers, invalidateTurnCache } from "../utils/turnCredentials.js";
import { onNetworkChange, showTransferNotification, isNative } from "../utils/capacitor.js";
import { acquireWakeLock, releaseWakeLock } from "../utils/wakeLock.js";
import { isDiskStreamSupported, openDiskStream } from "../utils/diskStream.js";

// When VITE_FORCE_RELAY=true, restrict ICE to TURN-only (useful for testing TURN credentials)
const FORCE_RELAY = import.meta.env?.VITE_FORCE_RELAY === "true";

// Auto-clear completed/errored/cancelled transfers after this many ms
const AUTO_CLEAR_MS = 60_000;

// Speed UI tick interval (ms)
const SPEED_TICK_MS = 300;

// Large-file streaming threshold: files above this are read in slices instead
// of a single arrayBuffer() call, keeping peak RAM usage bounded.
const STREAMING_THRESHOLD = 256 * 1024 * 1024; // 256 MB

// ─── Transport classification ─────────────────────────────────────────────────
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

// ─── Streaming file read helpers ──────────────────────────────────────────────

/**
 * Read a File in fixed-size slices without loading the whole thing into RAM.
 * Returns an AsyncGenerator that yields ArrayBuffer chunks of `sliceSize` bytes.
 */
async function* readFileInSlices(file, sliceSize = CHUNK_SIZE) {
  let offset = 0;
  while (offset < file.size) {
    const slice = file.slice(offset, offset + sliceSize);
    yield await slice.arrayBuffer();
    offset += sliceSize;
  }
}

/**
 * Read an entire File into a single ArrayBuffer.
 * Used for files below STREAMING_THRESHOLD and for text/clipboard payloads.
 */
async function readFileBuffer(file) {
  return file.arrayBuffer();
}

export function useWebRTC(myId, signalingRef, wsRef, myKeyPair, onIncomingChat) {
  const pcsRef             = useRef(new Map()); // peerId → RTCPeerConnection
  const recvStateRef       = useRef(new Map()); // transferId → receive state
  const negotiationLockRef = useRef(new Map()); // peerId → Promise tail
  const sendQueueRef       = useRef(new Map()); // peerId → Promise tail
  const pcConnectedRef     = useRef(new Set());
  const sharedFilesRef     = useRef(new Map()); // fileId → File
  const cancelledRef       = useRef(new Set());
  const peerKeysRef        = useRef(new Map()); // peerId → AES-256-GCM CryptoKey
  const peerTransportRef   = useRef(new Map()); // peerId → transport string
  const myKeyPairRef       = useRef(myKeyPair);
  const onIncomingChatRef  = useRef(onIncomingChat);
  // Tracks how many transfers are currently active so the wake lock is held
  // for the full duration of overlapping transfers.
  const activeTransferCountRef = useRef(0);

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

  const onPeersUpdated = useCallback(async (peers) => {
    for (const peer of peers) {
      if (peer.publicKeyB64 && !peerKeysRef.current.has(peer.id)) {
        await ensurePeerKey(peer.id, peer.publicKeyB64);
      }
    }
  }, [ensurePeerKey]);

  // ─── Speed UI tick ─────────────────────────────────────────────────────────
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

  // ─── Capacitor network-change → ICE restart ───────────────────────────────
  // On Android, switching between Wi-Fi and mobile data invalidates all ICE
  // candidates. We detect this via onNetworkChange and restart every active PC.
  // invalidateTurnCache() forces a fresh credential fetch on the next connection.
  useEffect(() => {
    const cleanup = onNetworkChange(({ connected, connectionType }) => {
      if (!connected) return; // went offline — wait for reconnection

      console.info(`[Network] Change detected on ${isNative() ? "native" : "web"}: ${connectionType} — restarting ICE`);
      invalidateTurnCache();

      for (const [peerId, pc] of pcsRef.current) {
        try {
          pc.restartIce();
          console.info(`[ICE] Restarted for peer ${peerId} after network change`);
        } catch (e) {
          console.warn(`[ICE] restartIce() failed for peer ${peerId}:`, e);
        }
      }
    });
    return cleanup;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setupDataChannel = useCallback((channel, peerId, peerName) => {
    channel.binaryType = "arraybuffer";

    const parts      = channel.label.split(":");
    const transferId = parts[0];
    const segIndex   = parts.length >= 4 ? parts[1] : "0";
    const segStart   = parts.length >= 4 ? parseInt(parts[2], 10) : 0;
    let   segEnd     = parts.length >= 4 ? parseInt(parts[3], 10) : null;

    let segReceived = 0;

    channel.onclose = () => {
      const state = recvStateRef.current.get(transferId);
      if (!state) return;
      if (state.received < state.meta.transferSize && !cancelledRef.current.has(transferId)) {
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
          // ── Metadata packet ────────────────────────────────────────────────
          const meta = JSON.parse(event.data);
          if (meta.type !== "file-meta") return;

          if (!recvStateRef.current.has(transferId)) {
            const speedTracker = makeSpeedTracker();
            recvStateRef.current.set(transferId, {
              meta,
              buf:          new Uint8Array(meta.transferSize),
              received:     0,
              streamsLeft:  meta.numStreams ?? 1,
              segmentsDone: new Set(),
              transferId,
              speedTracker,
              peerId,
            });
            addTransfer({
              id: transferId, direction: "incoming",
              peerName, fileName: meta.name,
              fileSize: meta.size,
              progress: 0, status: "transferring", url: null, pendingSave: false,
              speed: 0,
              encrypted: meta.encrypted ?? false,
              _peerId: peerId,
            });
            if (segEnd === null) segEnd = meta.transferSize;
            // Hold wake lock for incoming file transfers too
            if (!["clipboard", "text", "link", "chat"].includes(meta.payloadType)) {
              activeTransferCountRef.current++;
              acquireWakeLock().catch(() => {});
            }
          }
        } else {
          // ── Data chunk ─────────────────────────────────────────────────────
          const state = recvStateRef.current.get(transferId);
          if (!state) return;
          if (cancelledRef.current.has(transferId)) {
            recvStateRef.current.delete(transferId);
            return;
          }

          const chunk       = new Uint8Array(event.data);
          const segmentSize = segEnd - segStart;
          if (segReceived + chunk.byteLength > segmentSize) {
            throw new Error("received data beyond segment boundary");
          }
          state.buf.set(chunk, segStart + segReceived);
          segReceived    += chunk.byteLength;
          state.received += chunk.byteLength;
          state.speedTracker.record(chunk.byteLength);

          const progress = Math.min(100, Math.round((state.received / state.meta.transferSize) * 100));
          updateTransfer(transferId, { progress });

          if (segReceived === segmentSize) state.segmentsDone.add(segIndex);

          // Complete when every segment has delivered its exact byte range
          if (
            state.segmentsDone.size >= (state.meta.numStreams ?? 1) &&
            state.received === state.meta.transferSize
          ) {
            recvStateRef.current.delete(transferId);
            // Release the receiving wake lock — _finaliseReceive acquires
            // its own for disk I/O if needed.
            if (!["clipboard", "text", "link", "chat"].includes(state.meta.payloadType)) {
              activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
              releaseWakeLock().catch(() => {});
            }
            await _finaliseReceive(transferId, state.buf.buffer, state.meta, peerId, peerName);
          }
        }
      } catch (err) {
        console.error("[WebRTC] channel.onmessage error:", err);
        const state = recvStateRef.current.get(transferId);
        if (state) {
          if (!["clipboard", "text", "link", "chat"].includes(state.meta?.payloadType)) {
            activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
            releaseWakeLock().catch(() => {});
          }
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
  }, [addTransfer, updateTransfer, scheduleAutoClear]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Shared finalise path (DataChannel + relay both land here) ────────────
  // Extracted so the relay receiver can call the same logic.
  const _finaliseReceive = useCallback(async (transferId, wireBuffer, meta, fromPeerId, peerName) => {
    let finalBuffer = wireBuffer;

    // Step A: Decrypt
    if (meta.encrypted) {
      updateTransfer(transferId, { status: "decrypting" });
      const sharedKey = peerKeysRef.current.get(fromPeerId);
      if (!sharedKey) {
        console.error("[Crypto] No shared key for peer", fromPeerId);
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
        return;
      }
      try {
        finalBuffer = await decryptBuffer(finalBuffer, meta.ivB64, sharedKey);
      } catch (e) {
        console.error("[Crypto] Decryption failed (tampered data?)", e);
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
        return;
      }
    }

    // Step B: Decompress
    if (meta.compressed) {
      try {
        finalBuffer = await decompress(finalBuffer);
      } catch {
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
        return;
      }
    }

    // Step C: SHA-256 integrity check
    if (meta.sha256) {
      try {
        const actual = await sha256Buffer(finalBuffer);
        if (actual !== meta.sha256) {
          console.error(`[Integrity] SHA-256 mismatch for ${transferId}: expected ${meta.sha256}, got ${actual}`);
          updateTransfer(transferId, { status: "error", integrityFailed: true });
          scheduleAutoClear(transferId);
          return;
        }
      } catch (e) {
        console.warn("[Integrity] SHA-256 check failed:", e);
        // Non-fatal — older senders don't send sha256
      }
    }

    // Step D: Deliver
    const isText = ["clipboard", "text", "link", "chat"].includes(meta.payloadType);
    if (isText) {
      const text = new TextDecoder().decode(finalBuffer);
      updateTransfer(transferId, {
        status: "done", progress: 100, textData: text,
        payloadType: meta.payloadType, speed: 0,
      });
      if (meta.payloadType === "chat") {
        onIncomingChatRef.current?.({
          id: transferId,
          peerId: fromPeerId,
          peerName: peerName || fromPeerId,
          text,
        });
      }
      scheduleAutoClear(transferId);
    } else {
      // ── Incoming file: acquire wake lock for the duration of disk I/O ────
      acquireWakeLock().catch(() => {});
      activeTransferCountRef.current++;

      // ── Try direct-to-disk streaming (Chromium desktop only) ─────────────
      // This avoids holding the entire file as a Blob in browser RAM.
      // showSaveFilePicker() prompts the user once — if they cancel, we fall
      // back to the in-memory Blob path silently.
      let savedToDisk = false;
      if (isDiskStreamSupported() && finalBuffer.byteLength > 0) {
        const ds = await openDiskStream(meta.name, meta.mimeType);
        if (ds) {
          try {
            await ds.write(finalBuffer);
            await ds.close();
            savedToDisk = true;
            updateTransfer(transferId, {
              status: "done", progress: 100,
              url: null,          // no object URL — file is on disk
              pendingSave: false, // already saved
              speed: 0,
              diskSaved: true,    // UI can show "Saved to disk" badge
              payloadType: meta.payloadType || "file",
            });
          } catch (writeErr) {
            console.warn("[DiskStream] write failed, falling back to Blob:", writeErr);
            await ds.abort().catch(() => {});
            savedToDisk = false;
          }
        }
      }

      // ── Fallback: Blob → object URL ───────────────────────────────────────
      if (!savedToDisk) {
        const blob = new Blob([finalBuffer], { type: meta.mimeType });
        const url  = URL.createObjectURL(blob);
        updateTransfer(transferId, {
          status: "done", progress: 100, url,
          pendingSave: true, speed: 0,
          diskSaved: false,
          payloadType: meta.payloadType || "file",
        });
        saveReceivedFile({
          id: transferId, fileName: meta.name, mimeType: meta.mimeType, blob,
        }).catch(() => {});
      }

      scheduleAutoClear(transferId);
      // Fire a native notification when the app is backgrounded on Android
      showTransferNotification(meta.name, meta.size).catch(() => {});

      activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
      releaseWakeLock().catch(() => {});
    }
  }, [updateTransfer, scheduleAutoClear]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── RTCPeerConnection factory ─────────────────────────────────────────────
  const getOrCreatePC = useCallback(async (peerId, peerName) => {
    if (pcsRef.current.has(peerId)) return pcsRef.current.get(peerId);

    // Fetch fresh ICE servers (cached by turnCredentials.js)
    const iceServers = await getIceServers();

    const pc = new RTCPeerConnection({
      iceServers,
      ...(FORCE_RELAY ? { iceTransportPolicy: "relay" } : {}),
    });
    pcsRef.current.set(peerId, pc);

    // ICE gathering timeout: 15s
    const gatheringTimer = setTimeout(() => {
      if (pc.iceGatheringState !== "complete") {
        console.warn(`[ICE] Gathering timeout for peer ${peerId} — proceeding with partial candidates`);
      }
    }, 15_000);

    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") clearTimeout(gatheringTimer);
    };

    // Trickle ICE candidate forwarding
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signalingRef.current?.({ type: "ice-candidate", to: peerId, candidate });
    };

    // Incoming data channels (receiver side)
    pc.ondatachannel = ({ channel }) => setupDataChannel(channel, peerId, peerName);

    let iceRestartTimer = null;

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;

      if (state === "failed") {
        console.warn(`[ICE] Connection failed for peer ${peerId} — attempting restartIce()`);
        // Invalidate TURN cache so the next PC gets fresh credentials
        invalidateTurnCache();
        try { pc.restartIce(); } catch (e) { console.warn("[ICE] restartIce() not supported:", e); }

        iceRestartTimer = setTimeout(() => {
          if (pc.iceConnectionState === "failed") {
            console.warn(`[ICE] Recovery timed out for peer ${peerId} — falling back to WS relay`);
            pcsRef.current.delete(peerId);
            clearTimeout(gatheringTimer);
            pc.close();
            setTransfers((prev) =>
              prev.map((t) => {
                if (t.peerName === peerName && (t.status === "transferring" || t.status === "connecting")) {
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
        if (iceRestartTimer) { clearTimeout(iceRestartTimer); iceRestartTimer = null; }
        pcConnectedRef.current.add(peerId);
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

  // ─── Core payload sender ───────────────────────────────────────────────────
  const sendPayloadNow = useCallback(async (peerId, peerName, payload, existingTransferId) => {
    const transferId   = existingTransferId || `send-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const speedTracker = makeSpeedTracker();

    const isFile       = payload.type === "file";
    const fileName     = isFile ? payload.data.name : payload.name;
    const stringBytes  = !isFile ? new TextEncoder().encode(payload.data) : null;
    const fileSize     = isFile ? payload.data.size : stringBytes.byteLength;
    const mimeType     = isFile ? (payload.data.type || "application/octet-stream") : "text/plain";
    const isLargeFile  = isFile && payload.data.size > STREAMING_THRESHOLD;

    if (!existingTransferId) {
      addTransfer({
        id: transferId, direction: "outgoing",
        peerName, fileName, fileSize,
        progress: 0, status: "connecting", url: null, speed: 0,
        payloadType: payload.type,
        transport: peerTransportRef.current.get(peerId) ?? "unknown",
        _speedTracker: speedTracker,
        _peerId: peerId,
      });
    } else {
      updateTransfer(transferId, { status: "connecting", _speedTracker: speedTracker, _peerId: peerId });
    }

    // Acquire wake lock for the duration of this transfer so the screen
    // doesn't turn off and suspend the WebRTC socket on mobile.
    activeTransferCountRef.current++;
    acquireWakeLock().catch(() => {});

    // ── 1. Read file into buffer ─────────────────────────────────────────────
    // Large files (> STREAMING_THRESHOLD) are assembled from slices to avoid
    // a single massive allocation. Compression + encryption still require a
    // contiguous buffer, so we assemble one — but we never load it twice.
    let rawBuffer;
    try {
      if (isFile && isLargeFile) {
        // Assemble from slices
        const chunks = [];
        let total = 0;
        for await (const chunk of readFileInSlices(payload.data)) {
          chunks.push(new Uint8Array(chunk));
          total += chunk.byteLength;
        }
        const assembled = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { assembled.set(c, offset); offset += c.byteLength; }
        rawBuffer = assembled.buffer;
      } else if (isFile) {
        rawBuffer = await readFileBuffer(payload.data);
      } else {
        rawBuffer = stringBytes.buffer;
      }
    } catch {
      updateTransfer(transferId, { status: "error" });
      scheduleAutoClear(transferId);
      activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
      releaseWakeLock().catch(() => {});
      return;
    }

    if (cancelledRef.current.has(transferId)) {
      updateTransfer(transferId, { status: "cancelled" });
      scheduleAutoClear(transferId);
      activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
      releaseWakeLock().catch(() => {});
      return;
    }

    // ── 2. SHA-256 of plaintext (before compress/encrypt) ───────────────────
    let sha256 = null;
    try { sha256 = await sha256Buffer(rawBuffer); } catch { /* non-fatal */ }

    // ── 3. Compress ──────────────────────────────────────────────────────────
    const { data: compressedBuffer, compressed } = await maybeCompress(rawBuffer, fileName, mimeType);

    // ── 4. Encrypt ───────────────────────────────────────────────────────────
    updateTransfer(transferId, { status: "encrypting" });
    const sharedKey = peerKeysRef.current.get(peerId) ?? await ensurePeerKey(peerId, null);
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
      }
    } else {
      console.warn("[Crypto] No shared key for", peerId, "— sending unencrypted");
    }

    const wireSize = wireBuffer.byteLength;

    // ── 5. Parallel streams ──────────────────────────────────────────────────
    const transport = peerTransportRef.current.get(peerId) ?? "unknown";
    const nStreams  = streamCount(wireSize, transport);
    const segSize   = Math.ceil(wireSize / nStreams);

    const pc = await getOrCreatePC(peerId, peerName);

    const meta = {
      type:         "file-meta",
      payloadType:  payload.type,
      name:         fileName,
      mimeType,
      size:         fileSize,
      transferSize: wireSize,
      compressed,
      encrypted,
      ivB64,
      sha256,            // null for senders without sha256Buffer (old clients tolerate this)
      numStreams:   nStreams,
      totalChunks:  Math.ceil(wireSize / CHUNK_SIZE),
    };

    let totalSent  = 0;
    let doneStreams = 0;
    let errored    = false;

    updateTransfer(transferId, {
      status: "transferring",
      transport: peerTransportRef.current.get(peerId) ?? "unknown",
    });

    const channelPromises = Array.from({ length: nStreams }, (_, i) => {
      return new Promise((resolve, reject) => {
        const segStart = i * segSize;
        const segEnd   = Math.min(segStart + segSize, wireSize);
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
          pcConnectedRef.current.add(peerId);
          channel.send(JSON.stringify(meta));
          sendSegment(channel, wireBuffer, segStart, segEnd, {
            isCancelled:  () => cancelledRef.current.has(transferId),
            speedTracker,
            onProgress: (bytes) => {
              totalSent += bytes;
              updateTransfer(transferId, {
                progress: Math.min(100, Math.round((totalSent / wireSize) * 100)),
              });
            },
            onDone: () => {
              channel.close();
              doneStreams++;
              if (doneStreams === nStreams && !errored) {
                updateTransfer(transferId, { status: "done", progress: 100, speed: 0 });
                scheduleAutoClear(transferId);
                activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
                releaseWakeLock().catch(() => {});
                resolve();
              }
            },
            onError: (err) => {
              if (!errored) {
                errored = true;
                updateTransfer(transferId, { status: "error" });
                scheduleAutoClear(transferId);
                activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
                releaseWakeLock().catch(() => {});
              }
              reject(err);
            },
          });
        };

        channel.onerror = () => {
          if (!errored) { errored = true; updateTransfer(transferId, { status: "error" }); scheduleAutoClear(transferId); }
          reject(new Error("channel error"));
        };
      });
    });

    // ── 6. Serialised negotiation ────────────────────────────────────────────
    let rtcFailed = false;

    const negotiate = async () => {
      if (pcConnectedRef.current.has(peerId)) {
        const results = await Promise.allSettled(channelPromises);
        rtcFailed = results.every((r) => r.status === "rejected");
        return;
      }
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

    const prev = negotiationLockRef.current.get(peerId) ?? Promise.resolve();
    const next = prev.then(negotiate).catch(() => { rtcFailed = true; });
    negotiationLockRef.current.set(peerId, next);
    await next;

    // ── 7. WS relay fallback ─────────────────────────────────────────────────
    if (rtcFailed && wsRef?.current?.readyState === WebSocket.OPEN) {
      updateTransfer(transferId, { status: "transferring", transport: "relay" });
      const speedTracker2 = makeSpeedTracker();
      let relaySent = 0;
      sendViaRelay({
        ws: wsRef.current, peerId, transferId,
        fileName, mimeType, fileSize, payloadType: payload.type,
        buffer: wireBuffer, compressed, encrypted, ivB64,
        isCancelled: () => cancelledRef.current.has(transferId),
        speedTracker: speedTracker2,
        onProgress: (bytes) => {
          relaySent += bytes;
          updateTransfer(transferId, { progress: Math.min(100, Math.round((relaySent / wireSize) * 100)) });
        },
        onDone: () => {
          updateTransfer(transferId, { status: "done", progress: 100, speed: 0 });
          scheduleAutoClear(transferId);
          activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
          releaseWakeLock().catch(() => {});
        },
        onError: () => {
          updateTransfer(transferId, { status: "error" });
          scheduleAutoClear(transferId);
          activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
          releaseWakeLock().catch(() => {});
        },
      });
      return;
    }

    if (rtcFailed && !errored) {
      errored = true;
      updateTransfer(transferId, { status: "error" });
      scheduleAutoClear(transferId);
      activeTransferCountRef.current = Math.max(0, activeTransferCountRef.current - 1);
      releaseWakeLock().catch(() => {});
    }
  }, [getOrCreatePC, setupDataChannel, addTransfer, updateTransfer, scheduleAutoClear, signalingRef, ensurePeerKey, _finaliseReceive]);

  // Serialise complete outbound transfers per peer
  const sendPayload = useCallback((peerId, peerName, payload, existingTransferId) => {
    const previous = sendQueueRef.current.get(peerId) ?? Promise.resolve();
    const current  = previous
      .catch((err) => console.error("[WebRTC] Queued transfer failed:", err))
      .then(() => sendPayloadNow(peerId, peerName, payload, existingTransferId));
    sendQueueRef.current.set(peerId, current);
    current.finally(() => {
      if (sendQueueRef.current.get(peerId) === current) sendQueueRef.current.delete(peerId);
    }).catch(() => {});
    return current;
  }, [sendPayloadNow]);

  // ─── WS relay receiver ────────────────────────────────────────────────────
  const relayReceiverRef = useRef(null);

  useEffect(() => {
    const receiver = createRelayReceiver({
      onMeta: ({ transferId, fileName, mimeType, fileSize, from, fromName }) => {
        addTransfer({
          id: transferId, direction: "incoming",
          peerName: fromName || from || "Relay",
          fileName, fileSize,
          progress: 0, status: "transferring", url: null,
          pendingSave: false, speed: 0, transport: "relay",
          _peerId: from,
        });
      },
      onChunk: () => {},
      onComplete: async ({ transferId, buffer, meta }) => {
        await _finaliseReceive(transferId, buffer, meta, meta.from, meta.fromName || meta.from);
      },
      onError: (transferId) => {
        updateTransfer(transferId, { status: "error" });
        scheduleAutoClear(transferId);
      },
    });
    relayReceiverRef.current = receiver;
  }, [addTransfer, updateTransfer, scheduleAutoClear, _finaliseReceive]);

  const handleBinaryMessage = useCallback((data) => {
    relayReceiverRef.current?.handleBinaryFrame?.(data);
  }, []);

  // ─── Cancel ───────────────────────────────────────────────────────────────
  const cancelTransfer = useCallback((transferId) => {
    cancelledRef.current.add(transferId);
    updateTransfer(transferId, { status: "cancelled" });
    scheduleAutoClear(transferId);
    setTransfers((prev) => {
      const t = prev.find((x) => x.id === transferId);
      if (t?._peerId) signalingRef.current?.({ type: "relay-cancel", to: t._peerId, transferId });
      return prev;
    });
    recvStateRef.current.delete(transferId);
  }, [updateTransfer, scheduleAutoClear, signalingRef]);

  const clearFinished = useCallback(() => {
    setTransfers((prev) => prev.filter((t) => t.status === "transferring" || t.status === "connecting"));
  }, []);

  // ─── Shared files ─────────────────────────────────────────────────────────
  const setSharedFiles = useCallback((files) => {
    sharedFilesRef.current = new Map(files.map((f) => [f.id, f.file]));
    signalingRef.current?.({
      type: "update-shares",
      files: files.map(({ id, name, size, mimeType }) => ({ id, name, size, mimeType })),
    });
  }, [signalingRef]);

  // ─── File request ─────────────────────────────────────────────────────────
  const requestFile = useCallback((peerId, peerName, fileId, fileName, fileSize) => {
    const transferId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    addTransfer({ id: transferId, direction: "incoming", peerName, fileName, fileSize, progress: 0, status: "connecting", url: null, speed: 0 });
    signalingRef.current?.({ type: "file-request", to: peerId, fileId, transferId });
  }, [signalingRef, addTransfer]);

  // ─── Signaling message handler ────────────────────────────────────────────
  const handleSignalingMessage = useCallback(async (msg) => {
    const { type, from, fromName } = msg;

    if (type === "relay-meta" || type === "relay-chunk") {
      relayReceiverRef.current?.handleRelayMessage({ ...msg, from, fromName });
      return;
    }

    if (type === "offer") {
      const pc = await getOrCreatePC(from, fromName || from);
      const handleOffer = async () => {        await pc.setRemoteDescription(new RTCSessionDescription(msg.offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        signalingRef.current?.({ type: "answer", to: from, answer });
      };
      const prev = negotiationLockRef.current.get(from) ?? Promise.resolve();
      const next = prev.then(handleOffer).catch((e) => console.error("[WebRTC] offer handling failed for", from, e));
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
    // Returns the current transport type for a connected peer (for the badge)
    getPeerTransport: (peerId) => peerTransportRef.current.get(peerId) ?? null,
  };
}
