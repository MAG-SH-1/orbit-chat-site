self.OrbitNotify = true;
// Reads Orbit Chat's own browser storage on this origin, read-only.
// The chat address is the suffix of the chat's IndexedDB name (orbit_chat_v1_<address>).
// Seeds/keys in localStorage are never read.
const NETWORKS = {
  mainnet: { prefix: 'mainnet_orbit_chat_v1_', app: 'roRBitK2QzXpuVsHsMgyZ5UbLp2pQAaBf', chat: '../', label: 'Xahau Mainnet' },
  testnet: { prefix: 'orbit_chat_v1_', app: 'rfCHSAhE7pS47e7Gg4wHyAQFuhBvrHbLHo', chat: '../', label: 'Xahau Testnet' },
};
const B58 = /^r[rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz]{24,34}$/;

function openExisting(name) {
  return new Promise(resolve => {
    let created = false;
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => { created = true; };
    req.onsuccess = () => { const db = req.result; if (created) { db.close(); indexedDB.deleteDatabase(name); resolve(null); } else resolve(db); };
    req.onerror = () => resolve(null);
  });
}
function getMeta(db, key) {
  return new Promise(resolve => {
    try {
      if (!db.objectStoreNames.contains('meta')) return resolve(null);
      const r = db.transaction('meta', 'readonly').objectStore('meta').get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function detectChats(network) {
  const cfg = NETWORKS[network];
  if (!indexedDB.databases) return { supported: false, accounts: [] };
  const dbs = await indexedDB.databases();
  const accounts = [];
  for (const info of dbs) {
    const name = info.name || '';
    if (!name.startsWith(cfg.prefix)) continue;
    const addr = name.slice(cfg.prefix.length);
    if (!B58.test(addr)) continue;
    // mainnet prefix is longer; testnet prefix must not match mainnet databases
    if (network === 'testnet' && name.startsWith('mainnet_')) continue;
    const db = await openExisting(name);
    if (!db) continue;
    const row = await getMeta(db, 'groups-v1:' + cfg.app);
    db.close();
    const groups = [];
    const items = row && row.items && typeof row.items === 'object' ? row.items : {};
    for (const g of Object.values(items)) {
      if (!g || !B58.test(g.addr || '') || g.left || g.closed) continue;
      groups.push({ addr: g.addr, name: String(g.name || 'Group').slice(0, 40), isPublic: g.isPublic === true });
    }
    accounts.push({ addr, groups });
  }
  return { supported: true, accounts };
}
