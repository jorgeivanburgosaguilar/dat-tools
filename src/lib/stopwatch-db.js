const DB_NAME = 'StopwatchDB';
const STORE_NAME = 'records';
/** @type {IDBDatabase | null} */
let db = null;
/** @type {Promise<IDBDatabase> | null} */
let opening = null;

/**
 * @typedef {Object} StopwatchRecord
 * @property {number} id - Auto-generated primary key
 * @property {number} startTimestamp - Session start timestamp in milliseconds
 * @property {number} endTimestamp - Session end timestamp in milliseconds
 * @property {number} elapsedMinutes - Elapsed duration in whole minutes
 */

/**
 * Initializes the IndexedDB database for storing stopwatch records.
 * Creates the database and object store if they don't exist.
 * @returns {Promise<IDBDatabase>} A promise that resolves to the database instance
 */
export async function initDB() {
  if (db) return db;
  if (opening) return opening;

  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);

    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
    request.onsuccess = () => {
      db = request.result;
      // Another tab upgrading the schema, or the browser closing the connection, invalidates it.
      db.onversionchange = () => {
        db?.close();
        db = null;
      };
      db.onclose = () => {
        db = null;
      };
      opening = null;
      resolve(db);
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
  });
  return opening;
}

/**
 * Saves a stopwatch session record to the database.
 * @param {number} startTimestamp - The start timestamp in milliseconds
 * @param {number} endTimestamp - The end timestamp in milliseconds
 * @param {number} elapsedMs - The actual elapsed time in milliseconds (accounts for pauses)
 * @returns {Promise<IDBValidKey>} A promise that resolves to the auto-generated record ID
 */
export async function saveRecord(startTimestamp, endTimestamp, elapsedMs) {
  const db = await initDB();
  const elapsedMinutes = Math.floor(elapsedMs / 60000);
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.add({
      startTimestamp,
      endTimestamp,
      elapsedMinutes
    });

    // Resolve only once the transaction has durably committed, not merely when the request ran.
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? request.error);
    transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}

/**
 * Retrieves all saved stopwatch records from the database.
 * @returns {Promise<StopwatchRecord[]>} A promise that resolves to an array of records in reverse chronological order
 */
export async function getAllRecords() {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result.reverse());
    request.onerror = () => reject(request.error);
  });
}

/**
 * Clears all stopwatch records from the database.
 * @returns {Promise<void>} A promise that resolves when all records are cleared
 */
export async function clearAllRecords() {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.clear();

    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? request.error);
    transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}
