/**
 * Offline storage utility using browser IndexedDB.
 * Caches construction details metadata and document binary blobs (PDFs & images)
 * so they can be viewed without an internet connection on construction sites.
 */

const DB_NAME = "TimesheetOfflineDB";
const DB_VERSION = 1;
const STORE_META = "construction_details_meta";
const STORE_FILES = "construction_details_files";

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("IndexedDB is not supported in this browser"));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        const metaStore = db.createObjectStore(STORE_META, { keyPath: "id" });
        metaStore.createIndex("project_id", "project_id", { unique: false });
        metaStore.createIndex("manufacturer", "manufacturer", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Give up on a download that hasn't finished in this time (weak signal on site:
// the phone reports "online" but nothing arrives, and fetch would wait forever).
const DOWNLOAD_TIMEOUT_MS = 60000;

/**
 * Downloads a file as a Blob, aborting after `timeoutMs` (or when `signal` aborts).
 * Throws an Error with `.status` for HTTP errors and `.timedOut` on timeout.
 */
export async function fetchBlobWithTimeout(url, timeoutMs = DOWNLOAD_TIMEOUT_MS, signal) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetch(url, { credentials: "include", signal: ctrl.signal });
    if (!response.ok) {
      const err = new Error(`Failed to load file from server (HTTP ${response.status})`);
      err.status = response.status;
      throw err;
    }
    return await response.blob();
  } catch (err) {
    if (timedOut) {
      const e = new Error("Download timed out (no signal)");
      e.timedOut = true;
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Saves a single construction detail and its decrypted file content for offline viewing.
 * Pass `prefetchedBlob` when the file was already downloaded (avoids a second download).
 *
 * The file is stored as an ArrayBuffer, not a Blob: Safari/iOS can't store Blobs in
 * IndexedDB in Private Browsing, and Blobs read back from IndexedDB on WebKit can fail
 * to read. Plain bytes work everywhere.
 */
export async function saveDetailOffline(detail, fileUrl, prefetchedBlob) {
  if (!detail || !detail.id) throw new Error("Invalid detail object");

  let blob = prefetchedBlob;
  if (!blob) {
    const apiBase = (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE) || "";
    const url = fileUrl || `${apiBase}/construction-details/${encodeURIComponent(detail.id)}/view?_t=${Date.now()}`;
    try {
      blob = await fetchBlobWithTimeout(url);
    } catch (err) {
      throw new Error(`Failed to fetch file for offline storage (${err.status || err.message})`);
    }
  }
  if (!blob || blob.size === 0) throw new Error("Downloaded file is empty");
  const data = await blob.arrayBuffer();
  const mimeType = detail.mime_type || blob.type || "application/octet-stream";

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_FILES], "readwrite");
    tx.onerror = () => reject(tx.error || new Error("Could not save the drawing on this device"));
    tx.onabort = () => reject(tx.error || new Error("Could not save the drawing on this device (storage full?)"));
    tx.oncomplete = () => resolve(true);

    const metaStore = tx.objectStore(STORE_META);
    const filesStore = tx.objectStore(STORE_FILES);

    const metaItem = {
      ...detail,
      cached_at: new Date().toISOString(),
      cached_size_bytes: data.byteLength,
    };

    const fileItem = {
      id: detail.id,
      data,
      filename: detail.filename || "detail",
      mime_type: mimeType,
      cached_at: new Date().toISOString(),
    };

    metaStore.put(metaItem);
    filesStore.put(fileItem);
  });
}

/**
 * Batch saves a list of construction details offline, with a progress callback.
 */
export async function saveMultipleDetailsOffline(detailsList, getFileUrlFn, onProgress) {
  if (!Array.isArray(detailsList) || detailsList.length === 0) return { succeeded: 0, failed: 0 };

  let succeeded = 0;
  let failed = 0;
  const total = detailsList.length;

  for (let i = 0; i < total; i++) {
    const item = detailsList[i];
    try {
      const url = getFileUrlFn ? getFileUrlFn(item.id) : null;
      await saveDetailOffline(item, url);
      succeeded++;
    } catch (err) {
      console.error(`Failed to cache detail ${item.id} (${item.name}):`, err);
      failed++;
    }
    if (onProgress) {
      onProgress({
        current: i + 1,
        total,
        succeeded,
        failed,
        lastItem: item,
      });
    }
  }

  return { succeeded, failed, total };
}

/**
 * Removes a single construction detail from offline cache.
 */
export async function removeDetailOffline(detailId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_FILES], "readwrite");
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(true);

    tx.objectStore(STORE_META).delete(detailId);
    tx.objectStore(STORE_FILES).delete(detailId);
  });
}

/**
 * Removes multiple construction details from offline storage.
 */
export async function removeMultipleDetailsOffline(detailIds) {
  if (!Array.isArray(detailIds) || detailIds.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_FILES], "readwrite");
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(true);

    const metaStore = tx.objectStore(STORE_META);
    const filesStore = tx.objectStore(STORE_FILES);

    detailIds.forEach((id) => {
      metaStore.delete(id);
      filesStore.delete(id);
    });
  });
}

/**
 * Updates the saved metadata (name, folder, project...) of drawings that are already
 * stored offline, without downloading their files again. Drawings not stored offline
 * are ignored.
 */
export async function updateOfflineMetadata(detailsList) {
  if (!Array.isArray(detailsList) || detailsList.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, "readwrite");
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(true);
    const store = tx.objectStore(STORE_META);
    detailsList.forEach((detail) => {
      if (!detail || detail.id == null) return;
      const req = store.get(detail.id);
      req.onsuccess = () => {
        const existing = req.result;
        if (!existing) return;
        store.put({
          ...existing,
          ...detail,
          cached_at: existing.cached_at,
          cached_size_bytes: existing.cached_size_bytes,
        });
      };
    });
  });
}

/**
 * Returns a Set of detail IDs that are currently available offline.
 */
export async function getOfflineDetailIds() {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const store = tx.objectStore(STORE_META);
      const request = store.getAllKeys();
      request.onsuccess = () => resolve(new Set(request.result));
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error("Error reading offline IDs:", err);
    return new Set();
  }
}

/**
 * Returns all cached construction details metadata.
 */
export async function getAllOfflineDetails() {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const store = tx.objectStore(STORE_META);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error("Error reading offline details:", err);
    return [];
  }
}

/**
 * Retrieves the cached file blob and generates a local Object URL for offline viewing/downloading.
 */
export async function getOfflineFile(detailId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_FILES, "readonly");
    const store = tx.objectStore(STORE_FILES);
    const request = store.get(detailId);
    request.onsuccess = () => {
      const item = request.result;
      // New saves keep raw bytes (`data`); older saves kept a Blob (`blob`).
      let blob = null;
      if (item?.data) {
        blob = new Blob([item.data], { type: item.mime_type || "application/octet-stream" });
      } else if (item?.blob) {
        blob = item.blob;
      }
      if (!blob) {
        resolve(null);
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      resolve({
        blob,
        fromLegacyBlob: !item.data,
        filename: item.filename,
        mime_type: item.mime_type,
        objectUrl,
        cached_at: item.cached_at,
      });
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Formats byte sizes into human readable strings.
 */
export function formatBytes(bytes, decimals = 1) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
}

/**
 * Returns overall statistics of offline storage usage.
 */
export async function getOfflineStorageStats() {
  try {
    const details = await getAllOfflineDetails();
    const count = details.length;
    let totalBytes = 0;
    details.forEach((d) => {
      totalBytes += Number(d.cached_size_bytes || d.size_bytes || 0);
    });
    return {
      count,
      totalBytes,
      totalBytesFormatted: formatBytes(totalBytes),
    };
  } catch (err) {
    return { count: 0, totalBytes: 0, totalBytesFormatted: "0 B" };
  }
}

/**
 * Clears all cached details and files from offline storage.
 */
export async function clearAllOfflineStorage() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_FILES], "readwrite");
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(true);

    tx.objectStore(STORE_META).clear();
    tx.objectStore(STORE_FILES).clear();
  });
}
