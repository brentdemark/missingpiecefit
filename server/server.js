// Missing Piece Maker order service.
// Runs on Google Cloud Run. No npm dependencies: it talks to Google Cloud Storage,
// Gmail and Stripe over their REST APIs using Node's built-in fetch and crypto.
//
// Routes
//   GET  /api/config          -> { free, maxPieces }  (lets the site know which mode is on)
//   POST /api/orders          -> stores the piece files, then either
//                                  free mode: emails the order and returns { ok, id }
//                                  paid mode: returns { url } of a Stripe Checkout page
//   POST /api/stripe-webhook  -> on checkout.session.completed, marks the order paid and emails it
//   POST /api/feedback        -> emails a feedback message to FEEDBACK_TO (email address optional)
//   GET  /healthz
//
// Customer order page (order.html). Each order has a random customerKey, sent to the customer
// as part of a private link; requests carry it in the JSON body, never in the URL.
//   POST /api/order-status   {id, key}                          -> stage, pieces, reports
//   POST /api/order-sticker  {id, key, piece}                   -> the piece's sticker PNG
//   POST /api/order-report   {id, key, piece, message, photo}   -> stores a color-problem photo and tells me
//
// Orders page (admin.html). Every /api/admin route needs a Google ID token for one of
// ADMIN_EMAILS, issued to GOOGLE_CLIENT_ID; the token is checked against Google's public keys.
//   GET  /api/admin/orders                          -> newest orders first, as summaries
//   GET  /api/admin/orders/:id                      -> one order
//   GET  /api/admin/orders/:id/files/piece-N.ext    -> a piece file (svg, png or stl)
//   POST /api/admin/orders/:id/stage  {stage, message} -> new / made / shipped (shipped emails the customer)
//   GET  /api/admin/orders/:id/reports/:rid.jpg     -> a customer's color-problem photo
//   POST /api/admin/orders/:id/reports/:rid  {email, message} -> marks it fixed (optionally emails the customer)
//   POST /api/admin/orders/:id/link                 -> the customer's private order link (made if missing)

'use strict';
const http = require('http');
const crypto = require('crypto');

const MAX_BODY = 12 * 1024 * 1024; // whole request
const MAX_PIECES = 10;
const MAX_QTY = 10;
const MAX_FILE = 4 * 1024 * 1024;  // per decoded file
const ORDER_ID_RE = /^MP-\d{6}-[A-Z0-9]{5}$/;
const STAGES = ['new', 'made', 'shipped'];
const MAX_LISTED = 200;
const MAX_PHOTO = 6 * 1024 * 1024;  // decoded report photo
const MAX_OPEN_REPORTS = 5;
const KEY_RE = /^[A-Za-z0-9_-]{22,64}$/;
const newKey = () => crypto.randomBytes(18).toString('base64url');
const sameKey = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function envConfig(env) {
  return {
    bucket: env.BUCKET,
    siteUrl: (env.SITE_URL || 'https://missingpiece.fit').replace(/\/$/, ''),
    origins: (env.ALLOWED_ORIGINS || 'https://missingpiece.fit,https://www.missingpiece.fit').split(',').map(s => s.trim()).filter(Boolean),
    free: String(env.FREE_ORDERS || 'true').toLowerCase() === 'true',
    stripeKey: env.STRIPE_SECRET_KEY || '',
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    priceId: env.PRICE_ID || '',
    shippingRateId: env.SHIPPING_RATE_ID || '',
    mailUser: env.MAIL_USER || '',                    // Workspace user the service sends as
    mailFrom: env.MAIL_FROM || 'Missing Piece Maker <orders@missingpiece.fit>',
    ordersTo: env.ORDERS_TO || 'orders@missingpiece.fit',
    feedbackTo: env.FEEDBACK_TO || 'admin@missingpiece.fit',
    feedbackPerHour: +(env.FEEDBACK_PER_HOUR || 5),
    serviceAccount: env.SERVICE_ACCOUNT || '',        // optional; read from metadata server if empty
    ordersPerHour: +(env.ORDERS_PER_HOUR || 10),
    reportsPerHour: +(env.REPORTS_PER_HOUR || 5),
    lookupsPerHour: +(env.LOOKUPS_PER_HOUR || 120),
    googleClientId: env.GOOGLE_CLIENT_ID || '',       // OAuth web client for the orders page sign-in
    adminEmails: (env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  };
}

/* ------------------------------------------------------------------ helpers */

const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[a-z]{2,}$/i;
const oneLine = (s, max = 200) => String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const multiLine = (s, max = 2000) => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);

function newOrderId(now) {
  const d = new Date(now);
  const ymd = d.toISOString().slice(2, 10).replace(/-/g, '');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let r = '';
  for (const b of crypto.randomBytes(5)) r += alphabet[b % alphabet.length];
  return `MP-${ymd}-${r}`;
}

function b64decode(s, label, max = MAX_FILE) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(s)) throw new HttpError(400, `${label} is not valid base64`);
  const buf = Buffer.from(s, 'base64');
  if (!buf.length) throw new HttpError(400, `${label} is empty`);
  if (buf.length > max) throw new HttpError(413, `${label} is too large`);
  return buf;
}

// Cloud Run's front end appends the caller's real address to X-Forwarded-For, after anything
// the caller sent. The first entry can be forged, so rate limits use the last one.
function clientIp(req) {
  const parts = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(req.socket.remoteAddress || '');
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function validateOrder(body, free) {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Bad request');
  if (body.website) throw new HttpError(400, 'Bad request'); // honeypot field, humans leave it empty
  const email = oneLine(body.email, 120);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Please enter a valid email address.');
  const pieces = Array.isArray(body.pieces) ? body.pieces : [];
  if (!pieces.length) throw new HttpError(400, 'Add at least one piece to the order.');
  if (pieces.length > MAX_PIECES) throw new HttpError(400, `At most ${MAX_PIECES} different pieces per order.`);
  const out = { email, note: multiLine(body.note, 1500), pieces: [] };
  pieces.forEach((p, i) => {
    const n = i + 1;
    const qty = Math.round(+p.qty || 1);
    if (!(qty >= 1 && qty <= MAX_QTY)) throw new HttpError(400, `Piece ${n}: quantity must be 1 to ${MAX_QTY}.`);
    const svg = b64decode(p.svg, `Piece ${n} cut file`);
    const png = b64decode(p.png, `Piece ${n} sticker`);
    const stl = b64decode(p.stl, `Piece ${n} 3D file`);
    const svgHead = svg.subarray(0, 200).toString('utf8').trimStart();
    if (!/^(<\?xml|<svg)/.test(svgHead)) throw new HttpError(400, `Piece ${n} cut file is not an SVG.`);
    if (png.readUInt32BE(0) !== 0x89504e47) throw new HttpError(400, `Piece ${n} sticker is not a PNG.`);
    if (stl.length < 84) throw new HttpError(400, `Piece ${n} 3D file is not an STL.`);
    out.pieces.push({ n, qty, info: multiLine(p.info, 1000), files: { svg, png, stl } });
  });
  out.totalPieces = out.pieces.reduce((a, p) => a + p.qty, 0);
  if (out.totalPieces > MAX_PIECES * 2) throw new HttpError(400, 'That is a lot of pieces! Please email me for large orders.');
  if (free) {
    const a = body.address || {};
    out.name = oneLine(body.name, 100);
    out.address = { line1: oneLine(a.line1, 120), line2: oneLine(a.line2, 120), city: oneLine(a.city, 80), state: oneLine(a.state, 30), zip: oneLine(a.zip, 12) };
    if (!out.name) throw new HttpError(400, 'Please enter your name.');
    if (!out.address.line1 || !out.address.city || !out.address.state) throw new HttpError(400, 'Please enter your full mailing address.');
    if (!/^\d{5}(-\d{4})?$/.test(out.address.zip)) throw new HttpError(400, 'Please enter a 5-digit ZIP code.');
  }
  return out;
}

function formatAddress(name, a) {
  if (!a) return '';
  return [name, a.line1, a.line2, [a.city, [a.state, a.postal_code || a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), a.country && a.country !== 'US' ? a.country : '']
    .filter(Boolean).join('\n');
}

/* ------------------------------------------------------------------ MIME */

function encHeader(s) { return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`; }
function wrap76(b64) { return b64.replace(/.{1,76}/g, '$&\r\n'); }

function buildMime({ from, to, replyTo, subject, text, attachments = [] }) {
  const boundary = 'mp_' + crypto.randomBytes(12).toString('hex');
  const head = [
    `From: ${from}`, `To: ${to}`, replyTo ? `Reply-To: ${replyTo}` : null,
    `Subject: ${encHeader(subject)}`, 'MIME-Version: 1.0',
  ].filter(Boolean);
  if (!attachments.length) {
    return [...head, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(Buffer.from(text).toString('base64'))].join('\r\n');
  }
  const parts = [`--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(Buffer.from(text).toString('base64'))];
  for (const a of attachments) {
    parts.push(`--${boundary}`, `Content-Type: ${a.type}; name="${a.name}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${a.name}"`, '', wrap76(Buffer.from(a.data).toString('base64')));
  }
  parts.push(`--${boundary}--`, '');
  return [...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts].join('\r\n');
}

/* ------------------------------------------------------------------ Google + Stripe clients */

function makeClients(cfg, fetchFn, now) {
  const META = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default';
  let tok = null, saEmail = cfg.serviceAccount, mailTok = null;

  async function check(res, what) {
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    throw new Error(`${what} failed: ${res.status} ${body.slice(0, 500)}`);
  }
  async function token() {
    if (tok && tok.exp > now() + 60e3) return tok.value;
    const r = await check(await fetchFn(`${META}/token`, { headers: { 'Metadata-Flavor': 'Google' } }), 'metadata token');
    const j = await r.json();
    tok = { value: j.access_token, exp: now() + j.expires_in * 1000 };
    return tok.value;
  }
  async function serviceAccount() {
    if (saEmail) return saEmail;
    const r = await check(await fetchFn(`${META}/email`, { headers: { 'Metadata-Flavor': 'Google' } }), 'metadata email');
    saEmail = (await r.text()).trim();
    return saEmail;
  }

  const gcs = {
    async put(name, data, type) {
      const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?uploadType=media&name=${encodeURIComponent(name)}`;
      await check(await fetchFn(url, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': type }, body: data }), `upload ${name}`);
    },
    async get(name) {
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(name)}?alt=media`;
      const r = await fetchFn(url, { headers: { Authorization: `Bearer ${await token()}` } });
      if (r.status === 404) return null;
      await check(r, `download ${name}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async list(prefix, glob) {
      const names = []; let page = '';
      do {
        const q = new URLSearchParams({ prefix, fields: 'items(name),nextPageToken' });
        if (glob) q.set('matchGlob', glob);
        if (page) q.set('pageToken', page);
        const r = await check(await fetchFn(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?${q}`, { headers: { Authorization: `Bearer ${await token()}` } }), `list ${prefix}`);
        const j = await r.json();
        for (const it of j.items || []) names.push(it.name);
        page = j.nextPageToken || '';
      } while (page);
      return names;
    },
  };

  // Gmail through domain-wide delegation, without any key file: the service account asks
  // IAM to sign a JWT for MAIL_USER, then trades it for a gmail.send token.
  async function gmailToken() {
    if (mailTok && mailTok.exp > now() + 60e3) return mailTok.value;
    const sa = await serviceAccount();
    const iat = Math.floor(now() / 1000);
    const payload = JSON.stringify({ iss: sa, sub: cfg.mailUser, scope: 'https://www.googleapis.com/auth/gmail.send', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 });
    const r1 = await check(await fetchFn(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(sa)}:signJwt`, {
      method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }),
    }), 'signJwt');
    const { signedJwt } = await r1.json();
    const r2 = await check(await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedJwt }).toString(),
    }), 'gmail token (is domain-wide delegation set up?)');
    const j = await r2.json();
    mailTok = { value: j.access_token, exp: now() + (j.expires_in || 3600) * 1000 };
    return mailTok.value;
  }
  const mail = {
    async send(msg) {
      const raw = Buffer.from(buildMime(msg)).toString('base64url');
      await check(await fetchFn('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST', headers: { Authorization: `Bearer ${await gmailToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }),
      }), 'gmail send');
    },
  };

  const stripe = {
    async createCheckout(order) {
      const p = new URLSearchParams();
      p.set('mode', 'payment');
      p.set('line_items[0][price]', cfg.priceId);
      p.set('line_items[0][quantity]', String(order.totalPieces));
      p.set('shipping_address_collection[allowed_countries][0]', 'US');
      if (cfg.shippingRateId) p.set('shipping_options[0][shipping_rate]', cfg.shippingRateId);
      p.set('automatic_tax[enabled]', 'true');
      p.set('customer_email', order.email);
      p.set('client_reference_id', order.id);
      p.set('metadata[order_id]', order.id);
      p.set('payment_intent_data[metadata][order_id]', order.id);
      p.set('success_url', `${cfg.siteUrl}/?order=paid&id=${encodeURIComponent(order.id)}#s8`);
      p.set('cancel_url', `${cfg.siteUrl}/?order=cancelled#s8`);
      const r = await check(await fetchFn('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST', headers: { Authorization: `Bearer ${cfg.stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `checkout-${order.id}` },
        body: p.toString(),
      }), 'stripe checkout');
      return r.json();
    },
  };

  return { gcs, mail, stripe };
}

function verifyStripeSignature(raw, header, secret, nowMs, tolerance = 300) {
  if (!header || !secret) return false;
  const parts = Object.create(null); const sigs = [];
  for (const kv of String(header).split(',')) {
    const i = kv.indexOf('='); if (i < 0) continue;
    const k = kv.slice(0, i).trim(), v = kv.slice(i + 1).trim();
    if (k === 'v1') sigs.push(v); else parts[k] = v;
  }
  const t = +parts.t;
  if (!t || !sigs.length || Math.abs(nowMs / 1000 - t) > tolerance) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return sigs.some(s => { const b = Buffer.from(s, 'hex'); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
}

// Google ID tokens (RS256 JWTs) from the orders page's "Sign in with Google" button.
function makeIdTokenVerifier(cfg, fetchFn, now) {
  const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
  let keys = null, keysExp = 0;
  async function getKeys(force) {
    if (!force && keys && keysExp > now()) return keys;
    const r = await fetchFn(CERTS);
    if (!r.ok) throw new Error(`google certs failed: ${r.status}`);
    const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
    const j = await r.json();
    keys = new Map((j.keys || []).map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
    keysExp = now() + Math.min(86400, m ? +m[1] : 3600) * 1000;
    return keys;
  }
  return async function verify(authHeader) {
    if (!cfg.googleClientId || !cfg.adminEmails.length) throw new HttpError(503, 'The orders page is not set up yet.');
    const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(String(authHeader || ''));
    if (!m) throw new HttpError(401, 'Please sign in.');
    let head, claims;
    try { head = JSON.parse(Buffer.from(m[1], 'base64url')); claims = JSON.parse(Buffer.from(m[2], 'base64url')); } catch (e) { throw new HttpError(401, 'Please sign in.'); }
    if (head.alg !== 'RS256' || !head.kid) throw new HttpError(401, 'Please sign in.');
    let key = (await getKeys(false)).get(head.kid);
    if (!key) key = (await getKeys(true)).get(head.kid); // Google rotated its keys
    const ok = key && crypto.verify('RSA-SHA256', Buffer.from(`${m[1]}.${m[2]}`), key, Buffer.from(m[3], 'base64url'));
    if (!ok) throw new HttpError(401, 'Please sign in.');
    const t = now() / 1000;
    if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || claims.aud !== cfg.googleClientId) throw new HttpError(401, 'Please sign in.');
    if (!(claims.exp > t) || claims.iat > t + 300) throw new HttpError(401, 'Your sign-in expired. Please sign in again.');
    const email = String(claims.email || '').toLowerCase();
    if (claims.email_verified !== true || !cfg.adminEmails.includes(email)) throw new HttpError(403, 'This Google account is not allowed on the orders page.');
    return email;
  };
}

/* ------------------------------------------------------------------ app */

function createApp({ env = process.env, fetch: fetchFn = globalThis.fetch, now = Date.now, log = console } = {}) {
  const cfg = envConfig(env);
  const { gcs, mail, stripe } = makeClients(cfg, fetchFn, now);
  const verifyAdmin = makeIdTokenVerifier(cfg, fetchFn, now);
  const adminOn = !!(cfg.googleClientId && cfg.adminEmails.length);
  const hits = new Map(), feedbackHits = new Map(), lookupHits = new Map(), reportHits = new Map();

  function overLimit(map, ip, perHour) {
    const t = now(), list = (map.get(ip) || []).filter(x => t - x < 3600e3);
    list.push(t); map.set(ip, list);
    if (map.size > 5000) map.clear();
    return list.length > perHour;
  }
  const rateLimited = ip => overLimit(hits, ip, cfg.ordersPerHour);

  function pieceSummary(order) {
    return order.pieces.map(p => `Piece ${p.n}: ${p.qty} cop${p.qty === 1 ? 'y' : 'ies'}\n${p.info.split('\n').map(l => '  ' + l).join('\n')}`).join('\n\n');
  }

  async function loadAttachments(order) {
    const files = [];
    for (const p of order.pieces) {
      for (const [ext, type] of [['svg', 'image/svg+xml'], ['png', 'image/png'], ['stl', 'model/stl']]) {
        const name = `${order.id}/piece-${p.n}.${ext}`;
        const data = await gcs.get(`orders/${name}`);
        if (data) files.push({ name: `${order.id}-piece-${p.n}.${ext}`, type, data });
      }
    }
    return files;
  }

  const orderLink = o => `${cfg.siteUrl}/order.html#${o.id}.${o.customerKey}`;

  async function emailOrder(order, shipText) {
    const paid = order.status === 'paid';
    const lines = [
      `Order ${order.id} (${paid ? 'paid' : 'free beta order'})`,
      `Placed: ${new Date(order.created).toLocaleString('en-US', { timeZone: 'America/Chicago' })} Central`,
      `Customer: ${order.email}`,
      paid && order.amountTotal != null ? `Charged: $${(order.amountTotal / 100).toFixed(2)} (Stripe session ${order.stripeSession})` : null,
      '', 'Ship to:', shipText || '(no address)', '',
      `Pieces: ${order.totalPieces} in total`, '', pieceSummary(order),
      order.note ? `\nNote from customer:\n${order.note}` : null,
      '', adminOn
        ? `Open it on the orders page for the files: ${cfg.siteUrl}/admin.html#${order.id}`
        : 'Files are attached: piece-N.svg (cut), piece-N.png (sticker, 300 dpi, unadjusted colors), piece-N.stl (3D print).',
    ].filter(x => x != null);
    await mail.send({
      from: cfg.mailFrom, to: cfg.ordersTo, replyTo: order.email,
      subject: `New order ${order.id}: ${order.totalPieces} piece${order.totalPieces === 1 ? '' : 's'}${paid ? ' (paid)' : ''}`,
      text: lines.join('\n'), attachments: adminOn ? [] : await loadAttachments(order),
    });
    const thanks = [
      `Thanks for your order! Your order number is ${order.id}.`, '',
      `I'll make ${order.totalPieces === 1 ? 'your piece' : `your ${order.totalPieces} pieces`} and mail ${order.totalPieces === 1 ? 'it' : 'them'} to:`, '', shipText || '', '',
      'It usually takes about a week to make and mail. If anything looks wrong, or you have a question, just reply to this email.', '',
      `Check on your order any time, or report a color problem once it arrives, here:`, orderLink(order), '',
      `If the colors don't match your puzzle, send a photo of the piece in the puzzle through that link (or reply to this email), and I'll make you a corrected one.`, '',
      'When your piece arrives, a photo of it in the puzzle would be hugely appreciated.', '',
      'Brent', 'Missing Piece Maker', cfg.siteUrl,
    ];
    try {
      await mail.send({ from: cfg.mailFrom, to: order.email, subject: `Your missing piece order ${order.id}`, text: thanks.join('\n') });
    } catch (e) { log.error('customer confirmation failed', order.id, e.message); }
  }

  async function handleOrder(body, ip) {
    if (rateLimited(ip)) throw new HttpError(429, 'Too many orders from here. Please try again later or email me.');
    const free = cfg.free;
    if (!free && (!cfg.stripeKey || !cfg.priceId)) throw new HttpError(503, 'Payments are not set up yet. Please email your order.');
    const v = validateOrder(body, free);
    const id = newOrderId(now());
    const order = {
      id, customerKey: newKey(), created: new Date(now()).toISOString(), status: free ? 'received' : 'awaiting_payment',
      email: v.email, name: v.name || '', address: v.address || null, note: v.note, totalPieces: v.totalPieces,
      pieces: v.pieces.map(p => ({ n: p.n, qty: p.qty, info: p.info })),
    };
    for (const p of v.pieces) {
      await gcs.put(`orders/${id}/piece-${p.n}.svg`, p.files.svg, 'image/svg+xml');
      await gcs.put(`orders/${id}/piece-${p.n}.png`, p.files.png, 'image/png');
      await gcs.put(`orders/${id}/piece-${p.n}.stl`, p.files.stl, 'model/stl');
    }
    if (free) {
      await gcs.put(`orders/${id}/order.json`, JSON.stringify(order, null, 2), 'application/json');
      await emailOrder(order, formatAddress(order.name, order.address));
      log.info('free order', id, order.totalPieces);
      return { ok: true, id };
    }
    const session = await stripe.createCheckout(order);
    order.stripeSession = session.id;
    await gcs.put(`orders/${id}/order.json`, JSON.stringify(order, null, 2), 'application/json');
    log.info('checkout created', id, session.id);
    return { ok: true, id, url: session.url };
  }

  async function handleFeedback(body, ip) {
    if (!body || typeof body !== 'object' || body.website) throw new HttpError(400, 'Bad request'); // honeypot
    const message = multiLine(body.message, 3000);
    if (message.length < 3) throw new HttpError(400, 'Please write a message.');
    const email = oneLine(body.email, 120);
    if (email && !EMAIL_RE.test(email)) throw new HttpError(400, 'That email address doesn\u2019t look right. Leave it empty to stay anonymous.');
    if (overLimit(feedbackHits, ip, cfg.feedbackPerHour)) throw new HttpError(429, 'Thanks! That\u2019s a lot of feedback for one hour. Please try again later.');
    const context = oneLine(body.context, 200);
    const firstLine = oneLine(message.split('\n')[0], 60);
    const text = [
      `Feedback from ${email || 'an anonymous visitor'}`,
      `Sent: ${new Date(now()).toLocaleString('en-US', { timeZone: 'America/Chicago' })} Central`,
      context ? `Where they were: ${context}` : null,
      '', message, '',
      email ? 'Reply to this email to answer them.' : 'No email given, so there is no way to reply.',
    ].filter(x => x != null).join('\n');
    await mail.send({ from: cfg.mailFrom, to: cfg.feedbackTo, replyTo: email || undefined, subject: `Feedback: ${firstLine}${message.length > 60 ? '\u2026' : ''}`, text });
    log.info('feedback sent', email ? 'with email' : 'anonymous');
    return { ok: true };
  }

  async function handleWebhook(raw, sig) {
    if (!verifyStripeSignature(raw, sig, cfg.webhookSecret, now())) throw new HttpError(400, 'Bad signature');
    const event = JSON.parse(raw.toString('utf8'));
    if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return { received: true };
    const s = event.data && event.data.object || {};
    if (s.payment_status && s.payment_status !== 'paid') return { received: true }; // async methods finish later
    const id = (s.metadata && s.metadata.order_id) || s.client_reference_id;
    if (!ORDER_ID_RE.test(id || '')) { log.warn('webhook without order id', s.id); return { received: true }; }
    const buf = await gcs.get(`orders/${id}/order.json`);
    if (!buf) { log.error('webhook for unknown order', id); return { received: true }; }
    const order = JSON.parse(buf.toString('utf8'));
    if (order.status === 'paid') return { received: true }; // Stripe retried; already handled
    const ship = (s.collected_information && s.collected_information.shipping_details) || s.shipping_details || {};
    const cust = s.customer_details || {};
    order.status = 'paid';
    order.paidAt = new Date(now()).toISOString();
    order.amountTotal = s.amount_total;
    order.stripeSession = s.id;
    order.name = ship.name || cust.name || '';
    order.address = ship.address || cust.address || null;
    if (cust.email) order.email = cust.email;
    await emailOrder(order, formatAddress(order.name, order.address));
    await gcs.put(`orders/${id}/order.json`, JSON.stringify(order, null, 2), 'application/json');
    log.info('paid order', id);
    return { received: true };
  }

  const stageOf = o => o.stage || (o.status === 'awaiting_payment' ? 'awaiting_payment' : 'new');
  async function loadOrder(id) {
    const buf = await gcs.get(`orders/${id}/order.json`);
    if (!buf) throw new HttpError(404, 'No such order.');
    return JSON.parse(buf.toString('utf8'));
  }
  function summary(o) {
    const a = o.address || {};
    return { id: o.id, created: o.created, stage: stageOf(o), status: o.status, name: o.name || '', email: o.email,
      totalPieces: o.totalPieces, pieces: (o.pieces || []).length, place: [a.city, a.state].filter(Boolean).join(', '), note: !!o.note,
      openReports: (o.reports || []).filter(r => r.status === 'open').length };
  }

  async function adminList() {
    const names = (await gcs.list('orders/', 'orders/*/order.json')).sort().reverse().slice(0, MAX_LISTED);
    const out = [];
    for (let i = 0; i < names.length; i += 10) {
      const batch = await Promise.all(names.slice(i, i + 10).map(async n => {
        const b = await gcs.get(n);
        try { return b && summary(JSON.parse(b.toString('utf8'))); } catch (e) { log.warn('bad order.json', n); return null; }
      }));
      out.push(...batch.filter(Boolean));
    }
    out.sort((x, y) => String(y.created).localeCompare(String(x.created)));
    return { orders: out };
  }

  async function adminOrder(id) {
    const o = await loadOrder(id);
    const { customerKey, ...rest } = o;
    return { ...rest, stage: stageOf(o), link: customerKey ? orderLink(o) : null };
  }

  async function adminLink(id) {
    const o = await loadOrder(id);
    if (!o.customerKey) { o.customerKey = newKey(); await gcs.put(`orders/${id}/order.json`, JSON.stringify(o, null, 2), 'application/json'); }
    return { link: orderLink(o) };
  }

  async function adminResolve(id, rid, body, who) {
    const o = await loadOrder(id);
    const r = (o.reports || []).find(x => x.id === rid);
    if (!r) throw new HttpError(404, 'No such report.');
    if (r.status !== 'fixed') {
      r.status = 'fixed'; r.fixedAt = new Date(now()).toISOString(); r.fixedBy = who;
      if (body && body.email) {
        const message = multiLine(body.message, 1000);
        const text = [
          `I've made a corrected piece ${r.piece} for your order ${o.id}, and it's in the mail.`, '',
          message || null, message ? '' : null,
          'Thanks for sending the photo. If it still isn\u2019t right, use the same link to tell me:', orderLink(o), '',
          'Brent', 'Missing Piece Maker', cfg.siteUrl,
        ].filter(x => x != null).join('\n');
        try { await mail.send({ from: cfg.mailFrom, to: o.email, subject: `Your corrected piece for order ${o.id} is on its way`, text }); r.emailed = true; }
        catch (e) { log.error('fix email failed', id, e.message); r.emailed = false; }
      }
      await gcs.put(`orders/${id}/order.json`, JSON.stringify(o, null, 2), 'application/json');
    }
    return adminOrder(id);
  }

  /* ---- customer order page ---- */
  async function customerOrder(body, ip) {
    if (overLimit(lookupHits, ip, cfg.lookupsPerHour)) throw new HttpError(429, 'Too many tries. Please wait a while and try again.');
    const id = body && body.id, key = body && body.key;
    if (!ORDER_ID_RE.test(id || '') || !KEY_RE.test(key || '')) throw new HttpError(404, 'That order link doesn\u2019t look right. Please use the link from your email.');
    const buf = await gcs.get(`orders/${id}/order.json`);
    const o = buf && JSON.parse(buf.toString('utf8'));
    if (!o || !o.customerKey || !sameKey(o.customerKey, key)) throw new HttpError(404, 'That order link doesn\u2019t look right. Please use the link from your email.');
    return o;
  }
  function customerView(o) {
    const a = o.address || {};
    return { id: o.id, created: o.created, stage: stageOf(o), totalPieces: o.totalPieces,
      shipTo: [o.name, [a.city, a.state].filter(Boolean).join(', ')].filter(Boolean).join(', '),
      shippedAt: ((o.history || []).filter(h => h.stage === 'shipped').pop() || {}).at || null,
      pieces: (o.pieces || []).map(p => ({ n: p.n, qty: p.qty })),
      reports: (o.reports || []).map(r => ({ id: r.id, at: r.at, piece: r.piece, status: r.status })) };
  }
  async function handleReport(body, ip) {
    if (!body || typeof body !== 'object' || body.website) throw new HttpError(400, 'Bad request');
    const o = await customerOrder(body, ip);
    if (overLimit(reportHits, ip, cfg.reportsPerHour)) throw new HttpError(429, 'That\u2019s a lot of reports for one hour. Please try again later, or reply to your order email.');
    if (o.status === 'awaiting_payment') throw new HttpError(409, 'This order hasn\u2019t been paid yet.');
    const piece = Math.round(+body.piece);
    if (!(o.pieces || []).some(p => p.n === piece)) throw new HttpError(400, 'Please choose which piece doesn\u2019t match.');
    if ((o.reports || []).filter(r => r.status === 'open').length >= MAX_OPEN_REPORTS) throw new HttpError(429, 'There are already several open reports on this order. I\u2019ll be in touch, or reply to your order email.');
    const photo = b64decode(body.photo, 'Photo', MAX_PHOTO);
    const jpg = photo[0] === 0xff && photo[1] === 0xd8 && photo[2] === 0xff;
    if (!jpg) throw new HttpError(400, 'The photo must be a JPEG.');
    const message = multiLine(body.message, 1500);
    const rid = 'R' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
    await gcs.put(`orders/${o.id}/report-${rid}.jpg`, photo, 'image/jpeg');
    const r = { id: rid, at: new Date(now()).toISOString(), piece, message, status: 'open' };
    o.reports = [...(o.reports || []), r];
    await gcs.put(`orders/${o.id}/order.json`, JSON.stringify(o, null, 2), 'application/json');
    log.info('color report', o.id, rid);
    const text = [
      `${o.name || o.email} reported a color problem with piece ${piece} of order ${o.id}.`, '',
      message ? `They wrote:\n${message}\n` : null,
      `Open it on the orders page to see the photo and make a corrected sticker: ${cfg.siteUrl}/admin.html#${o.id}`,
    ].filter(x => x != null).join('\n');
    try { await mail.send({ from: cfg.mailFrom, to: cfg.ordersTo, replyTo: o.email, subject: `Color problem: order ${o.id}, piece ${piece}`, text }); }
    catch (e) { log.error('report email failed', o.id, e.message); }
    return customerView(o);
  }

  async function adminStage(id, body, who) {
    const stage = body && body.stage;
    if (!STAGES.includes(stage)) throw new HttpError(400, 'Unknown stage.');
    const o = await loadOrder(id);
    if (o.status === 'awaiting_payment') throw new HttpError(409, 'This order has not been paid yet.');
    const before = stageOf(o);
    if (before === stage) return { ...o, stage };
    o.stage = stage;
    if (!o.customerKey) o.customerKey = newKey();
    o.history = [...(o.history || []), { stage, at: new Date(now()).toISOString(), by: who }];
    await gcs.put(`orders/${id}/order.json`, JSON.stringify(o, null, 2), 'application/json');
    log.info('order stage', id, before, '->', stage);
    if (stage === 'shipped' && before !== 'shipped') {
      const message = multiLine(body.message, 1000);
      const n = o.totalPieces;
      const text = [
        `Good news: your missing piece order ${o.id} is in the mail!`, '',
        message || null, message ? '' : null,
        `${n === 1 ? 'It' : 'They'} should arrive in a few days.`,
        `If the colors don't match your puzzle, send a photo of the piece in the puzzle here, and I'll make you a corrected one:`, orderLink(o), '',
        'Brent', 'Missing Piece Maker', cfg.siteUrl,
      ].filter(x => x != null).join('\n');
      try {
        await mail.send({ from: cfg.mailFrom, to: o.email, subject: `Your missing piece order ${o.id} is on its way`, text });
        o.shippedEmail = true;
      } catch (e) { log.error('shipped email failed', id, e.message); o.shippedEmail = false; }
      await gcs.put(`orders/${id}/order.json`, JSON.stringify(o, null, 2), 'application/json');
    }
    return { ...o, stage };
  }

  function cors(req, res) {
    const o = req.headers.origin;
    if (o && cfg.origins.includes(o)) {
      res.setHeader('Access-Control-Allow-Origin', o);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '3600');
    }
  }
  function send(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(obj));
  }
  function sendFile(res, data, type, name) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, 'Order is too large.')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  return async function app(req, res) {
    try {
      cors(req, res);
      const path = (req.url || '/').split('?')[0];
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true });
      if (req.method === 'GET' && path === '/api/config') return send(res, 200, { free: cfg.free, maxPieces: MAX_PIECES, maxQty: MAX_QTY, googleClientId: cfg.googleClientId });
      if (req.method === 'POST' && ['/api/order-status', '/api/order-sticker', '/api/order-report'].includes(path)) {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON');
        let body; try { body = JSON.parse((await readBody(req)).toString('utf8')); } catch (e) { throw new HttpError(400, 'Bad JSON'); }
        const ip = clientIp(req);
        if (path === '/api/order-report') return send(res, 200, await handleReport(body, ip));
        const o = await customerOrder(body, ip);
        if (path === '/api/order-status') return send(res, 200, customerView(o));
        const n = Math.round(+body.piece);
        if (!(o.pieces || []).some(p => p.n === n)) throw new HttpError(404, 'No such piece.');
        const data = await gcs.get(`orders/${o.id}/piece-${n}.png`);
        if (!data) throw new HttpError(404, 'No such piece.');
        return sendFile(res, data, 'image/png', `${o.id}-piece-${n}.png`);
      }
      if (path.startsWith('/api/admin/')) {
        const who = await verifyAdmin(req.headers.authorization);
        if (req.method === 'GET' && path === '/api/admin/orders') return send(res, 200, await adminList());
        const m = /^\/api\/admin\/orders\/([^/]+)(?:\/(stage|link|files\/piece-(\d{1,2})\.(svg|png|stl)|reports\/(R[A-Z0-9]{6,20})(\.jpg)?))?$/.exec(path);
        if (m && ORDER_ID_RE.test(m[1])) {
          const id = m[1];
          if (req.method === 'GET' && !m[2]) return send(res, 200, await adminOrder(id));
          if (req.method === 'GET' && m[3]) {
            const data = await gcs.get(`orders/${id}/piece-${+m[3]}.${m[4]}`);
            if (!data) throw new HttpError(404, 'No such file.');
            return sendFile(res, data, { svg: 'image/svg+xml', png: 'image/png', stl: 'model/stl' }[m[4]], `${id}-piece-${+m[3]}.${m[4]}`);
          }
          if (req.method === 'POST' && m[2] === 'link') return send(res, 200, await adminLink(id));
          if (m[5] && req.method === 'GET' && m[6]) {
            const data = await gcs.get(`orders/${id}/report-${m[5]}.jpg`);
            if (!data) throw new HttpError(404, 'No such photo.');
            return sendFile(res, data, 'image/jpeg', `${id}-report-${m[5]}.jpg`);
          }
          if (m[5] && req.method === 'POST' && !m[6]) {
            let body = {}; const raw = await readBody(req);
            if (raw.length) { try { body = JSON.parse(raw.toString('utf8')); } catch (e) { throw new HttpError(400, 'Bad JSON'); } }
            return send(res, 200, await adminResolve(id, m[5], body, who));
          }
          if (req.method === 'POST' && m[2] === 'stage') {
            if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON');
            let body; try { body = JSON.parse((await readBody(req)).toString('utf8')); } catch (e) { throw new HttpError(400, 'Bad JSON'); }
            return send(res, 200, await adminStage(id, body, who));
          }
        }
        return send(res, 404, { error: 'Not found' });
      }
      if (req.method === 'POST' && path === '/api/orders') {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON');
        const raw = await readBody(req);
        let body; try { body = JSON.parse(raw.toString('utf8')); } catch (e) { throw new HttpError(400, 'Bad JSON'); }
        const ip = clientIp(req);
        return send(res, 200, await handleOrder(body, ip));
      }
      if (req.method === 'POST' && path === '/api/feedback') {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON');
        const raw = await readBody(req);
        let body; try { body = JSON.parse(raw.toString('utf8')); } catch (e) { throw new HttpError(400, 'Bad JSON'); }
        const ip = clientIp(req);
        return send(res, 200, await handleFeedback(body, ip));
      }
      if (req.method === 'POST' && path === '/api/stripe-webhook') {
        const raw = await readBody(req);
        return send(res, 200, await handleWebhook(raw, req.headers['stripe-signature']));
      }
      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      log.error(e && e.stack || e);
      return send(res, 500, { error: 'Something went wrong on my end. Please try again, or email your order instead.' });
    }
  };
}

module.exports = { createApp, verifyStripeSignature, buildMime, validateOrder, envConfig, makeIdTokenVerifier };

if (require.main === module) {
  const port = +process.env.PORT || 8080;
  http.createServer(createApp()).listen(port, () => console.log(`order service listening on ${port}`));
}
