'use strict';
// In-memory stand-ins for Google Cloud Storage, metadata server, IAM, OAuth, Gmail and Stripe.
const assert = require('node:assert');
function fakeWorld({ checkoutUrl = () => 'https://checkout.stripe.com/c/pay/cs_test_123' } = {}) {
  const store = new Map(), mails = [], stripeCalls = [];
  const res = (status, body, type = 'application/json') => new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: { 'Content-Type': type } });
  async function fetch(url, opts = {}) {
    url = String(url);
    if (url.startsWith('http://metadata.google.internal/')) {
      assert.equal(opts.headers['Metadata-Flavor'], 'Google');
      if (url.endsWith('/token')) return res(200, { access_token: 'meta-token', expires_in: 3600 });
      if (url.endsWith('/email')) return res(200, 'orders-sa@proj.iam.gserviceaccount.com', 'text/plain');
    }
    if (url.startsWith('https://storage.googleapis.com/upload/')) {
      assert.equal(opts.headers.Authorization, 'Bearer meta-token');
      const name = new URL(url).searchParams.get('name');
      store.set(name, Buffer.from(typeof opts.body === 'string' ? opts.body : opts.body));
      return res(200, { name });
    }
    if (url.startsWith('https://storage.googleapis.com/storage/v1/b/')) {
      const name = decodeURIComponent(url.split('/o/')[1].split('?')[0]);
      return store.has(name) ? res(200, new Uint8Array(store.get(name)), 'application/octet-stream') : res(404, { error: 'nf' });
    }
    if (url.includes('iamcredentials.googleapis.com') && url.endsWith(':signJwt')) {
      const p = JSON.parse(JSON.parse(opts.body).payload);
      assert.equal(p.sub, 'brent.demark@integralfunction.com');
      assert.equal(p.scope, 'https://www.googleapis.com/auth/gmail.send');
      return res(200, { signedJwt: 'signed.jwt.here' });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.match(opts.body, /assertion=signed.jwt.here/);
      return res(200, { access_token: 'gmail-token', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com/')) {
      assert.equal(opts.headers.Authorization, 'Bearer gmail-token');
      mails.push(Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString('utf8'));
      return res(200, { id: 'm' + mails.length });
    }
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      stripeCalls.push(new URLSearchParams(opts.body));
      return res(200, { id: 'cs_test_123', url: checkoutUrl(stripeCalls[stripeCalls.length - 1]) });
    }
    throw new Error('unexpected fetch ' + url);
  }
  return { store, mails, stripeCalls, fetch };
}

module.exports = { fakeWorld };
