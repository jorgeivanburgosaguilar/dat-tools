/**
 * IndexedDB persistence for each tool's last working state ("draft"), so closing the tab and coming
 * back restores what the user was doing. Privacy-first, like `stopwatch-db.js`: drafts live only in
 * this browser's IndexedDB and never leave the machine. IndexedDB (not localStorage) so multi-MB
 * inputs are not silently dropped by a ~5 MB quota.
 *
 * Every function swallows storage failures (private browsing, disabled storage, quota) - persistence
 * is a convenience, never something that may break a tool.
 */

const DB_NAME = 'DatToolsDrafts';
const STORE_NAME = 'drafts';

/** @type {IDBDatabase | null} */
let db = null;
/** @type {Promise<IDBDatabase> | null} */
let opening = null;

/**
 * @returns {Promise<IDBDatabase>}
 */
function openDb() {
  if (db) return Promise.resolve(db);
  if (opening) return opening;

  opening = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      opening = null;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);

    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
    request.onblocked = () => {
      opening = null;
      reject(new Error('IndexedDB open blocked'));
    };
    request.onsuccess = () => {
      const opened = request.result;
      // Another tab upgrading the schema, or the browser closing the connection, invalidates it.
      opened.onversionchange = () => {
        opened.close();
        db = null;
      };
      opened.onclose = () => {
        db = null;
      };
      db = opened;
      opening = null;
      resolve(opened);
    };
    request.onupgradeneeded = () => {
      const upgrading = request.result;
      if (!upgrading.objectStoreNames.contains(STORE_NAME)) {
        upgrading.createObjectStore(STORE_NAME, { keyPath: 'tool' });
      }
    };
  });
  return opening;
}

/**
 * Loads a tool's saved draft.
 * @param {string} tool - Namespace, e.g. 'markdown-preview'.
 * @returns {Promise<Record<string, any> | null>} The saved fields, or null if there is none or
 *   storage is unavailable.
 */
export async function loadDraft(tool) {
  try {
    const database = await openDb();
    return await new Promise((resolve, reject) => {
      const request = database
        .transaction([STORE_NAME], 'readonly')
        .objectStore(STORE_NAME)
        .get(tool);
      request.onsuccess = () => {
        const data = request.result?.data;
        resolve(data && typeof data === 'object' ? data : null);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

/**
 * Saves a tool's draft, replacing any previous one.
 * @param {string} tool
 * @param {Record<string, any>} data - Must be structured-cloneable (plain data).
 * @returns {Promise<void>}
 */
export async function saveDraft(tool, data) {
  try {
    const database = await openDb();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction([STORE_NAME], 'readwrite');
      transaction.objectStore(STORE_NAME).put({ tool, data, savedAt: Date.now() });
      // Resolve only once the transaction has durably committed.
      transaction.oncomplete = () => resolve(undefined);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } catch {
    // storage unavailable or over quota - ignore
  }
}

/**
 * Removes a tool's saved draft.
 * @param {string} tool
 * @returns {Promise<void>}
 */
export async function clearDraft(tool) {
  try {
    const database = await openDb();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction([STORE_NAME], 'readwrite');
      transaction.objectStore(STORE_NAME).delete(tool);
      transaction.oncomplete = () => resolve(undefined);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } catch {
    // ignore
  }
}

/**
 * @typedef {Object} DraftSaver
 * @property {(data: Record<string, any>) => void} schedule - Queue `data`; only the latest value
 *   queued within the delay window is written.
 * @property {() => Promise<void>} flush - Write any queued value right now.
 * @property {() => void} cancel - Drop any queued value without writing it.
 * @property {() => void} destroy - Flush, then stop listening for page-hide events.
 */

/**
 * Debounced writer so typing doesn't hit IndexedDB on every keystroke. Pending data is flushed when
 * the page is hidden or closed, so the last edits survive closing the tab.
 * @param {string} tool
 * @param {number} [delayMs]
 * @returns {DraftSaver}
 */
export function createDraftSaver(tool, delayMs = 500) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {Record<string, any> | null} */
  let pending = null;

  async function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending === null) return;
    const data = pending;
    pending = null;
    await saveDraft(tool, data);
  }

  const onHide = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush();
  };
  const onPageHide = () => {
    flush();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHide);
  // `beforeunload` as well as `pagehide`: on a full navigation `pagehide` fires too late for an
  // async IndexedDB write to commit in Chrome, whereas `beforeunload` runs while the page is alive.
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', onPageHide);
    window.addEventListener('pagehide', onPageHide);
  }

  return {
    schedule(data) {
      pending = data;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
    },
    destroy() {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide);
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', onPageHide);
        window.removeEventListener('pagehide', onPageHide);
      }
      flush();
    }
  };
}
