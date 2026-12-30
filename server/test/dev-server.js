'use strict';
// Local try-out: the real order service wired to fake Google/Stripe. Not deployed.
//   node test/dev-server.js   (API on :8099, prints every email it "sends")
const http = require('http');
const { createApp } = require('../server.js');
const { fakeWorld } = require('./fakes.js');
const site = process.env.SITE || 'http://localhost:8098';
const free = process.env.FREE_ORDERS || 'true';
const w = fakeWorld({ checkoutUrl: p => `${site}/?order=paid&id=${encodeURIComponent(p.get('metadata[order_id]'))}#s8` });
const app = createApp({ env: { BUCKET: 'dev', MAIL_USER: 'brent.demark@integralfunction.com', FREE_ORDERS: free, ALLOWED_ORIGINS: site, SITE_URL: site,
  STRIPE_SECRET_KEY: 'sk_test_dev', PRICE_ID: 'price_dev', SHIPPING_RATE_ID: 'shr_dev' }, fetch: w.fetch });
const origSend = w.mails.push.bind(w.mails);
w.mails.push = m => { console.log('---- MAIL ----\n' + m.split('\r\n\r\n')[0] + '\n'); return origSend(m); };
http.createServer((req, res) => {
  if (req.url === '/__state') { res.end(JSON.stringify({ mails: w.mails, files: [...w.store.keys()], stripe: w.stripeCalls.map(p => Object.fromEntries(p)) })); return; }
  app(req, res);
}).listen(8099, () => console.log('dev order service on :8099, free=' + free));
