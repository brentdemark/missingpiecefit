// Orders page: sign in with Google, then list orders, download piece files and move orders
// through New -> Made -> Shipped. All data comes from the order service, which checks the
// Google sign-in on every request. Nothing here is secret.
'use strict';
(() => {
const LIVE_API = 'https://missingpiece-orders-gubueibe6q-uc.a.run.app';
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = (local && new URLSearchParams(location.search).get('api')) || LIVE_API;
const TOKEN_KEY = 'mp-admin-token';
const STAGE_LABEL = { new: 'New', made: 'Made', shipped: 'Shipped', awaiting_payment: 'Awaiting payment' };
const isTodo = o => o.stage === 'new' || o.stage === 'made' || o.openReports > 0;
const $ = s => document.querySelector(s);
let token = null, orders = [], filter = 'open', current = null;

/* ---------- small DOM helpers (text only, never HTML from data) ---------- */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const chip = st => el('span', { class: 'chip st-' + st }, STAGE_LABEL[st] || st);
const when = iso => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

/* ---------- sign-in ---------- */
function saveToken(t) {
  token = t;
  try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY); } catch (e) {}
}
function tokenEmail(t) {
  try { const c = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); return c.exp * 1000 > Date.now() + 60e3 ? c.email : null; } catch (e) { return null; }
}
function showGate(msg, isBad) {
  $('#gate').hidden = false; $('#listCard').hidden = true; $('#detail').hidden = true; $('#printer').hidden = true;
  $('#signout').hidden = true; $('#who').textContent = '';
  $('#gateMsg').textContent = msg; $('#gateMsg').className = isBad ? 'bad' : 'mute';
}
function signedIn() {
  $('#gate').hidden = true; $('#signout').hidden = false;
  $('#who').textContent = tokenEmail(token) || '';
  showPrinter(); loadList().then(route);
}
async function startSignIn() {
  let cfg;
  try { cfg = await (await fetch(API + '/api/config')).json(); } catch (e) { return showGate('Could not reach the order service. Try again in a minute.', true); }
  if (!cfg.googleClientId) return showGate('The orders page is not set up yet: the order service has no Google sign-in client.', true);
  const stored = (() => { try { return sessionStorage.getItem(TOKEN_KEY); } catch (e) { return null; } })();
  if (stored && tokenEmail(stored)) { token = stored; return signedIn(); }
  showGate('Sign in with the Google account that manages orders.');
  const go = () => {
    google.accounts.id.initialize({ client_id: cfg.googleClientId, auto_select: true, use_fedcm_for_prompt: true, callback: r => { saveToken(r.credential); signedIn(); } });
    google.accounts.id.renderButton($('#gsi'), { theme: 'filled_blue', size: 'large', text: 'signin_with' });
    google.accounts.id.prompt();
  };
  if (window.google && google.accounts) go();
  else { let n = 0; const t = setInterval(() => { if (window.google && google.accounts) { clearInterval(t); go(); } else if (++n > 100) { clearInterval(t); showGate('Google sign-in did not load. Check your connection or ad blocker, then reload.', true); } }, 100); }
}
$('#signout').addEventListener('click', () => {
  saveToken(null);
  try { google.accounts.id.disableAutoSelect(); } catch (e) {}
  location.hash = ''; startSignIn();
});

async function api(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
  if (r.status === 401) { saveToken(null); startSignIn(); throw new Error('Signed out'); }
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch (e) {} if (r.status === 403) showGate(m, true); throw new Error(m); }
  return r;
}

/* ---------- printer correction (the same one step 8 of the site saves on this device) ---------- */
function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
let prof = (() => { const p = readJSON('mp-curve'); return p && p.k && p.g ? p : null; })();
let sliders = (() => { const c = readJSON('mp-col'); return c && ['cBri', 'cCon', 'cSat', 'cWarm'].some(k => +c[k]) ? c : null; })();
let correcting = !!(prof || sliders);
// How much the correction moves a mid-tone, per channel, in percent.
const midShift = p => [0, 1, 2].map(c => Math.round((Math.min(1, p.k[c] * Math.pow(0.5, p.g[c])) / 0.5 - 1) * 100));
function showPrinter() {
  $('#printer').hidden = false;
  const kids = [];
  if (!correcting) kids.push(el('p', { style: 'margin:0' }, 'No printer correction on this device, so stickers download with their original colors. To set one up, do a test print and use step 8 on the main site in this same browser.'));
  else {
    kids.push(el('p', { style: 'margin:0' }, el('b', {}, 'Printer correction is on for this device. '),
      'Previews show the customer\u2019s original colors. "Sticker for printing" adds the correction, so that file looks shifted on screen on purpose: it\u2019s tuned to print true on your printer.'));
    if (prof) {
      const sh = midShift(prof), f = v => (v > 0 ? '+' : '') + v + '%';
      kids.push(el('p', { class: 'mute', style: 'margin:8px 0 0' }, `Mid-tones: red ${f(sh[0])}, green ${f(sh[1])}, blue ${f(sh[2])} (from ${prof.n} spot${prof.n > 1 ? 's' : ''}).`));
      if (sh.some(v => Math.abs(v) > 25)) kids.push(el('p', { class: 'bad', style: 'margin:6px 0 0' }, 'That\u2019s a strong shift. If your test prints came out right with it, keep it. If it built up from several test runs in step 8 (each one adds to the last), turn it off and measure once from a fresh test print.'));
    }
    if (sliders) kids.push(el('p', { class: 'mute', style: 'margin:6px 0 0' }, 'Your color sliders from step 7 are applied too.'));
    kids.push(el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: () => {
      if (!confirmOff()) return;
      try { localStorage.removeItem('mp-curve'); localStorage.removeItem('mp-col'); } catch (e) {}
      prof = null; sliders = null; correcting = false; showPrinter(); if (current) showOrder(current.id);
    } }, 'Turn off printer correction on this device')));
  }
  $('#printerTxt').replaceChildren(...kids);
}
function confirmOff() { return window.confirm('Turn off the printer correction (and color sliders) saved in this browser? You can measure a new one in step 8.'); }
function applyCorrection(cv) {
  const x = cv.getContext('2d', { willReadFrequently: true }), id = x.getImageData(0, 0, cv.width, cv.height), d = id.data;
  const L = prof ? [0, 1, 2].map(ch => { const t = new Uint8ClampedArray(256); for (let i = 0; i < 256; i++) t[i] = Math.round(255 * Math.min(1, prof.k[ch] * Math.pow(i / 255, prof.g[ch]))); return t; }) : null;
  let g, cf, sf, wm, lut;
  if (sliders) { g = Math.pow(2, -(+sliders.cBri || 0) / 40); cf = 1 + (+sliders.cCon || 0) / 100; sf = 1 + (+sliders.cSat || 0) / 100; wm = (+sliders.cWarm || 0) * 0.6; lut = new Float32Array(256); for (let i = 0; i < 256; i++) { let t = Math.pow(i / 255, g); t = (t - 0.5) * cf + 0.5; lut[i] = t * 255; } }
  for (let k = 0; k < d.length; k += 4) {
    if (!d[k + 3]) continue;
    if (L) { d[k] = L[0][d[k]]; d[k + 1] = L[1][d[k + 1]]; d[k + 2] = L[2][d[k + 2]]; }
    if (lut) { let r = lut[d[k]], gg = lut[d[k + 1]], b = lut[d[k + 2]]; const l = .299 * r + .587 * gg + .114 * b; r = l + (r - l) * sf + wm; gg = l + (gg - l) * sf; b = l + (b - l) * sf - wm; d[k] = r < 0 ? 0 : r > 255 ? 255 : r; d[k + 1] = gg < 0 ? 0 : gg > 255 ? 255 : gg; d[k + 2] = b < 0 ? 0 : b > 255 ? 255 : b; }
  }
  x.putImageData(id, 0, 0); return cv;
}
async function correctedPng(blob) {
  const img = await createImageBitmap(blob);
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  cv.getContext('2d').drawImage(img, 0, 0); applyCorrection(cv);
  const out = await new Promise(r => cv.toBlob(r, 'image/png'));
  return withDpi(out, 300); // keep the 300 dpi tag so Design Space imports it at the right size
}
// Insert a pHYs chunk (300 dpi) after IHDR; canvas.toBlob drops it.
async function withDpi(blob, dpi) {
  const b = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254), chunk = new Uint8Array(21), v = new DataView(chunk.buffer);
  v.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); v.setUint32(8, ppm); v.setUint32(12, ppm); chunk[16] = 1;
  let c = ~0; for (let i = 4; i < 17; i++) { c ^= chunk[i]; for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
  v.setUint32(17, ~c >>> 0);
  return new Blob([b.slice(0, 33), chunk, b.slice(33)], { type: 'image/png' });
}

/* ---------- list ---------- */
async function loadList() {
  $('#listMsg').textContent = 'Loading…';
  try { orders = (await (await api('/api/admin/orders')).json()).orders; $('#listMsg').textContent = ''; }
  catch (e) { $('#listMsg').textContent = e.message; orders = []; }
  drawList();
}
function drawList() {
  const show = orders.filter(o => filter === 'all' || (filter === 'shipped' ? o.stage === 'shipped' : isTodo(o)));
  $('#list').replaceChildren(...show.map(o => el('li', {}, el('button', { class: 'row', onclick: () => { location.hash = o.id; } },
    el('span', {}, el('b', {}, o.name || o.email), ' · ', o.totalPieces, ' piece', o.totalPieces === 1 ? '' : 's', o.note ? ' · has a note' : ''),
    el('span', {}, o.openReports ? el('span', { class: 'chip st-report' }, 'Color report') : null, ' ', chip(o.stage)),
    el('span', { class: 'mute' }, o.id, ' · ', when(o.created), o.place ? ' · ' + o.place : ''),
  ))));
  if (!show.length && !$('#listMsg').textContent) $('#listMsg').textContent = filter === 'open' ? 'Nothing to make right now.' : 'No orders here.';
  else if (show.length) $('#listMsg').textContent = '';
}
for (const b of document.querySelectorAll('.tabs [data-f]')) b.addEventListener('click', () => {
  filter = b.dataset.f;
  for (const x of document.querySelectorAll('.tabs [data-f]')) x.setAttribute('aria-pressed', String(x === b));
  drawList();
});
$('#refresh').addEventListener('click', () => loadList());

/* ---------- one order ---------- */
function save(blob, name) {
  const u = URL.createObjectURL(blob), a = el('a', { href: u, download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000);
}
async function download(o, n, ext, fix) {
  const blob = await (await api(`/api/admin/orders/${o.id}/files/piece-${n}.${ext}`)).blob();
  save(fix ? await correctedPng(blob) : blob, `${o.id}-piece-${n}${fix ? '-sticker' : ext === 'png' ? '-original' : ''}.${ext}`);
}
function addressText(o) {
  const a = o.address || {};
  return [o.name, a.line1, a.line2, [a.city, [a.state, a.postal_code || a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), a.country && a.country !== 'US' ? a.country : ''].filter(Boolean).join('\n');
}
async function showOrder(id) {
  const d = $('#detail'); d.hidden = false; $('#listCard').hidden = true;
  d.replaceChildren(el('p', { class: 'mute' }, 'Loading ', id, '…'));
  let o;
  try { o = await (await api(`/api/admin/orders/${id}`)).json(); } catch (e) { d.replaceChildren(el('p', { class: 'bad' }, e.message), el('button', { class: 'btn', onclick: () => { location.hash = ''; } }, '← All orders')); return; }
  current = o;
  const msg = el('p', { class: 'mute', 'aria-live': 'polite' });
  const run = async (fn, what) => { msg.className = 'mute'; msg.textContent = what + '…'; try { await fn(); msg.textContent = ''; } catch (e) { msg.className = 'bad'; msg.textContent = e.message; } };
  const addr = addressText(o);
  const shipNote = el('textarea', { id: 'shipNote', placeholder: 'Optional note for the customer, e.g. a tracking number' });
  const setStage = stage => run(async () => {
    const r = await api(`/api/admin/orders/${o.id}/stage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage, message: stage === 'shipped' ? shipNote.value : '' }) });
    const u = await r.json(); const i = orders.findIndex(x => x.id === o.id); if (i >= 0) orders[i].stage = u.stage;
    await showOrder(o.id);
    if (stage === 'shipped' && u.shippedEmail === false) { const p = $('#detail p[aria-live]'); if (p) { p.className = 'bad'; p.textContent = 'Marked shipped, but the email to the customer failed. Let them know yourself.'; } }
  }, 'Saving');
  const paid = o.stage !== 'awaiting_payment';

  d.replaceChildren(...[
    el('div', { class: 'btns', style: 'margin:0 0 10px' }, el('button', { class: 'btn', onclick: () => { location.hash = ''; } }, '← All orders')),
    el('h2', {}, o.id, ' ', chip(o.stage)),
    el('div', { class: 'kv' },
      el('span', { class: 'mute' }, 'Placed'), el('span', {}, when(o.created), o.status === 'paid' && o.amountTotal != null ? ` · paid $${(o.amountTotal / 100).toFixed(2)}` : o.status === 'received' ? ' · free beta order' : ''),
      el('span', { class: 'mute' }, 'Customer'), el('span', {}, el('a', { href: 'mailto:' + o.email + '?subject=' + encodeURIComponent('Your missing piece order ' + o.id) }, o.email)),
      el('span', { class: 'mute' }, 'Pieces'), el('span', {}, o.totalPieces, ' in total'),
    ),
    el('h3', {}, 'Ship to'),
    addr ? el('pre', {}, addr) : el('p', { class: 'mute' }, 'No address yet.'),
    addr ? el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: e => navigator.clipboard.writeText(addr).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = 'Copy failed'; }) }, 'Copy address')) : null,
    o.note ? el('div', { class: 'note' }, el('b', {}, 'Note from the customer'), el('pre', {}, o.note)) : null,
    linkRow(o),
    ...(o.reports || []).slice().reverse().map(r => reportBox(o, r)),
    ...(o.pieces || []).map(p => {
      const img = el('img', { alt: `Sticker for piece ${p.n}` });
      api(`/api/admin/orders/${o.id}/files/piece-${p.n}.png`).then(r => r.blob()).then(b => { img.src = URL.createObjectURL(b); }).catch(() => { img.alt = 'Preview unavailable'; });
      return el('div', { class: 'piece' }, img, el('div', {},
        el('h3', { style: 'margin-top:0' }, `Piece ${p.n}`, p.qty > 1 ? ` · make ${p.qty}` : ''),
        p.info ? el('pre', { class: 'mute' }, p.info) : null,
        el('div', { class: 'btns' },
          el('button', { class: 'btn main', onclick: () => run(() => download(o, p.n, 'png', correcting), 'Preparing sticker') }, correcting ? 'Sticker for printing' : 'Sticker'),
          el('button', { class: 'btn', onclick: () => run(() => download(o, p.n, 'svg'), 'Downloading') }, 'Cut file'),
          el('button', { class: 'btn', onclick: () => run(() => download(o, p.n, 'stl'), 'Downloading') }, '3D file'),
          correcting ? el('button', { class: 'btn', onclick: () => run(() => download(o, p.n, 'png', false), 'Downloading') }, 'Original sticker') : null,
        )));
    }),
    el('h3', {}, 'Status'),
    !paid ? el('p', { class: 'mute' }, 'Waiting for payment. It moves to New once Stripe confirms it.') : null,
    paid && o.stage === 'new' ? el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => setStage('made') }, 'Mark made')) : null,
    paid && o.stage !== 'shipped' ? el('div', {}, shipNote, el('div', { class: 'btns' }, el('button', { class: o.stage === 'made' ? 'btn main' : 'btn', onclick: () => setStage('shipped') }, 'Mark shipped and email the customer'))) : null,
    paid && o.stage !== 'new' ? el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: () => setStage(o.stage === 'shipped' ? 'made' : 'new') }, o.stage === 'shipped' ? 'Move back to Made' : 'Move back to New')) : null,
    (o.history || []).length ? el('p', { class: 'mute' }, o.history.map(h => `${STAGE_LABEL[h.stage] || h.stage} ${when(h.at)}`).join(' · ')) : null,
    o.shippedEmail === true ? el('p', { class: 'mute' }, 'Shipping email sent to the customer.') : null,
    msg,
  ].filter(Boolean));
  window.scrollTo(0, 0);
}

/* ---------- customer link ---------- */
function linkRow(o) {
  const out = el('div', { class: 'btns' });
  const copy = (link, b) => navigator.clipboard.writeText(link).then(() => { b.textContent = 'Customer link copied'; }, () => { b.textContent = 'Copy failed'; });
  const b = el('button', { class: 'btn', onclick: async () => {
    if (!o.link) { try { o.link = (await (await api(`/api/admin/orders/${o.id}/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).link; } catch (e) { b.textContent = e.message; return; } }
    copy(o.link, b);
  } }, 'Copy customer link');
  out.append(b, el('span', { class: 'mute', style: 'align-self:center;font-size:14px' }, 'Their private page for status and color reports'));
  return out;
}

/* ---------- color reports: a one-time fix, never saved as the printer correction ---------- */
function fitCurve(pairs) {
  if (!pairs.length) return null;
  const k = [], g = [];
  for (let c = 0; c < 3; c++) {
    const X = [], Y = [];
    for (const p of pairs) { const o = Math.min(.98, Math.max(.02, p.o[c] / 255)), t = Math.min(.98, Math.max(.02, p.t[c] / 255)); X.push(Math.log(o)); Y.push(Math.log(t)); }
    let gg, kk; const n = X.length, mx = X.reduce((a, b) => a + b) / n, my = Y.reduce((a, b) => a + b) / n;
    if (n === 1) { gg = Math.abs(mx) > 0.03 ? my / mx : 1; kk = Math.abs(mx) > 0.03 ? 1 : Math.exp(my - mx); }
    else { let sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sxx += (X[i] - mx) ** 2; sxy += (X[i] - mx) * (Y[i] - my); } if (sxx < 0.01) { gg = Math.abs(mx) > 0.03 ? my / mx : 1; kk = 1; } else { gg = sxy / sxx; kk = Math.exp(my - gg * mx); } }
    g.push(Math.min(3, Math.max(.35, gg))); k.push(Math.min(1.8, Math.max(.4, kk)));
  }
  return { k, g };
}
function curveOn(cv, c) {
  const x = cv.getContext('2d', { willReadFrequently: true }), id = x.getImageData(0, 0, cv.width, cv.height), d = id.data;
  const L = [0, 1, 2].map(ch => { const t = new Uint8ClampedArray(256); for (let i = 0; i < 256; i++) t[i] = Math.round(255 * Math.min(1, c.k[ch] * Math.pow(i / 255, c.g[ch]))); return t; });
  for (let i = 0; i < d.length; i += 4) { if (!d[i + 3]) continue; d[i] = L[0][d[i]]; d[i + 1] = L[1][d[i + 1]]; d[i + 2] = L[2][d[i + 2]]; }
  x.putImageData(id, 0, 0); return cv;
}
async function toCanvas(blob) {
  const img = await createImageBitmap(blob), c = document.createElement('canvas');
  c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0); return c;
}
function reportBox(o, r) {
  const box = el('div', { class: 'note report' });
  box.append(el('b', {}, `Color report · piece ${r.piece} · ${when(r.at)} `), el('span', { class: 'chip ' + (r.status === 'open' ? 'st-report' : 'st-shipped') }, r.status === 'open' ? 'Open' : 'Fixed'),
    r.message ? el('pre', {}, r.message) : null);
  if (r.status !== 'open') { box.append(el('p', { class: 'mute', style: 'margin:6px 0 0' }, `Fixed ${when(r.fixedAt)}${r.emailed ? ' · customer emailed' : ''}`)); return box; }

  const tip = el('p', { style: 'margin:8px 0 4px' });
  const cv = el('canvas', { class: 'shot', style: 'width:100%;border-radius:8px;cursor:crosshair;touch-action:manipulation' });
  const before = el('canvas', { class: 'cmp' }), after = el('canvas', { class: 'cmp' });
  const cmp = el('div', { class: 'cmpRow', hidden: true }, el('div', {}, el('span', { class: 'mute' }, 'As you printed it'), before), el('div', {}, el('span', { class: 'mute' }, 'Corrected'), after));
  const msg = el('p', { class: 'mute', 'aria-live': 'polite' });
  const dl = el('button', { class: 'btn main', disabled: true }, 'Download corrected sticker');
  const mailIt = el('input', { type: 'checkbox', id: 'mail-' + r.id, checked: true });
  const note = el('textarea', { placeholder: 'Optional note for the customer' });
  const done = el('button', { class: 'btn' }, 'Mark fixed');
  let photo = null, data = null, base = null, pairs = [], pend = null, k = 1, meas = null;

  box.append(el('p', { class: 'mute', style: 'margin:8px 0 0' }, 'Tap a spot on their printed piece, then the real puzzle right next to it where the color should match. 2 to 4 spots, ideally a dark one and a light one.'),
    tip, cv,
    el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: () => { if (pend) pend = null; else pairs.pop(); update(); } }, 'Undo last tap'), el('button', { class: 'btn', onclick: () => { pairs = []; pend = null; update(); } }, 'Start over')),
    cmp, el('div', { class: 'btns' }, dl), msg,
    el('div', { style: 'margin-top:10px' }, el('label', { for: 'mail-' + r.id, style: 'display:flex;gap:8px;align-items:center' }, mailIt, 'Email the customer that a corrected piece is on its way'), note, el('div', { class: 'btns' }, done)));

  const sample = (x, y) => {
    const w = photo.width, h = photo.height, rad = Math.max(3, Math.round(0.006 * Math.max(w, h))); let s = [0, 0, 0], n = 0;
    for (let j = -rad; j <= rad; j++) for (let i = -rad; i <= rad; i++) { if (i * i + j * j > rad * rad) continue; const X = Math.round(x) + i, Y = Math.round(y) + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = (Y * w + X) * 4; s[0] += data[q]; s[1] += data[q + 1]; s[2] += data[q + 2]; n++; }
    return s.map(v => v / Math.max(1, n));
  };
  function draw() {
    if (!photo) return;
    k = Math.min(1, 1400 / photo.width); cv.width = Math.round(photo.width * k); cv.height = Math.round(photo.height * k);
    const x = cv.getContext('2d'); x.drawImage(photo, 0, 0, cv.width, cv.height);
    const rad = Math.max(9, cv.width / 55), all = pairs.map((p, i) => [p, i]); if (pend) all.push([{ pp: pend.pp }, pairs.length]);
    for (const [p, i] of all) {
      const a = [p.pp[0] * k, p.pp[1] * k]; x.lineWidth = Math.max(2, rad / 4);
      if (p.tp) { const b = [p.tp[0] * k, p.tp[1] * k]; x.strokeStyle = '#ffcc2e'; x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke(); x.strokeStyle = '#fff'; x.strokeRect(b[0] - rad, b[1] - rad, 2 * rad, 2 * rad); }
      x.strokeStyle = '#ffcc2e'; x.beginPath(); x.arc(a[0], a[1], rad, 0, 7); x.stroke();
      x.font = `700 ${rad * 1.4}px Rubik,sans-serif`; x.fillStyle = '#ffcc2e'; x.strokeStyle = '#000'; x.lineWidth = rad / 4; x.strokeText(i + 1, a[0] + rad * 1.1, a[1] - rad); x.fillText(i + 1, a[0] + rad * 1.1, a[1] - rad);
    }
  }
  function update() {
    meas = fitCurve(pairs); draw();
    const n = pairs.length + 1;
    tip.textContent = pend ? `Spot ${n}: now tap the real puzzle next to it.` : pairs.length >= 4 ? 'That’s plenty. Check the preview, then download.' : `Spot ${n}: tap their printed piece.`;
    dl.disabled = !meas || !base; cmp.hidden = !meas || !base;
    if (!meas || !base) return;
    const s = Math.min(1, 320 / Math.max(base.width, base.height));
    for (const [c, fix] of [[before, false], [after, true]]) {
      c.width = Math.round(base.width * s); c.height = Math.round(base.height * s);
      const t = document.createElement('canvas'); t.width = base.width; t.height = base.height; t.getContext('2d').drawImage(base, 0, 0); if (fix) curveOn(t, meas);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(t, 0, 0, c.width, c.height);
    }
  }
  cv.addEventListener('click', e => {
    if (!photo || (pairs.length >= 4 && !pend)) return;
    const b = cv.getBoundingClientRect(), p = [(e.clientX - b.left) * cv.width / b.width / k, (e.clientY - b.top) * cv.height / b.height / k];
    if (!pend) pend = { pp: p, o: sample(p[0], p[1]) }; else { pairs.push({ pp: pend.pp, o: pend.o, tp: p, t: sample(p[0], p[1]) }); pend = null; }
    update();
  });
  dl.addEventListener('click', async () => {
    if (!meas || !base) return;
    const c = document.createElement('canvas'); c.width = base.width; c.height = base.height; c.getContext('2d').drawImage(base, 0, 0); curveOn(c, meas);
    save(await withDpi(await new Promise(res => c.toBlob(res, 'image/png')), 300), `${o.id}-piece-${r.piece}-sticker-fixed.png`);
    msg.textContent = 'Saved. In Design Space, set its width to match the cut file as usual. This fix was used once and not saved as your printer correction.';
  });
  done.addEventListener('click', async () => {
    done.disabled = true; msg.className = 'mute'; msg.textContent = 'Saving…';
    try {
      const u = await (await api(`/api/admin/orders/${o.id}/reports/${r.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mailIt.checked, message: note.value }) })).json();
      const i = orders.findIndex(x => x.id === o.id); if (i >= 0) orders[i].openReports = (u.reports || []).filter(x => x.status === 'open').length;
      showOrder(o.id);
    } catch (e) { msg.className = 'bad'; msg.textContent = e.message; done.disabled = false; }
  });

  // load the customer's photo and the sticker as it was printed (original + this device's printer correction)
  tip.textContent = 'Loading the photo…';
  Promise.all([
    api(`/api/admin/orders/${o.id}/reports/${r.id}.jpg`).then(x => x.blob()).then(toCanvas),
    api(`/api/admin/orders/${o.id}/files/piece-${r.piece}.png`).then(x => x.blob()).then(b => correcting ? correctedPng(b) : b).then(toCanvas),
  ]).then(([ph, st]) => {
    photo = ph; base = st; data = ph.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, ph.width, ph.height).data; update();
  }).catch(e => { tip.className = 'bad'; tip.textContent = 'Could not load the photo: ' + e.message; });
  return box;
}

function route() {
  if (!token) return;
  const id = decodeURIComponent(location.hash.slice(1));
  if (/^MP-\d{6}-[A-Z0-9]{5}$/.test(id)) showOrder(id);
  else { current = null; $('#detail').hidden = true; $('#listCard').hidden = false; drawList(); }
}
addEventListener('hashchange', route);
startSignIn();
})();
