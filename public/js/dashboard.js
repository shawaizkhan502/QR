(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-PK');
  const esc = (s='') => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const slug = location.pathname.split('/').filter(Boolean)[1] || 'blanco';
  let orders = [];
  let filter = 'active';
  let socketConnected = false;
  let audioCtx = null;
  const socket = (window.io ? io() : null);

  async function api(url, opts={}) {
    const res = await fetch(url, { credentials: 'same-origin', headers: {'Content-Type':'application/json'}, ...opts });
    const data = await res.json().catch(()=> ({}));
    if (res.status === 401 || res.status === 503) {
      location.href = '/login?next=' + encodeURIComponent(location.pathname);
      throw new Error('Authentication required.');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function isActive(s){ return ['placed','accepted','preparing','ready'].includes(s); }
  function fmtTime(iso){ try { return new Date(iso).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}); } catch { return ''; } }
  function fmtDate(iso){ try { return new Date(iso).toLocaleDateString(); } catch { return ''; } }
  function elapsed(iso) {
    const ms = Date.now() - new Date(iso || 0).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '';
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const h = Math.floor(mins / 60); const m = mins % 60;
    return h + 'h' + (m ? ' ' + m + 'm' : '') + ' ago';
  }
  function lateOrder(o){ return o.status === 'placed' && (Date.now() - new Date(o.createdAt || 0).getTime()) > 10 * 60 * 1000; }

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
      <article class="order-card ${lateOrder(o) ? 'late' : ''}">
        <div class="order-top">
          <div>
            <h3>${esc(o.tableLabel)} <span class="muted" style="font-weight:700">#${esc(o.shortCode||String(o.id).slice(-6))}</span></h3>
            <div class="meta">${fmtTime(o.createdAt)} • ${fmtDate(o.createdAt)} • <span class="elapsed">${elapsed(o.createdAt)}</span>${o.customer && o.customer.name ? ' • ' + esc(o.customer.name) : ''}${o.customer && o.customer.phone ? ' • ' + esc(o.customer.phone) : ''}</div>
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
          <div class="order-total">Total: ${money((o.totals && o.totals.total) ?? o.total ?? o.subtotal ?? 0)} <span class="muted" style="font-size:.78rem;font-weight:600">(Pay at counter)</span></div>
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
    try {
      orders = await api(`/api/restaurants/${encodeURIComponent(slug)}/orders`);
      render();
    } catch (e) {
      $('#liveNote').textContent = 'Offline: retrying...';
    }
  }

  function bind() {
    $$('.toolbar .chip').forEach(ch => ch.addEventListener('click', () => {
      $$('.toolbar .chip').forEach(x=>x.classList.remove('active'));
      ch.classList.add('active'); filter = ch.dataset.filter; render();
    }));
    $('#refreshBtn').addEventListener('click', () => load());
    // Browsers only allow audio after a user gesture.
    const unlockAudio = () => {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = audioCtx || new Ctx();
        if (audioCtx.state === 'suspended') audioCtx.resume();
      } catch {}
    };
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });
  }

  function wireSocket() {
    if (!socket) { $('#liveNote').textContent = 'Live updates unavailable'; return; }
    socket.on('connect', () => {
      socketConnected = true;
      socket.emit('join:restaurant', { slug });
      $('#liveNote').textContent = 'Live: connected';
      load();
    });
    socket.on('disconnect', () => {
      socketConnected = false;
      $('#liveNote').textContent = 'Disconnected (will retry)';
    });
    socket.on('order:new', (o)=>{ if (!orders.some(x=>x.id===o.id)) orders.unshift(o); render(); ding(); });
    socket.on('order:updated', (o)=>{ const i = orders.findIndex(x=>x.id===o.id); if(i>=0) orders[i]=o; else orders.unshift(o); render(); });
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
    wireSocket();
    if (socket && socket.connected) {
      socketConnected = true;
      socket.emit('join:restaurant', { slug });
      $('#liveNote').textContent = 'Live: connected';
    }
    // Fallback polling only while disconnected; socket is primary.
    setInterval(() => { if (!socketConnected) load(); }, 15000);
    setInterval(render, 30000); // refresh elapsed-time labels
  }

  function ding() {
    if (!audioCtx || audioCtx.state !== 'running') return;
    try {
      const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
      o.connect(g); g.connect(audioCtx.destination); o.frequency.value = 880; g.gain.value = 0.04;
      o.start(); setTimeout(()=>{ o.stop(); }, 180);
    } catch {}
  }

  init().catch(e => { $('#ordersWrap').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
})();
