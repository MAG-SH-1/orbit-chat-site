// Orbit Chat on-device translator prototype.
// Message text never leaves this page: models are fetched (GET, no body) from the
// pinned model origin, checked by SHA-256, cached, and translation runs in a local WASM worker.
import { BatchTranslator, TranslatorBacking } from "./engine/translator.js";
import { detectLanguage } from "./detect.js";

const CACHE = "orbit-translate-models-v1";
const LANG_NAMES = { en: "English", ru: "Русский", uk: "Українська", es: "Español", de: "Deutsch", fr: "Français", ja: "日本語", zh: "中文" };
const $ = (id) => document.getElementById(id);
const log = (s) => { const el = $("log"); el.textContent += s + "\n"; };

let manifest = null;
const net = { modelFetches: 0, cacheHits: 0, otherRequests: [] };

function normalizeLang(tag) {
  const t = String(tag || "en").toLowerCase();
  if (t.startsWith("zh")) return "zh";
  const base = t.split("-")[0];
  return LANG_NAMES[base] ? base : "en";
}

async function sha256hex(buf) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function pairKey(from, to) { return from + "-" + to; }

// Route: direct model if present, otherwise pivot through English.
function route(from, to) {
  if (from === to) return [];
  if (manifest.pairs[pairKey(from, to)]) return [[from, to]];
  const a = pairKey(from, "en"), b = pairKey("en", to);
  if (from !== "en" && to !== "en" && manifest.pairs[a] && manifest.pairs[b]) return [[from, "en"], ["en", to]];
  throw new Error("Нет модели для " + from + " → " + to);
}

function cacheKey(file) {
  return new URL("./model-cache/" + file.sha256, location.href).href;
}

async function cachedFile(file) {
  const cache = await caches.open(CACHE);
  // Also read entries stored by the previous version under the local model URL.
  const keys = [cacheKey(file), file.fallbackUrl || file.url];
  for (const key of [...new Set(keys)]) {
    const hit = await cache.match(key);
    if (!hit) continue;
    const buf = await hit.arrayBuffer();
    if (buf.byteLength === file.size && (await sha256hex(buf)) === file.sha256) { net.cacheHits++; return buf; }
    await cache.delete(key);
  }
  return null;
}

async function missingFor(steps) {
  const missing = [];
  for (const [f, t] of steps) {
    for (const file of Object.values(manifest.pairs[pairKey(f, t)].files)) {
      if (!(await cachedFile(file))) missing.push({ pair: pairKey(f, t), file });
    }
  }
  return missing;
}

const failedSources = new Set();
async function downloadFile(file) {
  const urls = file.urls || [file.url];
  let lastError = null;
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const origin = new URL(url, location.href).origin;
    const last = i === urls.length - 1;
    if (!last && failedSources.has(origin)) continue;
    const controller = new AbortController();
    // Reset the idle timeout whenever data arrives, so slow connections can still finish.
    let timer = null;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 30000); };
    try {
      net.modelFetches++;
      arm();
      const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error("Загрузка не удалась: " + res.status);
      const chunks = [];
      let size = 0;
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        size += value.byteLength;
        if (size > file.size) { controller.abort(); throw new Error("Неверный размер " + file.name); }
        chunks.push(value);
      }
      if (size !== file.size) throw new Error("Неверный размер " + file.name);
      const all = new Uint8Array(size);
      let offset = 0;
      for (const c of chunks) { all.set(c, offset); offset += c.byteLength; }
      const buf = all.buffer;
      const h = await sha256hex(buf);
      if (h !== file.sha256) throw new Error("SHA-256 не совпал: " + file.name);
      clearTimeout(timer);
      const cache = await caches.open(CACHE);
      await cache.put(cacheKey(file), new Response(buf, { headers: { "Content-Type": "application/octet-stream" } }));
      return buf;
    } catch (e) {
      lastError = e;
      log("Источник недоступен (" + origin + ", " + file.name + "): " + (e && e.message ? e.message : e));
      // Store failures only for the source itself; don't retry it for every following file.
      if (!last) failedSources.add(origin);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("Загрузка не удалась: " + file.name);
}

// Backing that never touches the network for models: only verified cache entries.
class PinnedBacking extends TranslatorBacking {
  async loadModelRegistery() {
    return Object.values(manifest.pairs).map((p) => ({
      from: p.fromLang, to: p.toLang,
      files: Object.fromEntries(Object.entries(p.files).map(([k, f]) => [k, { name: f.url, size: f.size, expectedSha256Hash: f.sha256 }])),
    }));
  }
  async fetch(url) {
    for (const p of Object.values(manifest.pairs)) {
      for (const f of Object.values(p.files)) {
        if (f.url === url) {
          const buf = await cachedFile(f);
          if (buf) return buf;
          throw new Error("Модель не в кэше или не прошла проверку: " + f.name);
        }
      }
    }
    throw new Error("Файл не из закреплённого манифеста: " + url);
  }
}

// The WASM heap cannot hold many models at once (it aborted after ~5 directions),
// so the worker keeps only the models of the current route and is restarted on a route change.
let translator = null;
let loadedRoute = "";
async function getTranslator(routeId) {
  if (translator && loadedRoute !== routeId) {
    const old = translator; translator = null;
    try { await old.delete(); } catch {}
  }
  if (!translator) translator = new BatchTranslator({ workers: 1 }, new PinnedBacking({}));
  loadedRoute = routeId;
  return translator;
}

function mb(n) { return (n / 1048576).toFixed(1) + " МБ"; }

function askDownload(missing) {
  const total = missing.reduce((s, m) => s + m.file.size, 0);
  const pairs = [...new Set(missing.map((m) => m.pair))].join(", ");
  return new Promise((resolve) => {
    const box = $("confirm");
    $("confirm-text").textContent = "Скачать модель перевода " + pairs + " (" + mb(total) + ")? Модель сохранится в браузере.";
    box.hidden = false;
    const done = (v) => { box.hidden = true; $("confirm-yes").onclick = null; $("confirm-no").onclick = null; resolve(v); };
    $("confirm-yes").onclick = () => done(true);
    $("confirm-no").onclick = () => done(false);
    if (window.__autoConfirm) done(true);
  });
}

export async function translateMessage(text, target, onStatus) {
  const det = detectLanguage(text);
  const from = det.lang;
  if (from === target) return { from, same: true, text: null };
  const steps = route(from, target);
  const missing = await missingFor(steps);
  let downloadMs = 0;
  if (missing.length) {
    const ok = await askDownload(missing);
    if (!ok) return { from, cancelled: true };
    onStatus && onStatus("Скачиваю модель…");
    const t0 = performance.now();
    failedSources.clear();
    for (const m of missing) await downloadFile(m.file);
    downloadMs = performance.now() - t0;
  }
  onStatus && onStatus("Перевожу…");
  const t1 = performance.now();
  const routeId = steps.map((s) => s.join("-")).join("+");
  let res;
  try {
    res = await (await getTranslator(routeId)).translate({ from, to: target, text, html: false });
  } catch (e) {
    // Engine died (e.g. out of memory): restart once and retry from cached models.
    translator = null; loadedRoute = "";
    res = await (await getTranslator(routeId)).translate({ from, to: target, text, html: false });
  }
  const translateMs = performance.now() - t1;
  return { from, steps: steps.map((s) => s.join("→")), text: res.target.text, downloadMs, translateMs, downloaded: missing.length };
}

function myLang() { return $("mylang").value; }

function addBubble(author, text) {
  const div = document.createElement("div");
  div.className = "bubble";
  const who = document.createElement("div"); who.className = "who"; who.textContent = author;
  const body = document.createElement("div"); body.className = "text"; body.textContent = text;
  const btn = document.createElement("button"); btn.className = "tr"; btn.textContent = "Перевести";
  const out = document.createElement("div"); out.className = "translation"; out.hidden = true;
  btn.onclick = async () => {
    btn.disabled = true;
    out.hidden = false; out.textContent = "…";
    try {
      const r = await translateMessage(text, myLang(), (s) => { out.textContent = s; });
      if (r.same) out.textContent = "(уже на вашем языке: " + LANG_NAMES[r.from] + ")";
      else if (r.cancelled) { out.hidden = true; }
      else {
        out.textContent = "(" + r.text + ")";
        out.dataset.ms = String(Math.round(r.translateMs));
        out.dataset.downloadMs = String(Math.round(r.downloadMs));
        out.dataset.route = r.from + " | " + r.steps.join(" + ");
        log("Перевод " + r.from + "→" + myLang() + " [" + r.steps.join(" + ") + "]: " + Math.round(r.translateMs) + " мс" + (r.downloadMs ? ", загрузка " + Math.round(r.downloadMs) + " мс" : ", из кэша"));
      }
    } catch (e) {
      out.textContent = "Ошибка: " + (e && e.message ? e.message : e);
    }
    btn.disabled = false;
  };
  div.append(who, body, btn, out);
  $("chat").append(div);
}

async function refreshCacheInfo() {
  const cache = await caches.open(CACHE);
  const keys = await cache.keys();
  let total = 0;
  for (const k of keys) { const r = await cache.match(k); total += (await r.arrayBuffer()).byteLength; }
  $("cacheinfo").textContent = "В кэше файлов моделей: " + keys.length + " (" + mb(total) + ")";
}

async function init() {
  manifest = await (await fetch("./manifest.json", { cache: "no-cache" })).json();
  const sel = $("mylang");
  for (const l of manifest.languages) { const o = document.createElement("option"); o.value = l; o.textContent = LANG_NAMES[l]; sel.append(o); }
  const saved = localStorage.getItem("orbit-translate-mylang");
  sel.value = saved && LANG_NAMES[saved] ? saved : normalizeLang(navigator.language);
  $("langsrc").textContent = saved ? "сохранено на устройстве" : "по языку браузера: " + navigator.language;
  sel.onchange = () => { localStorage.setItem("orbit-translate-mylang", sel.value); $("langsrc").textContent = "сохранено на устройстве"; };
  const samples = [
    ["Alice", "Hello! Are we still meeting tomorrow at the station?"],
    ["Bob", "Hola, ¿puedes enviarme la dirección del nuevo puerto espacial?"],
    ["Chen", "谢谢，我明天会把飞船的零件带来。"],
    ["Оксана", "Дякую, я вже завантажила карту сектора."],
    ["Hans", "Danke, ich schicke dir die Koordinaten später."],
  ];
  for (const [a, t] of samples) addBubble(a, t);
  $("add").onclick = () => { const v = $("custom").value.trim(); if (v) { addBubble("Вы", v); $("custom").value = ""; } };
  $("clearcache").onclick = async () => { await caches.delete(CACHE); await refreshCacheInfo(); };
  await refreshCacheInfo();
  window.__orbitTranslate = { translateMessage, detectLanguage, net, refreshCacheInfo, route: (f, t) => route(f, t) };
  document.body.dataset.ready = "1";
}
init().catch((e) => { log("Ошибка запуска: " + e.message); });
