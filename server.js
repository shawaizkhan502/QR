const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const dotenv = require('dotenv');

dotenv.config();

const {
  readDB, mutateDB, uid, slugify, getRestaurant, ensureRestaurant,
  nextTableNumber, nextOrderShortCode, DB_PATH
} = require('./store');

const PORT = Number(process.env.PORT || 5050);
const NODE_ENV = process.env.NODE_ENV || 'development';
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '');
const SESSION_SECRET = String(process.env.SESSION_SECRET || 'dev-insecure-session-secret-change-me');
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const ALLOWED_ORIGIN = String(process.env.ALLOWED_ORIGIN || '').trim();
const ASSETS_DIR = path.resolve(process.env.ASSETS_DIR || path.join(__dirname, 'public', 'assets'));
const SESSION_COOKIE = 'qms_admin';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12h
const ORDER_IDEMPOTENCY_WINDOW_MS = 2 * 60 * 1000;

function failStartup(msg) {
  console.error('[startup] ' + msg);
  process.exit(1);
}

if (!ADMIN_PASSWORD) {
  if (NODE_ENV === 'production') failStartup('ADMIN_PASSWORD is required in production.');
  console.warn('[startup] WARNING: ADMIN_PASSWORD is unset. Admin endpoints will be locked until it is set.');
}
if (NODE_ENV === 'production') {
  if (!ADMIN_PASSWORD || ADMIN_PASSWORD === 'change-me-strong-password') failStartup('ADMIN_PASSWORD must be set to a strong value in production.');
  if (!process.env.SESSION_SECRET || SESSION_SECRET === 'dev-insecure-session-secret-change-me' || SESSION_SECRET.length < 16) {
    failStartup('SESSION_SECRET must be set to a long random value in production.');
  }
}
if (!process.env.SESSION_SECRET) {
  console.warn('[startup] WARNING: SESSION_SECRET not set; using insecure dev default.');
}

const app = express();
const server = http.createServer(app);

const allowedOrigins = ALLOWED_ORIGIN ? ALLOWED_ORIGIN.split(',').map(s => s.trim()).filter(Boolean) : [];
function isOriginAllowed(origin) {
  if (!origin) return true; // same-origin / curl / server-side
  if (allowedOrigins.length) return allowedOrigins.includes(origin);
  // default same-origin only: allow localhost/127.0.0.1 on same port for dev
  try {
    const u = new URL(origin);
    const p = String(PORT);
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && (u.port === p || (!u.port && p === '80'));
  } catch { return false; }
}

const io = new Server(server, {
  cors: {
    origin: (origin, cb) => cb(null, isOriginAllowed(origin)),
    credentials: true
  }
});

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: false, // keep simple for vanilla inline-free pages + google fonts/images
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

if (fs.existsSync(ASSETS_DIR)) {
  app.use('/assets', express.static(ASSETS_DIR));
  console.log('[assets] Serving /assets from ' + ASSETS_DIR);
} else {
  console.warn('[assets] WARNING: ASSETS_DIR not found: ' + ASSETS_DIR + ' (serving /public/assets fallback only)');
}
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));
app.use('/public', express.static(path.join(__dirname, 'public')));

function nowIso() { return new Date().toISOString(); }
function safeStr(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function safeNum(v, def = 0) { const n = Number(v); return Number.isFinite(n) ? n : def; }
function safeInt(v, def = 0) { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : def; }
function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const k = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(val); } catch { out[k] = val; }
  });
  return out;
}

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return data + '.' + sig;
}
function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload || payload.u !== 'admin') return null;
    if (!payload.exp || Date.now() > Number(payload.exp)) return null;
    return payload;
  } catch { return null; }
}
function setSessionCookie(req, res) {
  const token = signSession({ u: 'admin', exp: Date.now() + SESSION_TTL_MS });
  const secure = NODE_ENV === 'production' || req.secure;
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(req, res) {
  const secure = NODE_ENV === 'production' || req.secure;
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function getSession(req) {
  const cookies = parseCookies(req);
  return verifySession(cookies[SESSION_COOKIE]);
}
function requireAdminApi(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin password is not configured on server.' });
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  req.admin = session;
  next();
}
function requireAdminPage(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).send('Admin password is not configured. Set ADMIN_PASSWORD and restart.');
  const session = getSession(req);
  if (!session) {
    const nextUrl = encodeURIComponent(req.originalUrl || '/');
    return res.redirect(`/login?next=${nextUrl}`);
  }
  next();
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many login attempts. Try again later.' } });
const orderLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many orders from this device. Please wait a minute.' } });

function pubRestaurant(r) {
  const activeCategoryIds = new Set((r.categories || []).filter(c => c && c.active !== false).map(c => c.id));
  return {
    slug: r.slug, name: r.name, tagline: r.tagline, type: r.type, currency: r.currency,
    phone: r.phone, whatsapp: r.whatsapp, address: r.address, theme: r.theme, logoText: r.logoText,
    about: r.about, ordering: r.ordering,
    categories: (r.categories || []).filter(c => c && c.active !== false).sort((a,b)=>Number(a.sort||0)-Number(b.sort||0)),
    modifierGroups: r.modifierGroups || [],
    items: (r.items || []).filter(i => i && i.available !== false && (!i.categoryId || activeCategoryIds.has(i.categoryId))),
    deals: (r.deals || []).filter(d => d && d.active),
    tables: (r.tables || []).filter(t => t && t.active !== false).map(t => ({ id: t.id, label: t.label, code: t.code }))
  };
}

function calcTotals(items, currency) {
  let subtotal = 0;
  for (const it of items) subtotal += Number(it.lineTotal || 0);
  return { subtotal, tax: 0, service: 0, total: subtotal, currency: currency || 'PKR' };
}

function sanitizeImage(v) {
  const s = safeStr(v, 500);
  if (!s) return '';
  if (s.startsWith('/assets/')) return s;
  if (s.startsWith('https://') || s.startsWith('http://')) return s;
  return ''; // disallow weird schemes
}
function sanitizeUrlMaybe(v, max=500) {
  const s = safeStr(v, max);
  if (!s) return '';
  if (s.startsWith('https://') || s.startsWith('http://') || s.startsWith('/')) return s;
  return '';
}

function normalizeSizes(rawSizes, fallbackPrice) {
  if (!Array.isArray(rawSizes) || !rawSizes.length) {
    return [{ id: 'regular', label: 'Regular', price: Math.max(0, safeNum(fallbackPrice, 0)) }];
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawSizes.length && out.length < 20; i++) {
    const s = rawSizes[i];
    if (!isObj(s)) continue;
    const label = safeStr(s.label, 40) || `Option ${i + 1}`;
    let id = safeStr(s.id, 80) || slugify(label + '-' + i);
    if (seen.has(id)) id = id + '-' + (i + 1);
    seen.add(id);
    const price = Math.max(0, safeNum(s.price, 0));
    out.push({ id, label, price });
  }
  return out.length ? out : [{ id: 'regular', label: 'Regular', price: Math.max(0, safeNum(fallbackPrice, 0)) }];
}

function cleanModifierGroups(groups) {
  if (!Array.isArray(groups)) return [];
  const out = [];
  for (const g of groups.slice(0, 50)) {
    if (!isObj(g)) continue;
    const id = safeStr(g.id, 80) || uid('mg');
    const name = safeStr(g.name, 80) || 'Options';
    const type = g.type === 'multi' ? 'multi' : 'single';
    const required = !!g.required;
    const options = Array.isArray(g.options) ? g.options.slice(0, 50).map((o, i) => {
      if (!isObj(o)) return null;
      return { id: safeStr(o.id, 80) || slugify(name + '-' + i), name: safeStr(o.name, 80) || `Option ${i+1}`, price: Math.max(0, safeNum(o.price, 0)) };
    }).filter(Boolean) : [];
    const max = type === 'single' ? 1 : Math.max(1, Math.min(options.length || 1, safeInt(g.max, options.length || 1)));
    const min = Math.max(0, Math.min(max, safeInt(g.min, required ? 1 : 0)));
    out.push({ id, name, type, required, min, max, options });
  }
  return out;
}

function emitMenuUpdated(slug) {
  io.to(`menu:${slug}`).emit('menu:updated', { slug, updatedAt: nowIso() });
  io.to(`rest:${slug}`).emit('menu:updated', { slug, updatedAt: nowIso() });
}
function emitOrderNew(slug, order) {
  io.to(`rest:${slug}`).emit('order:new', order);
  io.to(`order:${order.id}`).emit('order:status', { id: order.id, status: order.status, updatedAt: order.updatedAt });
}
function emitOrderUpdated(slug, order) {
  io.to(`rest:${slug}`).emit('order:updated', order);
  io.to(`order:${order.id}`).emit('order:status', { id: order.id, status: order.status, updatedAt: order.updatedAt });
}

function getPublicBaseUrl(req) {
  const envBase = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envBase) return envBase;
  return `${req.protocol}://${req.get('host')}`;
}

app.get('/api/health', (_req, res) => {
  let dbOk = true;
  let counts = { restaurants: 0, orders: 0 };
  try {
    const db = readDB();
    counts.restaurants = Object.keys(db.restaurants || {}).length;
    counts.orders = (db.orders || []).length;
  } catch (e) {
    dbOk = false;
  }
  res.json({ ok: true, uptimeSec: Math.round(process.uptime()), dbOk, dbPath: DB_PATH, ...counts, env: NODE_ENV });
});


function toPublicOrderStatus(order) {
  return { id: order.id, status: order.status, updatedAt: order.updatedAt };
}

function toPublicOrder(order) {
  // For dashboard/staff; no secrets but includes full details.
  return {
    id: order.id,
    shortCode: order.shortCode,
    restaurantSlug: order.restaurantSlug,
    tableId: order.tableId,
    tableLabel: order.tableLabel,
    tableCode: order.tableCode,
    items: order.items || [],
    totals: order.totals || { subtotal: order.subtotal || 0, total: order.total || 0, currency: order.currency || 'PKR' },
    total: (order.totals && order.totals.total) ?? order.total ?? 0,
    subtotal: (order.totals && order.totals.subtotal) ?? order.subtotal ?? 0,
    currency: (order.totals && order.totals.currency) || order.currency || 'PKR',
    customer: order.customer || { name: '', phone: '' },
    note: order.note || '',
    status: order.status,
    paymentMethod: order.paymentMethod || 'pay-at-counter',
    createdAt: order.createdAt,
    updatedAt: order.updatedAt
  };
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function validateRestaurantPatch(body) {
  const src = isObj(body) ? body : {};
  const out = {};
  if (src.name !== undefined) out.name = safeStr(src.name, 80);
  if (src.tagline !== undefined) out.tagline = safeStr(src.tagline, 120);
  if (src.type !== undefined) out.type = safeStr(src.type, 60);
  if (src.currency !== undefined) out.currency = safeStr(src.currency, 8) || 'PKR';
  if (src.phone !== undefined) out.phone = safeStr(src.phone, 40);
  if (src.whatsapp !== undefined) out.whatsapp = safeStr(src.whatsapp, 30).replace(/D/g, '');
  if (src.address !== undefined) out.address = safeStr(src.address, 160);
  if (src.about !== undefined) out.about = safeStr(src.about, 500);
  if (src.logoText !== undefined) out.logoText = safeStr(src.logoText, 20);
  if (src.theme !== undefined && isObj(src.theme)) {
    out.theme = { accent: safeStr(src.theme.accent, 20), bg: safeStr(src.theme.bg, 20) };
  }
  if (src.ordering !== undefined && isObj(src.ordering)) {
    out.ordering = {
      enabled: src.ordering.enabled !== false,
      mode: safeStr(src.ordering.mode, 30) || 'pay-at-counter',
      acceptNotes: src.ordering.acceptNotes !== false,
      serviceChargePercent: Math.max(0, safeNum(src.ordering.serviceChargePercent, 0)),
      taxPercent: Math.max(0, safeNum(src.ordering.taxPercent, 0))
    };
  }
  return out;
}

function validateDealInput(body, { partial = false } = {}) {
  const src = isObj(body) ? body : {};
  const out = {};
  if (!partial || src.name !== undefined) {
    out.name = safeStr(src.name, 100);
    if (!out.name) return { error: 'Deal name is required.' };
  }
  if (!partial || src.price !== undefined) {
    out.price = Math.max(0, safeNum(src.price, NaN));
    if (!Number.isFinite(out.price) || out.price <= 0) return { error: 'Deal price must be a number greater than 0.' };
  }
  if (src.description !== undefined) out.description = safeStr(src.description, 300);
  if (src.originalPrice !== undefined) {
    const op = safeNum(src.originalPrice, NaN);
    if (Number.isFinite(op) && op > 0) out.originalPrice = Math.max(0, op);
    else if (src.originalPrice === null || src.originalPrice === '') out.originalPrice = undefined;
  }
  if (src.itemsLabel !== undefined) out.itemsLabel = safeStr(src.itemsLabel, 200);
  if (src.schedule !== undefined) out.schedule = safeStr(src.schedule, 80);
  if (src.image !== undefined) out.image = sanitizeImage(src.image);
  if (src.active !== undefined) out.active = !!src.active;
  if (src.type !== undefined) out.type = safeStr(src.type, 30) || 'bundle';
  if (src.tags !== undefined && Array.isArray(src.tags)) out.tags = src.tags.slice(0, 10).map(t => safeStr(t, 30)).filter(Boolean);
  return { value: out };
}

function validateItemPatch(body, existing) {
  const src = isObj(body) ? body : {};
  const out = {};
  if (src.name !== undefined) out.name = safeStr(src.name, 120) || existing.name;
  if (src.description !== undefined) out.description = safeStr(src.description, 400);
  if (src.image !== undefined) out.image = sanitizeImage(src.image);
  if (src.categoryId !== undefined) out.categoryId = safeStr(src.categoryId, 80) || existing.categoryId;
  if (src.categoryName !== undefined) out.categoryName = safeStr(src.categoryName, 80) || existing.categoryName;
  if (src.available !== undefined) out.available = !!src.available;
  if (src.popular !== undefined) out.popular = !!src.popular;
  if (src.tags !== undefined && Array.isArray(src.tags)) out.tags = src.tags.slice(0, 12).map(t => safeStr(t, 30)).filter(Boolean);
  if (src.modifierGroupIds !== undefined && Array.isArray(src.modifierGroupIds)) {
    out.modifierGroupIds = src.modifierGroupIds.slice(0, 20).map(x => safeStr(x, 80)).filter(Boolean);
  }
  if (src.sizes !== undefined) {
    out.sizes = normalizeSizes(src.sizes, existing.price || 0);
    out.price = out.sizes[0] ? out.sizes[0].price : Math.max(0, safeNum(existing.price, 0));
  } else if (src.price !== undefined) {
    const p = Math.max(0, safeNum(src.price, NaN));
    if (!Number.isFinite(p)) return { error: 'Price must be a number.' };
    if (Array.isArray(existing.sizes) && existing.sizes.length === 1) {
      out.sizes = [{ ...existing.sizes[0], price: p }];
      out.price = p;
    } else if (!Array.isArray(existing.sizes) || existing.sizes.length === 0) {
      out.sizes = [{ id: 'regular', label: 'Regular', price: p }];
      out.price = p;
    } else {
      return { error: 'This item has multiple sizes. Edit sizes instead of base price.' };
    }
  }
  return { value: out };
}

function validateNewItem(body, restaurant) {
  const src = isObj(body) ? body : {};
  const name = safeStr(src.name, 120);
  if (!name) return { error: 'Item name is required.' };
  const categoryId = safeStr(src.categoryId, 80);
  const cat = (restaurant.categories || []).find(c => c.id === categoryId);
  const categoryName = safeStr(src.categoryName, 80) || (cat ? cat.name : categoryId || 'Menu');
  const sizes = normalizeSizes(src.sizes, src.price);
  const item = {
    id: safeStr(src.id, 80) || uid('item'),
    name,
    categoryId: categoryId || (cat ? cat.id : 'uncategorized'),
    categoryName,
    description: safeStr(src.description, 400),
    image: sanitizeImage(src.image),
    sizes,
    price: sizes[0] ? sizes[0].price : 0,
    available: src.available !== false,
    popular: !!src.popular,
    modifierGroupIds: Array.isArray(src.modifierGroupIds) ? src.modifierGroupIds.slice(0, 20).map(x => safeStr(x, 80)).filter(Boolean) : [],
    tags: Array.isArray(src.tags) ? src.tags.slice(0, 12).map(t => safeStr(t, 30)).filter(Boolean) : [categoryName].filter(Boolean)
  };
  return { value: item };
}
function parseOrderItems(bodyItems, r) {
  const out = [];
  const src = Array.isArray(bodyItems) ? bodyItems : [];
  if (src.length > 60) throw Object.assign(new Error('Too many cart lines.'), { status: 400 });
  for (const raw of src) {
    if (!isObj(raw)) throw Object.assign(new Error('Invalid cart item.'), { status: 400 });
    const type = raw.type === 'deal' ? 'deal' : 'item';
    if (type === 'deal') {
      const deal = (r.deals || []).find(d => d.id === safeStr(raw.id, 120) && d.active);
      if (!deal) throw Object.assign(new Error('Deal is unavailable.'), { status: 400 });
      const qty = Math.max(1, Math.min(99, safeInt(raw.qty, 1)));
      const unitPrice = Math.max(0, safeNum(deal.price, 0));
      out.push({ type:'deal', id: deal.id, name: deal.name, qty, unitPrice, modifiers: [], note: safeStr(raw.note, 180), lineTotal: unitPrice * qty, image: sanitizeImage(deal.image) });
    } else {
      const item = (r.items || []).find(i => i.id === safeStr(raw.id, 120) && i.available !== false);
      if (!item) throw Object.assign(new Error('Item is unavailable: ' + safeStr(raw.id, 40)), { status: 400 });
      const qty = Math.max(1, Math.min(99, safeInt(raw.qty, 1)));
      const sizes = Array.isArray(item.sizes) && item.sizes.length ? item.sizes : [{ id:'regular', label:'Regular', price: Math.max(0, safeNum(item.price, 0)) }];
      let size = null;
      const requestedSizeId = safeStr(raw.sizeId, 120);
      if (requestedSizeId) {
        size = sizes.find(s => s.id === requestedSizeId) || null;
        if (!size) throw Object.assign(new Error('Invalid size for item: ' + item.name), { status: 400 });
      } else {
        size = sizes.find(s => Number(s.price || 0) > 0) || sizes[0];
      }
      if (Number(size.price || 0) <= 0 && sizes.some(s => Number(s.price || 0) > 0)) {
        throw Object.assign(new Error('Selected size is unavailable for: ' + item.name), { status: 400 });
      }
      const allowedGroupIds = new Set(Array.isArray(item.modifierGroupIds) ? item.modifierGroupIds : []);
      const selectedByGroup = new Map();
      const rawMods = Array.isArray(raw.modifiers) ? raw.modifiers.slice(0, 30) : [];
      for (const m of rawMods) {
        if (!isObj(m)) continue;
        const groupId = safeStr(m.groupId, 80);
        const optionId = safeStr(m.optionId, 80);
        if (!groupId || !optionId) continue;
        if (!allowedGroupIds.has(groupId)) throw Object.assign(new Error('Invalid modifier group for ' + item.name), { status: 400 });
        const group = (r.modifierGroups || []).find(g => g.id === groupId);
        if (!group) throw Object.assign(new Error('Modifier group not found: ' + groupId), { status: 400 });
        const option = (group.options || []).find(o => o.id === optionId);
        if (!option) throw Object.assign(new Error('Invalid modifier option for ' + group.name), { status: 400 });
        const arr = selectedByGroup.get(groupId) || [];
        if (arr.some(x => x.optionId === optionId)) continue;
        arr.push({ groupId: group.id, groupName: group.name, optionId: option.id, optionName: option.name, price: Math.max(0, safeNum(option.price, 0)) });
        selectedByGroup.set(groupId, arr);
      }
      const selectedMods = [];
      for (const gid of allowedGroupIds) {
        const group = (r.modifierGroups || []).find(g => g.id === gid);
        if (!group) continue;
        const picks = selectedByGroup.get(gid) || [];
        if (group.type === 'single' && picks.length > 1) throw Object.assign(new Error('Only one option allowed for ' + group.name), { status: 400 });
        const min = Math.max(0, safeInt(group.min, group.required ? 1 : 0));
        const max = group.type === 'single' ? 1 : Math.max(min, safeInt(group.max, (group.options || []).length || min || 1));
        if (picks.length < min) throw Object.assign(new Error('Please select required option: ' + group.name), { status: 400 });
        if (picks.length > max) throw Object.assign(new Error('Too many options selected for ' + group.name), { status: 400 });
        for (const p of picks) selectedMods.push(p);
      }
      const modsTotal = selectedMods.reduce((s,m)=>s + Number(m.price||0), 0);
      const unitPrice = Math.max(0, safeNum(size.price, 0)) + modsTotal;
      out.push({
        type:'item', id:item.id, name:item.name, sizeId:size.id, sizeLabel:size.label,
        qty, basePrice: Math.max(0, safeNum(size.price, 0)), modifiers: selectedMods,
        note: safeStr(raw.note, 180), unitPrice, lineTotal: unitPrice * qty, image: sanitizeImage(item.image)
      });
    }
  }
  return out;
}

const VALID_TRANSITIONS = {
  placed: new Set(['accepted','preparing','cancelled']),
  accepted: new Set(['preparing','cancelled']),
  preparing: new Set(['ready','cancelled']),
  ready: new Set(['served','cancelled']),
  served: new Set(),
  cancelled: new Set()
};

function canTransition(from, to) {
  if (from === to) return true;
  const set = VALID_TRANSITIONS[from];
  return !!(set && set.has(to));
}

app.get('/login', (req, res) => {
  if (getSession(req)) return res.redirect(safeNext(req.query.next) || '/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
function safeNext(v) {
  const s = safeStr(v, 300);
  if (!s || !s.startsWith('/') || s.startsWith('//')) return '';
  return s;
}
app.post('/api/auth/login', loginLimiter, (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin password is not configured on server.' });
  const password = String((req.body && req.body.password) || '');
  if (!password || password.length > 200) return res.status(401).json({ error: 'Invalid password.' });
  const a = Buffer.from(password); const b = Buffer.from(ADMIN_PASSWORD);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) return res.status(401).json({ error: 'Invalid password.' });
  setSessionCookie(req, res);
  res.json({ ok: true, next: safeNext(req.body && req.body.next) || '/dashboard/blanco' });
});
app.post('/api/auth/logout', (req, res) => { clearSessionCookie(req, res); res.json({ ok: true }); });
app.get('/api/auth/me', (req, res) => {
  const s = getSession(req);
  res.json({ authenticated: !!s, role: s ? 'admin' : null });
});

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
  const code = String(req.params.code || '').toLowerCase();
  const table = (r.tables || []).find(t => String(t.code || '').toLowerCase() === code || String(t.id || '').toLowerCase() === code);
  if (!table || table.active === false) return res.status(404).json({ error: 'Table not found' });
  res.json({ restaurant: pubRestaurant(r), table: { id: table.id, label: table.label, code: table.code } });
});

app.get('/api/restaurants/:slug/orders/:orderId/status', (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const order = (db.orders || []).find(o => o.id === req.params.orderId && o.restaurantSlug === r.slug);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(toPublicOrderStatus(order));
});

app.post('/api/restaurants/:slug/orders', orderLimiter, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const result = await mutateDB(db => {
      const r = getRestaurant(db, slug);
      if (!r) { const e = new Error('Restaurant not found'); e.status = 404; throw e; }
      if (!r.ordering || r.ordering.enabled !== true) { const e = new Error('Ordering is currently unavailable.'); e.status = 400; throw e; }
      const code = safeStr(req.body && req.body.tableCode, 40).toLowerCase();
      const tableId = safeStr(req.body && req.body.tableId, 80);
      const table = (r.tables || []).find(t => (code && String(t.code || '').toLowerCase() === code) || (tableId && t.id === tableId));
      if (!table) { const e = new Error('Valid table is required.'); e.status = 400; throw e; }
      if (table.active === false) { const e = new Error('This table is not active.'); e.status = 400; throw e; }
      const items = parseOrderItems(req.body && req.body.items, r);
      if (!items.length) { const e = new Error('Cart is empty.'); e.status = 400; throw e; }
      const clientOrderId = safeStr(req.body && req.body.clientOrderId, 80);
      if (clientOrderId) {
        const existing = (db.orders || []).find(o => o.restaurantSlug === r.slug && o.clientOrderId === clientOrderId);
        if (existing) {
          const age = Date.now() - new Date(existing.createdAt || 0).getTime();
          if (age >= 0 && age < ORDER_IDEMPOTENCY_WINDOW_MS) return { order: existing, deduped: true };
        }
      }
      const totals = calcTotals(items, r.currency || 'PKR');
      const order = {
        id: uid('ord'), shortCode: nextOrderShortCode(db, r.slug),
        restaurantSlug: r.slug, restaurantName: r.name,
        tableId: table.id, tableLabel: table.label, tableCode: table.code,
        items, totals, subtotal: totals.subtotal, total: totals.total, currency: totals.currency,
        customer: { name: safeStr(req.body && req.body.customerName, 60), phone: safeStr(req.body && req.body.customerPhone, 40) },
        note: safeStr(req.body && req.body.note, 240), status: 'placed', paymentMethod: 'pay-at-counter',
        clientOrderId: clientOrderId || null, createdAt: nowIso(), updatedAt: nowIso()
      };
      db.orders = Array.isArray(db.orders) ? db.orders : [];
      db.orders.unshift(order);
      return { order, deduped: false };
    });
    if (!result.deduped) emitOrderNew(slug, toPublicOrder(result.order));
    res.status(result.deduped ? 200 : 201).json(toPublicOrder(result.order));
  } catch (err) { next(err); }
});

app.get('/api/restaurants/:slug/orders', requireAdminApi, (req, res) => {
  const db = readDB();
  const r = getRestaurant(db, req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const status = safeStr(req.query.status, 30);
  let orders = (db.orders || []).filter(o => o.restaurantSlug === r.slug);
  if (status) orders = orders.filter(o => o.status === status);
  res.json(orders.slice(0, 200).map(toPublicOrder));
});

app.patch('/api/restaurants/:slug/orders/:orderId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const orderId = String(req.params.orderId || '');
    const requested = safeStr(req.body && req.body.status, 30);
    const result = await mutateDB(db => {
      const r = getRestaurant(db, slug);
      if (!r) { const e = new Error('Restaurant not found'); e.status = 404; throw e; }
      const order = (db.orders || []).find(o => o.id === orderId && o.restaurantSlug === r.slug);
      if (!order) { const e = new Error('Order not found'); e.status = 404; throw e; }
      if (requested) {
        const allowed = ['placed','accepted','preparing','ready','served','cancelled'];
        if (!allowed.includes(requested)) { const e = new Error('Invalid status.'); e.status = 400; throw e; }
        if (!canTransition(order.status, requested)) { const e = new Error('Invalid status transition: '+order.status+' -> '+requested); e.status = 400; throw e; }
        order.status = requested;
      }
      order.updatedAt = nowIso();
      return toPublicOrder(order);
    });
    emitOrderUpdated(slug, result);
    res.json(result);
  } catch (err) { next(err); }
});

// ---------- Admin API ----------
function adminRestaurant(db, slug) {
  const r = getRestaurant(db, slug);
  if (!r) { const e = new Error('Restaurant not found'); e.status = 404; throw e; }
  return r;
}

app.get('/api/admin/restaurants/:slug', requireAdminApi, (req, res) => {
  const db = readDB();
  res.json(adminRestaurant(db, req.params.slug));
});

app.patch('/api/admin/restaurants/:slug', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const patch = validateRestaurantPatch(req.body);
    const out = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      Object.assign(r, patch);
      return r;
    });
    emitMenuUpdated(slug);
    res.json(out);
  } catch (err) { next(err); }
});

app.post('/api/admin/restaurants/:slug/items', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const validated = validateNewItem(req.body, r);
      if (validated.error) { const e = new Error(validated.error); e.status = 400; throw e; }
      if ((r.items || []).some(i => i.id === validated.value.id)) { const e = new Error('Item id already exists.'); e.status = 409; throw e; }
      r.items = Array.isArray(r.items) ? r.items : [];
      r.items.push(validated.value);
      return validated.value;
    });
    emitMenuUpdated(slug);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

app.patch('/api/admin/restaurants/:slug/items/:itemId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const itemId = String(req.params.itemId || '');
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const item = (r.items || []).find(i => i.id === itemId);
      if (!item) { const e = new Error('Item not found'); e.status = 404; throw e; }
      const body = isObj(req.body) ? { ...req.body } : {};
      delete body.id;
      const validated = validateItemPatch(body, item);
      if (validated.error) { const e = new Error(validated.error); e.status = 400; throw e; }
      Object.assign(item, validated.value);
      return item;
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.delete('/api/admin/restaurants/:slug/items/:itemId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const itemId = String(req.params.itemId || '');
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const before = (r.items || []).length;
      r.items = (r.items || []).filter(i => i.id !== itemId);
      if (r.items.length === before) { const e = new Error('Item not found'); e.status = 404; throw e; }
      return { ok: true };
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.post('/api/admin/restaurants/:slug/categories', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const name = safeStr(req.body && req.body.name, 60);
      if (!name) { const e = new Error('Category name is required.'); e.status = 400; throw e; }
      const cat = { id: safeStr(req.body && req.body.id, 80) || uid('cat'), name, active: true, sort: Math.max(0, safeInt(req.body && req.body.sort, 20)) };
      r.categories = Array.isArray(r.categories) ? r.categories : [];
      r.categories.push(cat);
      return cat;
    });
    emitMenuUpdated(slug);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

app.patch('/api/admin/restaurants/:slug/categories/:catId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const catId = String(req.params.catId || '');
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const cat = (r.categories || []).find(c => c.id === catId);
      if (!cat) { const e = new Error('Category not found'); e.status = 404; throw e; }
      if (req.body && req.body.active !== undefined) cat.active = !!req.body.active;
      if (req.body && req.body.sort !== undefined) cat.sort = Math.max(0, safeInt(req.body.sort, 0));
      if (req.body && req.body.name !== undefined) cat.name = safeStr(req.body.name, 60) || cat.name;
      return cat;
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.post('/api/admin/restaurants/:slug/deals', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const validated = validateDealInput(req.body);
    if (validated.error) { const e = new Error(validated.error); e.status = 400; throw e; }
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const deal = { id: uid('deal'), active: true, ...validated.value };
      r.deals = Array.isArray(r.deals) ? r.deals : [];
      r.deals.push(deal);
      return deal;
    });
    emitMenuUpdated(slug);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

app.patch('/api/admin/restaurants/:slug/deals/:dealId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const dealId = String(req.params.dealId || '');
    const validated = validateDealInput(req.body, { partial: true });
    if (validated.error) { const e = new Error(validated.error); e.status = 400; throw e; }
    const body = { ...validated.value };
    delete body.id;
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const deal = (r.deals || []).find(d => d.id === dealId);
      if (!deal) { const e = new Error('Deal not found'); e.status = 404; throw e; }
      Object.assign(deal, body);
      if (body.originalPrice === undefined && req.body.originalPrice === null) delete deal.originalPrice;
      return deal;
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.delete('/api/admin/restaurants/:slug/deals/:dealId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const dealId = String(req.params.dealId || '');
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const before = (r.deals || []).length;
      r.deals = (r.deals || []).filter(d => d.id !== dealId);
      if (r.deals.length === before) { const e = new Error('Deal not found'); e.status = 404; throw e; }
      return { ok: true };
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.post('/api/admin/restaurants/:slug/tables', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const n = nextTableNumber(r);
      const table = {
        id: safeStr(req.body && req.body.id, 80) || uid('tbl'),
        label: safeStr(req.body && req.body.label, 60) || ('Table ' + n),
        code: safeStr(req.body && req.body.code, 40) || ('T' + n),
        active: true
      };
      r.tables = Array.isArray(r.tables) ? r.tables : [];
      r.tables.push(table);
      return table;
    });
    emitMenuUpdated(slug);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

app.patch('/api/admin/restaurants/:slug/tables/:tableId', requireAdminApi, async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const tableId = String(req.params.tableId || '');
    const result = await mutateDB(db => {
      const r = adminRestaurant(db, slug);
      const table = (r.tables || []).find(t => t.id === tableId || String(t.code || '').toLowerCase() === tableId.toLowerCase());
      if (!table) { const e = new Error('Table not found'); e.status = 404; throw e; }
      if (req.body && req.body.label !== undefined) table.label = safeStr(req.body.label, 60) || table.label;
      if (req.body && req.body.code !== undefined) table.code = safeStr(req.body.code, 40) || table.code;
      if (req.body && req.body.active !== undefined) table.active = !!req.body.active;
      return table;
    });
    emitMenuUpdated(slug);
    res.json(result);
  } catch (err) { next(err); }
});

app.get('/api/admin/qr', requireAdminApi, async (req, res, next) => {
  try {
    const data = safeStr(req.query.data, 600);
    if (!data) { const e = new Error('QR data is required.'); e.status = 400; throw e; }
    const svg = await QRCode.toString(data, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').send(svg);
  } catch (err) { next(err); }
});

app.get('/api/admin/qr-url', requireAdminApi, (req, res) => {
  const slug = safeStr(req.query.slug, 80);
  const code = safeStr(req.query.code, 40);
  if (!slug || !code) return res.status(400).json({ error: 'slug and code are required.' });
  const base = getPublicBaseUrl(req);
  const localhostWarning = /localhost|127\.0\.0\.1/.test(base) && NODE_ENV === 'production';
  res.json({ url: base + '/q/' + encodeURIComponent(slug) + '/' + encodeURIComponent(code), base, localhostWarning });
});

// ---------- Socket.IO rooms ----------
function socketSession(socket) {
  const cookies = parseCookies({ headers: { cookie: socket.handshake.headers.cookie || '' } });
  return verifySession(cookies[SESSION_COOKIE]) || verifySession(socket.handshake.auth && socket.handshake.auth.token);
}

io.on('connection', (socket) => {
  socket.on('join:menu', ({ slug } = {}) => {
    const s = safeStr(slug, 80).toLowerCase();
    if (!s) return;
    const db = readDB();
    if (getRestaurant(db, s)) socket.join('menu:' + s);
  });
  socket.on('join:order', ({ orderId } = {}) => {
    const id = safeStr(orderId, 120);
    if (!id) return;
    const db = readDB();
    if ((db.orders || []).some(o => o.id === id)) socket.join('order:' + id);
  });
  socket.on('join:restaurant', ({ slug } = {}) => {
    const s = safeStr(slug, 80).toLowerCase();
    if (!s || !socketSession(socket)) return;
    const db = readDB();
    if (getRestaurant(db, s)) socket.join('rest:' + s);
  });
});

// ---------- Pages ----------
function sendFile(res, file) { res.sendFile(path.join(__dirname, 'public', file)); }
app.get('/q/:slug/:tableCode', (req, res) => sendFile(res, 'menu.html'));
app.get('/dashboard/:slug', requireAdminPage, (req, res) => sendFile(res, 'dashboard.html'));
app.get('/admin/:slug', requireAdminPage, (req, res) => sendFile(res, 'admin.html'));
app.get('/logout', (req, res) => { clearSessionCookie(req, res); res.redirect('/login'); });
app.get('/', (req, res) => res.redirect('/q/blanco/T1'));

// ---------- Error handling ----------
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.status(404).send('Not found');
});
app.use((err, req, res, _next) => {
  const status = Number(err.status || err.statusCode || 500);
  if (status >= 500) console.error('[error]', err);
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: status >= 500 ? 'Internal server error' : String(err.message || 'Request failed') });
  res.status(status).send(String(err.message || 'Error'));
});

server.listen(PORT, () => {
  console.log('QR menu system listening on http://localhost:' + PORT);
  if (NODE_ENV !== 'production' && !process.env.ADMIN_PASSWORD) console.warn('[startup] Admin password is not set. Set ADMIN_PASSWORD to use /admin and /dashboard.');
});
