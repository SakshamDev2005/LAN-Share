# Bugfix Requirements Document

## Introduction

Three bugs affect non-file payload transfers (text, clipboard, link) and relay-transport transfers in LanShare. Bug 1 corrupts the wire data for any text/clipboard/link send due to improper `ArrayBuffer` slicing. Bug 2 causes every file saved via the WebSocket relay fallback to be stored in IndexedDB with `undefined` as its filename. Bug 3 means relay-transport transfers never report intermediate progress, jumping directly from 0% to 100% when the transfer completes.

---

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a text, clipboard, or link payload is sent THEN the system encodes the string with `TextEncoder.encode()` and reads `.buffer` directly, causing the raw buffer to contain extra padding bytes beyond the encoded content, which corrupts the data received by the peer

1.2 WHEN a relay-transport transfer completes and the file is saved to IndexedDB THEN the system passes `meta.fileName` as the filename, which is `undefined` because the sender stores the filename under `meta.name`, resulting in all relay-received files being persisted with an `undefined` filename

1.3 WHEN a relay-transport transfer is in progress THEN the system does not call `updateTransfer` for each received chunk, so the progress indicator remains at 0% for the entire duration of the transfer and jumps to 100% only upon completion

### Expected Behavior (Correct)

2.1 WHEN a text, clipboard, or link payload is sent THEN the system SHALL slice the `ArrayBuffer` to the exact byte bounds of the encoded content (`byteOffset` to `byteOffset + byteLength`) so that the wire buffer contains only the encoded bytes, producing correct data at the receiver

2.2 WHEN a relay-transport transfer completes and the file is saved to IndexedDB THEN the system SHALL use `meta.name` as the filename, matching the field name set by the sender, so that relay-received files are persisted with the correct filename

2.3 WHEN a relay-transport transfer is in progress and a chunk is received THEN the system SHALL call `updateTransfer` with the current progress percentage so that the UI reflects incremental progress from 0% to 100% as chunks arrive

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a file payload is sent via WebRTC direct channels THEN the system SHALL CONTINUE TO read the file into an `ArrayBuffer` and transmit it without modification across all parallel streams

3.2 WHEN a text, clipboard, or link payload is sent via WebRTC direct channels and correctly received THEN the system SHALL CONTINUE TO decode the received bytes with `TextDecoder` and display the content in the transfer UI

3.3 WHEN a file payload is received via the WebSocket relay fallback and saved to IndexedDB THEN the system SHALL CONTINUE TO persist the file blob and MIME type correctly alongside the now-correct filename

3.4 WHEN a WebRTC direct-channel transfer is in progress THEN the system SHALL CONTINUE TO report incremental progress via `updateTransfer` as each chunk is sent

3.5 WHEN gzip compression is applied before sending THEN the system SHALL CONTINUE TO compress the payload and set the `compressed` flag correctly for all payload types including text, clipboard, and link

3.6 WHEN AES-256-GCM encryption is applied before sending THEN the system SHALL CONTINUE TO encrypt the payload and embed the IV in the transfer metadata for all payload types including text, clipboard, and link

---

## Bug Condition Pseudocode

### Bug 1 — Buffer Detachment / Padding (text, clipboard, link)

```pascal
FUNCTION isBugCondition_1(X)
  INPUT: X of type SendPayload
  OUTPUT: boolean

  RETURN X.type IN {"text", "clipboard", "link"}
END FUNCTION

// Property: Fix Checking — exact buffer bounds
FOR ALL X WHERE isBugCondition_1(X) DO
  result ← sendPayload'(X)
  ASSERT wireBuffer.byteLength = TextEncoder().encode(X.data).byteLength
END FOR

// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition_1(X) DO
  ASSERT sendPayload(X) = sendPayload'(X)  // file payloads unaffected
END FOR
```

### Bug 2 — Relay fileName Field Mismatch

```pascal
FUNCTION isBugCondition_2(X)
  INPUT: X of type RelayCompleteEvent
  OUTPUT: boolean

  RETURN X.transport = "relay" AND X.payloadType = "file"
END FUNCTION

// Property: Fix Checking — correct filename in IndexedDB
FOR ALL X WHERE isBugCondition_2(X) DO
  result ← saveReceivedFile'(X)
  ASSERT result.fileName = X.meta.name AND result.fileName ≠ undefined
END FOR

// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition_2(X) DO
  ASSERT saveReceivedFile(X) = saveReceivedFile'(X)
END FOR
```

### Bug 3 — Relay Progress Never Updates

```pascal
FUNCTION isBugCondition_3(X)
  INPUT: X of type RelayChunkEvent
  OUTPUT: boolean

  RETURN X.transport = "relay" AND X.chunkIndex < X.nChunks - 1
END FUNCTION

// Property: Fix Checking — progress increments on each chunk
FOR ALL X WHERE isBugCondition_3(X) DO
  progressAfterChunk ← observedProgress'(X)
  ASSERT progressAfterChunk > 0 AND progressAfterChunk < 100
END FOR

// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition_3(X) DO  // WebRTC direct transfers
  ASSERT progressBehavior(X) = progressBehavior'(X)
END FOR
```
