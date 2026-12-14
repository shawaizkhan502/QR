const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'data', 'db.json');

function readDB() {
  if (!fs.existsSync(DB_PATH)) {
    const init = { restaurants: {}, orders: [] };
    fs.writeFileSync(DB_PATH, JSON.stringify(init, null, 2));
    return init;
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function writeDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function uid(prefix = 'id') {
  return prefix + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function slugify(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function getRestaurant(db, slug) {
  return db.restaurants[String(slug || '').toLowerCase()] || null;
}

function ensureRestaurant(db, slug) {
  const r = getRestaurant(db, slug);
  if (!r) throw new Error('Restaurant not found');
  return r;
}

module.exports = { readDB, writeDB, uid, slugify, getRestaurant, ensureRestaurant, DB_PATH };
