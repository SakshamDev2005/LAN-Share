# LanShare — P2P LAN File Transfer

Send files directly between devices on your local network using WebRTC.
**No files ever touch the signaling server** — they transfer peer-to-peer.

## Architecture

```
Device A ──WebSocket──► Signaling Server ◄──WebSocket── Device B
Device A ◄────────────── WebRTC P2P DataChannel ──────────────► Device B
                          (actual file bytes)
```

The signaling server only exchanges WebRTC handshake messages (offer/answer/ICE candidates).

## Quick Start

### 1. Start the Signaling Server

Pick **one machine** on your LAN to run the server.

```bash
cd server
npm install
npm start
```

You'll see output like:
```
🚀 LanShare Signaling Server running on port 4000

📡 Connect from any device on your LAN:
   ws://192.168.1.42:4000
   ws://localhost:4000  (this machine)
```

### 2. Start the Frontend

```bash
# from the project root
npm install
npm run dev
```

Vite will print something like:
```
  ➜  Local:   http://localhost:5173/
  ➜  Network: http://192.168.1.42:5173/
```

### 3. Open on Multiple Devices

Open **`http://<your-machine-ip>:5173`** in a browser on every device you want to use.

On the setup screen:
- **Signaling Server**: enter `ws://192.168.1.42:4000` (your server's LAN IP)
- **Your Display Name**: choose a name for this device

### 4. Send Files

1. You'll see other connected devices in the **PEERS** panel
2. Click a peer to select them (they turn green)
3. Drop files or click the **SEND FILES** zone
4. The recipient automatically gets a download prompt when the transfer completes

## How It Works

| Step | Description |
|------|-------------|
| 1 | Both clients connect to the WebSocket signaling server |
| 2 | Server assigns each peer a UUID and broadcasts the peer list |
| 3 | Sender creates an `RTCPeerConnection` + `DataChannel` and sends an SDP offer via the signaling server |
| 4 | Receiver replies with an SDP answer |
| 5 | ICE candidates are exchanged to establish the direct path |
| 6 | DataChannel opens — file is chunked (64 KB pieces) and sent as `ArrayBuffer` |
| 7 | Receiver reassembles chunks into a `Blob` and triggers a browser download |

## Notes

- Works on LAN (same Wi-Fi or Ethernet) and Bluetooth PAN
- STUN servers (Google) are used for ICE — no TURN server configured, so devices must be on the same network
- Multiple simultaneous transfers are supported
- No size limit beyond your browser's memory for the receiver-side reassembly

## Tech Stack

- **Frontend**: React 18 + Vite + WebRTC (`RTCPeerConnection`, `RTCDataChannel`)
- **Signaling Server**: Node.js + `ws` (WebSocket library)
- **Discovery**: Signaling server broadcasts connected peer list
- **Transfer**: Direct WebRTC DataChannel, chunked `ArrayBuffer` streaming
