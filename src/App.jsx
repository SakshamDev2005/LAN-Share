import { useState, useRef, useCallback, useEffect } from "react";
import { useSignaling } from "./hooks/useSignaling.js";
import { useWebRTC } from "./hooks/useWebRTC.js";
import { collectDeviceInfo } from "./utils/deviceInfo.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(b) {
  if (!b) return "0 B";
  const k = 1024, s = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(b) / Math.log(k));
  return `${(b / Math.pow(k, i)).toFixed(1)} ${s[i]}`;
}

function formatSpeed(bps) {
  if (!bps) return null;
  const k = 1024, s = ["B/s", "KB/s", "MB/s", "GB/s"];
  const i = Math.min(3, Math.floor(Math.log(bps) / Math.log(k)));
  return `${(bps / Math.pow(k, i)).toFixed(1)} ${s[i]}`;
}

function fileIcon(name = "") {
  const ext = name.split(".").pop().toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "avif"].includes(ext)) return "🖼";
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(ext)) return "🎬";
  if (["mp3", "wav", "flac", "ogg", "m4a"].includes(ext)) return "🎵";
  if (["pdf"].includes(ext)) return "📄";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "📦";
  if (["js", "ts", "jsx", "tsx", "py", "go", "rs", "c", "cpp", "java"].includes(ext)) return "🔧";
  if (["doc", "docx", "txt", "md"].includes(ext)) return "📝";
  return "📁";
}

function bestIP(peer) {
  if (peer.serverSeenIP && peer.serverSeenIP !== "::1") return peer.serverSeenIP;
  return peer.localIPs?.[0] ?? null;
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

// ─── Peer Card ────────────────────────────────────────────────────────────────

function PeerCard({ peer, isSelected, onSelect }) {
  const ip = bestIP(peer);
  const fileCount = peer.sharedFiles?.length ?? 0;
  return (
    <div className={`peer-card ${isSelected ? "selected" : ""}`}
      onClick={() => onSelect(peer)} role="button" tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && onSelect(peer)}>
      <div className="pc-top">
        <span className="pc-os-icon">{peer.os?.icon ?? "💻"}</span>
        <div className="pc-name-group">
          <span className="pc-name">{peer.name}</span>
          {ip && <span className="pc-ip">{ip}</span>}
        </div>
        <div className="pc-badges">
          {fileCount > 0 && <span className="badge-files">{fileCount} file{fileCount !== 1 ? "s" : ""}</span>}
          {isSelected && <span className="badge-sel">✓</span>}
        </div>
      </div>
      <div className="pc-pills">
        {peer.os && <span className="pill pill-os">{peer.os.name}</span>}
        {peer.browser && <span className="pill pill-br">{peer.browser.icon} {peer.browser.name}</span>}
      </div>
    </div>
  );
}

// ─── My Shares Panel ─────────────────────────────────────────────────────────

function MySharesPanel({ shares, onAdd, onRemove, onClear }) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  const handleDrop = (e) => {
    e.preventDefault(); setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) onAdd(files);
  };

  return (
    <section className="panel shares-panel">
      <div className="panel-header">
        <span className="panel-title">MY SHARED FILES</span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="peer-count">{shares.length}</span>
          {shares.length > 0 && (
            <button className="btn-sm btn-danger" onClick={onClear}>Clear</button>
          )}
        </div>
      </div>

      {/* Drop zone to add files */}
      <div
        className={`share-dropzone ${dragging ? "dragging" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
      >
        <input ref={inputRef} type="file" multiple style={{ display: "none" }}
          onChange={(e) => { const f = [...e.target.files]; if (f.length) onAdd(f); e.target.value = ""; }} />
        <span className="share-drop-icon">＋</span>
        <span className="share-drop-text">{dragging ? "Release to share" : "Drop to share"}</span>
      </div>

      {/* Shared file list */}
      {shares.length === 0 ? (
        <div className="empty-shares">
          <p>No files shared</p>
          <p className="hint">Drop files above to make them available to any peer on the network.</p>
        </div>
      ) : (
        <div className="share-list">
          {shares.map((f) => (
            <div key={f.id} className="share-row">
              <span className="share-file-icon">{fileIcon(f.name)}</span>
              <div className="share-file-info">
                <span className="share-file-name">{f.name}</span>
                <span className="share-file-size">{formatBytes(f.size)}</span>
              </div>
              <button
                className="btn-remove"
                onClick={() => onRemove(f.id)}
                title="Stop sharing"
              >✕</button>
            </div>
          ))}
        </div>
      )}

      {shares.length > 0 && (
        <div className="shares-footer">
          <span className="shares-notice">
            🟢 Visible to all peers · {formatBytes(shares.reduce((a, f) => a + f.size, 0))} total
          </span>
        </div>
      )}
    </section>
  );
}

// ─── Browse Panel (pull files from others) ────────────────────────────────────

function BrowsePanel({ peers, myId, onRequest }) {
  const peersWithFiles = peers.filter((p) => p.id !== myId && (p.sharedFiles?.length ?? 0) > 0);

  return (
    <section className="panel browse-panel">
      <div className="panel-header">
        <span className="panel-title">BROWSE NETWORK</span>
        <span className="peer-count">
          {peersWithFiles.reduce((a, p) => a + (p.sharedFiles?.length ?? 0), 0)} files
        </span>
      </div>

      {peersWithFiles.length === 0 ? (
        <div className="empty-browse">
          <div className="browse-empty-icon">📡</div>
          <p>No shared files on network</p>
          <p className="hint">When a peer adds files to their "My Shared Files" panel, they'll appear here.</p>
        </div>
      ) : (
        <div className="browse-list">
          {peersWithFiles.map((peer) => (
            <div key={peer.id} className="browse-group">
              <div className="browse-group-header">
                <span className="bg-icon">{peer.os?.icon ?? "💻"}</span>
                <span className="bg-name">{peer.name}</span>
                {bestIP(peer) && <span className="bg-ip">{bestIP(peer)}</span>}
                <span className="bg-count">{peer.sharedFiles.length} file{peer.sharedFiles.length !== 1 ? "s" : ""}</span>
              </div>
              {peer.sharedFiles.map((sf) => (
                <div key={sf.id} className="browse-file-row">
                  <span className="bf-icon">{fileIcon(sf.name)}</span>
                  <div className="bf-info">
                    <span className="bf-name">{sf.name}</span>
                    <span className="bf-size">{formatBytes(sf.size)}</span>
                  </div>
                  <button
                    className="btn-get"
                    onClick={() => onRequest(peer.id, peer.name, sf.id, sf.name, sf.size)}
                    title={`Download from ${peer.name}`}
                  >
                    ↓ Get
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ─── Send Panel (push to selected peer) ──────────────────────────────────────

function SendPanel({ selectedPeer, onFiles, status }) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const disabled = !selectedPeer || status !== "connected";

  const handleDrop = (e) => {
    e.preventDefault(); setDragging(false);
    if (disabled) return;
    const f = [...e.dataTransfer.files];
    if (f.length) onFiles(f);
  };

  return (
    <div className="send-area">
      {selectedPeer ? (
        <div className="send-target">
          <span className="st-icon">{selectedPeer.os?.icon ?? "💻"}</span>
          <div>
            <div className="st-name">{selectedPeer.name}</div>
            <div className="st-meta">
              {bestIP(selectedPeer) && <span>{bestIP(selectedPeer)}</span>}
              {selectedPeer.browser && <span> · {selectedPeer.browser.icon} {selectedPeer.browser.name}</span>}
            </div>
          </div>
        </div>
      ) : (
        <div className="send-hint">← Select a peer to push files directly</div>
      )}

      <div
        className={`dropzone ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => !disabled && inputRef.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => e.key === "Enter" && !disabled && inputRef.current?.click()}
      >
        <input ref={inputRef} type="file" multiple style={{ display: "none" }}
          onChange={(e) => { const f = [...e.target.files]; if (f.length) onFiles(f); e.target.value = ""; }} />
        <div className="drop-icon">⬆</div>
        <div className="drop-text">
          {disabled ? (selectedPeer ? "Not connected" : "Select a peer first") : dragging ? "Release to send" : "Push: drop or click"}
        </div>
      </div>
    </div>
  );
}

// ─── Transfers Panel ─────────────────────────────────────────────────────────

function TransfersPanel({ transfers }) {
  return (
    <section className="panel right-panel">
      <div className="panel-header">
        <span className="panel-title">TRANSFERS</span>
        <span className="peer-count">{transfers.length}</span>
      </div>

      {transfers.length === 0 ? (
        <div className="empty-transfers">
          <p>No transfers yet</p>
          <p className="hint">Send a file to a peer or pull one from Browse.</p>
        </div>
      ) : (
        <div className="transfer-list">
          {transfers.map((t) => (
            <TransferRow key={t.id} t={t} />
          ))}
        </div>
      )}
    </section>
  );
}

function TransferRow({ t, onCancel }) {
  const isIn = t.direction === "incoming";
  const active = t.status === "transferring" || t.status === "connecting";
  return (
    <div className={`transfer-row ${t.status}`}>
      <div className="ti">{fileIcon(t.fileName)}</div>
      <div className="transfer-body">
        <div className="transfer-header">
          <span className="transfer-name">{t.fileName}</span>
          <span className={`transfer-dir ${isIn ? "in" : "out"}`}>
            {isIn ? "↙" : "↗"} {t.peerName}
          </span>
        </div>
        <div className="transfer-size">{formatBytes(t.fileSize)}</div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${t.progress}%` }} />
        </div>
        <div className="transfer-footer">
          <span className="transfer-pct">{t.progress}%</span>
          <span className={`transfer-status ${t.status}`}>
            {t.status === "error" && t.direction === "incoming" && t.progress === 0
              ? "unavailable"
              : t.status}
          </span>
          {active && t.speed > 0 && (
            <span className="transfer-speed">{formatSpeed(t.speed)}</span>
          )}
          {t.status === "done" && t.url && t.pendingSave && (
            <a href={t.url} download={t.fileName} className="download-link"
              rel="noopener noreferrer"
              onClick={() => {/* user explicitly clicked save */ }}>
              ↓ Save
            </a>
          )}
          {active && (
            <button className="btn-cancel" onClick={() => onCancel(t.id)} title="Cancel">✕</button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Setup Modal ──────────────────────────────────────────────────────────────

// Signaling URL resolution priority:
// 1. VITE_SIGNALING_URL build env (set this on Vercel to your Railway wss:// URL)
// 2. ?sig= query param (useful for testing without a rebuild)
// 3. Same host fallback (works when frontend + backend are on the same domain)
function resolveSignalingUrl() {
  const env = import.meta.env?.VITE_SIGNALING_URL;
  if (env) return env;
  const param = new URLSearchParams(window.location.search).get("sig");
  if (param) return param;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.hostname}:4000`;
}

const SIGNALING_URL = resolveSignalingUrl();

// ─── Setup Modal ──────────────────────────────────────────────────────────────

function SetupModal({ onConnect }) {
  const [name, setName] = useState("");
  const [detecting, setDetecting] = useState(true);
  const [autoName, setAutoName] = useState("");

  useEffect(() => {
    collectDeviceInfo().then((info) => { setAutoName(info.displayName); setDetecting(false); });
  }, []);

  return (
    <div className="modal-overlay">
      <div className="modal" role="dialog" aria-labelledby="setup-title" aria-describedby="setup-desc">
        <h2 id="setup-title" className="modal-logo"><span className="lb">[</span>LanShare<span className="lb">]</span></h2>
        <p id="setup-desc" className="modal-sub">P2P file sharing over your local network</p>
        <div className="field">
          <label>Your Display Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)}
            placeholder={detecting ? "Detecting device…" : autoName} maxLength={48} />
          {autoName && !name && <span className="field-hint">Auto-detected: <strong>{autoName}</strong></span>}
        </div>
        <button className="btn-connect" disabled={detecting && !autoName}
          onClick={() => onConnect(name.trim() || autoName)}>
          {detecting ? "Detecting…" : "Connect →"}
        </button>
      </div>
    </div>
  );
}

// ─── My Device Badge ──────────────────────────────────────────────────────────

function MyDeviceBadge({ deviceInfo, myIP, name }) {
  const ip = myIP || deviceInfo?.localIPs?.[0];
  return (
    <div className="my-badge">
      <span>{deviceInfo?.os?.icon ?? "💻"}</span>
      <span className="my-label">
        <strong>{name}</strong>
        {ip && <span className="my-ip"> · {ip}</span>}
        {deviceInfo?.browser && <span className="my-br"> · {deviceInfo.browser.short}</span>}
      </span>
    </div>
  );
}

// ─── Root App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [config, setConfig] = useState(null);
  const [peers, setPeers] = useState([]);
  const [selectedPeer, setSelectedPeer] = useState(null);

  // My shared files: { id, name, size, mimeType, file }
  const [myShares, setMySharesState] = useState([]);

  const signalingRef = useRef(null);
  const webrtcHandlerRef = useRef(null);
  const myIdRef = useRef(null);

  const handleSignalingMsg = useCallback((msg) => {
    if (msg.type === "peer-list") {
      setPeers(msg.peers.filter((p) => p.id !== myIdRef.current));
      return;
    }
    webrtcHandlerRef.current?.(msg);
  }, []);

  const { status, myId, myIP, deviceInfo, send, reconnect } = useSignaling(
    SIGNALING_URL,
    config?.name ?? "Unknown",
    handleSignalingMsg
  );

  useEffect(() => { myIdRef.current = myId; }, [myId]);
  useEffect(() => { signalingRef.current = (obj) => send(obj); }, [send]);

  const { handleSignalingMessage, sendFile, requestFile, cancelTransfer, clearFinished, setSharedFiles, transfers } =
    useWebRTC(myId, signalingRef);

  useEffect(() => { webrtcHandlerRef.current = handleSignalingMessage; }, [handleSignalingMessage]);

  // Deselect peer if they disconnect
  useEffect(() => {
    if (selectedPeer && !peers.find((p) => p.id === selectedPeer.id)) setSelectedPeer(null);
  }, [peers, selectedPeer]);

  // ── Share management ──────────────────────────────────────────────────────────

  const addShares = useCallback((files) => {
    setMySharesState((prev) => {
      // Deduplicate by name+size
      const existing = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const newEntries = files
        .filter((f) => !existing.has(`${f.name}:${f.size}`))
        .map((f) => ({ id: uid(), name: f.name, size: f.size, mimeType: f.type || "application/octet-stream", file: f }));
      const merged = [...prev, ...newEntries];
      setSharedFiles(merged); // sync to WebRTC hook + broadcast metadata
      return merged;
    });
  }, [setSharedFiles]);

  const removeShare = useCallback((fileId) => {
    setMySharesState((prev) => {
      const next = prev.filter((f) => f.id !== fileId);
      setSharedFiles(next);
      return next;
    });
  }, [setSharedFiles]);

  const clearShares = useCallback(() => {
    setMySharesState([]);
    setSharedFiles([]);
  }, [setSharedFiles]);

  // ── Push send ─────────────────────────────────────────────────────────────────

  const handlePushFiles = useCallback((files) => {
    if (!selectedPeer) return;
    for (const file of files) sendFile(selectedPeer.id, selectedPeer.name, file);
  }, [selectedPeer, sendFile]);

  if (!config) {
    return (<><GlobalStyles /><SetupModal onConnect={(name) => setConfig({ name })} /></>);
  }

  const statusColor = { connected: "#00e5a0", connecting: "#f5a623", disconnected: "#ff4c4c", error: "#ff4c4c" }[status] ?? "#888";

  return (
    <>
      <GlobalStyles />
      <div className="app">
        {/* ── Header ── */}
        <header className="header">
          <div className="header-left">
            <span className="logo-sm"><span className="lb">[</span>LS<span className="lb">]</span></span>
            <span className="header-title">LanShare</span>
          </div>
          <h1 className="sr-only">LanShare — Peer-to-Peer File Transfer Over Your Local Network</h1>
          <div className="header-center">
            <MyDeviceBadge deviceInfo={deviceInfo} myIP={myIP} name={config.name} />
          </div>
          <div className="header-right">
            <span className="status-dot" style={{ background: statusColor }} />
            <span className="status-label">{status}</span>
            {status !== "connected" && <button className="btn-sm" onClick={reconnect}>Retry</button>}
          </div>
        </header>

        <noscript>
          <div style={{ padding: '40px', textAlign: 'center', color: '#c8d8e8', fontFamily: 'sans-serif' }}>
            <h2>JavaScript Required</h2>
            <p>LanShare requires JavaScript to establish peer-to-peer connections for file transfer. Please enable JavaScript in your browser settings.</p>
          </div>
        </noscript>

        {/* ── Main 4-column grid ── */}
        <main className="main">

          {/* Col 1: Peers */}
          <section className="panel peers-panel" aria-label="Discovered peers on the local network">
            <div className="panel-header">
              <span className="panel-title">PEERS</span>
              <span className="peer-count">{peers.length}</span>
            </div>
            {peers.length === 0 ? (
              <div className="empty-peers">
                <div className="pulse-ring" />
                <p>Scanning…</p>
                <p className="hint">Open on another device on the same LAN.</p>
              </div>
            ) : (
              <div className="peer-list">
                {peers.map((p) => (
                  <PeerCard key={p.id} peer={p}
                    isSelected={selectedPeer?.id === p.id}
                    onSelect={setSelectedPeer} />
                ))}
              </div>
            )}
          </section>

          {/* Col 2: My Shares */}
          <MySharesPanel
            shares={myShares}
            onAdd={addShares}
            onRemove={removeShare}
            onClear={clearShares}
          />

          {/* Col 3: Browse Network */}
          <BrowsePanel peers={peers} myId={myId} onRequest={requestFile} />

          {/* Col 4: Push send + Transfers */}
          <section className="panel right-panel">
            <div className="panel-header">
              <span className="panel-title">PUSH & TRANSFERS</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span className="peer-count">{transfers.length}</span>
                {transfers.some((t) => ["done", "error", "cancelled"].includes(t.status)) && (
                  <button className="btn-sm" onClick={clearFinished}>Clear done</button>
                )}
              </div>
            </div>
            <SendPanel selectedPeer={selectedPeer} onFiles={handlePushFiles} status={status} />
            <div className="divider" />
            {transfers.length === 0 ? (
              <div className="empty-transfers">
                <p>No transfers yet</p>
              </div>
            ) : (
              <div className="transfer-list">
                {transfers.map((t) => <TransferRow key={t.id} t={t} onCancel={cancelTransfer} />)}
              </div>
            )}
          </section>

        </main>

        <footer className="footer" role="contentinfo">
          <span>P2P via WebRTC — files never touch the server</span>
          <span className="footer-sep">·</span>
          {myIP && <><span className="footer-sep">·</span><span>IP: <code>{myIP}</code></span></>}
          {myShares.length > 0 && <><span className="footer-sep">·</span><span className="footer-sharing">Sharing {myShares.length} file{myShares.length !== 1 ? "s" : ""}</span></>}
        </footer>
      </div>
    </>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

function GlobalStyles() {
  return (
    <style>{`
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      :root {
        --bg: #080c10; --bg2: #0e1318; --bg3: #141a22; --bg4: #0b1117;
        --border: #1e2a38; --border-bright: #2a3d54;
        --green: #00e5a0; --blue: #1e90ff; --amber: #f5a623; --red: #ff4c4c; --purple: #a78bfa;
        --text: #c8d8e8; --text-dim: #5a7a96; --text-bright: #eaf2ff;
        --font-mono: "IBM Plex Mono", monospace;
        --font-sans: "Space Grotesk", sans-serif;
        --radius: 6px;
        /* Dynamic viewport height — resolves mobile address-bar issues */
        --app-height: 100dvh;
      }
      @supports not (height: 100dvh) {
        :root { --app-height: 100vh; }
      }
      html { height: 100%; overflow: hidden; }
      body, #root { height: 100%; background: var(--bg); color: var(--text); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; overflow: hidden; -webkit-text-size-adjust: 100%; }
      body::before { content: ""; position: fixed; inset: 0; background-image: repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,229,160,0.01) 2px, rgba(0,229,160,0.01) 3px); pointer-events: none; z-index: 0; }

      /* Screen-reader-only utility (hidden visually, available to crawlers & assistive tech) */
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }

      .app { position: relative; z-index: 1; display: flex; flex-direction: column; height: var(--app-height); overflow: hidden; }

      /* Header */
      .header { display: flex; align-items: center; justify-content: space-between; padding: 10px 20px; background: var(--bg2); border-bottom: 1px solid var(--border); flex-shrink: 0; gap: 16px; min-height: 0; }
      .header-left { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
      .logo-sm { font-family: var(--font-mono); font-size: 18px; font-weight: 600; color: var(--green); }
      .lb { color: var(--text-dim); }
      .header-title { font-weight: 700; font-size: 16px; color: var(--text-bright); }
      .header-center { flex: 1; display: flex; justify-content: center; min-width: 0; overflow: hidden; }
      .header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
      .status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; box-shadow: 0 0 8px currentColor; }
      .status-label { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); text-transform: uppercase; }
      .my-badge { display: flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 12px; color: var(--text-dim); background: var(--bg3); border: 1px solid var(--border); padding: 4px 10px; border-radius: 99px; max-width: 100%; overflow: hidden; }
      .my-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .my-label strong { color: var(--text-bright); }
      .my-ip, .my-br { font-size: 11px; }

      /* Main 4-column grid */
      .main { flex: 1; display: grid; grid-template-columns: 210px 1fr 1fr 270px; overflow: hidden; min-height: 0; }
      .panel { display: flex; flex-direction: column; border-right: 1px solid var(--border); overflow: hidden; min-height: 0; }
      .panel:last-child { border-right: none; }
      .panel-header { display: flex; align-items: center; justify-content: space-between; padding: 9px 14px; border-bottom: 1px solid var(--border); background: var(--bg2); flex-shrink: 0; }
      .panel-title { font-family: var(--font-mono); font-size: 10px; font-weight: 600; letter-spacing: 2px; color: var(--text-dim); }
      .peer-count { font-family: var(--font-mono); font-size: 11px; background: var(--bg3); border: 1px solid var(--border); border-radius: 99px; padding: 1px 7px; color: var(--green); }

      /* Buttons */
      .btn-sm { font-family: var(--font-mono); font-size: 11px; background: transparent; border: 1px solid var(--border-bright); color: var(--text-dim); padding: 3px 8px; border-radius: var(--radius); cursor: pointer; transition: all 0.15s; }
      .btn-sm:hover { border-color: var(--blue); color: var(--blue); }
      .btn-danger { border-color: rgba(255,76,76,0.3) !important; color: var(--red) !important; }
      .btn-danger:hover { background: rgba(255,76,76,0.1) !important; }
      .btn-remove { width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--border); background: transparent; color: var(--text-dim); cursor: pointer; font-size: 10px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: all 0.15s; }
      .btn-remove:hover { border-color: var(--red); color: var(--red); }
      .btn-get { font-family: var(--font-mono); font-size: 11px; padding: 4px 10px; background: rgba(0,229,160,0.1); border: 1px solid rgba(0,229,160,0.3); color: var(--green); border-radius: var(--radius); cursor: pointer; white-space: nowrap; flex-shrink: 0; transition: all 0.15s; }
      .btn-get:hover { background: rgba(0,229,160,0.2); transform: translateY(-1px); }

      /* Peer panel */
      .peers-panel { }
      .peer-list { overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 5px; -webkit-overflow-scrolling: touch; }
      .peer-card { padding: 9px 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); cursor: pointer; transition: all 0.15s; display: flex; flex-direction: column; gap: 5px; }
      .peer-card:hover { border-color: var(--border-bright); background: var(--bg3); }
      .peer-card.selected { border-color: var(--green); background: rgba(0,229,160,0.05); }
      .pc-top { display: flex; align-items: center; gap: 7px; }
      .pc-os-icon { font-size: 18px; flex-shrink: 0; }
      .pc-name-group { flex: 1; min-width: 0; }
      .pc-name { font-weight: 600; font-size: 12px; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pc-ip { font-family: var(--font-mono); font-size: 10px; color: var(--green); opacity: 0.8; display: block; }
      .pc-badges { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }
      .badge-files { font-family: var(--font-mono); font-size: 9px; background: rgba(167,139,250,0.15); border: 1px solid rgba(167,139,250,0.3); color: var(--purple); padding: 1px 5px; border-radius: 3px; white-space: nowrap; }
      .badge-sel { font-family: var(--font-mono); font-size: 9px; background: rgba(0,229,160,0.15); border: 1px solid rgba(0,229,160,0.3); color: var(--green); padding: 1px 5px; border-radius: 3px; }
      .pc-pills { display: flex; flex-wrap: wrap; gap: 3px; }
      .pill { font-family: var(--font-mono); font-size: 9px; padding: 1px 5px; border-radius: 3px; }
      .pill-os { background: rgba(30,144,255,0.1); color: var(--blue); border: 1px solid rgba(30,144,255,0.2); }
      .pill-br { background: rgba(245,166,35,0.1); color: var(--amber); border: 1px solid rgba(245,166,35,0.2); }

      /* Empty states */
      .empty-peers, .empty-transfers, .empty-shares, .empty-browse { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--text-dim); font-size: 13px; padding: 24px; text-align: center; }
      .hint { font-size: 11px; opacity: 0.7; max-width: 200px; }
      .browse-empty-icon { font-size: 32px; margin-bottom: 4px; }
      .pulse-ring { width: 40px; height: 40px; border-radius: 50%; border: 2px solid var(--green); opacity: 0.6; animation: pulse 2s ease-out infinite; margin-bottom: 8px; }
      @keyframes pulse { 0% { transform: scale(0.5); opacity: 0.6; } 100% { transform: scale(2); opacity: 0; } }

      /* My Shares panel */
      .shares-panel { background: var(--bg4); }
      .share-dropzone { margin: 10px 10px 0; border: 2px dashed var(--border-bright); border-radius: var(--radius); padding: 14px 10px; display: flex; flex-direction: column; align-items: center; gap: 5px; cursor: pointer; transition: all 0.2s; flex-shrink: 0; }
      .share-dropzone:hover { border-color: var(--green); background: rgba(0,229,160,0.04); }
      .share-dropzone.dragging { border-color: var(--green); background: rgba(0,229,160,0.08); }
      .share-drop-icon { font-size: 20px; color: var(--text-dim); line-height: 1; }
      .share-drop-text { font-size: 11px; color: var(--text-dim); font-family: var(--font-mono); }
      .share-list { flex: 1; overflow-y: auto; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; -webkit-overflow-scrolling: touch; }
      .share-row { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); }
      .share-file-icon { font-size: 16px; flex-shrink: 0; }
      .share-file-info { flex: 1; min-width: 0; }
      .share-file-name { font-size: 12px; font-weight: 500; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .share-file-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .shares-footer { padding: 8px 12px; border-top: 1px solid var(--border); flex-shrink: 0; }
      .shares-notice { font-family: var(--font-mono); font-size: 10px; color: var(--green); opacity: 0.8; }

      /* Browse panel */
      .browse-panel { }
      .browse-list { flex: 1; overflow-y: auto; padding: 6px 8px; display: flex; flex-direction: column; gap: 8px; -webkit-overflow-scrolling: touch; }
      .browse-group { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
      .browse-group-header { display: flex; align-items: center; gap: 7px; padding: 7px 10px; background: var(--bg2); border-bottom: 1px solid var(--border); }
      .bg-icon { font-size: 15px; }
      .bg-name { font-weight: 600; font-size: 12px; color: var(--text-bright); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bg-ip { font-family: var(--font-mono); font-size: 10px; color: var(--green); opacity: 0.8; }
      .bg-count { font-family: var(--font-mono); font-size: 10px; color: var(--purple); background: rgba(167,139,250,0.1); border: 1px solid rgba(167,139,250,0.2); padding: 1px 6px; border-radius: 99px; white-space: nowrap; }
      .browse-file-row { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-bottom: 1px solid var(--border); background: var(--bg3); }
      .browse-file-row:last-child { border-bottom: none; }
      .bf-icon { font-size: 16px; flex-shrink: 0; }
      .bf-info { flex: 1; min-width: 0; }
      .bf-name { font-size: 12px; font-weight: 500; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bf-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }

      /* Right panel: push + transfers */
      .right-panel { }
      .send-area { padding: 10px; display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; border-bottom: 1px solid var(--border); }
      .send-target { display: flex; align-items: center; gap: 8px; }
      .st-icon { font-size: 22px; }
      .st-name { font-weight: 600; font-size: 13px; color: var(--text-bright); }
      .st-meta { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .send-hint { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); text-align: center; padding: 4px 0; }
      .dropzone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; border: 2px dashed var(--border-bright); border-radius: var(--radius); padding: 20px 10px; cursor: pointer; transition: all 0.2s; color: var(--text-dim); }
      .dropzone:hover:not(.disabled) { border-color: var(--blue); background: rgba(30,144,255,0.04); color: var(--blue); }
      .dropzone.dragging { border-color: var(--blue); background: rgba(30,144,255,0.08); color: var(--blue); }
      .dropzone.disabled { opacity: 0.4; cursor: not-allowed; }
      .drop-icon { font-size: 24px; }
      .drop-text { font-size: 12px; font-weight: 500; text-align: center; }
      .divider { height: 1px; background: var(--border); flex-shrink: 0; }

      /* Transfers */
      .transfer-list { flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 6px; -webkit-overflow-scrolling: touch; }
      .transfer-row { display: flex; gap: 8px; padding: 9px 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); transition: border-color 0.3s; }
      .transfer-row.done { border-color: rgba(0,229,160,0.25); }
      .ti { font-size: 18px; line-height: 1; flex-shrink: 0; padding-top: 2px; }
      .transfer-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .transfer-header { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
      .transfer-name { font-weight: 600; font-size: 12px; color: var(--text-bright); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 130px; }
      .transfer-dir { font-family: var(--font-mono); font-size: 10px; white-space: nowrap; }
      .transfer-dir.in { color: var(--blue); }
      .transfer-dir.out { color: var(--amber); }
      .transfer-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .progress-track { height: 3px; background: var(--bg3); border-radius: 2px; overflow: hidden; }
      .progress-fill { height: 100%; background: linear-gradient(90deg, var(--blue), var(--green)); border-radius: 2px; transition: width 0.2s ease; }
      .transfer-footer { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .transfer-pct { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .transfer-speed { font-family: var(--font-mono); font-size: 10px; color: var(--amber); margin-left: auto; }
      .transfer-status { font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.5px; padding: 1px 5px; border-radius: 3px; }
      .transfer-status.transferring { background: rgba(30,144,255,0.15); color: var(--blue); }
      .transfer-status.connecting { background: rgba(245,166,35,0.15); color: var(--amber); }
      .transfer-status.done { background: rgba(0,229,160,0.15); color: var(--green); }
      .transfer-status.error { background: rgba(255,76,76,0.15); color: var(--red); }
      .transfer-status.cancelled { background: rgba(90,122,150,0.15); color: var(--text-dim); }
      .btn-cancel { margin-left: auto; width: 18px; height: 18px; border-radius: 50%; border: 1px solid rgba(255,76,76,0.3); background: transparent; color: var(--red); cursor: pointer; font-size: 9px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: all 0.15s; opacity: 0.7; }
      .btn-cancel:hover { opacity: 1; background: rgba(255,76,76,0.1); }
      .download-link { font-family: var(--font-mono); font-size: 10px; color: var(--green); text-decoration: none; margin-left: auto; }
      .download-link:hover { text-decoration: underline; }

      /* Footer */
      .footer { padding: 6px 20px; border-top: 1px solid var(--border); background: var(--bg2); font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap; }
      .footer code { color: var(--blue); word-break: break-all; }
      .footer-sep { color: var(--border-bright); }
      .footer-sharing { color: var(--green); }

      /* Modal */
      .modal-overlay { position: fixed; inset: 0; background: rgba(8,12,16,0.95); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(4px); padding: 16px; }
      .modal { background: var(--bg2); border: 1px solid var(--border-bright); border-radius: 12px; padding: 40px 36px; width: 440px; max-width: 100%; max-height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; box-shadow: 0 0 60px rgba(0,229,160,0.06), 0 24px 48px rgba(0,0,0,0.5); -webkit-overflow-scrolling: touch; }
      .modal-logo { font-family: var(--font-mono); font-size: 28px; font-weight: 600; color: var(--green); text-align: center; }
      .modal-sub { text-align: center; color: var(--text-dim); font-size: 13px; margin-top: -12px; }
      .field { display: flex; flex-direction: column; gap: 6px; }
      .field label { font-family: var(--font-mono); font-size: 10px; letter-spacing: 1.5px; color: var(--text-dim); text-transform: uppercase; }
      .field input { background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 10px 12px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 16px; outline: none; transition: border-color 0.15s; -webkit-appearance: none; }
      .field input:focus { border-color: var(--green); }
      .field input::placeholder { color: var(--text-dim); }
      .field-hint { font-size: 11px; color: var(--text-dim); }
      .field-hint code { color: var(--blue); font-family: var(--font-mono); }
      .field-hint strong { color: var(--text-bright); }
      .btn-connect { padding: 12px 24px; background: var(--green); color: #080c10; border: none; border-radius: var(--radius); font-family: var(--font-mono); font-size: 13px; font-weight: 700; cursor: pointer; transition: all 0.15s; -webkit-appearance: none; }
      .btn-connect:hover:not(:disabled) { filter: brightness(1.1); transform: translateY(-1px); box-shadow: 0 4px 16px rgba(0,229,160,0.3); }
      .btn-connect:disabled { opacity: 0.5; cursor: wait; }

      ::-webkit-scrollbar { width: 4px; }
      ::-webkit-scrollbar-track { background: var(--bg); }
      ::-webkit-scrollbar-thumb { background: var(--border-bright); border-radius: 2px; }

      /* ─── Tablet: 2-column layout ─── */
      @media (max-width: 1000px) {
        .main { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
        .panel { border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
        .panel:nth-child(2n) { border-right: none; }
        .panel:nth-last-child(-n+2) { border-bottom: none; }
      }

      /* ─── Mobile: single-column scrollable layout ─── */
      @media (max-width: 600px) {
        /* Header compact */
        .header { padding: 8px 12px; gap: 8px; }
        .header-title { font-size: 14px; }
        .header-center { display: none; }
        .logo-sm { font-size: 16px; }

        /* Switch main from grid to scrollable column */
        .main {
          display: flex;
          flex-direction: column;
          overflow-y: auto;
          overflow-x: hidden;
          -webkit-overflow-scrolling: touch;
          min-height: 0;
        }
        .panel {
          border-right: none !important;
          border-bottom: 1px solid var(--border);
          overflow: visible;
          flex-shrink: 0;
          min-height: 0;
        }
        .panel:last-child { border-bottom: none; }

        /* Peers panel — show as compact horizontal scroll or limited height */
        .peers-panel { max-height: 220px; overflow: hidden; }
        .peer-list { overflow-y: auto; max-height: 170px; -webkit-overflow-scrolling: touch; }

        /* Shares panel — auto height based on content */
        .shares-panel { }
        .share-list { max-height: 200px; overflow-y: auto; -webkit-overflow-scrolling: touch; }

        /* Browse panel — auto height based on content */
        .browse-panel { }
        .browse-list { max-height: 250px; overflow-y: auto; -webkit-overflow-scrolling: touch; }

        /* Right panel (push + transfers) */
        .right-panel { }
        .transfer-list { max-height: 200px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
        .transfer-name { max-width: 160px; }

        /* Dropzone bigger touch target */
        .dropzone { padding: 16px 10px; min-height: 70px; }
        .share-dropzone { padding: 12px 8px; }

        /* Buttons: enlarge for touch */
        .btn-sm { padding: 6px 12px; font-size: 12px; min-height: 36px; display: inline-flex; align-items: center; justify-content: center; }
        .btn-remove { width: 32px; height: 32px; font-size: 12px; }
        .btn-get { padding: 8px 14px; font-size: 12px; min-height: 36px; }
        .btn-cancel { width: 28px; height: 28px; font-size: 11px; }
        .btn-connect { padding: 14px 24px; font-size: 14px; min-height: 48px; }

        /* Peer card bigger touch target */
        .peer-card { padding: 12px; }

        /* Browse file rows bigger touch target */
        .browse-file-row { padding: 10px; }
        .share-row { padding: 10px 8px; }

        /* Footer compact */
        .footer { padding: 6px 12px; gap: 4px; justify-content: center; text-align: center; }
        .footer-sep { display: none; }
        .footer > span { display: block; width: 100%; }

        /* Modal mobile adjustments */
        .modal { padding: 28px 20px; border-radius: 10px; }
        .modal-logo { font-size: 24px; }

        /* Send area adjustments */
        .send-hint { font-size: 12px; padding: 8px 0; }
      }

      /* ─── Very small screens (iPhone SE, etc.) ─── */
      @media (max-width: 380px) {
        .header { padding: 6px 8px; }
        .header-title { display: none; }
        .modal { padding: 20px 16px; }
        .modal-logo { font-size: 22px; }
        .field input { font-size: 16px; padding: 12px; }
      }

      /* ─── Landscape mobile ─── */
      @media (max-height: 500px) and (orientation: landscape) {
        .header { padding: 4px 12px; }
        .header-title { display: none; }
        .footer { padding: 3px 12px; }
        .modal { padding: 16px 20px; gap: 12px; }
        .modal-logo { font-size: 20px; }
        .modal-sub { margin-top: -8px; font-size: 11px; }
        .btn-connect { padding: 8px 20px; }
      }

      /* Prevent iOS zoom on input focus */
      @supports (-webkit-touch-callout: none) {
        .field input { font-size: 16px; }
      }
    `}</style>
  );
}
