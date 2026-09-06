# [LanShare]

> Peer-to-peer file transfer over your local network — no cloud, no accounts, no installs.

LanShare runs entirely in the browser. Files travel directly between devices via WebRTC. The signaling server only brokers the initial connection — it never sees your file data.

**Live:** [lanshare.vercel.app](https://lanshare.vercel.app)

---

## Features

| Feature | Description |
|---|---|
| **Share Files** | Select a peer, drop files, send. Drag & drop or click to browse. |
| **Browse & Pull** | Share files to a network library; any peer can pull them on demand. |
| **Text & Clipboard** | Send text, links, or clipboard content directly to a peer. |
| **Peer Chat** | Have an in-session conversation with a connected peer without storing chat logs. |
| **E2E Encrypted** | AES-256-GCM encryption in the browser. Files never touch the server. |
| **Offline / PWA** | Received files saved locally (IndexedDB). Installable as a PWA. |
| **Relay Fallback** | Auto-falls back to WS relay if WebRTC P2P fails (strict NAT, VPN). |

---

## Stack

- **Frontend** — React + Vite, deployed on Vercel
- **Signaling server** — Node.js + `ws`, deployed on Railway
- **P2P transport** — WebRTC Data Channels (STUN + optional TURN)

---

## Local Development

### 1. Signaling server

```bash
cd server
npm install
npm run dev        # starts on port 4000
```

### 2. Frontend

```bash
npm install
npm run dev        # starts on http://localhost:5173
```

The frontend auto-connects to `ws://localhost:4000` in dev mode.

---

## Environment Variables

### Frontend (Vite build)

Set these on Vercel (or in a `.env.local` file locally):

| Variable | Description |
|---|---|
| `VITE_SIGNALING_URL` | Full `wss://` URL of your deployed signaling server |
| `VITE_TURN_USER` | TURN server username (optional, for internet transfers) |
| `VITE_TURN_CRED` | TURN server credential (optional) |

If `VITE_SIGNALING_URL` is not set, the frontend falls back to `ws://<hostname>:4000`.

### Signaling server

| Variable | Description |
|---|---|
| `PORT` | Port to listen on (Railway sets this automatically) |
| `ALLOWED_ORIGIN` | Restrict WebSocket connections to your Vercel domain (e.g. `https://lanshare.vercel.app`) |

---

## Deployment

### Frontend → Vercel

1. Import the repo in Vercel
2. Framework: **Vite** — build command `npm run build`, output `dist`
3. Add `VITE_SIGNALING_URL` pointing to your Railway server URL
4. Deploy — Vercel handles the rest via `vercel.json`

The included GitHub Actions workflow (`.github/workflows/deploy.yml`) also supports deploying to **GitHub Pages** on every push to `master`.

### Signaling server → Railway

1. Point Railway at the `server/` subdirectory (or use the included `railway.json`)
2. Set `ALLOWED_ORIGIN` to your Vercel URL
3. Railway reads `Procfile` → `node signaling.js`

---

## Project Structure

```
lanshare/
├── src/
│   ├── App.jsx              # Main UI
│   ├── hooks/
│   │   ├── useSignaling.js  # WebSocket signaling + crypto init
│   │   └── useWebRTC.js     # P2P connections, transfers, relay
│   └── utils/
│       ├── crypto.js        # ECDH key exchange + AES-256-GCM
│       ├── transferEngine.js# Chunking, compression, speed tracker
│       ├── wsRelay.js       # WS relay fallback transport
│       ├── idb.js           # IndexedDB (offline file storage)
│       └── deviceInfo.js    # UA parsing, local IP detection
├── server/
│   └── signaling.js         # WebSocket signaling server
├── public/
│   └── sw.js                # PWA service worker
└── vite.config.js
```

---

## License

MIT — [SakshamDev2005](https://github.com/SakshamDev2005)
