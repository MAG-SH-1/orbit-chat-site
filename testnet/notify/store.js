// Notify add-on settings, stored in its own IndexedDB so the service worker can read them too.
const DB = 'orbit_notify_v1';
function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function sget(key) {
  const db = await open();
  return new Promise(resolve => {
    const r = db.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => { db.close(); resolve(r.result); };
    r.onerror = () => { db.close(); resolve(undefined); };
  });
}
async function sput(key, value) {
  const db = await open();
  return new Promise(resolve => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); resolve(false); };
  });
}
async function deviceId() {
  let id = await sget('deviceId');
  if (!id) { id = crypto.randomUUID(); await sput('deviceId', id); }
  return id;
}
