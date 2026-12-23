(() => {
"use strict";
const C = window.CONFIG;
const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const stage = (s) => { document.body.dataset.stage = s; };

document.title = C.title;
$("question").textContent = C.question;
$("closing").textContent = C.closing;

/* ---------- Heartbeat: plays the recording and measures how loud it is ---------- */
const sound = (() => {
  const bytes = fetch("assets/heartbeat.m4a").then((r) => { if (!r.ok) throw new Error("no recording"); return r.arrayBuffer(); });
  bytes.catch(() => {});
  let ctx, gain, meter, buf, src, silent = false, lo = 0, hi = 0.02, level = 0;
  async function start() {
    // Lets iPhones play it even when the ring switch is set to silent
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume();
    gain = ctx.createGain(); gain.gain.value = 0;
    meter = ctx.createAnalyser(); meter.fftSize = 1024;
    buf = new Float32Array(meter.fftSize);
    src = ctx.createBufferSource();
    src.buffer = await ctx.decodeAudioData(await bytes);
    src.loop = true;
    src.connect(meter); src.connect(gain); gain.connect(ctx.destination);
    src.start();
    if (!silent) gain.gain.linearRampToValueAtTime(1, ctx.currentTime + 2.5);
  }
  function read(now) {
    let target;
    if (buf && ctx.state === "running") {
      meter.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      // The range follows the recording, so quiet or noisy ones still beat clearly
      lo += (rms - lo) * (rms < lo ? 0.2 : 0.004);
      hi += (rms - hi) * (rms > hi ? 0.3 : 0.004);
      target = clamp((rms - lo) / Math.max(hi - lo, 0.004), 0, 1);
    } else {
      const p = (now / 1000 * 1.1) % 1; // resting pulse before the sound starts
      target = Math.exp(-p * 7) * 0.6;
    }
    level += (target - level) * (target > level ? 0.45 : 0.16);
    return level;
  }
  // Fades to silence. The recording keeps running unheard, so the picture still beats with it
  function hush() {
    silent = true;
    if (!gain) return;
    const t = ctx.currentTime, v = gain.gain.value;
    gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(v, t); gain.gain.linearRampToValueAtTime(0, t + 2);
  }
  document.addEventListener("visibilitychange", () => { if (ctx) document.hidden ? ctx.suspend() : ctx.resume(); });
  // If the browser paused the sound (a call, another app, new headphones), any touch or key brings it back
  const wake = () => { if (ctx && ctx.state !== "running" && !document.hidden) ctx.resume().catch(() => {}); };
  for (const n of ["pointerdown", "pointerup", "keydown"]) document.addEventListener(n, wake, true);
  addEventListener("focus", wake);
  return { start, read, hush };
})();

/* ---------- Canvas sizing ---------- */
let W = 0, H = 0, D = 1;
const heart = $("heart"), hx = heart.getContext("2d");
const canvas = $("mosaic"), mx = canvas.getContext("2d");
function resize() {
  const wasFit = M && Math.abs(view.s / fit() - 1) < 0.02;
  W = innerWidth; H = innerHeight; D = Math.min(devicePixelRatio || 1, 2);
  for (const c of [heart, canvas]) { c.width = W * D; c.height = H * D; }
  if (M) { if (wasFit) view = home(); bound(); }
}

/* ---------- The heart: ultrasound grain gathered into a heart shape ---------- */
const grains = [];
while (grains.length < 8500) {
  const x = Math.random() * 2.6 - 1.3, y = Math.random() * 2.6 - 1.3;
  const f = (x * x + y * y - 1) ** 3 - x * x * y ** 3;
  if (f > 0 && Math.random() > 0.03) continue;
  const edge = f > 0 ? 0.25 : 0.35 + 0.65 * Math.exp(f * 5); // walls glow, chamber is dark
  grains.push({ x, y: -y, r: Math.hypot(x, y), b: edge * (0.35 + Math.random() * 0.65), w: 1.1 + Math.random() * 2, h: 0.9 + Math.random() * 0.9, p: Math.random() * 6.28 });
}
const past = new Float32Array(24); // recent levels, so each beat travels outward
function drawHeart(now, level) {
  past.copyWithin(1, 0); past[0] = calm ? 0.35 : level;
  hx.setTransform(D, 0, 0, D, 0, 0);
  hx.globalAlpha = 1; hx.fillStyle = "#0b0908"; hx.fillRect(0, 0, W, H);
  const R = Math.min(W * 0.4, H * 0.36), cx = W / 2, cy = H / 2;
  const g = hx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.9);
  g.addColorStop(0, `rgba(170,84,48,${0.12 + past[2] * 0.3})`); g.addColorStop(1, "rgba(11,9,8,0)");
  hx.fillStyle = g; hx.fillRect(0, 0, W, H);
  hx.fillStyle = "#e9b98a";
  for (const q of grains) {
    const l = past[Math.min(23, (q.r * 7) | 0)];
    const k = R * (0.94 + l * 0.13);
    const flick = calm ? 0.8 : 0.72 + 0.28 * Math.sin(now * 0.004 + q.p);
    hx.globalAlpha = clamp(q.b * flick * (0.5 + l * 0.8), 0, 1);
    hx.fillRect(cx + q.x * k, cy + q.y * k, q.w * R / 190, q.h * R / 190);
  }
}

/* ---------- The mosaic ----------
   One cell is one unit. At rest a pre-made picture of the scan is shown; zooming in
   fades each cell to its real photo in colour, then to a sharp version. */
let M = null, base, sheets, view = { x: 0, y: 0, s: 1 }, move = null, zoomable = false;
const big = new Map();
const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(src)); i.src = src; });

/* Photos are encrypted. The key comes from the word after # in the link plus the date. */
const plain = (w) => { try { w = decodeURIComponent(w); } catch {} return w.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, ""); };
const saved = { get: () => { try { return localStorage.getItem("word") || ""; } catch { return ""; } }, set: (w) => { try { localStorage.setItem("word", w); } catch {} } };
const word = () => plain(location.hash.slice(1)) || saved.get();
const text = new TextEncoder();
let key = null, version = 0;
const get = async (name) => {
  const r = await fetch(`assets/${name}?v=${version}`);
  if (!r.ok) throw new Error(name);
  return r.arrayBuffer();
};
const decrypt = (k, name, data) => crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12), additionalData: text.encode(name) }, k, data.slice(12));
const picture = async (name, data) => URL.createObjectURL(new Blob([await decrypt(key, name, await (data || get(name)))], { type: "image/webp" }));

// Fetched, still encrypted, while she listens
let locked;
function prefetch() {
  locked = (async () => {
    const r = await fetch("assets/lock.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("photos not built");
    const l = await r.json(); version = l.version;
    const files = {}; await Promise.all(l.first.map(async (n) => { files[n] = await get(n); }));
    return { ...l, files };
  })();
  locked.catch(() => {});
}
prefetch();

// True when the word and date are right; throws only if files cannot load
async function unlock(date) {
  const l = await locked, w = word();
  const raw = await crypto.subtle.importKey("raw", text.encode(`${w}:${date}`), "PBKDF2", false, ["deriveKey"]);
  const salt = Uint8Array.from(l.salt.match(/../g), (h) => parseInt(h, 16));
  const k = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: l.rounds }, raw, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  let m;
  try { m = JSON.parse(new TextDecoder().decode(await decrypt(k, "index.bin", l.files["index.bin"]))); } catch { return false; }
  key = k;
  [base, ...sheets] = await Promise.all(["mosaic.bin", ...m.sheets].map(async (n) => img(await picture(n, l.files[n]))));
  M = m; saved.set(w);
  return true;
}

// Fills the screen, but never crops away more than about a quarter of the scan
const fit = () => { const a = W / M.cols, b = H / M.rows; return Math.min(Math.max(a, b), Math.min(a, b) * 1.35); };
const deepest = () => Math.min(W, H) * 0.92;
const home = () => ({ x: M.cols / 2, y: M.rows / 2, s: fit() });
function bound() {
  view.s = clamp(view.s, Math.min(W / M.cols, H / M.rows), deepest());
  const hw = W / 2 / view.s, hh = H / 2 / view.s;
  view.x = hw * 2 >= M.cols ? M.cols / 2 : clamp(view.x, hw, M.cols - hw);
  view.y = hh * 2 >= M.rows ? M.rows / 2 : clamp(view.y, hh, M.rows - hh);
}
function fetchLarge(i) {
  if (!big.has(i)) {
    if (big.size > 60) { const [old, e] = big.entries().next().value; big.delete(old); e.url.then(URL.revokeObjectURL, () => {}); }
    const e = { im: null, url: picture(M.photos[i].src) };
    e.url.then(img).then((p) => { e.im = p; }).catch(() => big.delete(i));
    big.set(i, e);
  }
  return big.get(i);
}
const large = (i) => fetchLarge(i).im;
function drawMosaic(level) {
  const { x, y, s } = view, k = s * D;
  const X = (c) => Math.round((c - x) * k + W * D / 2), Y = (r) => Math.round((r - y) * k + H * D / 2);
  mx.setTransform(1, 0, 0, 1, 0, 0);
  mx.globalAlpha = 1; mx.fillStyle = "#0b0908"; mx.fillRect(0, 0, W * D, H * D);
  mx.imageSmoothingQuality = "high";
  mx.drawImage(base, X(0), Y(0), X(M.cols) - X(0), Y(M.rows) - Y(0));
  const colour = smooth(1.3, 3.2, s / fit());
  if (colour > 0.01) {
    mx.globalAlpha = colour;
    const c0 = Math.max(0, Math.floor(x - W / 2 / s)), c1 = Math.min(M.cols - 1, Math.floor(x + W / 2 / s));
    const r0 = Math.max(0, Math.floor(y - H / 2 / s)), r1 = Math.min(M.rows - 1, Math.floor(y + H / 2 / s));
    const t = M.tile, n = M.perRow;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const i = M.cells[r * M.cols + c], X0 = X(c), Y0 = Y(r), w = X(c + 1) - X0, h = Y(r + 1) - Y0;
      const sharp = s > 200 && large(i);
      if (sharp) { const [a, b, z] = M.photos[i].crop; mx.drawImage(sharp, a, b, z, z, X0, Y0, w, h); }
      else { const j = i % (n * n); mx.drawImage(sheets[(i / (n * n)) | 0], (j % n) * t, ((j / n) | 0) * t, t, t, X0, Y0, w, h); }
    }
  }
  if (!calm && colour < 1) { // the whole picture keeps beating, softly
    mx.globalAlpha = (1 - colour) * level * 0.16; mx.globalCompositeOperation = "soft-light";
    mx.fillStyle = "#ffd9b0"; mx.fillRect(0, 0, W * D, H * D);
    mx.globalCompositeOperation = "source-over";
  }
}

// Zoom along a path that keeps one point of the picture still, like a camera pulling back
function glide(to, ms, done) {
  const from = { ...view };
  move = { from, to, ms, t0: performance.now(), done };
}
function step(now) {
  if (!move) return;
  const { from, to, ms, t0, done } = move;
  const t = clamp((now - t0) / ms, 0, 1), e = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
  const s = from.s * (to.s / from.s) ** e;
  const span = 1 / to.s - 1 / from.s;
  const q = Math.abs(span) < 1e-6 ? e : (1 / s - 1 / from.s) / span;
  view = { s, x: from.x + (to.x - from.x) * q, y: from.y + (to.y - from.y) * q };
  if (t === 1) { move = null; if (done) done(); }
}
function zoomAt(px, py, f) {
  const wx = view.x + (px - W / 2) / view.s, wy = view.y + (py - H / 2) / view.s;
  view.s = clamp(view.s * f, Math.min(W / M.cols, H / M.rows), deepest());
  view.x = wx - (px - W / 2) / view.s; view.y = wy - (py - H / 2) / view.s;
  bound();
}

function enter() {
  const [c, r, n] = M.start;
  for (let i = 0; i < n; i++) large(M.cells[r * M.cols + c + i]);
  view = { x: c + n / 2, y: r + 0.5, s: Math.min(deepest(), W * 0.98 / n) };
  if (calm) view = home();
  $("ask").inert = true; $("date").blur();
  stage("mosaic");
  sound.hush();
  const finish = () => {
    zoomable = true; canvas.tabIndex = 0;
    $("closing").classList.add("show");
    setTimeout(quiet, 14000);
  };
  // Hold on the opening photos, then pull back until the baby appears
  if (calm) finish(); else setTimeout(() => glide(home(), 11000, finish), 2600);
}
const quiet = () => $("closing").classList.remove("show");

/* ---------- Touch, mouse and keyboard ---------- */
const fingers = new Map(); let travelled = 0, pinched = false;
canvas.addEventListener("pointerdown", (e) => {
  if (!zoomable) return;
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  if (!fingers.size) { travelled = 0; pinched = false; }
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); move = null;
  if (fingers.size > 1) pinched = true;
});
canvas.addEventListener("pointermove", (e) => {
  const f = fingers.get(e.pointerId); if (!f) return;
  const two = [...fingers.values()], other = two.find((o) => o !== f);
  const dx = e.clientX - f.x, dy = e.clientY - f.y;
  if (other) {
    const before = Math.hypot(f.x - other.x, f.y - other.y), after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
    view.x -= dx / 2 / view.s; view.y -= dy / 2 / view.s;
    zoomAt((e.clientX + other.x) / 2, (e.clientY + other.y) / 2, after / Math.max(before, 1));
  } else { view.x -= dx / view.s; view.y -= dy / view.s; bound(); }
  f.x = e.clientX; f.y = e.clientY;
  travelled += Math.hypot(dx, dy);
  if (travelled > 8) quiet();
});
const lift = (e) => {
  if (!fingers.delete(e.pointerId) || fingers.size || pinched || travelled > 8 || e.type !== "pointerup") return;
  const c = Math.floor(view.x + (e.clientX - W / 2) / view.s), r = Math.floor(view.y + (e.clientY - H / 2) / view.s);
  if (c < 0 || r < 0 || c >= M.cols || r >= M.rows) return;
  quiet();
  // Photos too small to recognise: the first tap moves closer, the next one opens
  if (view.s < 44) glide({ x: c + 0.5, y: r + 0.5, s: Math.min(W, H) / 5 }, calm ? 1 : 1100, bound);
  else open(M.cells[r * M.cols + c]);
};
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
canvas.addEventListener("wheel", (e) => {
  e.preventDefault(); if (!zoomable) return;
  move = null; quiet();
  zoomAt(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -120, 120) * (e.ctrlKey ? 0.01 : 0.0025)));
}, { passive: false });
canvas.addEventListener("keydown", (e) => {
  if (!zoomable) return;
  const d = 90 / view.s, k = e.key;
  if (k === "ArrowLeft") view.x -= d; else if (k === "ArrowRight") view.x += d;
  else if (k === "ArrowUp") view.y -= d; else if (k === "ArrowDown") view.y += d;
  else if (k === "+" || k === "=") zoomAt(W / 2, H / 2, 1.3); else if (k === "-") zoomAt(W / 2, H / 2, 1 / 1.3);
  else if (k === "0" || k === "Escape") glide(home(), calm ? 1 : 1400);
  else if (k === "Enter") open(M.cells[Math.floor(view.y) * M.cols + Math.floor(view.x)]);
  else return;
  e.preventDefault(); quiet(); bound();
});
for (const n of ["gesturestart", "gesturechange"]) document.addEventListener(n, (e) => e.preventDefault());

const dialog = $("photo");
async function open(i) {
  const p = M.photos[i], [y, m] = (p.date || "").split("-");
  let url; try { url = await fetchLarge(i).url; } catch { return; }
  if (dialog.open) return;
  dialog.querySelector("img").src = url;
  dialog.querySelector("span").textContent = y ? new Date(+y, +m - 1, 1).toLocaleDateString(C.locale, { month: "long", year: "numeric" }) : "";
  dialog.showModal();
}
dialog.addEventListener("click", () => dialog.close());

/* ---------- The gate ---------- */
const input = $("date"), slots = [...$("slots").children]; let pause;
function show() {
  const d = input.value;
  [d.slice(0, 2), d.slice(2, 4), d.slice(4)].forEach((v, i) => {
    slots[i].textContent = v || "\u00a0";
    slots[i].className = Math.min(2, d.length >> 1) === i ? "now" : "";
  });
}
input.addEventListener("input", () => {
  const d = input.value = input.value.replace(/\D/g, "").slice(0, 8);
  show(); if (d) $("message").textContent = "";
  clearTimeout(pause);
  // "02 10 20" may be the start of a four-digit year, so give her time to finish it
  if (d.length === 6) pause = setTimeout(attempt, /(19|20)$/.test(d) ? 2000 : 0);
  else if (d.length === 8) attempt();
});
async function attempt() {
  const d = input.value;
  input.readOnly = true;
  let ok = false, message = word() ? C.wrong : C.noLink;
  try { ok = await unlock(d.slice(0, 4) + d.slice(-2)); }
  catch (e) { console.warn(e); message = C.failed; prefetch(); }
  if (ok) return enter();
  $("message").textContent = message; $("ask").classList.add("no");
  setTimeout(() => { $("ask").classList.remove("no"); input.value = ""; input.readOnly = false; show(); }, 700);
}
$("ask").addEventListener("submit", (e) => e.preventDefault());
show();

$("listen").onclick = () => {
  stage("hear");
  sound.start().catch((e) => console.warn("Heartbeat unavailable:", e.message));
  setTimeout(() => { stage("ask"); $("ask").inert = false; input.focus({ preventScroll: true }); }, 4000);
};

addEventListener("resize", resize); resize();
requestAnimationFrame(function frame(now) {
  const level = sound.read(now), s = document.body.dataset.stage;
  if (s === "mosaic") { step(now); drawMosaic(level); } else drawHeart(now, level);
  requestAnimationFrame(frame);
});
})();
