/*
 * IndexedDB 存储
 *   cards: { key, savedAt, card }
 *   kv:    { k, v }
 *
 * 所有卡面数据都留在浏览器里；没有后端，也不会上传。
 */

const DB_NAME = 'cardgen100bv';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('cards')) {
        const store = db.createObjectStore('cards', { keyPath: 'key' });
        store.createIndex('savedAt', 'savedAt');
      }
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv', { keyPath: 'k' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let result;
        try {
          result = fn(s);
        } catch (e) {
          reject(e);
          return;
        }
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error || new Error('IndexedDB 事务失败'));
        t.onabort = () => reject(t.error || new Error('IndexedDB 事务中止'));
      })
  );
}

export async function putCard(card) {
  const key = card.key;
  if (!key) throw new Error('卡片缺少 key');
  await tx('cards', 'readwrite', (s) => s.put({ key, savedAt: Date.now(), card }));
  return key;
}

export async function putCards(cards) {
  if (!cards.length) return 0;
  await tx('cards', 'readwrite', (s) => {
    for (const card of cards) {
      if (card.key) s.put({ key: card.key, savedAt: Date.now(), card });
    }
  });
  return cards.length;
}

export function allCards() {
  return new Promise((resolve, reject) => {
    openDB().then((db) => {
      const t = db.transaction('cards', 'readonly');
      const req = t.objectStore('cards').getAll();
      req.onsuccess = () => {
        const rows = req.result || [];
        rows.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    }, reject);
  });
}

export function deleteCard(key) {
  return tx('cards', 'readwrite', (s) => s.delete(key));
}

export function clearCards() {
  return tx('cards', 'readwrite', (s) => s.clear());
}

export function countCards() {
  return new Promise((resolve, reject) => {
    openDB().then((db) => {
      const t = db.transaction('cards', 'readonly');
      const req = t.objectStore('cards').count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }, reject);
  });
}

export function getKV(key, fallback = null) {
  return new Promise((resolve) => {
    openDB().then((db) => {
      const t = db.transaction('kv', 'readonly');
      const req = t.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.v : fallback);
      req.onerror = () => resolve(fallback);
    }, () => resolve(fallback));
  });
}

export function setKV(key, value) {
  return tx('kv', 'readwrite', (s) => s.put({ k: key, v: value }));
}
