(() => {
"use strict";

const nativeFetch = window.fetch.bind(window);
const networkName = ORBIT_CONFIG.network;
const cfg = ORBIT_CONFIG.networks[networkName];
const base = new URL("./", location.href);
const cacheName = "orbit-chat-app-" + networkName + "-" + (cfg && cfg.appAccount);
const cacheUrl = new URL("./__orbit_verified_app__", base).href;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const statusEl = document.getElementById("status");
const retryBtn = document.getElementById("retry");
const status = text => { if (statusEl) statusEl.textContent = text; };
retryBtn.addEventListener("click", () => location.reload());

try {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(new URL("./sw.js", base).href, { scope: base.pathname, updateViaCache: "none" })
      .catch(e => console.warn("Service worker registration failed:", e));
  }
} catch (e) {
  // Sandboxed frames, such as the xahauwin webapp, cannot access service workers.
  console.warn("Service worker registration failed:", e);
}

const alphabet = String.fromCharCode(9, 10, 12, 13, ...Array.from({ length: 95 }, (_, i) => i + 32));
const lookup = new Int16Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i;
const lengths = [0];
for (let k = 1; k <= 29; k++) {
  let c = 0;
  while (99n ** BigInt(c) < 256n ** BigInt(k)) c++;
  lengths.push(c);
}

class Retryable extends Error {}
class Unsupported extends Error {}

function fromHex(h) {
  if (typeof h !== "string" || !h.length || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Retryable("Invalid AppLoader data");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(out);
}
function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function digest(bytes) {
  return toB64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

// Read a JavaScript string literal produced by the publisher, without executing it.
function readLiteral(src, start) {
  const q = src[start];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let out = "";
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === q) return { value: out, end: i + 1 };
    if (q === "`" && c === "$" && src[i + 1] === "{") return null;
    if (c !== "\\") { out += c; continue; }
    const e = src[++i];
    if (e === undefined) return null;
    const simple = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0", "\n": "" };
    if (Object.prototype.hasOwnProperty.call(simple, e)) out += simple[e];
    else if (e === "x") { out += String.fromCharCode(parseInt(src.substr(i + 1, 2), 16)); i += 2; }
    else if (e === "u" && src[i + 1] === "{") {
      const end = src.indexOf("}", i + 2);
      if (end < 0) return null;
      out += String.fromCodePoint(parseInt(src.slice(i + 2, end), 16));
      i = end;
    } else if (e === "u") { out += String.fromCharCode(parseInt(src.substr(i + 1, 4), 16)); i += 4; }
    else out += e;
  }
  return null;
}

const ADDRESS = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;

function parseManifest(root) {
  const hashes = [...root.matchAll(/["']([A-Za-z0-9+/]{43}=)["']/g)].map(m => m[1]);
  const appAddresses = new Set();

  // Current publisher: space-separated chunk accounts without the leading "r".
  let chunks = null;

  const sm = root.match(/(["'])([1-9A-HJ-NP-Za-km-z ]+)\1\s*\.split\(\s*(["']) \3\s*\)/);
  if (sm) {
    chunks = sm[2].split(" ").map(a => ADDRESS.test("r" + a) && a.length >= 24 ? "r" + a : a);
  } else {
    const arr = root.match(/\[\s*((?:["']r[1-9A-HJ-NP-Za-km-z]{24,34}["']\s*,?\s*)+)\]/);
    if (arr) chunks = [...arr[1].matchAll(/r[1-9A-HJ-NP-Za-km-z]{24,34}/g)].map(m => m[0]);
  }

  const sizeMatch = root.match(/new Uint8Array\((\d+)\)/);
  if (!chunks || !chunks.length || !sizeMatch || hashes.length !== 1 || !root.includes("DecompressionStream")) {
    throw new Unsupported("Unrecognized Orbit Chat manifest");
  }
  for (const a of chunks) {
    if (!ADDRESS.test(a) || appAddresses.has(a)) throw new Unsupported("Invalid chunk list");
    appAddresses.add(a);
  }
  const size = Number(sizeMatch[1]);
  if (!Number.isSafeInteger(size) || size <= 0 || size > 20 * 1024 * 1024) throw new Unsupported("Invalid bundle size");

  // The publisher may store the last encoded bytes in the root loader itself.
  let overflow = "";
  const joinRe = /\.join\(\s*(["'])\1\s*\)\s*\+\s*/g;
  const joins = [...root.matchAll(joinRe)];
  if (joins.length > 1) throw new Unsupported("Unrecognized chunk assembly");
  if (joins.length === 1) {
    const j = joins[0];
    const lit = readLiteral(root, j.index + j[0].length);
    if (!lit) throw new Unsupported("Unrecognized overflow data");
    overflow = lit.value;
  }
  return { chunks, size, hash: hashes[0], overflow };
}

function decode99(encoded, size) {
  const out = new Uint8Array(size);
  let p = 0, y = 0;
  while (y < size) {
    const k = Math.min(29, size - y);
    const n = lengths[k];
    if (p + n > encoded.length) throw new Retryable("Incomplete Orbit Chat data");
    let v = 0n;
    for (let i = 0; i < n; i++) {
      const code = encoded.charCodeAt(p++);
      const d = code < 128 ? lookup[code] : -1;
      if (d < 0) throw new Retryable("Invalid Orbit Chat encoding");
      v = v * 99n + BigInt(d);
    }
    for (let i = k - 1; i >= 0; i--) {
      out[y + i] = Number(v & 255n);
      v >>= 8n;
    }
    if (v !== 0n) throw new Retryable("Invalid Orbit Chat encoding");
    y += k;
  }
  if (p !== encoded.length) throw new Retryable("Unexpected Orbit Chat data length");
  return out;
}

function timeoutFetch(url, options = {}, ms = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return nativeFetch(url, { ...options, signal: ctl.signal })
    .then(async r => {
      if (!r.ok) throw new Error("HTTP " + r.status + " from " + new URL(url).host);
      const text = await r.text();
      return JSON.parse(text);
    })
    .finally(() => clearTimeout(timer));
}

// A shared WebSocket is used only if the HTTP endpoints fail.
const sockets = new Map();
let wsId = 0;
function getSocket(url) {
  if (sockets.has(url)) return sockets.get(url);
  const pending = new Map();
  const ws = new WebSocket(url);
  const entry = { ws, pending };
  entry.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("WebSocket timeout")); try { ws.close(); } catch {} }, 8000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("WebSocket error")); };
  });
  ws.onmessage = e => {
    let j;
    try { j = JSON.parse(e.data); } catch { return; }
    const p = pending.get(j.id);
    if (p) { pending.delete(j.id); p.resolve(j); }
  };
  ws.onclose = () => {
    if (sockets.get(url) === entry) sockets.delete(url);
    for (const p of pending.values()) p.reject(new Error("WebSocket closed"));
    pending.clear();
  };
  entry.ready.catch(() => { if (sockets.get(url) === entry) sockets.delete(url); });
  sockets.set(url, entry);
  return entry;
}
async function wsRpc(url, method, params) {
  const entry = getSocket(url);
  await entry.ready;
  const id = ++wsId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { entry.pending.delete(id); reject(new Error("WebSocket timeout")); }, 8000);
    entry.pending.set(id, {
      resolve: j => { clearTimeout(timer); resolve(j.result ? { result: j.result } : { result: j }); },
      reject: e => { clearTimeout(timer); reject(e); }
    });
    try { entry.ws.send(JSON.stringify({ ...params, id, command: method })); }
    catch (e) { entry.pending.delete(id); clearTimeout(timer); reject(e); }
  });
}
function closeSockets() {
  for (const s of sockets.values()) { try { s.ws.close(); } catch {} }
  sockets.clear();
}

const verifiedEndpoints = new Map();
let preferred = 0;

async function call(endpoint, method, params) {
  if (endpoint.startsWith("wss://")) return wsRpc(endpoint, method, params);
  return timeoutFetch(endpoint, {
    method: "POST",
    body: JSON.stringify({ method, params: [params] }),
    cache: "no-store"
  });
}

async function ensureNetwork(endpoint) {
  if (!verifiedEndpoints.has(endpoint)) {
    const p = call(endpoint, "server_info", {}).then(j => {
      const id = j.result && j.result.info && j.result.info.network_id;
      if (Number(id) !== Number(cfg.networkId)) throw new Error("Unexpected Xahau network at " + endpoint);
    });
    verifiedEndpoints.set(endpoint, p);
    p.catch(() => verifiedEndpoints.delete(endpoint));
  }
  return verifiedEndpoints.get(endpoint);
}

async function rpc(method, params, readOnlyRetry = true) {
  const eps = cfg.endpoints;
  let last;
  for (let k = 0; k < eps.length; k++) {
    const i = (preferred + k) % eps.length;
    const ep = eps[i];
    try {
      await ensureNetwork(ep);
      const j = await call(ep, method, params);
      const r = j && j.result;
      if (!r || r.error === "noCurrent" || r.error === "noNetwork" || r.error === "tooBusy" ||
          r.error === "slowDown" || r.error === "noClosed" || r.error === "lgrNotFound") {
        throw new Error("Xahau RPC unavailable: " + ((r && r.error) || "empty response"));
      }
      if (r.error && method === "ledger_entry") throw new Retryable("Ledger entry unavailable: " + r.error);
      preferred = i;
      return j;
    } catch (e) {
      last = e;
      if (!readOnlyRetry) break;
    }
  }
  throw last || new Error("No Xahau endpoint available");
}

async function appLoader(account, ledger = "validated") {
  const j = await rpc("ledger_entry", { app_loader: account, ledger_index: ledger });
  const r = j.result;
  if (r.validated === false || !r.node || !r.node.AppLoader) throw new Retryable("Orbit Chat data is not available yet");
  if (r.node.Owner && r.node.Owner !== account) throw new Retryable("Unexpected AppLoader owner");
  return { text: fromHex(r.node.AppLoader), ledger: r.ledger_index };
}

async function readCache() {
  try {
    if (!("caches" in window)) return null;
    const c = await caches.open(cacheName);
    const r = await c.match(cacheUrl);
    if (!r) return null;
    const saved = await r.json();
    const bytes = fromB64(saved.data);
    if (await digest(bytes) !== saved.hash) return null;
    return { ...saved, html: await decompress(bytes) };
  } catch (e) {
    console.warn("Could not read cached app:", e);
    return null;
  }
}
async function decompress(bytes) {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
async function saveCache(bytes, hash) {
  try {
    if (!("caches" in window)) return;
    const c = await caches.open(cacheName);
    await c.put(cacheUrl, new Response(JSON.stringify({ hash, data: toB64(bytes), savedAt: Date.now() }), {
      headers: { "Content-Type": "application/json" }
    }));
  } catch (e) {
    console.warn("Could not cache app:", e);
  }
}

// If the publisher changes its bootstrap format, capture the HTML that the
// trusted app account's bootstrap produces, while routing its reads through
// this loader and verifying the same SHA-256 check.
async function captureBootstrap(root, ledger) {
  const scripts = [...root.text.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  if (scripts.length !== 1) throw new Error("Unrecognized Orbit Chat manifest");
  let resolveDone, rejectDone;
  const done = new Promise((res, rej) => { resolveDone = res; rejectDone = rej; });
  let written = "", opened = false, captured = null;
  const element = () => {
    let value = "";
    return {
      style: {},
      set textContent(v) {
        value = String(v);
        if (/^error/i.test(value)) rejectDone(new Retryable(value));
      },
      get textContent() { return value; }
    };
  };
  const elements = new Map();
  const mockDocument = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    open() { opened = true; written = ""; },
    write(s) { written += String(s); },
    writeln(s) { written += String(s) + "\n"; },
    close() { if (opened) resolveDone(written); }
  };
  const mockFetch = async (url, options = {}) => {
    const body = JSON.parse(options.body || "{}");
    if (body.method !== "ledger_entry") throw new Error("Unsupported bootstrap request");
    const params = { ...(body.params && body.params[0]), ledger_index: ledger };
    return new Response(JSON.stringify(await rpc("ledger_entry", params)), { headers: { "Content-Type": "application/json" } });
  };
  const mockCrypto = {
    getRandomValues: a => crypto.getRandomValues(a),
    subtle: {
      digest: async (alg, data) => {
        const result = await crypto.subtle.digest(alg, data);
        captured = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)).slice();
        return result;
      }
    }
  };
  const timer = setTimeout(() => rejectDone(new Retryable("Orbit Chat bootstrap timed out")), 45000);
  try {
    new Function("document", "fetch", "crypto", scripts[0][1])(mockDocument, mockFetch, mockCrypto);
    const html = await done;
    if (!captured) throw new Error("Bootstrap did not provide an integrity hash");
    const bytes = captured;
    const hash = await digest(bytes);
    if (!root.text.includes(hash)) throw new Retryable("Orbit Chat integrity check failed");
    if (await decompress(bytes) !== html) throw new Retryable("Orbit Chat integrity check failed");
    return { bytes, hash, html };
  } finally {
    clearTimeout(timer);
  }
}

async function loadOnce(cached) {
  const root = await appLoader(cfg.appAccount);
  let manifest;
  try {
    manifest = parseManifest(root.text);
  } catch (e) {
    if (!(e instanceof Unsupported)) throw e;
    const result = await captureBootstrap(root, root.ledger);
    return result;
  }

  if (cached && cached.hash === manifest.hash) return { ...cached, unchanged: true };

  const parts = new Array(manifest.chunks.length);
  let next = 0, loaded = 0;
  status("Loading from Xahau… 0/" + parts.length);
  await Promise.all(Array.from({ length: Math.min(3, parts.length) }, async () => {
    while (next < parts.length) {
      const i = next++;
      const chunk = await appLoader(manifest.chunks[i], root.ledger || "validated");
      const t = chunk.text;
      if (!t.startsWith("<html>") || !t.endsWith("</html>")) throw new Retryable("Unexpected chunk format");
      parts[i] = t.slice(6, -7);
      status("Loading from Xahau… " + (++loaded) + "/" + parts.length);
    }
  }));
  const bytes = decode99(parts.join("") + manifest.overflow, manifest.size);
  if (await digest(bytes) !== manifest.hash) throw new Retryable("Orbit Chat integrity check failed");
  const html = await decompress(bytes);
  return { bytes, hash: manifest.hash, html };
}

// The app runs standalone at top level. Add fallback RPC reads and keep
// generated invitation links and QR codes on this site's own address.
function appShim() {
  const shim = { network: networkName, endpoints: cfg.endpoints, networkId: cfg.networkId };
  return "<script>(" + function (s) {
    const original = window.fetch.bind(window);
    const readOnly = new Set(["account_info","account_tx","account_objects","account_lines","ledger_entry","ledger_current","ledger","ledger_data","server_info","server_state","fee","tx","book_offers","server_definitions"]);
    const primary = s.endpoints[0];
    let active = 0;

    function websocket(url, method, params) {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        let finished = false;
        const finish = (err, val) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          try { ws.close(); } catch {}
          err ? reject(err) : resolve(new Response(JSON.stringify({ result: val }), { headers: { "Content-Type": "application/json" } }));
        };
        const timer = setTimeout(() => finish(new Error("WebSocket timeout")), 10000);
        ws.onopen = () => ws.send(JSON.stringify({ ...params, id: 1, command: method }));
        ws.onerror = () => finish(new Error("WebSocket error"));
        ws.onclose = () => finish(new Error("WebSocket closed"));
        ws.onmessage = e => {
          try {
            const j = JSON.parse(e.data);
            if (j.id === 1) finish(null, j.result || j);
          } catch (err) { finish(err); }
        };
      });
    }

    window.fetch = async function (input, options) {
      let body = null;
      try {
        if (typeof input === "string" && input.replace(/\/$/, "") === primary && options && typeof options.body === "string") {
          body = JSON.parse(options.body);
        }
      } catch {}
      if (!body || !readOnly.has(body.method)) return original(input, options);

      let last;
      for (let k = 0; k < s.endpoints.length; k++) {
        const i = (active + k) % s.endpoints.length;
        const ep = s.endpoints[i];
        try {
          if (ep.startsWith("wss://")) {
            const r = await websocket(ep, body.method, (body.params && body.params[0]) || {});
            active = i;
            return r;
          }
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 12000);
          let r, text;
          try {
            r = await original(ep, { ...options, signal: options.signal || ctl.signal });
            text = await r.text();
          } finally { clearTimeout(timer); }
          if (!r.ok) throw new Error("HTTP " + r.status);
          const j = JSON.parse(text);
          if (!j.result || ["noCurrent","noNetwork","tooBusy","slowDown"].includes(j.result.error)) throw new Error("RPC unavailable");
          active = i;
          return new Response(text, { status: r.status, statusText: r.statusText, headers: { "Content-Type": "application/json" } });
        } catch (e) {
          if (options.signal && options.signal.aborted) throw e;
          last = e;
        }
      }
      throw last;
    };
  }.toString() + ")(" + JSON.stringify(shim).replace(/</g, "\\u003c") + ");<\/script>";
}

function launch(result, offline) {
  let html = result.html;
  if (!/<html[\s>]/i.test(html) || !/<\/head>/i.test(html)) throw new Error("The ledger app is not a valid HTML page");

  if (networkName === "testnet" || networkName === "mainnet") {
    const explorerHost = networkName === "mainnet" ? "https://xahauwin\\.com" : "https://testnet\\.xahauwin\\.com";
    const local = location.origin + location.pathname.replace(/index\.html$/, "");
    const re = new RegExp(
      "([" + '"' + "'`])" + explorerHost + "/account/\\1\\s*\\+\\s*[\\w$]+\\s*\\+\\s*([" + '"' + "'`])#webapp#g=\\2"
    );
    html = html.replace(re, () => JSON.stringify(local + "#g=").replace(/</g, "\\u003c"));
  }

  const attr = s => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const u = p => attr(new URL(p, base).href);
  const head =
    '<link rel="manifest" href="' + u("./manifest.webmanifest") + '">' +
    '<link rel="icon" type="image/png" sizes="192x192" href="' + u("./icon-192.png") + '">' +
    '<link rel="apple-touch-icon" href="' + u("./apple-touch-icon.png") + '">' +
    '<meta name="mobile-web-app-capable" content="yes">' +
    '<meta name="apple-mobile-web-app-capable" content="yes">' +
    '<meta name="apple-mobile-web-app-title" content="Orbit Chat">' +
    '<meta name="orbit-chat-version" content="' + attr(result.hash) + '">' +
    appShim();
  html = html.replace(/<\/head>/i, () => head + "</head>");

  if (offline) {
    const notice = '<div id="orbit-offline" role="status" style="position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;padding:8px 12px;border-radius:10px;background:#14224a;color:#dfe8ff;font:12px system-ui;text-align:center;box-shadow:0 2px 12px #0008">Could not load updates from Xahau. Showing the last saved version. <button type="button" onclick="location.reload()" style="font:inherit;cursor:pointer">Retry</button> <button type="button" aria-label="Dismiss" onclick="this.parentNode.remove()" style="font:inherit;cursor:pointer">×</button></div>';
    html = html.replace(/<\/body>/i, () => notice + "</body>");
  }
  // Small link to the separate notifications add-on. Added after the ledger app passed verification.
  const notifyUrl = networkName === "testnet" ? "https://orbitchat.cloud/testnet/notify/" : "https://orbitchat.cloud/notify/";
  const notifyScript = "<script>(" + function (url) {
    function add() {
      if (document.getElementById("orbit-notify-link")) return;
      const a = document.createElement("a");
      a.id = "orbit-notify-link";
      a.href = url;
      a.title = "Notifications";
      a.setAttribute("aria-label", "Notifications");
      a.textContent = "🔔";
      a.style.cssText = "position:fixed;z-index:40;width:30px;height:30px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid #2c3d6b;background:rgba(10,17,38,.88);color:#dfe8ff;font:15px/1 system-ui;text-decoration:none;opacity:.72;touch-action:manipulation;user-select:none;-webkit-user-select:none;left:8px;top:8px;";
      document.body.appendChild(a);
      let queued = false;
      function place() {
        queued = false;
        const phone = document.querySelector(".phone");
        const w = window.innerWidth, h = window.innerHeight;
        const pr = phone ? phone.getBoundingClientRect() : { left: 0, right: w };
        const size = 30;
        let bars = Infinity;
        for (const el of document.querySelectorAll(".nav, .composer")) {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && r.top < bars) bars = r.top;
        }
        const bottom = Math.min(h, bars) - size - 8;
        const candidates = [];
        if (w - pr.right >= size + 16) candidates.push([pr.right + 8, 12]);
        // On screens with bottom navigation, use a free corner of that bar.
        const nav = document.querySelector(".nav");
        const nr = nav ? nav.getBoundingClientRect() : null;
        if (nr && nr.height > 0) {
          const y = nr.top + (nr.height - size) / 2;
          candidates.push([nr.right - size - 8, y], [nr.left + 8, y], [nr.left + (nr.width - size) / 2, y]);
        }
        candidates.push(
          [pr.right - size - 8, 4],
          [pr.left + 8, 4]
        );
        candidates.push(
          [pr.left + 8, bottom],
          [pr.right - size - 8, bottom],
          [pr.left + 8, Math.round(h * 0.5)],
          [pr.right - size - 8, Math.round(h * 0.5)]
        );
        const controls = [...document.querySelectorAll("button, a, input, textarea, select, label, [role=button], [role=switch], .composer")]
          .filter(el => el !== a && !a.contains(el))
          .map(el => el.getBoundingClientRect())
          .filter(r => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < h);
        // Avoid covering text and images in the chat headers as well.
        const walker = document.createTreeWalker(phone || document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent.trim() || a.contains(node)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < h) controls.push(r);
          }
        }
        const overlaps = (x, y) => controls.reduce((n, r) => {
          const ox = Math.min(x + size, r.right) - Math.max(x, r.left);
          const oy = Math.min(y + size, r.bottom) - Math.max(y, r.top);
          return n + (ox > 0 && oy > 0 ? ox * oy : 0);
        }, 0);
        let best = candidates[0], bestScore = Infinity;
        for (const c of candidates) {
          const score = overlaps(c[0], c[1]);
          if (score < bestScore) { best = c; bestScore = score; }
          if (score === 0) break;
        }
        a.style.left = Math.max(0, Math.round(best[0])) + "px";
        a.style.top = Math.max(0, Math.round(best[1])) + "px";
      }
      function schedule() {
        if (!queued) { queued = true; setTimeout(place, 150); }
      }
      place();
      new MutationObserver(records => {
        if (records.some(r => !a.contains(r.target))) schedule();
      }).observe(document.body, { childList: true, subtree: true });
      window.addEventListener("resize", schedule);
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add, { once: true });
    else add();
  }.toString() + ")(" + JSON.stringify(notifyUrl) + ");" + "</" + "script>";
  const bodyEnd = html.toLowerCase().lastIndexOf("</body>");
  html = bodyEnd >= 0 ? html.slice(0, bodyEnd) + notifyScript + html.slice(bodyEnd) : html + notifyScript;

  document.open();
  document.write(html);
  document.close();
}

// xahauwin runs on-ledger apps in a sandbox without storage or popups that escape the sandbox.
// Ask the parent xahauwin page to open Orbit Chat in a normal browser tab.
function showSandboxedNotice() {
  const url = networkName === "testnet" ? "https://orbitchat.cloud/testnet/" : "https://orbitchat.cloud/";
  const send = () => {
    window.parent.postMessage({ xrplwinOpen: url }, "*");
  };
  status("This embedded view cannot sign in with Xaman. Open Orbit Chat in a new tab, then sign in there.");
  const open = document.createElement("button");
  open.type = "button";
  open.id = "orbit-open-browser";
  open.textContent = "Open Orbit Chat in a new tab";
  open.addEventListener("click", send);
  const address = document.createElement("p");
  address.style.cssText = "margin-top:14px;user-select:all;-webkit-user-select:all;word-break:break-all";
  address.textContent = url;
  statusEl.after(open, address);
  send();
}

async function start() {
  if (window !== window.top) {
    let storageBlocked = false;
    try { window.localStorage.getItem("orbit-chat-storage-check"); }
    catch (e) { storageBlocked = !!e && e.name === "SecurityError"; }
    if (storageBlocked) {
      showSandboxedNotice();
      return;
    }
  }
  try {
    if (!cfg || !cfg.appAccount) throw new Error("Orbit Chat is not configured for " + networkName + " yet.");
    const cached = await readCache();
    let lastError;
    let networkFailures = 0;

    if (!navigator.onLine && cached) {
      launch({ ...cached }, true);
      return;
    }

    const attempts = 10;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await loadOnce(cached);
        if (!result.unchanged) await saveCache(result.bytes, result.hash);
        closeSockets();
        launch(result, false);
        return;
      } catch (e) {
        lastError = e;
        console.warn("Orbit Chat load attempt " + attempt + " failed:", e);
        const updating = e instanceof Retryable;
        if (!updating) networkFailures++;
        if (cached && ((!updating && networkFailures >= 2) || attempt >= 4)) break;
        if (!updating && networkFailures >= 3) break;
        if (attempt < attempts) {
          status(updating ? "Orbit Chat is being updated. Waiting for the new version…" : "Xahau is not responding. Trying again…");
          await sleep(updating ? 4000 : 1500 * attempt);
        }
      }
    }
    closeSockets();
    if (cached) {
      launch(cached, true);
      return;
    }
    throw lastError || new Error("Unable to load Orbit Chat");
  } catch (e) {
    closeSockets();
    status("Could not open Orbit Chat. " + (e && e.message ? e.message : String(e)));
    retryBtn.hidden = false;
  }
}
start();
})();
