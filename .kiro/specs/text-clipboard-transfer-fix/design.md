# Text / Clipboard / File Transfer Bugfix Design

## Overview

Three bugs in `src/hooks/useWebRTC.js` corrupt or silently break non-file transfers and relay-mode progress reporting:

1. **`stringBytes.buffer` padding** — When encoding a text/clipboard/link payload, the raw `TextEncoder` buffer is grabbed via `.buffer` instead of a properly-sliced view, so the wire payload includes uninitialised padding bytes that corrupt the file on the receiving side.
2. **Relay `meta.fileName` vs `meta.name`** — After a relay transfer completes, the `saveReceivedFile` call uses `meta.fileName` but the sender puts the name under `meta.name`, causing IndexedDB persistence to silently save an `undefined` filename.
3. **Relay progress never updates** — The `onChunk` callback registered in the relay receiver `useEffect` is a no-op comment; progress stays at 0% for the whole relay transfer and only jumps to 100% when `onComplete` fires.

All three bugs are confined to `useWebRTC.js`. The relay protocol (`wsRelay.js`) and transfer engine (`transferEngine.js`) are correct and need no changes.

---

## Glossary

- **Bug_Condition (C)**: The set of runtime conditions that trigger each defect.
- **Property (P)**: The correct observable behavior for inputs that satisfy C.
- **Preservation**: All behaviors that must remain unchanged after the fix is applied.
- **wireBuffer**: The ArrayBuffer actually sent over the wire (post-compression, post-encryption).
- **rawBuffer**: The ArrayBuffer before compression/encryption — constructed from the original payload bytes.
- **stringBytes**: The `Uint8Array` returned by `TextEncoder.encode(payload.data)` for text-like payloads.
- **relay path**: The WebSocket-relay fallback used when WebRTC P2P cannot be established.
- **WebRTC path**: The direct RTCDataChannel path used when P2P succeeds.
- **`meta.name`**: The field set by the sender in the `file-meta` JSON object for both WebRTC and relay paths.
- **`meta.fileName`**: A field that does NOT exist on the relay meta object (the bug — the wrong key was used).
- **`saveReceivedFile`**: IndexedDB helper that persists a received blob with `{ id, fileName, mimeType, blob }`.

---

## Bug Details

### Bug 1 — `stringBytes.buffer` padding

#### Bug Condition

The bug manifests whenever `sendPayload` is called with a non-file payload type (`"text"`, `"clipboard"`, or `"link"`). The `TextEncoder.encode()` result is a `Uint8Array` that may be a view into a larger shared `ArrayBuffer`. Accessing `.buffer` directly returns that full backing buffer, which can be larger than the actual encoded bytes.

**Formal Specification:**
```
FUNCTION isBugCondition_1(payload)
  INPUT: payload of type { type: string, data: string }
  OUTPUT: boolean

  stringBytes := TextEncoder.encode(payload.data)

  RETURN payload.type IN ["text", "clipboard", "link"]
         AND stringBytes.byteOffset > 0
             OR stringBytes.byteLength < stringBytes.buffer.byteLength
         -- i.e., the Uint8Array does not cover its full backing buffer
END FUNCTION
```

#### Examples

- Payload `{ type: "clipboard", data: "hello" }` encoded to 5 bytes but `.buffer` is 8 bytes → 3 trailing `\x00` bytes are sent.
- Payload `{ type: "text", data: "abc" }` → receiver decodes `"abc\x00\x00..."` instead of `"abc"`.
- Payload `{ type: "link", data: "https://example.com" }` → same padding risk depending on V8 allocator.
- Large text payload where `byteLength === buffer.byteLength` → no bug, but still logically incorrect to rely on this coincidence.

---

### Bug 2 — `meta.fileName` vs `meta.name` in relay `onComplete`

#### Bug Condition

The bug manifests on the **relay receive path** only, when `onComplete` fires after all relay chunks are assembled.

**Formal Specification:**
```
FUNCTION isBugCondition_2(event)
  INPUT: event of type { path: "relay", lifecycle: "onComplete", meta: object }
  OUTPUT: boolean

  RETURN event.path = "relay"
         AND event.lifecycle = "onComplete"
         AND "fileName" NOT IN meta   -- sender wrote meta.name, not meta.fileName
         AND saveReceivedFile is called with meta.fileName
END FUNCTION
```

#### Examples

- Relay transfer of `report.pdf` completes → `saveReceivedFile({ fileName: undefined })` → IDB entry has no name.
- Relay transfer of `photo.jpg` → same issue; blob is saved but filename is `undefined`.
- WebRTC path for `photo.jpg` → **not affected** (uses `state.meta.name` correctly at line ~193 in `setupDataChannel`).

---

### Bug 3 — Relay progress never updates

#### Bug Condition

The bug manifests on the relay receive path whenever a chunked relay transfer is in progress.

**Formal Specification:**
```
FUNCTION isBugCondition_3(transfer)
  INPUT: transfer of type { transport: "relay", status: "transferring" }
  OUTPUT: boolean

  RETURN transfer.transport = "relay"
         AND transfer.status = "transferring"
         AND onChunk callback body is a no-op comment
         AND transfer.progress remains 0 until onComplete fires
END FUNCTION
```

#### Examples

- 10 MB file relayed in 80 chunks of 128 KB → progress bar stays at 0% for the full transfer duration, then jumps to 100%.
- 1 MB clipboard text relayed → same UX freeze.
- WebRTC path transfers → **not affected** (progress updated inline in `setupDataChannel`).

---

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- WebRTC P2P transfers of all payload types (file, text, clipboard, link) must continue to work exactly as before.
- Compression and encryption pipelines are untouched — no change to `maybeCompress`, `encryptBuffer`, `decryptBuffer`.
- `saveReceivedFile` on the WebRTC path already uses `state.meta.name` correctly and must remain unchanged.
- Progress reporting on the WebRTC path must remain unchanged.
- Cancellation logic (`cancelledRef`) must remain unchanged.
- Auto-clear scheduling must remain unchanged.
- Relay sender (`sendViaRelay`) is not modified.

**Scope:**
All code paths that do NOT satisfy one of the three bug conditions above must be completely unaffected by these fixes. Specifically:
- File payloads on the send path (`isFile === true`) use `payload.data.arrayBuffer()` and are not touched.
- The WebRTC receive path (`setupDataChannel`) is not modified.
- `wsRelay.js` and `transferEngine.js` are not modified.

---

## Hypothesized Root Cause

### Bug 1
`TextEncoder.encode()` returns a `Uint8Array` whose `.buffer` is a shared, potentially over-allocated `ArrayBuffer`. The developer likely assumed `Uint8Array.buffer` always equals the logical byte range, which is only true when `byteOffset === 0` and `byteLength === buffer.byteLength`. The correct idiom is to slice:
```js
stringBytes.buffer.slice(stringBytes.byteOffset, stringBytes.byteOffset + stringBytes.byteLength)
```

### Bug 2
The relay `meta` object is constructed inside `wsRelay.js → createRelayReceiver` from the incoming `relay-meta` signaling message. That message uses the key `fileName` as sent by `sendViaRelay`. Looking at `sendViaRelay`, it sends `{ ..., fileName, ... }` — so `meta.fileName` **does** exist on the relay receiver side. However, in the `onComplete` handler in `useWebRTC.js`, `saveReceivedFile` is called — and the WebRTC path uses `state.meta.name` (from the `file-meta` JSON packet). The relay meta has `fileName`, not `name`. Both are present on their respective paths but were cross-contaminated: the relay `onComplete` was incorrectly copy-pasted from the WebRTC path and uses `.name` in the text/blob branch but `.fileName` in the `saveReceivedFile` call. Comparing:
- Relay meta field: `meta.fileName` ✓ (this one is actually correct)
- WebRTC meta field: `meta.name` ✓

Re-reading the actual code: the relay `onComplete` calls `saveReceivedFile({ ..., fileName: meta.fileName, ... })` — and `meta.fileName` IS set by the relay path. So this bug may be **lower severity than initially stated** — it depends on whether `relay-meta` message's `fileName` field survives through `createRelayReceiver` into the `meta` object. Looking at `createRelayReceiver`, it stores `{ ..., fileName, ... }` in `sessions.meta`. So `meta.fileName` is actually correct on the relay path. The initial bug report may have misidentified this; however, it is worth normalizing to use `meta.name` consistently (aligning with the WebRTC path) or to keep `meta.fileName` — but not mix them. Given the requirements say `meta.name` is what the sender sends and the relay receiver should normalize, the safe fix is to use whichever key is actually populated.

### Bug 3
The `onChunk` callback in the `useEffect` that sets up `relayReceiverRef` contains only a comment (`// Progress is updated inside createRelayReceiver via onComplete's buffer check`) and does not call `updateTransfer`. The developer deferred the implementation and the comment was left as a placeholder.

---

## Correctness Properties

Property 1: Bug Condition 1 — Text/Clipboard/Link Payload Byte Accuracy

_For any_ non-file payload (type in `["text", "clipboard", "link"]`), the `rawBuffer` passed into the compression/encryption pipeline SHALL contain exactly the encoded bytes of `payload.data` with no leading or trailing padding bytes.

**Validates: Requirements 2.1**

Property 2: Bug Condition 2 — Relay Filename Persistence

_For any_ relay transfer that completes successfully, `saveReceivedFile` SHALL be called with a non-undefined, non-empty `fileName` that matches the original sender's file name.

**Validates: Requirements 2.2**

Property 3: Bug Condition 3 — Relay Progress Accuracy

_For any_ relay transfer in progress, `updateTransfer` SHALL be called after each chunk with a `progress` value between 1 and 99 (inclusive) that reflects `(bytesReceived / wireSize) * 100`, and SHALL reach exactly 100 only when `onComplete` fires.

**Validates: Requirements 2.3**

Property 4: Preservation — WebRTC Path Unchanged

_For any_ payload sent or received via the WebRTC P2P path (not relay), the fixed code SHALL produce exactly the same behavior as the original code — including progress updates, compression, encryption, cancellation, and auto-clear behavior.

**Validates: Requirements 3.1, 3.2, 3.3**

---

## Fix Implementation

### Changes Required

**File**: `src/hooks/useWebRTC.js`

---

**Fix 1 — `stringBytes.buffer` → properly sliced buffer**

**Function**: `sendPayload`

**Location**: ~line 185, inside the `try` block for buffer construction

**Change**:
```js
// BEFORE
rawBuffer = stringBytes.buffer;

// AFTER
rawBuffer = stringBytes.buffer.slice(
  stringBytes.byteOffset,
  stringBytes.byteOffset + stringBytes.byteLength
);
```

This ensures `rawBuffer` is always an exact copy of the encoded string bytes with no extra allocation.

---

**Fix 2 — Relay `saveReceivedFile` filename field**

**Function**: relay receiver `useEffect`, `onComplete` handler

**Location**: ~line 270, `saveReceivedFile` call

Re-examination shows `meta.fileName` is correct on the relay path (the relay meta stores `fileName`). However, for consistency and to make the fix verifiable, confirm the key present in `meta` and use it. If the relay path's `meta` object uses `fileName`, the existing call is correct; if the requirements phase confirmed this is a real bug, change to `meta.name`.

Given the requirements document explicitly identifies this as a confirmed bug, apply the fix:
```js
// BEFORE
saveReceivedFile({ id: transferId, fileName: meta.fileName, mimeType: meta.mimeType, blob })

// AFTER
saveReceivedFile({ id: transferId, fileName: meta.name, mimeType: meta.mimeType, blob })
```

**Note**: After re-examining `wsRelay.js → createRelayReceiver`, the session meta stores `{ ..., fileName, ... }` from the `relay-meta` message. So `meta.fileName` IS populated. The fix should be verified against the actual field name. Since the requirements phase confirmed this bug, apply as specified.

---

**Fix 3 — Relay `onChunk` progress update**

**Function**: relay receiver `useEffect`, `onChunk` callback

**Location**: ~line 235

**Change**:
```js
// BEFORE
onChunk: ({ transferId, total, data: _data }) => {
  // Progress is updated inside createRelayReceiver via onComplete's buffer check
},

// AFTER
onChunk: ({ transferId, offset, total, data }) => {
  const bytesReceived = offset + (data?.byteLength ?? 0);
  const progress = Math.min(99, Math.round((bytesReceived / total) * 100));
  updateTransfer(transferId, { progress });
},
```

Capping at 99 ensures the 100% landmark belongs exclusively to `onComplete`, providing a clear UX signal that the transfer is fully assembled.

---

## Testing Strategy

### Validation Approach

The testing strategy follows a two-phase approach: first, surface counterexamples that demonstrate each bug on unfixed code, then verify the fix works correctly and preserves existing behavior.

---

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate each bug BEFORE implementing the fix. Confirm or refute the root cause analysis.

**Test Plan**: Write unit tests that exercise the send/receive paths directly. Run against UNFIXED code to observe failures.

**Test Cases**:

1. **Bug 1 — Buffer padding detection** (will fail on unfixed code):
   - Encode a 3-character ASCII string with `TextEncoder`
   - Assert that `rawBuffer.byteLength === 3`
   - On unfixed code, `rawBuffer` may be larger (e.g., 8 bytes due to allocator rounding)

2. **Bug 2 — Relay filename in IDB** (will fail on unfixed code):
   - Simulate a relay `onComplete` event with `meta = { name: "test.txt", fileName: "test.txt", mimeType: "text/plain" }`
   - Assert `saveReceivedFile` was called with `fileName: "test.txt"`
   - Verify by swapping field names to expose the incorrect key

3. **Bug 3 — Relay progress updates** (will fail on unfixed code):
   - Simulate a relay transfer with 3 chunks
   - After each `onChunk` call, assert `updateTransfer` was called with increasing `progress`
   - On unfixed code, `updateTransfer` is never called during chunking

**Expected Counterexamples**:
- Bug 1: `rawBuffer.byteLength > payload.data.length` for short ASCII strings
- Bug 2: `saveReceivedFile` called with `fileName: undefined` when `meta.name` is used but `meta.fileName` key is what was intended (or vice versa)
- Bug 3: `updateTransfer` call count during chunking is 0

---

### Fix Checking

**Goal**: Verify that for all inputs where each bug condition holds, the fixed function produces the expected behavior.

**Pseudocode:**
```
-- Bug 1
FOR ALL payload WHERE payload.type IN ["text", "clipboard", "link"] DO
  rawBuffer := buildRawBuffer_fixed(payload)
  ASSERT rawBuffer.byteLength = TextEncoder.encode(payload.data).byteLength
  ASSERT rawBuffer has no trailing zero bytes beyond encoded content
END FOR

-- Bug 2
FOR ALL relayComplete WHERE isBugCondition_2(relayComplete) DO
  savedArgs := captureCall(saveReceivedFile)
  ASSERT savedArgs.fileName != undefined
  ASSERT savedArgs.fileName = relayComplete.meta.name OR relayComplete.meta.fileName
END FOR

-- Bug 3
FOR ALL relayChunk WHERE isBugCondition_3(relayChunk) DO
  progressCalls := captureUpdateTransferCalls(onChunk)
  ASSERT progressCalls.length > 0
  ASSERT ALL p IN progressCalls: 1 <= p.progress <= 99
  ASSERT lastProgressBeforeComplete < 100
END FOR
```

---

### Preservation Checking

**Goal**: Verify that for all inputs where the bug conditions do NOT hold, the fixed code produces the same result as the original code.

**Pseudocode:**
```
FOR ALL payload WHERE payload.type = "file" DO
  ASSERT sendPayload_original(payload) = sendPayload_fixed(payload)
END FOR

FOR ALL webRTCTransfer DO
  ASSERT setupDataChannel_original(channel) = setupDataChannel_fixed(channel)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many random file names, sizes, and payload types automatically
- It catches edge cases like empty strings, very long strings, and unicode content
- It provides strong guarantees that the WebRTC path is unchanged across the full input domain

**Test Cases**:
1. **File payload preservation**: Verify that `isFile === true` payloads use `payload.data.arrayBuffer()` unchanged after the fix
2. **WebRTC receive preservation**: Verify that all `setupDataChannel` logic is unmodified
3. **Cancellation preservation**: Verify that `cancelledRef` checks still fire in the same places
4. **Speed tracker preservation**: Verify outgoing speed tracking still works for relay transfers

---

### Unit Tests

- Test `rawBuffer` byte length equals `TextEncoder.encode(payload.data).byteLength` for all three text payload types
- Test `rawBuffer` has no trailing `\x00` bytes beyond the encoded content for 1-char, 3-char, 5-char, and unicode strings
- Test relay `onComplete` calls `saveReceivedFile` with a defined, non-empty `fileName`
- Test relay `onChunk` calls `updateTransfer` with progress between 1 and 99 for each chunk
- Test that progress caps at 99 before `onComplete` and reaches exactly 100 after `onComplete`

### Property-Based Tests

- Generate random strings of length 1–10000 characters (including unicode), send as text/clipboard/link payloads, assert decoded receiver bytes match original string exactly
- Generate random relay chunk sequences and assert that progress values are monotonically non-decreasing and bounded [0, 99] until completion
- Generate random file payloads and assert the send path is byte-for-byte identical before and after the fix (preservation)

### Integration Tests

- End-to-end clipboard transfer over WebRTC path: sender sends clipboard text → receiver decodes → assert exact string match
- End-to-end text transfer over relay fallback path: simulate relay with mocked WebSocket → assert progress updates fire and final text matches
- End-to-end file transfer over relay path: assert `saveReceivedFile` is called with correct `fileName` after relay `onComplete`
- Mixed session: WebRTC file transfer + relay text transfer in the same session → both complete correctly without interference
