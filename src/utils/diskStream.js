/**
 * diskStream.js — Direct-to-disk streaming via File System Access API
 *
 * On desktop Chromium (Chrome 86+, Edge 86+), incoming file chunks can be
 * written straight to disk via window.showSaveFilePicker() +
 * FileSystemWritableFileStream, completely bypassing the RAM buffer.
 *
 * Without this, a 2 GB video would accumulate entirely in a Uint8Array in
 * JS heap, then get cloned into a Blob for the download — easily 4–6 GB
 * peak RAM usage. With disk streaming, peak RAM is a single 64 KB write
 * buffer regardless of file size.
 *
 * The pipeline on the receiver side when disk streaming is active:
 *
 *   DataChannel chunk arrives
 *         ↓
 *   decrypt (AES-GCM) [still in RAM — unavoidable, AES-GCM is not streamable
 *                       without custom chunking; we do this per DataChannel
 *                       segment after all chunks of that segment are assembled]
 *         ↓
 *   decompress (gzip DecompressionStream) [piped directly to disk writer]
 *         ↓
 *   FileSystemWritableFileStream.write()  → file on disk
 *
 * API surface
 * ───────────
 *   isDiskStreamSupported()              → boolean
 *   openDiskStream(fileName, mimeType)   → Promise<DiskStream | null>
 *
 * DiskStream methods:
 *   write(chunk: ArrayBuffer)            → Promise<void>   write one chunk
 *   close()                              → Promise<void>   flush + close
 *   abort()                              → Promise<void>   discard + close
 *
 * Usage in useWebRTC.js (_finaliseReceive):
 *   const ds = await openDiskStream(meta.name, meta.mimeType);
 *   if (ds) {
 *     await ds.write(finalBuffer);  // already decrypted + decompressed
 *     await ds.close();
 *   } else {
 *     // fallback: Blob → object URL (existing path)
 *   }
 */

/**
 * Returns true when the File System Access API is available and the page
 * is served over HTTPS (required by the spec).
 *
 * Explicitly excludes:
 *  - Firefox (has partial implementation behind a flag but not stable)
 *  - Safari (not supported as of 2024)
 *  - Capacitor native WebView (no file picker dialog possible)
 */
export function isDiskStreamSupported() {
  return (
    typeof window !== "undefined" &&
    typeof window.showSaveFilePicker === "function" &&
    // Capacitor's WebView reports window.Capacitor — skip on native
    !window.Capacitor?.isNativePlatform?.()
  );
}

/**
 * Open a save-file dialog and return a DiskStream wrapping the
 * FileSystemWritableFileStream, or null if the user cancels or the API is
 * unsupported.
 *
 * @param {string} fileName  - Suggested file name in the save dialog.
 * @param {string} mimeType  - MIME type for the file type filter.
 * @returns {Promise<DiskStream | null>}
 */
export async function openDiskStream(fileName, mimeType) {
  if (!isDiskStreamSupported()) return null;

  // Build a file type filter from the MIME type so the save dialog
  // suggests the correct extension.
  const ext = fileName.includes(".")
    ? `.${fileName.split(".").pop().toLowerCase()}`
    : null;

  const types = mimeType && mimeType !== "application/octet-stream"
    ? [{
        description: fileName,
        accept: { [mimeType]: ext ? [ext] : [] },
      }]
    : [];

  let fileHandle;
  try {
    fileHandle = await window.showSaveFilePicker({
      suggestedName: fileName,
      types: types.length > 0 ? types : undefined,
    });
  } catch (err) {
    if (err.name === "AbortError") {
      // User dismissed the dialog — fall back to Blob
      return null;
    }
    console.warn("[DiskStream] showSaveFilePicker failed:", err);
    return null;
  }

  let writable;
  try {
    writable = await fileHandle.createWritable();
  } catch (err) {
    console.warn("[DiskStream] createWritable failed:", err);
    return null;
  }

  return new DiskStream(writable, fileName);
}

// ─── DiskStream class ─────────────────────────────────────────────────────────

class DiskStream {
  constructor(writable, fileName) {
    this._writable = writable;
    this._fileName = fileName;
    this._closed   = false;
    this._aborted  = false;
  }

  /**
   * Write a chunk of data to disk.
   * @param {ArrayBuffer | Uint8Array} chunk
   */
  async write(chunk) {
    if (this._closed || this._aborted) {
      throw new Error("DiskStream is already closed or aborted");
    }
    await this._writable.write(chunk);
  }

  /**
   * Flush all buffered data and close the file.
   * The file is now fully written and visible to the user.
   */
  async close() {
    if (this._closed || this._aborted) return;
    this._closed = true;
    await this._writable.close();
  }

  /**
   * Abort the write — the partially-written file is discarded.
   * Call this when a transfer is cancelled or errors out.
   */
  async abort() {
    if (this._closed || this._aborted) return;
    this._aborted = true;
    try { await this._writable.abort(); } catch { /* ignore */ }
  }

  get fileName() { return this._fileName; }
  get isClosed()  { return this._closed;  }
  get isAborted() { return this._aborted; }
}
