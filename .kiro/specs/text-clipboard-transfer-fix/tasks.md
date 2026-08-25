# Implementation Plan

- [ ] 1. Write bug condition exploration tests (BEFORE implementing any fix)
  - **Property 1: Bug Condition** - Text/Clipboard/Link Send Corruption + Relay Progress Bug
  - **CRITICAL**: These tests MUST FAIL on unfixed code — failure confirms the bugs exist
  - **DO NOT attempt to fix the tests or the code when they fail**
  - **NOTE**: These tests encode the expected behavior — they will validate the fixes when they pass after implementation
  - **GOAL**: Surface counterexamples that demonstrate each bug exists

  **Bug 1 — `stringBytes.buffer` padding (isBugCondition: payload.type is "text", "clipboard", or "link")**
  - Scope the property to concrete failing cases: any string whose `TextEncoder` output does not begin at byteOffset 0 in the underlying ArrayBuffer (i.e., `stringBytes.byteOffset !== 0`, which can happen with shared/pooled typed-array allocations)
  - Write a test that creates a `TextEncoder` result, manually shifts the byteOffset (or simulates the condition), calls `sendPayload` with payload.type = "text"/"clipboard"/"link", and asserts the wire buffer equals only the encoded bytes — NOT a larger padded ArrayBuffer
  - Expected behavior: `rawBuffer` contains exactly `stringBytes.byteLength` bytes of encoded text
  - Run test on UNFIXED code (`rawBuffer = stringBytes.buffer` line ~185)
  - **EXPECTED OUTCOME**: Test FAILS, demonstrating that the full backing ArrayBuffer (potentially with extra zero-padding) is used instead of the exact slice
  - Document the counterexample found (e.g., "rawBuffer.byteLength > stringBytes.byteLength when byteOffset > 0")

  **Bug 3 — Relay `onChunk` progress never updates (isBugCondition: file/text is received over WS relay transport)**
  - Scope the property to any relay transfer where at least one chunk arrives before `onComplete`
  - Simulate calling the relay receiver's `onChunk` callback and assert that `updateTransfer` is called with a non-zero progress value for that transferId
  - Run test on UNFIXED code (empty `onChunk` handler in `useWebRTC.js`)
  - **EXPECTED OUTCOME**: Test FAILS — `updateTransfer` is never called from `onChunk`, so progress stays at 0 for the entire relay transfer
  - Document the counterexample found (e.g., "progress remains 0 after first relay chunk arrives")

  - Mark task complete when tests are written, run, and failures are documented
  - _Requirements: 1.1, 1.2, 3.1_

- [ ] 2. Write preservation property tests (BEFORE implementing any fix)
  - **Property 2: Preservation** - File Transfers and WebRTC Text/Clipboard Transfers Unaffected
  - **IMPORTANT**: Follow observation-first methodology — observe behavior on UNFIXED code for non-buggy inputs
  - **isBugCondition is FALSE for**: (a) file payloads sent via WebRTC (`payload.type === "file"`), (b) text/clipboard/link payloads where `stringBytes.byteOffset === 0` (the common case in most JS engines today), (c) relay transfers for file payloads that reach `onComplete` (fileName resolution)

  **Observation steps on UNFIXED code:**
  - Observe: `sendPayload` with `payload.type = "file"` reads `rawBuffer = await payload.data.arrayBuffer()` — no `stringBytes` path is touched; wire size matches file size
  - Observe: relay `onComplete` for non-file payloads (text/clipboard/link) correctly decodes text without hitting `saveReceivedFile`
  - Observe: relay `onComplete` for file payloads calls `saveReceivedFile({ ..., fileName: meta.fileName, ... })` — works when `meta.fileName` is defined

  **Write property-based tests capturing these patterns:**
  - For all file payloads: `rawBuffer.byteLength === payload.data.size` (file path is unaffected by Fix 1)
  - For all text/clipboard/link payloads where `byteOffset === 0`: `rawBuffer.byteLength === stringBytes.byteLength` (most common case; Fix 1 must not break it)
  - For relay `onComplete` with `payloadType === "file"`: `saveReceivedFile` is called with a non-empty `fileName` string (Fix 2 must not break working cases)
  - For relay `onComplete` with text/clipboard/link payloads: `updateTransfer` is called with `status: "done"` and `textData` is the correct decoded string

  - Run tests on UNFIXED code — **EXPECTED OUTCOME**: All pass (establishes baseline to preserve)
  - Mark task complete when tests are written, run, and confirmed passing on unfixed code
  - _Requirements: 2.1, 2.2, 2.3, 3.2_

- [ ] 3. Fix text/clipboard/link send corruption, relay progress, and relay filename normalization

  - [ ] 3.1 Fix Bug 1 — slice `stringBytes.buffer` to the exact encoded region
    - In `sendPayload` (~line 185 of `src/hooks/useWebRTC.js`), replace:
      ```js
      rawBuffer = stringBytes.buffer;
      ```
      with:
      ```js
      rawBuffer = stringBytes.buffer.slice(
        stringBytes.byteOffset,
        stringBytes.byteOffset + stringBytes.byteLength
      );
      ```
    - This ensures `wireSize`, chunk offsets, and the receiver's pre-allocated buffer all reflect the true encoded byte count, not the backing ArrayBuffer's full size
    - _Bug_Condition: isBugCondition(payload) where payload.type ∈ { "text", "clipboard", "link" } AND stringBytes.byteOffset !== 0_
    - _Expected_Behavior: rawBuffer.byteLength === stringBytes.byteLength; receiver reconstructs the exact encoded text_
    - _Preservation: File payloads take the `isFile` branch and are unaffected; text payloads with byteOffset === 0 are unaffected (slice is a no-op)_
    - _Requirements: 1.1, 2.1_

  - [ ] 3.2 Fix Bug 2 — normalize `fileName` in relay `onComplete` for file payloads
    - In the relay receiver `useEffect` `onComplete` handler in `src/hooks/useWebRTC.js`, replace:
      ```js
      saveReceivedFile({ id: transferId, fileName: meta.fileName, mimeType: meta.mimeType, blob })
      ```
      with:
      ```js
      saveReceivedFile({ id: transferId, fileName: meta.fileName ?? meta.name, mimeType: meta.mimeType, blob })
      ```
    - Guards against a relay meta object that carries `name` instead of `fileName`, preventing a silent empty filename stored in IndexedDB
    - _Bug_Condition: isBugCondition(meta) where meta.fileName is undefined and meta.name is defined (relay path)_
    - _Expected_Behavior: saveReceivedFile receives a non-empty fileName string_
    - _Preservation: When meta.fileName is already defined, `?? meta.name` is never evaluated — existing behavior unchanged_
    - _Requirements: 2.3, 2.2_

  - [ ] 3.3 Fix Bug 3 — update progress in relay `onChunk` handler
    - In the relay receiver `useEffect` `onChunk` handler in `src/hooks/useWebRTC.js`, replace:
      ```js
      onChunk: ({ transferId, total, data: _data }) => {
        // Progress is updated inside createRelayReceiver via onComplete's buffer check
      },
      ```
      with:
      ```js
      onChunk: ({ transferId, offset, total, data }) => {
        const bytesReceived = offset + (data?.byteLength ?? 0);
        const progress = Math.min(99, Math.round((bytesReceived / total) * 100));
        updateTransfer(transferId, { progress });
      },
      ```
    - Caps at 99 to leave 100 for `onComplete`, giving a smooth progress bar throughout the relay transfer
    - _Bug_Condition: isBugCondition(transfer) where transfer uses relay transport and at least one relay-chunk message arrives before onComplete_
    - _Expected_Behavior: updateTransfer is called with increasing progress (1–99) for each chunk, then 100 on completion_
    - _Preservation: WebRTC transfers never call this onChunk callback — unaffected_
    - _Requirements: 3.1, 2.1_

  - [ ] 3.4 Verify bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - Text/Clipboard/Link Send Corruption + Relay Progress Bug
    - **IMPORTANT**: Re-run the SAME tests from task 1 — do NOT write new tests
    - The tests from task 1 encode the expected behavior for all three bugs
    - Run bug condition exploration tests from step 1
    - **EXPECTED OUTCOME**: All tests PASS (confirms all three bugs are fixed)
    - _Requirements: 1.1, 1.2, 3.1_

  - [ ] 3.5 Verify preservation tests still pass
    - **Property 2: Preservation** - File Transfers and WebRTC Text/Clipboard Transfers Unaffected
    - **IMPORTANT**: Re-run the SAME tests from task 2 — do NOT write new tests
    - Run preservation property tests from step 2
    - **EXPECTED OUTCOME**: All tests PASS (confirms no regressions in file transfers, WebRTC paths, or relay text paths)
    - _Requirements: 2.1, 2.2, 2.3, 3.2_

- [ ] 4. Checkpoint — Ensure all tests pass
  - Ensure all tests pass; ask the user if any questions arise
  - Verify the fix works end-to-end: send a text snippet, clipboard text, and a link to a peer and confirm the received content is byte-for-byte correct
  - Verify a file transfer over relay shows a live progress bar (not stuck at 0%) during chunked delivery
  - Verify file transfers over WebRTC are unaffected (normal speed, correct content)
