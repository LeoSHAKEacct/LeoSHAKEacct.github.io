// Angel's paradise checkout: Stripe takes the payment, then this worker places the order with CJ.
// Runs as one Cloudflare Worker. Paste this file into the Cloudflare dashboard (Workers > Create > Edit code).
//
// Secrets to add in the worker's Settings > Variables and secrets (type "Secret"):
//   STRIPE_SECRET_KEY      sk_test_... while testing, sk_live_... when you open the shop
//   STRIPE_WEBHOOK_SECRET  whsec_... from the Stripe webhook you point at  <worker url>/webhook
//   CJ_API_KEY             from CJ: My CJ > Authorization > API > Generate
//   ADMIN_KEY              any long password you make up; it protects  <worker url>/check
//
// Routes:
//   GET  /catalog   prices for the shop page
//   POST /checkout  turns the bag into a Stripe Checkout page
//   POST /webhook   Stripe calls this after a payment; it creates the CJ order
//   GET  /check?key=ADMIN_KEY   shows how every colour and size matches a CJ variant

// ---------- SHOP SETTINGS: edit these ----------
const SITE = 'https://leoshakeacct.github.io/angels-paradise/';
const CURRENCY = 'usd';
const SHIP_TO = ['US'];              // countries customers can order to (stock sits in CJ's US warehouse)
const SHIPPING_CENTS = 0;            // what the customer pays for shipping; 0 = free shipping
const AUTO_PAY = true;               // true: CJ is paid from your CJ balance at once. false: you pay each order in CJ yourself.

// price: in cents (4500 = $45.00). null = not for sale yet, so checkout stays closed for that item.
// cj: the colour word as CJ writes it in the variant name. Open /check after setup to confirm each one.
const CATALOG = {
  halo:   { name: 'Halo dress',   sku: 'CJLY274765503CX', price: null, sizes: ['S','M','L'],
            colours: { 'Black': 'Black', 'Burgundy': 'Burgundy' } },
  seraph: { name: 'Seraph dress', sku: 'CJLY193572609IR', price: null, sizes: ['S','M','L','XL'],
            colours: { 'Red': 'Red', 'Black': 'Black', 'Hot pink': 'Rose', 'Sage': 'Green', 'Black shimmer': 'Grey' } },
  aura:   { name: 'Aura bodysuit', sku: 'CJQQ209677007GT', price: null, sizes: ['S','M','L','XL'],
            colours: { 'Black': 'Black', 'Blue': 'Blue', 'White': 'White' } },
  nimbus: { name: 'Nimbus heatless curlers', sku: 'CJSB31373270001', price: null, sizes: [],
            colours: { 'Black, set of three': 'Black' } },
};
// ------------------------------------------------

const CJ = 'https://developers.cjdropshipping.com/api2.0/v1';
const STRIPE = 'https://api.stripe.com/v1';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': new URL(SITE).origin, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    try {
      if (url.pathname === '/catalog') return json(catalog(), 200, cors);
      if (url.pathname === '/checkout' && req.method === 'POST') {
        if (origin && origin !== new URL(SITE).origin) return json({ error: 'Not allowed' }, 403, cors);
        return json(await checkout(await req.json(), env), 200, cors);
      }
      if (url.pathname === '/webhook' && req.method === 'POST') return await webhook(req, env);
      if (url.pathname === '/check') {
        if (!env.ADMIN_KEY || url.searchParams.get('key') !== env.ADMIN_KEY) return json({ error: 'Wrong key' }, 401);
        return json(await check(env));
      }
      return json({ ok: true, shop: "Angel's paradise checkout" });
    } catch (e) {
      console.log('error', e.stack || e);
      return json({ error: e.public || 'Something went wrong. Please try again.' }, e.status || 500, cors);
    }
  },
};

function json(d, status = 200, h = {}) {
  return new Response(JSON.stringify(d, null, 2), { status, headers: { 'Content-Type': 'application/json', ...h } });
}
function fail(msg, status = 400) { const e = new Error(msg); e.public = msg; e.status = status; return e; }

function catalog() {
  const out = { currency: CURRENCY, shipping: SHIPPING_CENTS, products: {} };
  for (const [id, p] of Object.entries(CATALOG)) out.products[id] = { price: p.price };
  return out;
}

// ---------- Stripe ----------
function form(obj, pre = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = pre ? `${pre}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out); else out.append(key, String(v));
  }
  return out;
}
async function stripe(env, path, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(STRIPE + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Stripe-Version': '2024-06-20',
               ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: body ? form(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(`Stripe ${path}: ${d.error?.message}`);
  return d;
}

async function checkout(body, env) {
  const items = Array.isArray(body?.items) ? body.items : [];
  if (!items.length) throw fail('Your bag is empty.');
  if (items.length > 20) throw fail('Please order at most 20 pieces at a time.');
  const lines = new Map();
  for (const it of items) {
    const p = CATALOG[it.id];
    if (!p || !(it.colour in p.colours)) throw fail('One of the pieces in your bag is no longer available.');
    if (p.sizes.length ? !p.sizes.includes(it.size) : it.size) throw fail('Please choose a size again.');
    if (!Number.isInteger(p.price) || p.price < 50) throw fail(`${p.name} is not on sale yet.`);
    const key = `${it.id}:${it.colour}:${it.size || ''}`;
    lines.set(key, (lines.get(key) || 0) + 1);
  }
  const line_items = [...lines].map(([key, q]) => {
    const [id, colour, size] = key.split(':'), p = CATALOG[id];
    return { quantity: q, price_data: { currency: CURRENCY, unit_amount: p.price,
      product_data: { name: p.name, description: [colour, size && `size ${size}`].filter(Boolean).join(', ') } } };
  });
  const cart = [...lines].map(([key, q]) => `${key}:${q}`).join('|');
  const session = await stripe(env, '/checkout/sessions', {
    mode: 'payment',
    line_items,
    shipping_address_collection: { allowed_countries: SHIP_TO },
    shipping_options: [{ shipping_rate_data: { display_name: SHIPPING_CENTS ? 'Shipping' : 'Free shipping', type: 'fixed_amount',
      fixed_amount: { amount: SHIPPING_CENTS, currency: CURRENCY },
      delivery_estimate: { minimum: { unit: 'business_day', value: 4 }, maximum: { unit: 'business_day', value: 11 } } } }],
    phone_number_collection: { enabled: true },
    metadata: { cart },
    payment_intent_data: { metadata: { cart } },
    success_url: SITE + '?order=success',
    cancel_url: SITE + '?order=cancel',
  });
  return { url: session.url };
}

async function verify(req, secret) {
  const sig = req.headers.get('Stripe-Signature') || '';
  const raw = await req.text();
  const parts = Object.fromEntries(sig.split(',').map(s => s.split('=')));
  const t = Number(parts.t);
  const v1 = sig.split(',').filter(s => s.startsWith('v1=')).map(s => s.slice(3));
  if (!t || !v1.length || Math.abs(Date.now() / 1000 - t) > 300) return null;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  const same = (a, b) => a.length === b.length && [...a].reduce((x, c, i) => x | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;
  return v1.some(s => same(s, hex)) ? JSON.parse(raw) : null;
}

async function webhook(req, env) {
  const event = await verify(req, env.STRIPE_WEBHOOK_SECRET);
  if (!event) return new Response('Bad signature', { status: 400 });
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return new Response('ignored');
  // Read the session again from Stripe instead of trusting the event body.
  const s = await stripe(env, `/checkout/sessions/${event.data.object.id}`);
  if (s.payment_status !== 'paid') return new Response('not paid yet');
  const pi = await stripe(env, `/payment_intents/${s.payment_intent}`);
  if (pi.metadata?.cj_order || pi.metadata?.cj_error) return new Response('already handled');   // Stripe retries; never order twice
  try {
    const order = await placeCjOrder(s, env);
    await stripe(env, `/payment_intents/${pi.id}`, { metadata: { cj_order: order.orderId || order.orderNumber || 'created', cj_status: order.orderStatus || '' } });
    return new Response('ok');
  } catch (e) {
    console.log('CJ order failed', pi.id, e.message);
    if (e.permanent) {   // a mapping problem retrying cannot fix: mark it so you see it in Stripe and place it by hand
      await stripe(env, `/payment_intents/${pi.id}`, { metadata: { cj_error: e.message.slice(0, 480) } });
      return new Response('needs attention');
    }
    return new Response('retry later', { status: 500 });   // Stripe retries for up to 3 days
  }
}

// ---------- CJ ----------
async function cj(env, path, { method = 'GET', body, token } = {}) {
  const r = await fetch(CJ + path, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'CJ-Access-Token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.result === false || (d.code && d.code !== 200)) throw new Error(`CJ ${path}: ${d.message || r.status}`);
  return d.data;
}
async function cjToken(env) {
  // CJ hands back the same token for 24 hours, so asking each time is fine.
  const d = await cj(env, '/authentication/getAccessToken', { method: 'POST', body: { apiKey: env.CJ_API_KEY } });
  return d.accessToken;
}
const pause = ms => new Promise(r => setTimeout(r, ms));   // CJ allows 1 call per second

async function variants(token, sku) {
  const d = await cj(null, `/product/query?productSku=${encodeURIComponent(sku)}`, { token });
  await pause(1100);
  return (d.variants || []).map(v => ({ vid: v.vid, key: v.variantKey || v.variantNameEn || '', sku: v.variantSku }));
}
function match(list, colourWord, size) {
  if (list.length === 1) return list;
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const c = norm(colourWord), z = size ? norm(size) : '';
  return list.filter(v => {
    const segs = v.key.split('-').map(norm);
    const sizeOk = !z || segs.includes(z);
    const colOk = segs.some(s => s !== z && (s === c || s.startsWith(c + ' ') || s.endsWith(' ' + c)));
    return sizeOk && colOk;
  });
}

async function placeCjOrder(s, env) {
  const token = await cjToken(env);
  await pause(1100);
  const cache = {}, products = [];
  for (const line of (s.metadata.cart || '').split('|').filter(Boolean)) {
    const [id, colour, size, q] = line.split(':'), p = CATALOG[id];
    if (!p) throw Object.assign(new Error(`Unknown product ${id}`), { permanent: true });
    cache[p.sku] ||= await variants(token, p.sku);
    const m = match(cache[p.sku], p.colours[colour], size);
    if (m.length !== 1) throw Object.assign(new Error(`${p.name} ${colour} ${size}: ${m.length} CJ variants matched, open /check`), { permanent: true });
    products.push({ vid: m[0].vid, quantity: Number(q) });
  }
  const sh = s.shipping_details || s.collected_information?.shipping_details || {};
  const a = sh.address || {}, cust = s.customer_details || {};
  // Cheapest shipping method, from CJ's US warehouse first.
  let from = 'US', methods = [];
  for (const start of ['US', 'CN']) {
    try { methods = await cj(env, '/logistic/freightCalculate', { method: 'POST', token,
      body: { startCountryCode: start, endCountryCode: a.country, zip: a.postal_code, products } }); } catch { methods = []; }
    await pause(1100);
    if (methods?.length) { from = start; break; }
  }
  if (!methods?.length) throw new Error('CJ gave no shipping method for this address');
  const best = methods.slice().sort((x, y) => Number(x.logisticPrice) - Number(y.logisticPrice))[0];
  return cj(env, '/shopping/order/createOrderV2', { method: 'POST', token, body: {
    orderNumber: s.payment_intent,
    shippingCustomerName: sh.name || cust.name,
    shippingCountryCode: a.country,
    shippingCountry: a.country === 'US' ? 'United States' : a.country,
    shippingProvince: a.state || '',
    shippingCity: a.city,
    shippingZip: a.postal_code,
    shippingAddress: a.line1,
    shippingAddress2: a.line2 || '',
    shippingPhone: cust.phone || '',
    email: cust.email || '',
    logisticName: best.logisticName,
    fromCountryCode: from,
    payType: AUTO_PAY ? 2 : 3,
    remark: "Angel's paradise",
    products,
  } });
}

async function check(env) {
  const token = await cjToken(env);
  await pause(1100);
  const out = {};
  for (const [id, p] of Object.entries(CATALOG)) {
    const list = await variants(token, p.sku);
    const rows = [];
    for (const [colour, word] of Object.entries(p.colours))
      for (const size of (p.sizes.length ? p.sizes : [''])) {
        const m = match(list, word, size);
        rows.push(`${m.length === 1 ? 'OK     ' : 'PROBLEM'} ${colour}${size ? ' ' + size : ''} -> ${m.map(v => v.key).join(' / ') || 'no match'}`);
      }
    out[id] = { price: p.price, matches: rows, cj_variants: list.map(v => v.key) };
  }
  return out;
}
