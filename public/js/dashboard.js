(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-PK');
  const esc = (s='') => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const slug = location.pathname.split('/').filter(Boolean)[1] || 'blanco';
  let orders = [];
  let filter = 'active';
  const socket = (window.io ? io() : null);

  async function api(url, opts={}) {
    const res = await fetch(url, { headers: {'Content-Type':'application/json'}, ...opts });
    const data = await res.json().catch(()=> ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function isActive(s){ return ['placed','accepted','preparing','ready'].includes(s); }
  function fmtTime(iso){ try { return new Date(iso).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}); } catch { return ''; } }
  function fmtDate(iso){ try { return new Date(iso).toLocaleDateString(); } catch { return ''; } }

  function renderStats() {
    const active = orders.filter(o=>isActive(o.status));
    $('#statActive').textContent = active.length;
    $('#statPlaced').textContent = orders.filter(o=>o.status==='placed').length;
    $('#statPreparing').textContent = orders.filter(o=>o.status==='preparing' || o.status==='accepted').length;
    const today = new Date().toDateString();
    $('#statTotal').textContent = orders.filter(o=> new Date(o.createdAt).toDateString() === today).length;
  }

  function filtered() {
    if (filter === 'all') return orders;
    if (filter === 'active') return orders.filter(o=>isActive(o.status));
    return orders.filter(o=>o.status===filter);
  }

  function actionButtons(o) {
    const s = o.status;
    const btn = (label, status, cls='btn-ghost') => `<button class="btn ${cls} btn-sm" data-act="${status}" data-id="${o.id}">${label}</button>`;
    let html = '';
    if (s === 'placed') html += btn('Accept', 'accepted', 'btn-primary') + btn('Preparing', 'preparing');
    if (s === 'accepted') html += btn('Start preparing', 'preparing', 'btn-primary');
    if (s === 'preparing') html += btn('Mark ready', 'ready', 'btn-primary');
    if (s === 'ready') html += btn('Mark served', 'served', 'btn-primary');
    if (isActive(s)) html += btn('Cancel', 'cancelled');
    if (s === 'served' || s === 'cancelled') html += `<span class="muted" style="font-size:.82rem">No actions</span>`;
    return html;
  }

  function render() {
    renderStats();
    const list = filtered();
    $('#ordersEmpty').style.display = list.length ? 'none' : 'block';
    $('#ordersWrap').innerHTML = list.map(o => `
      <article class="order-card">
        <div class="order-top">
          <div>
            <h3>${esc(o.tableLabel)} <span class="muted" style="font-weight:700">#${esc(o.shortCode||o.id.slice(-6))}</span></h3>
            <div class="meta">${fmtTime(o.createdAt)} • ${fmtDate(o.createdAt)}${o.customer && o.customer.name ? ' • ' + esc(o.customer.name) : ''}${o.customer && o.customer.phone ? ' • ' + esc(o.customer.phone) : ''}</div>
          </div>
          <span class="status ${esc(o.status)}">${esc(o.status)}</span>
        </div>
        <div class="order-items">
          ${(o.items||[]).map(it => `
            <div class="oi">
              <div>
                <div class="name">${it.qty} x ${esc(it.name)}${it.sizeLabel && it.sizeLabel !== 'Regular' && it.sizeLabel !== 'Deal' ? ` <span class="muted">(${esc(it.sizeLabel)})</span>` : ''}</div>
                ${(it.modifiers&&it.modifiers.length) ? `<div class="sub">+ ${esc(it.modifiers.map(m=>m.optionName).join(', '))}</div>` : ''}
                ${it.note ? `<div class="sub">Note: ${esc(it.note)}</div>` : ''}
              </div>
              <div style="font-weight:700;white-space:nowrap">${money(it.lineTotal)}</div>
            </div>`).join('')}
        </div>
        ${o.note ? `<div class="muted" style="font-size:.83rem"><strong>Order note:</strong> ${esc(o.note)}</div>` : ''}
        <div class="order-foot">
          <div class="order-total">Total: ${money(o.totals && o.totals.total || 0)} <span class="muted" style="font-size:.78rem;font-weight:600">(Pay at counter)</span></div>
          <div class="order-actions">${actionButtons(o)}</div>
        </div>
      </article>`).join('');
    $$('#ordersWrap [data-act]').forEach(btn => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/api/restaurants/${encodeURIComponent(slug)}/orders/${encodeURIComponent(btn.dataset.id)}`, { method:'PATCH', body: JSON.stringify({ status: btn.dataset.act }) });
        await load();
      } catch(e) { alert(e.message); btn.disabled = false; }
    }));
  }

  async function load() {
    orders = await api(`/api/restaurants/${encodeURIComponent(slug)}/orders`);
    render();
  }

  function bind() {
    $$('.toolbar .chip').forEach(ch => ch.addEventListener('click', () => {
      $$('.toolbar .chip').forEach(x=>x.classList.remove('active'));
      ch.classList.add('active'); filter = ch.dataset.filter; render();
    }));
    $('#refreshBtn').addEventListener('click', load);
  }

  async function init() {
    bind();
    $('#adminLink').href = `/admin/${encodeURIComponent(slug)}`;
    $('#menuLink').href = `/q/${encodeURIComponent(slug)}/T1`;
    try {
      const r = await api(`/api/restaurants/${encodeURIComponent(slug)}/menu`);
      $('#dashTitle').textContent = `${r.name} — Orders`;
      $('#restBadge').textContent = `Reception Dashboard • ${r.name}`;
      document.title = `${r.name} Dashboard`;
    } catch {}
    await load();
    if (socket) {
      socket.emit('join:restaurant', { slug });
      socket.on('connect', ()=> $('#liveNote').textContent = 'Live: connected');
      socket.on('disconnect', ()=> $('#liveNote').textContent = 'Disconnected (will retry)');
      socket.on('order:new', (o)=>{ orders.unshift(o); render(); ding(); });
      socket.on('order:updated', (o)=>{ const i = orders.findIndex(x=>x.id===o.id); if(i>=0) orders[i]=o; else orders.unshift(o); render(); });
    } else { $('#liveNote').textContent = 'Live updates unavailable'; }
    setInterval(load, 15000);
  }

  function ding() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.frequency.value = 880; g.gain.value = 0.04;
      o.start(); setTimeout(()=>{ o.stop(); ctx.close(); }, 180);
    } catch {}
  }

  init().catch(e => { $('#ordersWrap').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
})();
