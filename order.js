// Customer order page: order status, and a color-problem report with a photo.
// The link looks like order.html#MP-270101-ABCDE.<key>; the key is sent only in POST bodies.
'use strict';
(() => {
const LIVE_API = 'https://missingpiece-orders-gubueibe6q-uc.a.run.app';
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = (local && new URLSearchParams(location.search).get('api')) || LIVE_API;
const $ = s => document.querySelector(s);
const m = /^#(MP-\d{6}-[A-Z0-9]{5})\.([A-Za-z0-9_-]{22,64})$/.exec(location.hash);
let piece = null, photo = null, order = null;

const when = iso => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : '';
function fail(text) { $('#loadMsg').textContent = text; $('#loadMsg').className = 'bad'; }

async function post(path, body) {
  const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m[1], key: m[2], ...body }) });
  if (!r.ok) { let t = 'Something went wrong. Please try again, or reply to your order email.'; try { t = (await r.json()).error || t; } catch (e) {} throw new Error(t); }
  return r;
}

function show(o) {
  order = o;
  $('#loadMsg').hidden = true; $('#status').hidden = false;
  $('#oid').textContent = 'Order ' + o.id;
  $('#meta').textContent = `Placed ${when(o.created)} · ${o.totalPieces} piece${o.totalPieces === 1 ? '' : 's'}${o.shipTo ? ' · for ' + o.shipTo : ''}`;
  const order3 = ['new', 'made', 'shipped'], at = order3.indexOf(o.stage);
  for (const li of document.querySelectorAll('.steps li')) li.classList.toggle('on', at >= order3.indexOf(li.dataset.s));
  $('#shipWhen').textContent = o.shippedAt ? '· mailed ' + when(o.shippedAt) : '';
  if (o.stage === 'awaiting_payment') { $('#meta').textContent += ' · waiting for payment'; return; }
  $('#reportCard').hidden = false;
  $('#reportIntro').textContent = o.stage === 'shipped'
    ? 'Send me a photo of the piece in the puzzle, and I\u2019ll make you a corrected one.'
    : 'Once your piece arrives, you can send me a photo here if the colors are off, and I\u2019ll make you a corrected one.';
  if (o.pieces.length > 1 && !$('#pieces').children.length) {
    $('#pickWrap').hidden = false;
    for (const p of o.pieces) {
      const img = document.createElement('img'); img.alt = '';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'pc'; b.setAttribute('aria-pressed', 'false');
      const cap = document.createElement('span'); cap.textContent = 'Piece ' + p.n;
      b.append(img, cap);
      b.addEventListener('click', () => { piece = p.n; for (const x of document.querySelectorAll('.pc')) x.setAttribute('aria-pressed', String(x === b)); ready(); });
      $('#pieces').append(b);
      post('/api/order-sticker', { piece: p.n }).then(r => r.blob()).then(bl => { img.src = URL.createObjectURL(bl); }).catch(() => {});
    }
  } else if (o.pieces.length === 1) piece = o.pieces[0].n;
  const reps = o.reports || [];
  $('#pastCard').hidden = !reps.length;
  $('#past').replaceChildren(...reps.slice().reverse().map(r => {
    const li = document.createElement('li'), c = document.createElement('span');
    c.className = 'chip ' + r.status; c.textContent = r.status === 'fixed' ? 'Corrected piece sent' : 'I\u2019m on it';
    li.append(`Piece ${r.piece} · sent ${when(r.at)} `, c);
    return li;
  }));
  ready();
}
function ready() { $('#send').disabled = !(photo && piece); }

// Shrink the photo before sending: 2000 px on the long side is plenty to judge colors.
async function shrink(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Could not read that photo.')), 'image/jpeg', 0.9));
}
for (const id of ['#take', '#choose']) $(id).addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  $('#sendMsg').className = 'hint'; $('#sendMsg').textContent = '';
  try {
    photo = await shrink(f);
    $('#preview').src = URL.createObjectURL(photo); $('#preview').hidden = false;
    if (!piece) { $('#sendMsg').textContent = 'Now choose which piece doesn\u2019t match.'; }
  } catch (err) { photo = null; $('#sendMsg').className = 'hint bad'; $('#sendMsg').textContent = 'Could not read that photo. Try another one.'; }
  ready();
});
$('#send').addEventListener('click', async () => {
  if (!photo || !piece) return;
  $('#send').disabled = true; $('#sendMsg').className = 'hint'; $('#sendMsg').textContent = 'Sending…';
  try {
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(photo); });
    const o = await (await post('/api/order-report', { piece, message: $('#msg').value, photo: b64, website: $('#website').value })).json();
    photo = null; $('#preview').hidden = true; $('#msg').value = '';
    show(o);
    $('#sendMsg').textContent = 'Thanks! I got your photo and will be in touch by email.';
  } catch (err) { $('#sendMsg').className = 'hint bad'; $('#sendMsg').textContent = err.message; ready(); }
});

if (!m) fail('This link is incomplete. Please open the link from your order email again, or reply to that email.');
else post('/api/order-status', {}).then(r => r.json()).then(show).catch(e => fail(e.message));
})();
