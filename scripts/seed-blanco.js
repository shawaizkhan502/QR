const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const { mutateDB, slugify } = require('../store');

function money(n) { return Number(n || 0); }

function loadBlancoMenu() {
  const configured = String(process.env.MENU_DATA_PATH || '').trim();
  const src = configured
    ? path.resolve(__dirname, '..', configured)
    : path.join(__dirname, '..', '..', 'Craving spot', 'js', 'menu-data.js');
  if (!fs.existsSync(src)) {
    throw new Error('Menu data not found: ' + src + '. Set MENU_DATA_PATH in .env to your menu-data.js file.');
  }
  const code = fs.readFileSync(src, 'utf8');
  const sandbox = { window: {} };
  Function('window', code)(sandbox.window);
  if (!sandbox.window.BLANCO_MENU) throw new Error('BLANCO_MENU not found in ' + src);
  return sandbox.window.BLANCO_MENU;
}

function build() {
  const menu = loadBlancoMenu();
  const catMap = Object.fromEntries(menu.categories.map(c => [c.id, c.name]));
  const modGroups = [
    { id: 'mg_sweet', name: 'Sweetness level', type: 'single', required: false, min: 0, max: 1, options: [
      { id: 'mo_less_sugar', name: 'Less sugar', price: 0 },
      { id: 'mo_normal_sugar', name: 'Normal sweetness', price: 0 },
      { id: 'mo_extra_sweet', name: 'Extra sweet', price: 0 }
    ] },
    { id: 'mg_spice', name: 'Spice level', type: 'single', required: false, min: 0, max: 1, options: [
      { id: 'mo_mild', name: 'Mild', price: 0 },
      { id: 'mo_medium', name: 'Medium', price: 0 },
      { id: 'mo_spicy', name: 'Spicy', price: 0 }
    ] },
    { id: 'mg_extras', name: 'Add-ons', type: 'multi', required: false, min: 0, max: 3, options: [
      { id: 'mo_extra_cheese', name: 'Extra cheese', price: 150 },
      { id: 'mo_extra_sauce', name: 'Extra sauce', price: 50 },
      { id: 'mo_whipped_cream', name: 'Whipped cream', price: 100 }
    ] },
    { id: 'mg_notes', name: 'Prep note (kitchen)', type: 'single', required: false, min: 0, max: 1, options: [
      { id: 'mo_no_onion', name: 'No onion', price: 0 },
      { id: 'mo_no_mayo', name: 'No mayo', price: 0 },
      { id: 'mo_well_done', name: 'Well done', price: 0 }
    ] }
  ];

  const items = menu.items.map((it, idx) => {
    const id = it.id ? String(it.id) : slugify(it.cat + '-' + it.name + '-' + idx);
    const sizes = Array.isArray(it.sizes) && it.sizes.length
      ? it.sizes.map((s, i) => ({ id: slugify(id + '-' + s[0] + '-' + i), label: s[0], price: money(s[1]) }))
      : [{ id: slugify(id + '-regular'), label: 'Regular', price: money(it.price) }];
    const cat = it.cat;
    const groupIds = [];
    if (['cakes', 'desserts', 'cupcakes'].includes(cat)) groupIds.push('mg_sweet');
    if (['burgers', 'sandwiches', 'pizza', 'fries'].includes(cat)) groupIds.push('mg_spice', 'mg_notes', 'mg_extras');
    if (['desserts', 'cupcakes', 'cakes', 'pastries'].includes(cat)) groupIds.push('mg_extras');
    const image = it.img ? ('/assets/images/' + String(it.img).replace(/^.*\//, '')) : '';
    return {
      id,
      name: it.name,
      categoryId: cat,
      categoryName: catMap[cat] || cat,
      description: it.sizes ? `Available sizes: ${it.sizes.map(s => s[0]).join(', ')}` : 'Freshly prepared at Blanco Bake Shop.',
      image,
      sizes,
      price: sizes[0].price,
      available: true,
      popular: cat === 'specials',
      modifierGroupIds: groupIds,
      tags: [catMap[cat] || cat]
    };
  });

  const categories = menu.categories.map((c, idx) => ({
    id: c.id, name: c.name, note: c.note || '', sort: idx + 1, active: true
  }));

  const deals = [
    { id: 'deal_dream_combo', name: 'Dream Cake Slice + Drink', description: 'A sweet combo for one. Perfect after-meal treat.', type: 'bundle', price: 750, originalPrice: 900, image: '/assets/images/menu/dream-cake.jpg', active: true, schedule: 'All day', itemsLabel: 'Dream Cake slice + cold drink', tags: ['Deal', 'Popular'] },
    { id: 'deal_burger_fries', name: 'Burger & Fries Deal', description: 'Any classic burger vibe with loaded fries energy. Great value.', type: 'combo', price: 990, originalPrice: 1150, image: '/assets/images/menu/zinger-burger.jpg', active: true, schedule: '12:00 PM - 11:00 PM', itemsLabel: 'Zinger burger + fries + dip', tags: ['Combo'] },
    { id: 'deal_family_tea', name: 'Family Tea Time', description: 'Tea-time box for sharing with friends/family.', type: 'bundle', price: 1450, originalPrice: 1700, image: '/assets/images/menu/chicken-pattie.jpg', active: true, schedule: '3:00 PM - 8:00 PM', itemsLabel: 'Patties + pastries assortment + tea cake slices', tags: ['Family'] }
  ];

  const tables = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + (i + 1), label: 'Table ' + (i + 1), code: 'T' + (i + 1), active: true
  }));

  const restaurant = {
    slug: 'blanco',
    name: 'Blanco Bake Shop',
    tagline: 'Baked with feeling',
    type: 'Bakery & Cafe',
    currency: 'PKR',
    phone: '+92 332 3861111',
    whatsapp: '923323861111',
    address: 'Wah Cantt & Rawalpindi',
    theme: { accent: '#E57A2C', bg: '#F7F1EA' },
    logoText: 'BLANCO',
    about: 'Fresh cakes, bakes and bites. Scan, order from your table, and we’ll take care of the rest.',
    ordering: { enabled: true, mode: 'pay-at-counter', acceptNotes: true, serviceChargePercent: 0, taxPercent: 0 },
    categories,
    modifierGroups: modGroups,
    items,
    deals,
    tables,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const resetOrders = process.argv.includes('--reset-orders');
  mutateDB(db => {
    db.restaurants = db.restaurants && typeof db.restaurants === 'object' ? db.restaurants : {};
    db.restaurants.blanco = restaurant;
    if (!Array.isArray(db.orders)) db.orders = [];
    if (resetOrders) db.orders = [];
    return { items: items.length, categories: categories.length, deals: deals.length, tables: tables.length, keptOrders: db.orders.length };
  }).then(({ items: nItems, categories: nCats, deals: nDeals, tables: nTables, keptOrders }) => {
    console.log(`Seeded blanco: ${nItems} items, ${nCats} categories, ${nDeals} deals, ${nTables} tables. Kept ${keptOrders} existing orders.`);
    if (!resetOrders) console.log('Tip: pass --reset-orders only if you intentionally want to clear orders.');
  }).catch(err => { console.error(err.message); process.exitCode = 1; });
}

build();
