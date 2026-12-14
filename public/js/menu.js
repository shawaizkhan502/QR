(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-PK');
  const esc = (s='') => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));

  const pathParts = location.pathname.split('/').filter(Boolean); // q/:slug/:tableCode
  const slug = pathParts[1] || 'blanco';
  const tableCode = pathParts[2] || 'T1';

  let restaurant = null;
  let table = null;
  let activeCategory = 'all';
  let search = '';
  let cart = [];
  let modalItem = null;
  let modalKind = 'item'; // 'item' | 'deal'
  let modalState = { sizeId: null, mods: {}, qty: 1, note: '' };
  let lastOrderId = null;
  const socket = (window.io ? io() : null);

  async function api(url, opts={}) {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await res.json().catch(()=> ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function loadCart() {
    try { cart = JSON.parse(localStorage.getItem(`qr_cart_${slug}_${tableCode}`) || '[]'); } catch { cart = []; }
  }
  function saveCart() { localStorage.setItem(`qr_cart_${slug}_${tableCode}`, JSON.stringify(cart)); }

  function cartCount() { return cart.reduce((s,i)=>s+i.qty,0); }
  function cartTotal() { return cart.reduce((s,i)=>s + i.unitPrice*i.qty,0); }

  function setNotice(msg, show=true) {
    const el = $('#notice'); el.style.display = show ? 'block' : 'none'; el.textContent = msg;
  }

  function renderHeader() {
    $('#restName').textContent = restaurant.name;
    $('#restMeta').textContent = `${restaurant.type || 'Restaurant'} • ${restaurant.address || ''} • Pay at counter`;
    $('#brandMark').textContent = (restaurant.logoText || restaurant.name || 'R').trim().charAt(0).toUpperCase();
    $('#tableLabel').textContent = table.label;
    $('#confirmTable').textContent = table.label;
    document.title = `${restaurant.name} | ${table.label} | QR Menu`;
  }

  function categories() {
    return [{id:'all', name:'All'}, ...(restaurant.categories||[])];
  }

  function renderChips() {
    $('#categoryChips').innerHTML = categories().map(c => `<button class="chip ${activeCategory===c.id?'active':''}" data-cat="${esc(c.id)}">${esc(c.name)}</button>`).join('');
    $$('#categoryChips .chip').forEach(btn => btn.addEventListener('click', () => {
      activeCategory = btn.dataset.cat;
      renderChips(); renderMenu();
    }));
  }

  function visibleItems() {
    const q = search.trim().toLowerCase();
    return (restaurant.items||[]).filter(it => {
      const inCat = activeCategory === 'all' || it.categoryId === activeCategory;
      const hay = `${it.name} ${it.description||''} ${it.categoryName||''} ${(it.tags||[]).join(' ')}`.toLowerCase();
      const inSearch = !q || hay.includes(q);
      return inCat && inSearch;
    });
  }

  function renderDeals() {
    const deals = (restaurant.deals||[]).filter(d=>d.active);
    $('#dealsSection').style.display = deals.length ? 'block' : 'none';
    $('#dealsGrid').innerHTML = deals.map(d => `
      <article class="deal-card deal-card-clickable" data-open-deal-card="${esc(d.id)}" tabindex="0" role="button" aria-label="View details for ${esc(d.name)}">
        <img src="${esc(d.image || '/assets/images/menu/brownie.jpg')}" alt="${esc(d.name)}" loading="lazy" onerror="this.style.display='none'">
        <div class="deal-body">
          <div class="badge">${esc(d.type === 'combo' ? 'Combo' : 'Deal')}</div>
          <h3 style="margin-top:8px">${esc(d.name)}</h3>
          <p>${esc(d.description || '')}</p>
          <div class="deal-meta">
            <div class="price">${money(d.price)} ${d.originalPrice?`<s>${money(d.originalPrice)}</s>`:''}</div>
            <button class="btn btn-primary btn-sm" type="button" data-open-deal="${esc(d.id)}">View / Add</button>
          </div>
          <div class="muted" style="font-size:.74rem;margin-top:8px">${esc(d.itemsLabel || '')}${d.schedule?` • ${esc(d.schedule)}`:''}</div>
        </div>
      </article>`).join('');
    // click handlers are delegated in bind()
  }

  function displayPrice(it) {
    const sizes = Array.isArray(it.sizes) ? it.sizes : [];
    const priced = sizes.map(s=>Number(s.price||0)).filter(n=>n>0);
    if (priced.length) {
      const min = Math.min(...priced);
      const max = Math.max(...priced);
      if (sizes.length > 1) return (min===max ? money(min) : ('From ' + money(min)));
      return money(min);
    }
    return money(it.price || 0);
  }

  function hasSelectableSizes(it){
    return Array.isArray(it.sizes) && it.sizes.length > 1;
  }

  function renderMenu() {
    const items = visibleItems();
    $('#itemCount').textContent = `${items.length} item${items.length===1?'':'s'}`;
    $('#emptyState').style.display = items.length ? 'none' : 'block';
    $('#menuGrid').innerHTML = items.map(it => `
      <article class="item-card item-card-clickable" data-open-card="${esc(it.id)}" tabindex="0" role="button" aria-label="View details for ${esc(it.name)}">
        <div class="item-media">
          <img src="${esc(it.image || '/assets/images/menu/brownie.jpg')}" alt="${esc(it.name)}" loading="lazy" onerror="this.style.background='#efe3d8';this.style.height='170px'">
          ${it.popular ? '<span class="item-badge">Popular</span>' : ''}
        </div>
        <div class="item-body">
          <div class="item-top">
            <h3>${esc(it.name)}</h3>
            <div class="price">${displayPrice(it)}</div>
          </div>
          <p class="item-desc">${esc(it.description || 'Tap to view details and options.')}</p>
          <div class="item-meta">
            <span class="tag">${esc(it.categoryName || 'Menu')}</span>
            ${hasSelectableSizes(it) ? '<span class="tag tag-soft">Size options</span>' : '<span class="tag tag-soft">Customizable</span>'}
          </div>
          <div class="item-foot">
            <span class="muted" style="font-size:.78rem">${hasSelectableSizes(it) ? 'Choose size / options' : 'View details & add-ons'}</span>
            <button class="btn btn-primary btn-sm" data-open="${esc(it.id)}" type="button">View / Add</button>
          </div>
        </div>
      </article>`).join('');
  }

  function defaultSizeId(item){
    const sizes = Array.isArray(item.sizes) ? item.sizes : [];
    const firstPriced = sizes.find(s => Number(s.price || 0) > 0);
    return (firstPriced || sizes[0] || {id:null}).id;
  }

  function openItemModal(item) {
    modalItem = item;
    modalKind = 'item';
    modalState = { sizeId: defaultSizeId(item), mods: {}, qty: 1, note: '' };
    $('#modalHelp').textContent = 'Select size/portion and add-ons where available, then add to cart.';
    $('#noteLabel').textContent = 'Item note (optional)';
    $('#modalNote').placeholder = 'e.g. no mayo, extra crispy';
    $('#modalImg').src = item.image || '/assets/images/menu/brownie.jpg';
    $('#modalImg').alt = item.name;
    $('#modalImg').onerror = function(){ this.style.background='#efe3d8'; this.style.objectFit='contain'; };
    $('#modalCat').textContent = item.categoryName || 'Menu';
    $('#modalName').textContent = item.name;
    $('#modalDesc').textContent = item.description || 'Choose your preferred size and options, then add it to your order.';
    $('#modalNote').value = '';
    $('#qtyVal').textContent = '1';
    renderModalOptions();
    const modal = $('#itemModal');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden','false');
    const card = modal.querySelector('.modal-card');
    if (card) card.scrollTop = 0;
    syncBodyScroll();
  }

  function openDealModal(deal) {
    modalItem = deal;
    modalKind = 'deal';
    modalState = { sizeId: null, mods: {}, qty: 1, note: '' };
    $('#modalHelp').textContent = 'Review what is included, add a note if needed, then add it to your cart.';
    $('#noteLabel').textContent = 'Deal note (optional)';
    $('#modalNote').placeholder = 'e.g. no ice, extra dip, swap drink';
    $('#modalImg').src = deal.image || '/assets/images/menu/brownie.jpg';
    $('#modalImg').alt = deal.name;
    $('#modalImg').onerror = function(){ this.style.background='#efe3d8'; this.style.objectFit='contain'; };
    $('#modalCat').textContent = deal.type === 'combo' ? 'Combo' : 'Deal';
    $('#modalName').textContent = deal.name;
    $('#modalDesc').textContent = deal.description || 'A special combo available at your table.';
    $('#modalNote').value = '';
    $('#qtyVal').textContent = '1';
    renderModalOptions();
    const modal = $('#itemModal');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden','false');
    const card = modal.querySelector('.modal-card');
    if (card) card.scrollTop = 0;
    syncBodyScroll();
  }

  function closeModal() {
    $('#itemModal').classList.remove('open');
    $('#itemModal').setAttribute('aria-hidden','true');
    modalItem = null;
    syncBodyScroll();
  }

  function getGroup(groupId){ return (restaurant.modifierGroups||[]).find(g=>g.id===groupId); }

  function currentUnitPrice() {
    if (!modalItem) return 0;
    if (modalKind === 'deal') return Number(modalItem.price || 0);
    const size = (modalItem.sizes||[]).find(s=>s.id===modalState.sizeId) || (modalItem.sizes||[])[0];
    let p = Number(size ? size.price : (modalItem.price||0));
    for (const gid of Object.keys(modalState.mods)) {
      const g = getGroup(gid);
      for (const oid of (modalState.mods[gid]||[])) {
        const opt = g && (g.options||[]).find(o=>o.id===oid);
        if (opt) p += Number(opt.price||0);
      }
    }
    return p;
  }

  function renderModalOptions() {
    if (!modalItem) return;

    if (modalKind === 'deal') {
      const included = String(modalItem.itemsLabel || '')
        .split(/\s*\+\s*|\s*,\s*/)
        .map(x => x.trim())
        .filter(Boolean);
      $('#modalOptions').innerHTML = `
        <div class="opt-group">
          <h3>What's included</h3>
          <p class="hint">${included.length ? 'Everything below is part of this deal.' : 'See the description above for what is included.'}</p>
          ${included.length ? `<div class="deal-includes">${included.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="opt-group">
          <h3>Deal price</h3>
          <div class="price">${money(modalItem.price)} ${modalItem.originalPrice ? `<s>${money(modalItem.originalPrice)}</s>` : ''}</div>
          ${modalItem.schedule ? `<p class="hint" style="margin-top:8px">Available: ${esc(modalItem.schedule)}</p>` : ''}
        </div>`;
      updateModalPrice();
      return;
    }

    let html = '';
    const sizes = Array.isArray(modalItem.sizes) ? modalItem.sizes : [];
    if (sizes.length > 1) {
      html += `<div class="opt-group"><h3>Choose size / portion</h3><p class="hint">Select one option (e.g. 1 pound, 2 pound, regular, large).</p><div class="opts opts-sizes">` +
        sizes.map(s => {
          const p = Number(s.price || 0);
          const unavailable = p <= 0;
          const selected = modalState.sizeId===s.id;
          return `<button type="button" class="opt opt-size ${selected?'selected':''} ${unavailable?'is-unavailable':''}" data-size="${esc(s.id)}" ${unavailable?'disabled':''} aria-pressed="${selected?'true':'false'}">
            <span class="opt-label">${esc(s.label)}</span>
            <small class="opt-price">${unavailable ? 'Unavailable' : money(p)}</small>
          </button>`;
        }).join('') +
        `</div></div>`;
    } else if (sizes.length === 1) {
      html += `<div class="opt-group"><h3>Price</h3><p class="hint">${esc(sizes[0].label)} - ${money(sizes[0].price)}</p></div>`;
    }
    for (const gid of (modalItem.modifierGroupIds||[])) {
      const g = getGroup(gid); if (!g) continue;
      const multi = g.type === 'multi';
      html += `<div class="opt-group"><h3>${esc(g.name)}</h3><p class="hint">${multi ? 'Choose any (optional).' : 'Choose one (optional).'}</p><div class="opts">` +
        (g.options||[]).map(o => {
          const selected = (modalState.mods[gid]||[]).includes(o.id);
          return `<button type="button" class="opt ${selected?'selected':''}" data-group="${esc(gid)}" data-opt="${esc(o.id)}" data-multi="${multi?'1':'0'}">${esc(o.name)} ${o.price?`<small>+${money(o.price)}</small>`:''}</button>`;
        }).join('') + `</div></div>`;
    }
    $('#modalOptions').innerHTML = html;
    $$('#modalOptions [data-size]').forEach(btn=>btn.addEventListener('click', ()=>{ modalState.sizeId = btn.dataset.size; renderModalOptions(); updateModalPrice(); }));
    $$('#modalOptions [data-opt]').forEach(btn=>btn.addEventListener('click', ()=>{
      const gid = btn.dataset.group; const oid = btn.dataset.opt; const multi = btn.dataset.multi === '1';
      const arr = modalState.mods[gid] ? [...modalState.mods[gid]] : [];
      const idx = arr.indexOf(oid);
      if (multi) {
        if (idx >= 0) arr.splice(idx,1); else arr.push(oid);
        modalState.mods[gid] = arr;
      } else {
        modalState.mods[gid] = idx >= 0 ? [] : [oid]; // toggle off if same
      }
      renderModalOptions(); updateModalPrice();
    }));
    updateModalPrice();
  }

  function updateModalPrice() {
    const total = currentUnitPrice() * modalState.qty;
    const btn = $('#addToCartBtn');
    if (modalKind === 'deal') {
      btn.disabled = false;
      btn.textContent = `Add deal - ${money(total)}`;
      return;
    }
    const size = (modalItem && (modalItem.sizes||[]).find(s=>s.id===modalState.sizeId)) || (modalItem && (modalItem.sizes||[])[0]);
    const invalid = !size || Number(size.price||0) <= 0;
    btn.disabled = !!invalid;
    btn.textContent = invalid ? 'Select an available size' : `Add to cart - ${money(total)}`;
  }

  function addDealToCart(deal) {
    const key = `deal:${deal.id}`;
    const existing = cart.find(c => c.key === key);
    if (existing) existing.qty += 1;
    else cart.push({ key, type:'deal', id: deal.id, name: deal.name, qty:1, unitPrice: Number(deal.price||0), sizeLabel:'Deal', modifiers:[], note:'', image: deal.image||'' });
    saveCart(); renderCart();
    pulseCartBar();
  }

  function addCurrentItemToCart() {
    if (!modalItem) return;
    if (modalKind === 'deal') {
      const note = ($('#modalNote').value || '').trim().slice(0,120);
      const sig = JSON.stringify({ type:'deal', id:modalItem.id, note });
      const existing = cart.find(c => c.sig === sig);
      if (existing) existing.qty += modalState.qty;
      else cart.push({
        key: 'd_' + Math.random().toString(36).slice(2,9),
        sig,
        type:'deal', id: modalItem.id, name: modalItem.name,
        sizeLabel: modalItem.type === 'combo' ? 'Combo' : 'Deal',
        qty: modalState.qty, unitPrice: Number(modalItem.price||0),
        modifiers: [], note, image: modalItem.image||''
      });
      saveCart(); renderCart(); closeModal(); pulseCartBar();
      return;
    }
    const size = (modalItem.sizes||[]).find(s=>s.id===modalState.sizeId) || (modalItem.sizes||[])[0] || {id:'regular',label:'Regular',price:modalItem.price||0};
    const mods = [];
    for (const gid of Object.keys(modalState.mods)) {
      const g = getGroup(gid);
      for (const oid of (modalState.mods[gid]||[])) {
        const opt = g && (g.options||[]).find(o=>o.id===oid);
        if (opt) mods.push({ groupId:g.id, groupName:g.name, optionId:opt.id, optionName:opt.name, price:Number(opt.price||0) });
      }
    }
    const unitPrice = currentUnitPrice();
    const note = ($('#modalNote').value || '').trim().slice(0,120);
    // merge identical lines
    const sig = JSON.stringify({id:modalItem.id,sizeId:size.id,mods:mods.map(m=>m.optionId).sort(),note});
    const existing = cart.find(c=>c.sig===sig);
    if (existing) existing.qty += modalState.qty;
    else cart.push({
      key: 'i_' + Math.random().toString(36).slice(2,9),
      sig,
      type:'item', id: modalItem.id, name: modalItem.name, sizeId: size.id, sizeLabel: size.label,
      qty: modalState.qty, basePrice: Number(size.price||0), modifiers: mods, note, unitPrice, image: modalItem.image||''
    });
    saveCart(); renderCart(); closeModal(); pulseCartBar();
  }

  function renderCart() {
    if (!cart.length) {
      $('#cartItems').innerHTML = '<div class="cart-empty">Your cart is empty.<br><span style="font-size:.8rem">Add items or deals to get started.</span></div>';
      $('#cartTotals').style.display = 'none';
    } else {
      $('#cartItems').innerHTML = cart.map((l, idx) => `
        <div class="cart-line">
          <div class="cart-line-top">
            <div>
              <h4>${esc(l.name)}</h4>
              <div class="mods">${esc(l.sizeLabel || '')}${l.modifiers && l.modifiers.length ? ' • ' + esc(l.modifiers.map(m=>m.optionName).join(', ')) : ''}${l.note ? `<br>Note: ${esc(l.note)}` : ''}</div>
            </div>
            <div class="line-price">${money(l.unitPrice * l.qty)}</div>
          </div>
          <div class="qty-row">
            <button class="qty-btn" data-dec="${idx}" aria-label="Decrease">-</button>
            <span>${l.qty}</span>
            <button class="qty-btn" data-inc="${idx}" aria-label="Increase">+</button>
            <button class="qty-btn" data-rem="${idx}" aria-label="Remove" style="margin-left:auto;color:#b44">×</button>
          </div>
        </div>`).join('');
      $('#cartTotals').style.display = 'block';
      $$('#cartItems [data-dec]').forEach(b=>b.addEventListener('click',()=>{ const i=+b.dataset.dec; cart[i].qty--; if(cart[i].qty<=0) cart.splice(i,1); saveCart(); renderCart(); }));
      $$('#cartItems [data-inc]').forEach(b=>b.addEventListener('click',()=>{ const i=+b.dataset.inc; cart[i].qty=Math.min(99,cart[i].qty+1); saveCart(); renderCart(); }));
      $$('#cartItems [data-rem]').forEach(b=>b.addEventListener('click',()=>{ cart.splice(+b.dataset.rem,1); saveCart(); renderCart(); }));
    }
    $('#subtotalVal').textContent = money(cartTotal());
    $('#totalVal').textContent = money(cartTotal());
    $('#mobileCartCount').textContent = `${cartCount()} item${cartCount()===1?'':'s'}`;
    $('#mobileCartTotal').textContent = money(cartTotal());
  }

  function isMobileCartMode(){ return window.matchMedia('(max-width: 700px)').matches; }
  function openCartPanel(){
    const panel = document.getElementById('cartPanel');
    if (!panel) return;
    if (isMobileCartMode()) {
      panel.classList.add('show-mobile');
      const bd = document.getElementById('cartBackdrop'); if (bd) bd.classList.add('open');
      syncBodyScroll();
      panel.scrollTop = 0;
    } else {
      panel.scrollIntoView({behavior:'smooth',block:'start'});
    }
  }
  function syncBodyScroll(){
    const cartOpen = !!(document.getElementById('cartPanel') && document.getElementById('cartPanel').classList.contains('show-mobile'));
    const modalOpen = !!(document.getElementById('itemModal') && document.getElementById('itemModal').classList.contains('open'));
    const successOpen = !!(document.getElementById('successModal') && document.getElementById('successModal').classList.contains('open'));
    document.body.classList.toggle('cart-open', cartOpen || modalOpen || successOpen);
  }
  function closeCartPanel(){
    const panel = document.getElementById('cartPanel'); if (panel) panel.classList.remove('show-mobile');
    const bd = document.getElementById('cartBackdrop'); if (bd) bd.classList.remove('open');
    syncBodyScroll();
  }
  function pulseCartBar(){ const bar = document.getElementById('mobileCartBar'); if(!bar) return; bar.style.transform='scale(1.02)'; setTimeout(()=>bar.style.transform='',150); }

  async function placeOrder() {
    if (!cart.length) { alert('Your cart is empty. Add items first.'); return; }
    const btn = $('#placeOrderBtn');
    btn.disabled = true; btn.textContent = 'Placing order...';
    try {
      const payload = {
        tableCode: table.code,
        tableId: table.id,
        customerName: $('#custName').value.trim(),
        customerPhone: $('#custPhone').value.trim(),
        note: $('#orderNote').value.trim(),
        items: cart.map(l => ({
          type: l.type, id: l.id, qty: l.qty, sizeId: l.sizeId, note: l.note,
          modifiers: (l.modifiers||[]).map(m=>({ groupId: m.groupId, optionId: m.optionId }))
        }))
      };
      const order = await api(`/api/restaurants/${encodeURIComponent(slug)}/orders`, { method:'POST', body: JSON.stringify(payload) });
      lastOrderId = order.id;
      cart = []; saveCart(); renderCart();
      closeCartPanel();
      showSuccess(order);
    } catch (e) {
      alert(e.message || 'Could not place order. Please try again.');
    } finally {
      btn.disabled = false; btn.textContent = 'Place order';
    }
  }

  function statusIndex(s){ return ['placed','accepted','preparing','ready','served'].indexOf(s); }
  function renderStatusTrack(status) {
    const idx = statusIndex(status);
    $$('#statusTrack .st').forEach(el => {
      const s = el.dataset.st; const i = statusIndex(s);
      el.classList.toggle('on', i === idx);
      el.classList.toggle('done', idx > i);
      if (status === 'cancelled') { el.classList.remove('on','done'); }
    });
    if (status === 'cancelled') $('#successHint').textContent = 'This order was cancelled. Please contact the counter.';
    else if (status === 'served') $('#successHint').textContent = 'Order served. Thank you! Payment at counter.';
    else $('#successHint').textContent = 'Please pay at counter. Keep this screen open to see status updates.';
  }

  function showSuccess(order) {
    $('#successOrderId').textContent = '#' + (order.shortCode || order.id.slice(-6).toUpperCase());
    $('#successTable').textContent = `${order.tableLabel} • ${restaurant.name}`;
    renderStatusTrack(order.status || 'placed');
    const msg = encodeURIComponent(`Hi ${restaurant.name}, I placed order #${order.shortCode || ''} for ${order.tableLabel}.`);
    const wa = (restaurant.whatsapp || '').replace(/\D/g,'');
    $('#whatsappLink').href = wa ? `https://wa.me/${wa}?text=${msg}` : '#';
    $('#whatsappLink').style.display = wa ? 'inline-flex' : 'none';
    $('#successModal').classList.add('open');
    syncBodyScroll();
  }

  function closeSuccess(){ $('#successModal').classList.remove('open'); syncBodyScroll(); }

  async function refreshStatus() {
    if (!lastOrderId) return;
    try {
      const orders = await api(`/api/restaurants/${encodeURIComponent(slug)}/orders`);
      const o = orders.find(x=>x.id===lastOrderId);
      if (o) renderStatusTrack(o.status);
    } catch {}
  }

  function bind() {
    $('#searchInput').addEventListener('input', (e)=>{ search = e.target.value; renderMenu(); });

    const grid = document.getElementById('menuGrid');
    grid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open]');
      const card = e.target.closest('[data-open-card]');
      const id = (btn && btn.dataset.open) || (card && card.dataset.openCard);
      if (!id || !restaurant) return;
      e.preventDefault();
      const item = (restaurant.items || []).find(x => x.id === id);
      if (item) openItemModal(item);
    });
    grid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-open-card]');
      if (!card || !restaurant) return;
      e.preventDefault();
      const item = (restaurant.items || []).find(x => x.id === card.dataset.openCard);
      if (item) openItemModal(item);
    });

    const dealsGrid = document.getElementById('dealsGrid');
    dealsGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-deal]');
      const card = e.target.closest('[data-open-deal-card]');
      const id = (btn && btn.dataset.openDeal) || (card && card.dataset.openDealCard);
      if (!id || !restaurant) return;
      e.preventDefault();
      const deal = (restaurant.deals || []).find(x => x.id === id && x.active);
      if (deal) openDealModal(deal);
    });
    dealsGrid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-open-deal-card]');
      if (!card || !restaurant) return;
      e.preventDefault();
      const deal = (restaurant.deals || []).find(x => x.id === card.dataset.openDealCard && x.active);
      if (deal) openDealModal(deal);
    });

    $('#modalClose').addEventListener('click', closeModal);
    $('#itemModal').addEventListener('click', (e)=>{ if(e.target.id==='itemModal') closeModal(); });
    $('#qtyMinus').addEventListener('click', ()=>{ modalState.qty = Math.max(1, modalState.qty-1); $('#qtyVal').textContent = modalState.qty; updateModalPrice(); });
    $('#qtyPlus').addEventListener('click', ()=>{ modalState.qty = Math.min(99, modalState.qty+1); $('#qtyVal').textContent = modalState.qty; updateModalPrice(); });
    $('#addToCartBtn').addEventListener('click', addCurrentItemToCart);
    $('#placeOrderBtn').addEventListener('click', placeOrder);
    $('#clearCartBtn').addEventListener('click', ()=>{ if(cart.length && confirm('Clear cart?')){ cart=[]; saveCart(); renderCart(); } });
    $('#mobileCartBar').addEventListener('click', openCartPanel);
    $('#mobileCartBar').addEventListener('keydown', (e)=>{ if(e.key==='Enter' || e.key===' ') { e.preventDefault(); openCartPanel(); } });
    const closeBtn = document.getElementById('cartCloseBtn'); if (closeBtn) closeBtn.addEventListener('click', closeCartPanel);
    const backBtn = document.getElementById('cartBackBtn'); if (backBtn) backBtn.addEventListener('click', closeCartPanel);
    const backdrop = document.getElementById('cartBackdrop'); if (backdrop) backdrop.addEventListener('click', closeCartPanel);
    window.addEventListener('resize', ()=>{ if (!isMobileCartMode()) closeCartPanel(); });
    $('#newOrderBtn').addEventListener('click', closeSuccess);
    $('#successModal').addEventListener('click', (e)=>{ if(e.target.id==='successModal') closeSuccess(); });
    document.addEventListener('keydown', (e)=>{ if(e.key==='Escape'){ closeModal(); closeSuccess(); closeCartPanel(); } });
  }

  function cacheKey(){ return `qr_menu_cache_${slug}_${tableCode}`; }
  function loadCache(){
    try { return JSON.parse(localStorage.getItem(cacheKey()) || 'null'); } catch { return null; }
  }
  function saveCache(data){
    try { localStorage.setItem(cacheKey(), JSON.stringify(data)); } catch {}
  }
  function renderFromData(data){
    restaurant = data.restaurant;
    table = data.table;
    if (!restaurant.ordering || !restaurant.ordering.enabled) setNotice('Ordering is currently unavailable. You can still view the menu.');
    $('#menuSubtitle').textContent = 'Freshly prepared. Tap an item or deal to customize.';
    renderHeader();
    renderChips();
    renderDeals();
    renderMenu();
  }

  async function init() {
    loadCart();
    bind();
    renderCart();
    const cached = loadCache();
    if (cached && cached.restaurant && cached.table) {
      try { renderFromData(cached); } catch {}
    }

    try {
      const data = await api(`/api/restaurants/${encodeURIComponent(slug)}/table/${encodeURIComponent(tableCode)}`);
      saveCache(data);
      renderFromData(data);
      renderCart();
      if (socket) {
        socket.emit('join:restaurant', { slug });
        socket.on('menu:updated', async () => {
          try {
            const d = await api(`/api/restaurants/${encodeURIComponent(slug)}/table/${encodeURIComponent(tableCode)}`);
            saveCache(d);
            renderFromData(d);
            renderCart();
          } catch {}
        });
        socket.on('order:updated', (o)=>{ if (lastOrderId && o.id === lastOrderId) renderStatusTrack(o.status); });
        socket.on('order:new', (o)=>{ if (lastOrderId && o.id === lastOrderId) renderStatusTrack(o.status); });
      }
      setInterval(refreshStatus, 8000);
    } catch (e) {
      console.error(e);
      if (!restaurant) {
        $('#restName').textContent = 'Menu not found';
        setNotice(e.message + '. Check the QR link or table code.', true);
        $('#menuGrid').innerHTML = '';
      } else {
        setNotice('Showing saved menu. Live updates may be unavailable right now.', true);
      }
    }
  }

  init();
})();
