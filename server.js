const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const { readDB, writeDB, getRestaurant, ensureRestaurant, uid, slugify } = require('./store');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json({ limit: '2mb' }));

const CRAVING = path.join(__dirname, '..', 'Craving spot');
app.use('/assets', express.static(path.join(CRAVING, 'assets')));
app.use('/public', express.static(path.join(__dirname, 'public')));

function pubRestaurant(r) {
  return {
    slug: r.slug, name: r.name, tagline: r.tagline, type: r.type, currency: r.currency,
    phone: r.phone, whatsapp: r.whatsapp, address: r.address, theme: r.theme, logoText: r.logoText,
    about: r.about, ordering: r.ordering,
    categories: (r.categories || []).filter(c => c.active).sort((a,b)=>(a.sort||0)-(b.sort||0)),
    modifierGroups: r.modifierGroups || [],
    items: (r.items || []).filter(i => i.available),
    deals: (r.deals || []).filter(d => d.active),
    tables: (r.tables || []).filter(t => t.active).map(t => ({ id: t.id, label: t.label, code: t.code }))
  };
}

function calcTotals(items, currency) {
  let subtotal = 0;
  for (const it of items) subtotal += Number(it.lineTotal || 0);
  return { subtotal, tax: 0, service: 0, total: subtotal, currency };
}

app.get('/api/health', (_req,res)=>res.json({ok:true}));

app.get('/api/restaurants/:slug/menu', (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  res.json(pubRestaurant(r));
});

app.get('/api/restaurants/:slug/table/:code', (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const table = (r.tables || []).find(t => String(t.code).toLowerCase() === String(req.params.code).toLowerCase() || String(t.id).toLowerCase() === String(req.params.code).toLowerCase());
  if (!table) return res.status(404).json({ error: 'Table not found' });
  res.json({ restaurant: pubRestaurant(r), table: { id: table.id, label: table.label, code: table.code } });
});

// Admin: get full restaurant
app.get('/api/admin/restaurants/:slug', (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  res.json(r);
});

// Admin: upsert deals/categories/items/tables basic
app.put('/api/admin/restaurants/:slug', (req, res) => {
  const db = readDB();
  const r = ensureRestaurant(db, req.params.slug);
  const allowed = ['name','tagline','type','currency','phone','whatsapp','address','about','ordering','categories','items','deals','tables','modifierGroups','theme','logoText'];
  for (const k of allowed) if (req.body[k] !== undefined) r[k] = req.body[k];
  r.updatedAt = new Date().toISOString();
  db.restaurants[r.slug] = r;
  writeDB(db);
  io.to(`rest:${r.slug}`).emit('menu:updated', { slug: r.slug, updatedAt: r.updatedAt });
  res.json({ ok: true, restaurant: r });
});

app.post('/api/admin/restaurants/:slug/deals', (req, res) => {
  const db = readDB(); const r = ensureRestaurant(db, req.params.slug);
  const d = Object.assign({ id: uid('deal'), active: true }, req.body || {});
  r.deals = r.deals || []; r.deals.unshift(d); r.updatedAt = new Date().toISOString();
  writeDB(db); io.to(`rest:${r.slug}`).emit('menu:updated', { slug: r.slug });
  res.json(d);
});
app.patch('/api/admin/restaurants/:slug/deals/:dealId', (req, res) => {
  const db = readDB(); const r = ensureRestaurant(db, req.params.slug);
  const d = (r.deals||[]).find(x=>x.id===req.params.dealId); if(!d) return res.status(404).json({error:'Deal not found'});
  Object.assign(d, req.body||{}); r.updatedAt = new Date().toISOString(); writeDB(db);
  io.to(`rest:${r.slug}`).emit('menu:updated', { slug: r.slug }); res.json(d);
});
app.delete('/api/admin/restaurants/:slug/deals/:dealId', (req, res) => {
  const db = readDB(); const r = ensureRestaurant(db, req.params.slug);
  r.deals = (r.deals||[]).filter(x=>x.id!==req.params.dealId); r.updatedAt = new Date().toISOString(); writeDB(db);
  io.to(`rest:${r.slug}`).emit('menu:updated', { slug: r.slug }); res.json({ok:true});
});

app.post('/api/admin/restaurants/:slug/tables', (req, res) => {
  const db = readDB(); const r = ensureRestaurant(db, req.params.slug);
  const count = Math.max(1, Math.min(100, Number(req.body.count || 1)));
  const start = (r.tables||[]).length + 1;
  for (let i=0;i<count;i++){ const n=start+i; (r.tables=r.tables||[]).push({id:'t'+n,label:'Table '+n,code:'T'+n,active:true}); }
  r.updatedAt = new Date().toISOString(); writeDB(db); res.json(r.tables);
});

app.patch('/api/admin/restaurants/:slug/items/:itemId', (req,res)=>{
  const db=readDB(); const r=ensureRestaurant(db, req.params.slug);
  const it=(r.items||[]).find(x=>x.id===req.params.itemId); if(!it) return res.status(404).json({error:'Item not found'});
  Object.assign(it, req.body||{}); r.updatedAt=new Date().toISOString(); writeDB(db);
  io.to(`rest:${r.slug}`).emit('menu:updated',{slug:r.slug}); res.json(it);
});

function normalizeOrderItems(bodyItems, r) {
  const out = [];
  for (const raw of (bodyItems || [])) {
    const type = raw.type === 'deal' ? 'deal' : 'item';
    if (type === 'deal') {
      const deal = (r.deals||[]).find(d=>d.id===raw.id && d.active);
      if (!deal) throw new Error('Invalid deal: '+raw.id);
      const qty = Math.max(1, Math.min(99, Number(raw.qty||1)));
      const unitPrice = Number(deal.price||0);
      out.push({ type:'deal', id: deal.id, name: deal.name, qty, unitPrice, modifiers: [], note: String(raw.note||'').slice(0,180), lineTotal: unitPrice*qty, image: deal.image||'' });
    } else {
      const item = (r.items||[]).find(i=>i.id===raw.id && i.available);
      if (!item) throw new Error('Invalid item: '+raw.id);
      const qty = Math.max(1, Math.min(99, Number(raw.qty||1)));
      const size = (item.sizes||[]).find(s=>s.id===raw.sizeId) || (item.sizes||[])[0] || {id:'regular',label:'Regular',price:item.price||0};
      const selectedMods = [];
      for (const m of (raw.modifiers||[])) {
        const group = (r.modifierGroups||[]).find(g=>g.id===m.groupId);
        const opt = group && (group.options||[]).find(o=>o.id===m.optionId);
        if (group && opt) selectedMods.push({ groupId: group.id, groupName: group.name, optionId: opt.id, optionName: opt.name, price: Number(opt.price||0) });
      }
      const modsTotal = selectedMods.reduce((s,m)=>s+Number(m.price||0),0);
      const unitPrice = Number(size.price||0) + modsTotal;
      out.push({ type:'item', id:item.id, name:item.name, sizeId:size.id, sizeLabel:size.label, qty, basePrice:Number(size.price||0), modifiers:selectedMods, note:String(raw.note||'').slice(0,180), unitPrice, lineTotal: unitPrice*qty, image:item.image||'' });
    }
  }
  return out;
}

app.post('/api/restaurants/:slug/orders', (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const table = (r.tables||[]).find(t => String(t.code).toLowerCase() === String(req.body.tableCode||'').toLowerCase() || t.id === req.body.tableId);
  if (!table) return res.status(400).json({ error: 'Valid table is required' });
  let items;
  try { items = normalizeOrderItems(req.body.items, r); } catch(e) { return res.status(400).json({ error: e.message }); }
  if (!items.length) return res.status(400).json({ error: 'Cart is empty' });
  const order = {
    id: uid('ord'),
    shortCode: 'B' + Date.now().toString().slice(-6),
    restaurantSlug: r.slug,
    restaurantName: r.name,
    tableId: table.id, tableLabel: table.label, tableCode: table.code,
    items,
    totals: calcTotals(items, r.currency),
    customer: { name: String(req.body.customerName||'').slice(0,60), phone: String(req.body.customerPhone||'').slice(0,40) },
    note: String(req.body.note||'').slice(0,240),
    status: 'placed',
    paymentMethod: 'pay-at-counter',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  db.orders = db.orders || [];
  db.orders.unshift(order);
  writeDB(db);
  io.to(`rest:${r.slug}`).emit('order:new', order);
  res.status(201).json(order);
});

app.get('/api/restaurants/:slug/orders', (req,res)=>{
  const db=readDB(); const r=getRestaurant(db, req.params.slug);
  if(!r) return res.status(404).json({error:'Restaurant not found'});
  const status = req.query.status;
  let orders = (db.orders||[]).filter(o=>o.restaurantSlug===r.slug);
  if (status) orders = orders.filter(o=>o.status===status);
  res.json(orders.slice(0,200));
});

app.patch('/api/restaurants/:slug/orders/:orderId', (req,res)=>{
  const db=readDB(); const r=getRestaurant(db, req.params.slug);
  if(!r) return res.status(404).json({error:'Restaurant not found'});
  const order = (db.orders||[]).find(o=>o.id===req.params.orderId && o.restaurantSlug===r.slug);
  if(!order) return res.status(404).json({error:'Order not found'});
  const allowed = ['placed','accepted','preparing','ready','served','cancelled'];
  if (req.body.status && allowed.includes(req.body.status)) order.status = req.body.status;
  order.updatedAt = new Date().toISOString();
  writeDB(db);
  io.to(`rest:${r.slug}`).emit('order:updated', order);
  res.json(order);
});

io.on('connection', (socket) => {
  socket.on('join:restaurant', ({ slug }) => { if (slug) socket.join(`rest:${String(slug).toLowerCase()}`); });
});

function sendFile(res, file){ res.sendFile(path.join(__dirname, 'public', file)); }

app.get('/q/:slug/:tableCode', (req,res)=> sendFile(res,'menu.html'));
app.get('/dashboard/:slug', (req,res)=> sendFile(res,'dashboard.html'));
app.get('/admin/:slug', (req,res)=> sendFile(res,'admin.html'));
app.get('/', (req,res)=> res.redirect('/q/blanco/T1'));

const PORT = process.env.PORT || 5050;
server.listen(PORT, () => console.log(`QR menu system running on http://localhost:${PORT}`));
