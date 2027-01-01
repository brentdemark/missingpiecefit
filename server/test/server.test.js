'use strict';
// Runs the service against in-memory fakes of Google Cloud Storage, IAM, OAuth, Gmail and Stripe.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const { createApp, verifyStripeSignature } = require('../server.js');
const { fakeWorld } = require('./fakes.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="30mm"></svg>');
const STL = Buffer.alloc(184, 0);
const piece = (qty = 1) => ({ qty, info: 'Piece size: 30.1 x 29.8 mm', svg: SVG.toString('base64'), png: PNG.toString('base64'), stl: STL.toString('base64') });

async function start(env, world) {
  const app = createApp({ env, fetch: world.fetch, log: { info() {}, warn() {}, error() {} } });
  const srv = http.createServer(app);
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (path, body, headers = {}) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: 'https://missingpiece.fit', ...headers }, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) });
  return { srv, call };
}

const baseEnv = { BUCKET: 'orders-bucket', MAIL_USER: 'brent.demark@integralfunction.com' };
const freeBody = { email: 'pat@example.com', name: 'Pat Smith', address: { line1: '1 Main St', line2: '', city: 'Chaska', state: 'MN', zip: '55318' }, note: 'Thanks!', pieces: [piece(1), piece(2)] };

test('config reports mode and sends CORS for the site only', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true' }, w);
  const r = await call('/api/config');
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://missingpiece.fit');
  assert.deepEqual(await r.json(), { free: true, maxPieces: 10, maxQty: 10, googleClientId: '' });
  const r2 = await call('/api/config', null, { Origin: 'https://evil.example' });
  assert.equal(r2.headers.get('access-control-allow-origin'), null);
  srv.close();
});

test('free order stores files and emails me and the customer', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true' }, w);
  const r = await call('/api/orders', freeBody);
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.match(j.id, /^MP-\d{6}-[A-Z0-9]{5}$/);
  assert.ok(w.store.has(`orders/${j.id}/piece-1.png`) && w.store.has(`orders/${j.id}/piece-2.stl`));
  const order = JSON.parse(w.store.get(`orders/${j.id}/order.json`));
  assert.equal(order.status, 'received'); assert.equal(order.totalPieces, 3);
  assert.equal(w.mails.length, 2);
  const mine = w.mails[0];
  assert.match(mine, /^From: Missing Piece Maker <orders@missingpiece.fit>/m);
  assert.match(mine, /^To: orders@missingpiece.fit/m);
  assert.match(mine, /^Reply-To: pat@example.com/m);
  assert.match(mine, new RegExp(`Subject: New order ${j.id}: 3 pieces`));
  assert.equal((mine.match(/Content-Disposition: attachment/g) || []).length, 6);
  const text = Buffer.from(mine.split('Content-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString();
  assert.match(text, /Pat Smith\n1 Main St\nChaska, MN 55318/);
  assert.match(w.mails[1], /^To: pat@example.com/m);
  assert.equal(w.stripeCalls.length, 0);
  srv.close();
});

test('free order validation', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true' }, w);
  for (const [patch, msg] of [
    [{ email: 'nope' }, /valid email/], [{ name: '' }, /name/], [{ address: { line1: '1 Main', city: 'Chaska', state: 'MN', zip: '553' } }, /ZIP/],
    [{ pieces: [] }, /at least one/], [{ pieces: [{ ...piece(), png: SVG.toString('base64') }] }, /not a PNG/], [{ website: 'http://spam' }, /Bad request/],
    [{ pieces: [piece(11)] }, /quantity/],
  ]) {
    const r = await call('/api/orders', { ...freeBody, ...patch });
    assert.equal(r.status, 400); assert.match((await r.json()).error, msg);
  }
  assert.equal(w.mails.length, 0);
  srv.close();
});

test('header injection in email is neutralized', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true' }, w);
  const r = await call('/api/orders', { ...freeBody, name: 'Pat\r\nBcc: victim@example.com' });
  assert.equal(r.status, 200);
  assert.ok(!/^Bcc:/m.test(w.mails[0]));
  srv.close();
});

test('rate limit uses the address Cloud Run appends, not a forged first entry', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true', ORDERS_PER_HOUR: '1' }, w);
  assert.equal((await call('/api/orders', freeBody, { 'X-Forwarded-For': '1.1.1.1, 9.9.9.9' })).status, 200);
  assert.equal((await call('/api/orders', freeBody, { 'X-Forwarded-For': '2.2.2.2, 9.9.9.9' })).status, 429);
  srv.close();
});

test('rate limit', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'true', ORDERS_PER_HOUR: '2' }, w);
  assert.equal((await call('/api/orders', freeBody)).status, 200);
  assert.equal((await call('/api/orders', freeBody)).status, 200);
  assert.equal((await call('/api/orders', freeBody)).status, 429);
  srv.close();
});

test('paid order: checkout, then signed webhook marks paid and emails once', async () => {
  const secret = 'whsec_test';
  const env = { ...baseEnv, FREE_ORDERS: 'false', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: secret, PRICE_ID: 'price_123', SHIPPING_RATE_ID: 'shr_456' };
  const w = fakeWorld(); const { srv, call } = await start(env, w);
  const r = await call('/api/orders', { email: 'pat@example.com', pieces: [piece(2), piece(1)] });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.url, 'https://checkout.stripe.com/c/pay/cs_test_123');
  const p = w.stripeCalls[0];
  assert.equal(p.get('line_items[0][price]'), 'price_123');
  assert.equal(p.get('line_items[0][quantity]'), '3');
  assert.equal(p.get('shipping_options[0][shipping_rate]'), 'shr_456');
  assert.equal(p.get('metadata[order_id]'), j.id);
  assert.equal(p.get('automatic_tax[enabled]'), 'true');
  assert.equal(w.mails.length, 0);
  assert.equal(JSON.parse(w.store.get(`orders/${j.id}/order.json`)).status, 'awaiting_payment');

  const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: {
    id: 'cs_test_123', payment_status: 'paid', amount_total: 875, metadata: { order_id: j.id }, client_reference_id: j.id,
    customer_details: { email: 'pat@example.com', name: 'Pat Smith' },
    collected_information: { shipping_details: { name: 'Pat Smith', address: { line1: '1 Main St', city: 'Chaska', state: 'MN', postal_code: '55318', country: 'US' } } },
  } } });
  const t = Math.floor(Date.now() / 1000);
  const sig = `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${event}`).digest('hex')}`;
  const bad = await call('/api/stripe-webhook', event, { 'Stripe-Signature': `t=${t},v1=${'0'.repeat(64)}` });
  assert.equal(bad.status, 400);
  const ok = await call('/api/stripe-webhook', event, { 'Stripe-Signature': sig });
  assert.equal(ok.status, 200);
  const order = JSON.parse(w.store.get(`orders/${j.id}/order.json`));
  assert.equal(order.status, 'paid'); assert.equal(order.amountTotal, 875);
  assert.equal(w.mails.length, 2);
  assert.match(w.mails[0], /\(paid\)/);
  // Stripe retries: no duplicate emails
  await call('/api/stripe-webhook', event, { 'Stripe-Signature': sig });
  assert.equal(w.mails.length, 2);
  srv.close();
});

test('paid mode without Stripe settings refuses politely', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FREE_ORDERS: 'false' }, w);
  const r = await call('/api/orders', { email: 'pat@example.com', pieces: [piece()] });
  assert.equal(r.status, 503);
  srv.close();
});

test('signature check rejects old timestamps', () => {
  const raw = Buffer.from('{}'), s = 'whsec', t = Math.floor(Date.now() / 1000) - 1000;
  const h = `t=${t},v1=${crypto.createHmac('sha256', s).update(`${t}.{}`).digest('hex')}`;
  assert.equal(verifyStripeSignature(raw, h, s, Date.now()), false);
  assert.equal(verifyStripeSignature(raw, h, s, t * 1000), true);
});

test('feedback: anonymous and with email, validation, rate limit', async () => {
  const w = fakeWorld(); const { srv, call } = await start({ ...baseEnv, FEEDBACK_PER_HOUR: '2' }, w);
  let r = await call('/api/feedback', { message: 'Love it!\nThe sticker matched perfectly.', context: 'Step 7' });
  assert.equal(r.status, 200, await r.text());
  assert.match(w.mails[0], /^To: admin@missingpiece.fit/m);
  assert.ok(!/^Reply-To:/m.test(w.mails[0]));
  assert.match(w.mails[0], /Subject: Feedback: Love it!/);
  r = await call('/api/feedback', { message: 'Bug report', email: 'pat@example.com' });
  assert.equal(r.status, 200);
  assert.match(w.mails[1], /^Reply-To: pat@example.com/m);
  assert.equal((await call('/api/feedback', { message: 'x' })).status, 400);
  assert.equal((await call('/api/feedback', { message: 'hello', email: 'nope' })).status, 400);
  assert.equal((await call('/api/feedback', { message: 'hello', website: 'spam' })).status, 400);
  assert.equal((await call('/api/feedback', { message: 'third one' })).status, 429);
  assert.equal(w.mails.length, 2);
  srv.close();
});

/* ------------------------------------------------------------------ orders page */

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const CLIENT = '123-abc.apps.googleusercontent.com';
function idToken(over = {}, { kid = 'k1', key = privateKey } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const claims = { iss: 'https://accounts.google.com', aud: CLIENT, sub: '1', email: 'brent.demark@integralfunction.com', email_verified: true, iat: t, exp: t + 3600, ...over };
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${enc({ alg: 'RS256', kid, typ: 'JWT' })}.${enc(claims)}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
}
const adminEnv = { ...baseEnv, FREE_ORDERS: 'true', GOOGLE_CLIENT_ID: CLIENT, ADMIN_EMAILS: 'Brent.Demark@integralfunction.com' };
const auth = tok => ({ Authorization: `Bearer ${tok}` });

test('orders page is off until a client id and admin email are set', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start({ ...baseEnv }, w);
  assert.equal((await call('/api/admin/orders', null, auth(idToken()))).status, 503);
  assert.equal((await (await call('/api/config')).json()).googleClientId, '');
  srv.close();
});

test('orders page rejects missing, forged, foreign and expired tokens', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start(adminEnv, w);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const cases = [
    [{}, 401],
    [auth('not-a-jwt'), 401],
    [auth(idToken({}, { key: other })), 401],              // signed by someone else
    [auth(idToken({}, { kid: 'nope' })), 401],              // unknown key
    [auth(idToken({ aud: 'someone-else' })), 401],          // token for another app
    [auth(idToken({ iss: 'https://evil.example' })), 401],
    [auth(idToken({ exp: Math.floor(Date.now() / 1000) - 10 })), 401],
    [auth(idToken({ email: 'pat@example.com' })), 403],
    [auth(idToken({ email_verified: false })), 403],
  ];
  for (const [h, status] of cases) assert.equal((await call('/api/admin/orders', null, h)).status, status, JSON.stringify(h).slice(0, 80));
  const ok = await call('/api/admin/orders', null, auth(idToken()));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-headers'), 'Content-Type, Authorization');
  srv.close();
});

test('orders page lists orders, serves files and moves them through stages', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start(adminEnv, w);
  const j = await (await call('/api/orders', freeBody)).json();
  assert.equal(w.mails.length, 2);
  assert.doesNotMatch(w.mails[0], /Content-Disposition: attachment/);    // files live on the orders page now
  const mine = Buffer.from(w.mails[0].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString();
  assert.match(mine, new RegExp(`https://missingpiece.fit/admin.html#${j.id}`));
  const thanks = Buffer.from(w.mails[1].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString();
  assert.match(thanks, /colors don't match your puzzle/);

  const tok = auth(idToken());
  const list = await (await call('/api/admin/orders', null, tok)).json();
  assert.equal(list.orders.length, 1);
  assert.deepEqual({ ...list.orders[0], created: 0 }, { id: j.id, created: 0, stage: 'new', status: 'received', name: 'Pat Smith', email: 'pat@example.com', totalPieces: 3, pieces: 2, place: 'Chaska, MN', note: true, openReports: 0 });

  const one = await (await call(`/api/admin/orders/${j.id}`, null, tok)).json();
  assert.equal(one.address.zip, '55318');
  const f = await call(`/api/admin/orders/${j.id}/files/piece-2.png`, null, tok);
  assert.equal(f.status, 200); assert.equal(f.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await f.arrayBuffer()), PNG);
  assert.equal((await call(`/api/admin/orders/${j.id}/files/piece-3.png`, null, tok)).status, 404);
  assert.equal((await call(`/api/admin/orders/${j.id}/files/order.json`, null, tok)).status, 404);
  assert.equal((await call('/api/admin/orders/MP-../files/piece-1.png', null, tok)).status, 404);

  assert.equal((await call(`/api/admin/orders/${j.id}/stage`, { stage: 'lost' }, tok)).status, 400);
  const made = await (await call(`/api/admin/orders/${j.id}/stage`, { stage: 'made' }, tok)).json();
  assert.equal(made.stage, 'made'); assert.equal(w.mails.length, 2);
  const shipped = await (await call(`/api/admin/orders/${j.id}/stage`, { stage: 'shipped', message: 'Tracking: 9400 1234' }, tok)).json();
  assert.equal(shipped.stage, 'shipped'); assert.equal(shipped.shippedEmail, true);
  assert.equal(w.mails.length, 3);
  assert.match(w.mails[2], /^To: pat@example.com/m);
  assert.match(w.mails[2], new RegExp(`Subject: Your missing piece order ${j.id} is on its way`));
  assert.match(Buffer.from(w.mails[2].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString(), /Tracking: 9400 1234/);
  await call(`/api/admin/orders/${j.id}/stage`, { stage: 'shipped' }, tok); // again: no second email
  assert.equal(w.mails.length, 3);
  const saved = JSON.parse(w.store.get(`orders/${j.id}/order.json`));
  assert.deepEqual(saved.history.map(h => [h.stage, h.by]), [['made', 'brent.demark@integralfunction.com'], ['shipped', 'brent.demark@integralfunction.com']]);
  srv.close();
});

test('unpaid orders cannot be marked made or shipped', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start({ ...adminEnv, FREE_ORDERS: 'false', STRIPE_SECRET_KEY: 'sk_test', PRICE_ID: 'price_1' }, w);
  const j = await (await call('/api/orders', { email: 'pat@example.com', pieces: [piece(1)] })).json();
  const tok = auth(idToken());
  const list = await (await call('/api/admin/orders', null, tok)).json();
  assert.equal(list.orders[0].stage, 'awaiting_payment');
  assert.equal((await call(`/api/admin/orders/${j.id}/stage`, { stage: 'made' }, tok)).status, 409);
  srv.close();
});

/* ------------------------------------------------------------------ customer order page */

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);

test('customer link shows the order and reports a color problem', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start(adminEnv, w);
  const j = await (await call('/api/orders', freeBody)).json();
  const saved = JSON.parse(w.store.get(`orders/${j.id}/order.json`));
  const key = saved.customerKey;
  assert.match(key, /^[A-Za-z0-9_-]{24}$/);
  const thanks = Buffer.from(w.mails[1].split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString();
  assert.ok(thanks.includes(`https://missingpiece.fit/order.html#${j.id}.${key}`));

  // wrong or missing keys look the same as a missing order
  for (const b of [{ id: j.id }, { id: j.id, key: 'x'.repeat(24) }, { id: 'MP-000000-AAAAA', key }, { id: '../x', key }])
    assert.equal((await call('/api/order-status', b)).status, 404, JSON.stringify(b));

  const st = await (await call('/api/order-status', { id: j.id, key })).json();
  assert.deepEqual(st.pieces, [{ n: 1, qty: 1 }, { n: 2, qty: 2 }]);
  assert.equal(st.stage, 'new'); assert.equal(st.shipTo, 'Pat Smith, Chaska, MN');
  assert.equal(st.email, undefined); assert.equal(st.address, undefined); assert.equal(st.customerKey, undefined);

  const stk = await call('/api/order-sticker', { id: j.id, key, piece: 2 });
  assert.equal(stk.headers.get('content-type'), 'image/png');
  assert.equal((await call('/api/order-sticker', { id: j.id, key, piece: 3 })).status, 404);

  const bad = [[{ piece: 9, photo: JPG.toString('base64') }, 400], [{ piece: 1, photo: PNG.toString('base64') }, 400], [{ piece: 1 }, 400]];
  for (const [b, status] of bad) assert.equal((await call('/api/order-report', { id: j.id, key, ...b })).status, status, JSON.stringify(b).slice(0, 60));
  assert.equal((await call('/api/order-report', { id: j.id, key: 'y'.repeat(24), piece: 1, photo: JPG.toString('base64') })).status, 404);

  const rep = await (await call('/api/order-report', { id: j.id, key, piece: 2, message: 'Sky is too purple', photo: JPG.toString('base64') })).json();
  assert.equal(rep.reports.length, 1); assert.equal(rep.reports[0].status, 'open'); assert.equal(rep.reports[0].piece, 2);
  const rid = rep.reports[0].id;
  assert.deepEqual(w.store.get(`orders/${j.id}/report-${rid}.jpg`), JPG);
  const note = w.mails[w.mails.length - 1];
  assert.match(note, new RegExp(`Subject: Color problem: order ${j.id}, piece 2`));
  assert.match(note, /^Reply-To: pat@example.com/m);

  // orders page sees it, serves the photo, and closes it with an optional email
  const tok = auth(idToken());
  const list = await (await call('/api/admin/orders', null, tok)).json();
  assert.equal(list.orders[0].openReports, 1);
  const one = await (await call(`/api/admin/orders/${j.id}`, null, tok)).json();
  assert.equal(one.customerKey, undefined); assert.ok(one.link.endsWith(`${j.id}.${key}`));
  assert.equal(one.reports[0].message, 'Sky is too purple');
  const ph = await call(`/api/admin/orders/${j.id}/reports/${rid}.jpg`, null, tok);
  assert.equal(ph.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call(`/api/admin/orders/${j.id}/reports/${rid}.jpg`)).status, 401);
  const n = w.mails.length;
  const fixed = await (await call(`/api/admin/orders/${j.id}/reports/${rid}`, { email: true, message: 'Reprinted a bit warmer.' }, tok)).json();
  assert.equal(fixed.reports[0].status, 'fixed'); assert.equal(fixed.reports[0].emailed, true);
  assert.equal(w.mails.length, n + 1);
  assert.match(w.mails[n], new RegExp(`Subject: Your corrected piece for order ${j.id} is on its way`));
  await call(`/api/admin/orders/${j.id}/reports/${rid}`, { email: true }, tok); // already fixed: no second email
  assert.equal(w.mails.length, n + 1);
  srv.close();
});

test('orders placed before customer links get one on demand', async () => {
  const w = fakeWorld({ jwks }); const { srv, call } = await start(adminEnv, w);
  const j = await (await call('/api/orders', freeBody)).json();
  const o = JSON.parse(w.store.get(`orders/${j.id}/order.json`)); delete o.customerKey;
  w.store.set(`orders/${j.id}/order.json`, Buffer.from(JSON.stringify(o)));
  const tok = auth(idToken());
  assert.equal((await (await call(`/api/admin/orders/${j.id}`, null, tok)).json()).link, null);
  const { link } = await (await call(`/api/admin/orders/${j.id}/link`, {}, tok)).json();
  const key = link.split('.').pop();
  assert.equal((await call('/api/order-status', { id: j.id, key })).status, 200);
  srv.close();
});
