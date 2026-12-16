/* Plain-Node smoke tests. Starts an isolated server with a temporary DB. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qms-smoke-'));
const dbPath = path.join(tempDir, 'db.json');
const PORT = 5200 + Math.floor(Math.random() * 600);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'smoke-admin-password';
let server = null;
let cookie = '';
let failures = 0;
let checks = 0;

function assert(cond, label, detail) {
  checks++;
  if (cond) { console.log('  PASS ' + label); return; }
  failures++;
  console.error('  FAIL ' + label + (detail ? ' :: ' + detail : ''));
}

const testDB = {
  restaurants: {
    blanco: {
      slug: 'blanco', name: 'Smoke Cafe', tagline: 'test', type: 'Cafe', currency: 'PKR',
      phone: '123', whatsapp: '123', address: 'Test', theme: {}, logoText: 'S', about: 'test',
      ordering: { enabled: true, mode: 'pay-at-counter', acceptNotes: true, serviceChargePercent: 0, taxPercent: 0 },
      categories: [
        { id: 'cat1', name: 'Mains', active: true, sort: 1 },
        { id: 'hidden-cat', name: 'Hidden Category', active: false, sort: 2 }
      ],
      modifierGroups: [
        { id: 'mg1', name: 'Extras', type: 'multi', required: false, min: 0, max: 2, options: [{ id: 'o1', name: 'Cheese', price: 50 }] }
      ],
      items: [
        { id: 'i1', name: 'Burger', categoryId: 'cat1', categoryName: 'Mains', price: 500, sizes: [{ id: 'reg', label: 'Regular', price: 500 }, { id: 'large', label: 'Large', price: 650 }], available: true, modifierGroupIds: ['mg1'], image: '/assets/placeholder.svg' },
        { id: 'i-hidden', name: 'Hidden Item', categoryId: 'cat1', categoryName: 'Mains', price: 100, sizes: [{ id: 'reg', label: 'Regular', price: 100 }], available: false },
        { id: 'i-hidden-cat', name: 'Hidden Cat Item', categoryId: 'hidden-cat', categoryName: 'Hidden Category', price: 100, sizes: [{ id: 'reg', label: 'Regular', price: 100 }], available: true }
      ],
      deals: [
        { id: 'd1', name: 'Combo', price: 900, active: true, image: '/assets/placeholder.svg' },
        { id: 'd-hidden', name: 'Hidden Deal', price: 100, active: false }
      ],
      tables: [
        { id: 't1', label: 'Table 1', code: 'T1', active: true },
        { id: 't9', label: 'Table 9', code: 'T9', active: false }
      ]
    }
  },
  orders: [],
  meta: { counters: {} }
};

async function request(url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (cookie && !headers.Cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + url, { ...opts, headers, redirect: 'manual' });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { res, body };
}

async function waitForHealth(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server did not start within ' + timeoutMs + 'ms');
}

function stopServer() {
  if (server && !server.killed) { try { server.kill('SIGTERM'); } catch {} }
}

async function run() {
  fs.writeFileSync(dbPath, JSON.stringify(testDB, null, 2));

  // Production must refuse to start without a real admin password.
  const prod = spawnSync(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', ADMIN_PASSWORD: '', SESSION_SECRET: 'x'.repeat(32), PORT: '0', DB_PATH: dbPath },
    encoding: 'utf8', timeout: 5000
  });
  assert(prod.status === 1, 'production startup fails without ADMIN_PASSWORD', 'status=' + prod.status);

  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      DB_PATH: dbPath,
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: 'smoke-session-secret-1234567890',
      PUBLIC_BASE_URL: BASE
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stderr.on('data', d => process.stderr.write('[server] ' + d.toString()));
  await waitForHealth();

  console.log('\nPhase 1/9: pages and health');
  let r = await request('/api/health');
  assert(r.res.status === 200 && r.body.ok && typeof r.body.uptimeSec === 'number' && r.body.dbOk === true, 'health returns uptime and db status');
  r = await request('/q/blanco/T1');
  assert(r.res.status === 200 && String(r.body).includes('QR Menu'), 'customer menu page loads');
  r = await request('/dashboard/blanco');
  assert(r.res.status === 302 && String(r.res.headers.get('location') || '').startsWith('/login'), 'dashboard redirects to login without session');
  r = await request('/admin/blanco');
  assert(r.res.status === 302 && String(r.res.headers.get('location') || '').startsWith('/login'), 'admin redirects to login without session');
  r = await request('/public/css/app.css');
  assert(r.res.status === 200, 'static CSS loads');
  r = await request('/assets/placeholder.svg');
  assert(r.res.status === 200, 'placeholder image loads');

  console.log('\nPhase 2/5: menu data, table validation and hiding');
  r = await request('/api/restaurants/blanco/table/T1');
  assert(r.res.status === 200 && r.body.restaurant && r.body.table.code === 'T1', 'table menu API loads');
  const allItems = (r.body.restaurant.items || []).map(x => x.id);
  assert(!allItems.includes('i-hidden') && !allItems.includes('i-hidden-cat'), 'unavailable items and hidden categories are not exposed');
  assert(!(r.body.restaurant.deals || []).some(x => x.id === 'd-hidden'), 'inactive deals are not exposed');
  assert(!(r.body.restaurant.tables || []).some(x => x.code === 'T9'), 'inactive tables are not exposed');
  r = await request('/api/restaurants/blanco/table/T9');
  assert(r.res.status === 404, 'inactive table link returns JSON 404');

  console.log('\nPhase 3: auth, privacy and whitelists');
  r = await request('/api/restaurants/blanco/orders');
  assert(r.res.status === 401, 'customer order list is staff-only');
  r = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'wrong' }) });
  assert(r.res.status === 401, 'wrong password is rejected');
  const setCookie = (await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: PASSWORD }) })).res.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0];
  assert(!!cookie && /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie), 'login sets httpOnly SameSite cookie');
  r = await request('/api/auth/me');
  assert(r.res.status === 200 && r.body.authenticated === true, 'session cookie authenticates');
  r = await request('/api/restaurants/blanco/orders');
  assert(r.res.status === 200 && Array.isArray(r.body), 'staff can list orders');
  r = await request('/api/admin/restaurants/blanco', { method: 'PATCH', body: JSON.stringify({ slug: 'hacked', name: 'Smoke Cafe' }) });
  assert(r.res.status === 200 && r.body.slug === 'blanco', 'admin patch cannot change slug');

  console.log('\nPhase 4: order validation and server-side pricing');
  r = await request('/api/restaurants/blanco/orders', { method: 'POST', body: JSON.stringify({ tableCode: 'T1', items: [{ type: 'item', id: 'i-hidden', qty: 1 }] }) });
  assert(r.res.status === 400, 'unavailable item is rejected');
  r = await request('/api/restaurants/blanco/orders', { method: 'POST', body: JSON.stringify({ tableCode: 'T1', items: [{ type: 'item', id: 'i1', qty: 1, sizeId: 'reg', modifiers: [{ groupId: 'nope', optionId: 'o1' }] }] }) });
  assert(r.res.status === 400, 'unknown modifier group is rejected');
  const orderBody = {
    tableCode: 'T1', clientOrderId: 'smoke-idempotent-1',
    status: 'served', total: 1, subtotal: 1,
    items: [{ type: 'item', id: 'i1', qty: 2, sizeId: 'reg', modifiers: [{ groupId: 'mg1', optionId: 'o1' }], lineTotal: 1, unitPrice: 1 }]
  };
  r = await request('/api/restaurants/blanco/orders', { method: 'POST', body: JSON.stringify(orderBody) });
  assert(r.res.status === 201 && r.body.status === 'placed', 'client cannot set order status');
  assert(r.body.totals.total === 1100 && r.body.total === 1100, 'server calculates total from menu and modifiers', JSON.stringify(r.body.totals));
  const orderId = r.body.id;
  assert(typeof r.body.shortCode === 'string' && r.body.shortCode.length > 0, 'sequential daily shortCode assigned');
  const dup = await request('/api/restaurants/blanco/orders', { method: 'POST', body: JSON.stringify(orderBody) });
  assert(dup.res.status === 200 && dup.body.id === orderId, 'idempotent clientOrderId returns same order');

  r = await request(`/api/restaurants/blanco/orders/${orderId}/status`);
  assert(r.res.status === 200 && JSON.stringify(Object.keys(r.body).sort()) === JSON.stringify(['id','status','updatedAt']), 'public status exposes only id/status/updatedAt');
  r = await request(`/api/restaurants/blanco/orders/${orderId}`, { method: 'PATCH', body: JSON.stringify({ status: 'ready' }) });
  assert(r.res.status === 400, 'invalid status transition placed -> ready is rejected');
  r = await request(`/api/restaurants/blanco/orders/${orderId}`, { method: 'PATCH', body: JSON.stringify({ status: 'accepted', id: 'hacked' }) });
  assert(r.res.status === 200 && r.body.id === orderId && r.body.status === 'accepted', 'valid status transition works and id cannot change');

  console.log('\nPhase 6: admin item whitelist and QR');
  r = await request('/api/admin/restaurants/blanco/items/i1', { method: 'PATCH', body: JSON.stringify({ id: 'hacked', sizes: [{ id: 'reg', label: 'Regular', price: 520 }] }) });
  assert(r.res.status === 200 && r.body.id === 'i1' && r.body.sizes[0].price === 520, 'item patch whitelist blocks id changes');
  const newItem = await request('/api/admin/restaurants/blanco/items', { method: 'POST', body: JSON.stringify({ name: 'Smoke Item', categoryId: 'cat1', price: 300, id: 'custom-id' }) });
  assert(newItem.res.status === 201 && newItem.body.id === 'custom-id', 'admin can add an item');
  const delItem = await request('/api/admin/restaurants/blanco/items/custom-id', { method: 'DELETE' });
  assert(delItem.res.status === 200, 'admin can delete an item');
  r = await request('/api/admin/qr?data=' + encodeURIComponent(BASE + '/q/blanco/T1'));
  assert(r.res.status === 200 && String(r.body).includes('<svg'), 'local QR endpoint returns SVG');

  console.log('\nPhase 5/8: 20 concurrent orders and DB integrity');
  const concurrent = [];
  for (let i = 0; i < 20; i++) {
    concurrent.push(request('/api/restaurants/blanco/orders', { method: 'POST', body: JSON.stringify({
      tableCode: 'T1', clientOrderId: 'smoke-concurrent-' + i,
      items: [{ type: 'item', id: 'i1', qty: 1, sizeId: 'reg' }]
    }) }));
  }
  const results = await Promise.all(concurrent);
  assert(results.every(x => x.res.status === 201), 'all 20 concurrent orders were accepted');
  let finalDB = null;
  try { finalDB = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } catch (e) { assert(false, 'db.json is valid JSON after concurrent writes', e.message); }
  assert(finalDB && finalDB.orders.length === 21, 'all 21 orders persisted (1 original + 20 concurrent; dedupe adds none)', finalDB && String(finalDB.orders.length));
  assert(fs.existsSync(dbPath) && !fs.existsSync(dbPath + '.tmp'), 'atomic write left no tmp file');
  assert(fs.existsSync(path.join(path.dirname(dbPath), 'db.backup.json')), 'rolling backup was created');

  stopServer();
}

run().then(() => {
  console.log(`\n${checks - failures}/${checks} checks passed.`);
  if (failures) { process.exitCode = 1; }
}).catch(err => {
  failures++;
  console.error('\nSmoke test crashed:', err);
  process.exitCode = 1;
}).finally(() => {
  stopServer();
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
});
