(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-PK');
  const esc = (s='') => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const slug = location.pathname.split('/').filter(Boolean)[1] || 'blanco';
  let restaurant = null;

  async function api(url, opts={}) {
    const res = await fetch(url, { headers: {'Content-Type':'application/json'}, ...opts });
    const data = await res.json().catch(()=> ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function qrUrlFor(tableCode) {
    return `${location.origin}/q/${encodeURIComponent(slug)}/${encodeURIComponent(tableCode)}`;
  }
  function qrImg(url) {
    // External QR image generator for convenience (stable URL encoded inside QR). Link itself is local/stable.
    return `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=${encodeURIComponent(url)}`;
  }

  function renderSettings() {
    $('#adminTitle').textContent = `${restaurant.name} — Admin`;
    document.title = `${restaurant.name} Admin`;
    $('#rName').value = restaurant.name || '';
    $('#rType').value = restaurant.type || '';
    $('#rAddress').value = restaurant.address || '';
    $('#rPhone').value = restaurant.phone || '';
    $('#rWhatsapp').value = restaurant.whatsapp || '';
    $('#rAbout').value = restaurant.about || '';
  }

  function renderDeals() {
    const deals = restaurant.deals || [];
    if (!deals.length) { $('#dealsList').innerHTML = '<div class="empty">No deals yet. Add one using the form above.</div>'; return; }
    $('#dealsList').innerHTML = deals.map(d => `
      <div class="list-row">
        <div class="l">
          <h4>${esc(d.name)} <span class="muted" style="font-weight:700">${money(d.price)}</span></h4>
          <p>${esc(d.itemsLabel || d.description || '')}${d.schedule ? ' • ' + esc(d.schedule) : ''}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="pill ${d.active?'on':'off'}">${d.active?'Active':'Hidden'}</span>
          <button class="btn btn-ghost btn-sm" data-deal-toggle="${esc(d.id)}">${d.active?'Hide':'Show'}</button>
          <button class="btn btn-ghost btn-sm" data-deal-del="${esc(d.id)}" style="color:#c44">Delete</button>
        </div>
      </div>`).join('');
    $$('#dealsList [data-deal-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const d = (restaurant.deals||[]).find(x=>x.id===btn.dataset.dealToggle); if(!d) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals/${encodeURIComponent(d.id)}`, {method:'PATCH', body: JSON.stringify({active: !d.active})}); await load(); }
      catch(e){ alert(e.message); }
    }));
    $$('#dealsList [data-deal-del]').forEach(btn => btn.addEventListener('click', async () => {
      if (!confirm('Delete this deal?')) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals/${encodeURIComponent(btn.dataset.dealDel)}`, {method:'DELETE'}); await load(); }
      catch(e){ alert(e.message); }
    }));
  }

  function renderItems() {
    const q = ($('#itemFilter').value || '').trim().toLowerCase();
    const items = (restaurant.items||[]).filter(it => !q || it.name.toLowerCase().includes(q) || (it.categoryName||'').toLowerCase().includes(q));
    $('#itemsList').innerHTML = items.slice(0,200).map(it => `
      <div class="list-row">
        <div class="l">
          <h4>${esc(it.name)} <span class="muted" style="font-weight:600">(${esc(it.categoryName||'')})</span></h4>
          <p>Base: ${money((it.sizes&&it.sizes[0]&&it.sizes[0].price)||it.price||0)}${(it.sizes&&it.sizes.length>1)?` • ${it.sizes.length} sizes`:''}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="pill ${it.available?'on':'off'}">${it.available?'Available':'Unavailable'}</span>
          <button class="btn btn-ghost btn-sm" data-item-toggle="${esc(it.id)}">${it.available?'Hide':'Show'}</button>
        </div>
      </div>`).join('') || '<div class="empty">No items found.</div>';
    $$('#itemsList [data-item-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const it = (restaurant.items||[]).find(x=>x.id===btn.dataset.itemToggle); if(!it) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/items/${encodeURIComponent(it.id)}`, {method:'PATCH', body: JSON.stringify({available: !it.available})}); await load(); }
      catch(e){ alert(e.message); }
    }));
  }

  function renderQR() {
    const tables = restaurant.tables || [];
    $('#qrGrid').innerHTML = tables.map(t => {
      const url = qrUrlFor(t.code);
      return `
      <div class="qr-card">
        <img src="${qrImg(url)}" alt="QR for ${esc(t.label)}" loading="lazy" />
        <h4>${esc(t.label)}</h4>
        <p>${esc(url)}</p>
        <a class="btn btn-ghost btn-sm" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
      </div>`;
    }).join('');
  }

  async function load() {
    restaurant = await api(`/api/admin/restaurants/${encodeURIComponent(slug)}`);
    renderSettings();
    renderDeals();
    renderItems();
    renderQR();
  }

  function bind() {
    $('#dashLink').href = `/dashboard/${encodeURIComponent(slug)}`;
    $('#menuLink').href = `/q/${encodeURIComponent(slug)}/T1`;
    $('#saveRestaurantBtn').addEventListener('click', async () => {
      const btn = $('#saveRestaurantBtn'); btn.disabled = true; $('#saveMsg').textContent = 'Saving...';
      try {
        await api(`/api/admin/restaurants/${encodeURIComponent(slug)}`, { method:'PUT', body: JSON.stringify({
          name: $('#rName').value.trim(),
          type: $('#rType').value.trim(),
          address: $('#rAddress').value.trim(),
          phone: $('#rPhone').value.trim(),
          whatsapp: $('#rWhatsapp').value.trim().replace(/\D/g,''),
          about: $('#rAbout').value.trim()
        })});
        $('#saveMsg').textContent = 'Saved. Live now.'; await load();
      } catch(e){ $('#saveMsg').textContent = e.message; }
      finally { btn.disabled = false; setTimeout(()=>$('#saveMsg').textContent='', 2500); }
    });

    $('#addDealBtn').addEventListener('click', async () => {
      const name = $('#dName').value.trim();
      const price = Number($('#dPrice').value || 0);
      if (!name || price <= 0) { alert('Deal name and price are required.'); return; }
      const btn = $('#addDealBtn'); btn.disabled = true;
      try {
        await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals`, { method:'POST', body: JSON.stringify({
          name, description: $('#dDesc').value.trim(), price, originalPrice: Number($('#dOldPrice').value||0) || undefined,
          itemsLabel: $('#dItems').value.trim(), schedule: $('#dSchedule').value.trim(), image: $('#dImage').value.trim(),
          active: true, type:'bundle', tags:['Deal']
        })});
        ['dName','dDesc','dPrice','dOldPrice','dItems','dSchedule','dImage'].forEach(id=>$('#'+id).value='');
        await load();
      } catch(e){ alert(e.message); }
      finally { btn.disabled = false; }
    });

    $('#addTablesBtn').addEventListener('click', async () => {
      const count = Math.max(1, Math.min(50, Number($('#addTableCount').value||1)));
      const btn = $('#addTablesBtn'); btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/tables`, {method:'POST', body: JSON.stringify({count})}); await load(); }
      catch(e){ alert(e.message); } finally { btn.disabled=false; }
    });

    $('#printQrBtn').addEventListener('click', ()=> window.print());
    $('#itemFilter').addEventListener('input', renderItems);
  }

  bind();
  load().catch(e => { document.body.innerHTML = `<div class="container dash"><div class="empty">${esc(e.message)}</div></div>`; });
})();
