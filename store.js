const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(DATA_DIR, 'db.json');
const TMP_PATH = DB_PATH + '.tmp';
const BACKUP_PATH = path.join(path.dirname(DB_PATH), 'db.backup.json');

let writeQueue = Promise.resolve();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function emptyDB() {
  return { restaurants: {}, orders: [], meta: { counters: {} } };
}

function normalizeDB(db) {
  const base = emptyDB();
  if (!db || typeof db !== 'object') return base;
  db.restaurants = db.restaurants && typeof db.restaurants === 'object' ? db.restaurants : {};
  db.orders = Array.isArray(db.orders) ? db.orders : [];
  db.meta = db.meta && typeof db.meta === 'object' ? db.meta : { counters: {} };
  db.meta.counters = db.meta.counters && typeof db.meta.counters === 'object' ? db.meta.counters : {};
  return db;
}

function readDB() {
  ensureDataDir();
  if (!fs.existsSync(DB_PATH)) {
    if (fs.existsSync(BACKUP_PATH)) {
      try {
        const backup = JSON.parse(fs.readFileSync(BACKUP_PATH, 'utf8'));
        const db = normalizeDB(backup);
        fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
        console.error('[store] Restored db.json from backup.');
        return db;
      } catch (e) {
        console.error('[store] Backup restore failed:', e.message);
      }
    }
    const init = emptyDB();
    fs.writeFileSync(DB_PATH, JSON.stringify(init, null, 2));
    return init;
  }
  try {
    return normalizeDB(JSON.parse(fs.readFileSync(DB_PATH, 'utf8')));
  } catch (e) {
    console.error('[store] db.json is corrupt:', e.message);
    if (fs.existsSync(BACKUP_PATH)) {
      try {
        const backup = normalizeDB(JSON.parse(fs.readFileSync(BACKUP_PATH, 'utf8')));
        fs.writeFileSync(DB_PATH, JSON.stringify(backup, null, 2));
        console.error('[store] Recovered db.json from backup.');
        return backup;
      } catch (e2) {
        console.error('[store] Backup recovery failed:', e2.message);
      }
    }
    const init = emptyDB();
    fs.writeFileSync(DB_PATH, JSON.stringify(init, null, 2));
    console.error('[store] Reinitialized empty db.json after corruption.');
    return init;
  }
}

function writeDB(db) {
  ensureDataDir();
  const normalized = normalizeDB(db);
  const payload = JSON.stringify(normalized, null, 2);
  // rolling backup of previous good file
  if (fs.existsSync(DB_PATH)) {
    try { fs.copyFileSync(DB_PATH, BACKUP_PATH); } catch (e) { console.error('[store] backup copy failed:', e.message); }
  }
  fs.writeFileSync(TMP_PATH, payload);
  fs.renameSync(TMP_PATH, DB_PATH);
  return normalized;
}

function mutateDB(mutator) {
  // Serialize mutations to avoid concurrent clobbering.
  const run = writeQueue.then(() => {
    const db = readDB();
    const result = mutator(db);
    writeDB(db);
    return result;
  });
  // Keep queue alive even after errors.
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

function uid(prefix = 'id') {
  return prefix + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

function slugify(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function getRestaurant(db, slug) {
  return db.restaurants[String(slug || '').toLowerCase()] || null;
}

function ensureRestaurant(db, slug) {
  const r = getRestaurant(db, slug);
  if (!r) {
    const err = new Error('Restaurant not found');
    err.status = 404;
    throw err;
  }
  return r;
}

function nextTableNumber(restaurant) {
  const nums = (restaurant.tables || []).map(t => {
    const m = String(t.code || t.label || '').match(/(\d+)/);
    return m ? Number(m[1]) : 0;
  });
  return (nums.length ? Math.max(...nums) : 0) + 1;
}

function nextOrderShortCode(db, restaurantSlug) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const key = `${String(restaurantSlug || 'rest').toLowerCase()}_${day}`;
  db.meta = db.meta && typeof db.meta === 'object' ? db.meta : { counters: {} };
  db.meta.counters = db.meta.counters && typeof db.meta.counters === 'object' ? db.meta.counters : {};
  const n = Number(db.meta.counters[key] || 0) + 1;
  db.meta.counters[key] = n;
  const prefix = String(restaurantSlug || 'R').slice(0, 2).toUpperCase();
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

module.exports = { readDB, writeDB, mutateDB, uid, slugify, getRestaurant, ensureRestaurant, nextTableNumber, nextOrderShortCode, DB_PATH, BACKUP_PATH };
