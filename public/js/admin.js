(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-PK');
  const esc = (s='') => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const slug = location.pathname.split('/').filter(Boolean)[1] || 'blanco';
  let restaurant = null;
  let editorSave = null;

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

  const qrSrc = (url) => '/api/admin/qr?data=' + encodeURIComponent(url);

  function renderSettings() {
    $('#adminTitle').textContent = `${restaurant.name} — Admin`;
    document.title = `${restaurant.name} Admin`;
    $('#rName').value = restaurant.name || '';
    $('#rType').value = restaurant.type || '';
    $('#rAddress').value = restaurant.address || '';
    $('#rPhone').value = restaurant.phone || '';
    $('#rWhatsapp').value = restaurant.whatsapp || '';
    $('#rAbout').value = restaurant.about || '';
    const enabled = !restaurant.ordering || restaurant.ordering.enabled !== false;
    $('#orderEnabled').checked = enabled;
  }

  function renderCategories() {
    const cats = restaurant.categories || [];
    $('#categoriesList').innerHTML = cats.map(c => `
      <div class="list-row">
        <div class="l">
          <h4>${esc(c.name)}</h4>
          <p>${(restaurant.items || []).filter(i => i.categoryId === c.id).length} items</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="pill ${c.active !== false ? 'on' : 'off'}">${c.active !== false ? 'Shown' : 'Hidden'}</span>
          <input type="number" min="0" max="999" value="${Number(c.sort || 0)}" data-cat-sort="${esc(c.id)}" aria-label="Sort order for ${esc(c.name)}" style="width:74px">
          <button class="btn btn-ghost btn-sm" data-cat-save="${esc(c.id)}">Save order</button>
          <button class="btn btn-ghost btn-sm" data-cat-toggle="${esc(c.id)}">${c.active !== false ? 'Hide' : 'Show'}</button>
        </div>
      </div>`).join('') || '<div class="empty">No categories yet.</div>';
    $$('#categoriesList [data-cat-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const c = cats.find(x => x.id === btn.dataset.catToggle); if (!c) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/categories/${encodeURIComponent(c.id)}`, {method:'PATCH', body: JSON.stringify({active: c.active === false})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#categoriesList [data-cat-save]').forEach(btn => btn.addEventListener('click', async () => {
      const id = btn.dataset.catSave;
      const escapedId = (window.CSS && CSS.escape) ? CSS.escape(id) : id;
      const input = $(`#categoriesList [data-cat-sort="${escapedId}"]`) || $$('#categoriesList [data-cat-sort]').find(x => x.dataset.catSort === id);
      if (!input) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/categories/${encodeURIComponent(id)}`, {method:'PATCH', body: JSON.stringify({sort: Number(input.value || 0)})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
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
          <button class="btn btn-ghost btn-sm" data-deal-edit="${esc(d.id)}">Edit</button>
          <button class="btn btn-ghost btn-sm" data-deal-toggle="${esc(d.id)}">${d.active?'Hide':'Show'}</button>
          <button class="btn btn-ghost btn-sm" data-deal-del="${esc(d.id)}" style="color:#c44">Delete</button>
        </div>
      </div>`).join('');
    $$('#dealsList [data-deal-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const d = deals.find(x=>x.id===btn.dataset.dealToggle); if(!d) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals/${encodeURIComponent(d.id)}`, {method:'PATCH', body: JSON.stringify({active: !d.active})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#dealsList [data-deal-del]').forEach(btn => btn.addEventListener('click', async () => {
      if (!confirm('Delete this deal?')) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals/${encodeURIComponent(btn.dataset.dealDel)}`, {method:'DELETE'}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#dealsList [data-deal-edit]').forEach(btn => btn.addEventListener('click', () => {
      const d = deals.find(x => x.id === btn.dataset.dealEdit);
      if (d) openDealEditor(d);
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
          <button class="btn btn-ghost btn-sm" data-item-edit="${esc(it.id)}">Edit</button>
          <button class="btn btn-ghost btn-sm" data-item-toggle="${esc(it.id)}">${it.available?'Hide':'Show'}</button>
          <button class="btn btn-ghost btn-sm" data-item-del="${esc(it.id)}" style="color:#c44">Delete</button>
        </div>
      </div>`).join('') || '<div class="empty">No items found.</div>';
    $$('#itemsList [data-item-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const it = (restaurant.items||[]).find(x=>x.id===btn.dataset.itemToggle); if(!it) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/items/${encodeURIComponent(it.id)}`, {method:'PATCH', body: JSON.stringify({available: !it.available})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#itemsList [data-item-del]').forEach(btn => btn.addEventListener('click', async () => {
      if (!confirm('Delete this item? Existing orders are not changed.')) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/items/${encodeURIComponent(btn.dataset.itemDel)}`, {method:'DELETE'}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#itemsList [data-item-edit]').forEach(btn => btn.addEventListener('click', () => {
      const it = (restaurant.items||[]).find(x => x.id === btn.dataset.itemEdit);
      if (it) openItemEditor(it);
    }));
  }

  async function renderQR() {
    const tables = restaurant.tables || [];
    const cards = await Promise.all(tables.map(async t => {
      let info;
      try { info = await api(`/api/admin/qr-url?slug=${encodeURIComponent(slug)}&code=${encodeURIComponent(t.code)}`); }
      catch { info = { url: `${location.origin}/q/${encodeURIComponent(slug)}/${encodeURIComponent(t.code)}` }; }
      const url = info.url;
      return `
      <div class="qr-card ${t.active === false ? 'qr-inactive' : ''}">
        <img src="${qrSrc(url)}" alt="QR for ${esc(t.label)}" loading="lazy" />
        <h4>${esc(t.label)}</h4>
        <p>${esc(url)}</p>
        <div class="field" style="margin:8px 0"><label>Rename table</label><input value="${esc(t.label)}" data-table-label="${esc(t.id)}"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" data-table-save="${esc(t.id)}">Save name</button>
          <button class="btn btn-ghost btn-sm" data-table-toggle="${esc(t.id)}">${t.active === false ? 'Activate' : 'Deactivate'}</button>
          <a class="btn btn-ghost btn-sm" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
        </div>
      </div>`;
    }));
    $('#qrGrid').innerHTML = cards.join('') || '<div class="empty">No tables yet. Add one above.</div>';
    $('#qrWarning').textContent = tables.some(t => t.active === false) ? 'Inactive tables are hidden from the customer menu.' : '';
    $$('#qrGrid [data-table-save]').forEach(btn => btn.addEventListener('click', async () => {
      const id = btn.dataset.tableSave;
      const input = $$('#qrGrid [data-table-label]').find(x => x.dataset.tableLabel === id);
      if (!input) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/tables/${encodeURIComponent(id)}`, {method:'PATCH', body: JSON.stringify({label: input.value.trim()})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
    $$('#qrGrid [data-table-toggle]').forEach(btn => btn.addEventListener('click', async () => {
      const t = tables.find(x => x.id === btn.dataset.tableToggle); if (!t) return;
      btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/tables/${encodeURIComponent(t.id)}`, {method:'PATCH', body: JSON.stringify({active: t.active === false})}); await load(); }
      catch(e){ alert(e.message); btn.disabled = false; }
    }));
  }

  function fillCategorySelect() {
    const sel = $('#iCat');
    const cats = (restaurant && restaurant.categories) || [];
    sel.innerHTML = cats.filter(c => c.active !== false).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('') || '<option value="uncategorized">Uncategorized</option>';
  }

  function openEditor(title, fields, onSave) {
    $('#editorTitle').textContent = title;
    editorSave = onSave;
    $('#editorFields').innerHTML = fields.map(f => `
      <div class="field">
        <label for="ed_${f.key}">${esc(f.label)}</label>
        ${f.type === 'textarea'
          ? `<textarea id="ed_${f.key}" rows="${f.rows || 5}">${esc(f.value || '')}</textarea>`
          : f.type === 'checkbox'
            ? `<input id="ed_${f.key}" type="checkbox" ${f.value ? 'checked' : ''}>`
            : `<input id="ed_${f.key}" type="${f.type || 'text'}" value="${esc(f.value == null ? '' : f.value)}" ${f.min !== undefined ? 'min="'+f.min+'"' : ''}>`}
        ${f.help ? `<div class="muted" style="font-size:.76rem;margin-top:4px">${esc(f.help)}</div>` : ''}
      </div>`).join('');
    $('#editorModal').classList.add('open');
    syncBodyScroll();
  }
  function closeEditor() { $('#editorModal').classList.remove('open'); editorSave = null; syncBodyScroll(); }
  function syncBodyScroll() { document.body.classList.toggle('cart-open', !!document.querySelector('.modal.open')); }
  function val(key) { const el = $(`#ed_${key}`); if (!el) return undefined; return el.type === 'checkbox' ? el.checked : el.value; }

  function openItemEditor(it) {
    const multi = Array.isArray(it.sizes) && it.sizes.length > 1;
    openEditor('Edit item: ' + it.name, [
      { key: 'name', label: 'Name', value: it.name },
      { key: 'categoryId', label: 'Category id', value: it.categoryId, help: 'Use an existing category id from the Categories list.' },
      { key: 'categoryName', label: 'Category name', value: it.categoryName },
      ...(multi ? [{ key: 'sizes', label: 'Sizes (JSON array of {id,label,price})', type: 'textarea', rows: 6, value: JSON.stringify(it.sizes, null, 2) }] : [{ key: 'price', label: 'Price (PKR)', type: 'number', min: 0, value: (it.sizes && it.sizes[0] && it.sizes[0].price) || it.price || 0 }]),
      { key: 'image', label: 'Image path/URL', value: it.image },
      { key: 'description', label: 'Description', type: 'textarea', rows: 2, value: it.description },
      { key: 'available', label: 'Available on menu', type: 'checkbox', value: it.available !== false }
    ], async () => {
      const body = {
        name: val('name').trim(), categoryId: val('categoryId').trim(), categoryName: val('categoryName').trim(),
        image: val('image').trim(), description: val('description').trim(), available: val('available')
      };
      if (multi) body.sizes = JSON.parse(val('sizes'));
      else body.price = Number(val('price') || 0);
      await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/items/${encodeURIComponent(it.id)}`, {method:'PATCH', body: JSON.stringify(body)});
    });
  }

  function openDealEditor(d) {
    openEditor('Edit deal: ' + d.name, [
      { key: 'name', label: 'Deal name', value: d.name },
      { key: 'price', label: 'Price (PKR)', type: 'number', min: 0, value: d.price },
      { key: 'originalPrice', label: 'Original price (optional)', type: 'number', min: 0, value: d.originalPrice || '' },
      { key: 'description', label: 'Description', type: 'textarea', rows: 2, value: d.description },
      { key: 'itemsLabel', label: 'Items included', value: d.itemsLabel },
      { key: 'schedule', label: 'Schedule / note', value: d.schedule },
      { key: 'image', label: 'Image path/URL', value: d.image },
      { key: 'active', label: 'Active on menu', type: 'checkbox', value: !!d.active }
    ], async () => {
      const body = {
        name: val('name').trim(), price: Number(val('price') || 0),
        originalPrice: val('originalPrice') ? Number(val('originalPrice')) : null,
        description: val('description').trim(), itemsLabel: val('itemsLabel').trim(),
        schedule: val('schedule').trim(), image: val('image').trim(), active: val('active')
      };
      await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/deals/${encodeURIComponent(d.id)}`, {method:'PATCH', body: JSON.stringify(body)});
    });
  }

  async function load() {
    restaurant = await api(`/api/admin/restaurants/${encodeURIComponent(slug)}`);
    renderSettings();
    fillCategorySelect();
    renderCategories();
    renderDeals();
    renderItems();
    await renderQR();
  }


  function trapFocus(e) {
    if (e.key !== 'Tab') return;
    const modal = document.querySelector('.modal.open');
    if (!modal) return;
    const focusable = Array.from(modal.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function bind() {
    $('#dashLink').href = `/dashboard/${encodeURIComponent(slug)}`;
    $('#menuLink').href = `/q/${encodeURIComponent(slug)}/T1`;
    $('#saveRestaurantBtn').addEventListener('click', async () => {
      const btn = $('#saveRestaurantBtn'); btn.disabled = true; $('#saveMsg').textContent = 'Saving...';
      try {
        await api(`/api/admin/restaurants/${encodeURIComponent(slug)}`, { method:'PATCH', body: JSON.stringify({
          name: $('#rName').value.trim(),
          type: $('#rType').value.trim(),
          address: $('#rAddress').value.trim(),
          phone: $('#rPhone').value.trim(),
          whatsapp: $('#rWhatsapp').value.trim().replace(/\D/g,''),
          about: $('#rAbout').value.trim(),
          ordering: { enabled: $('#orderEnabled').checked, mode: 'pay-at-counter', acceptNotes: true, serviceChargePercent: 0, taxPercent: 0 }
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

    $('#addItemBtn').addEventListener('click', async () => {
      const name = $('#iName').value.trim();
      const price = Number($('#iPrice').value || 0);
      if (!name) { alert('Item name is required.'); return; }
      const btn = $('#addItemBtn'); btn.disabled = true;
      try {
        await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/items`, {method:'POST', body: JSON.stringify({
          name, categoryId: $('#iCat').value, price, image: $('#iImage').value.trim(), available: true
        })});
        ['iName','iPrice','iImage'].forEach(id=>$('#'+id).value='');
        await load();
      } catch(e){ alert(e.message); }
      finally { btn.disabled = false; }
    });

    $('#addCategoryBtn').addEventListener('click', async () => {
      const name = $('#newCategoryName').value.trim();
      if (!name) return;
      const btn = $('#addCategoryBtn'); btn.disabled = true;
      try { await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/categories`, {method:'POST', body: JSON.stringify({name})}); $('#newCategoryName').value=''; await load(); }
      catch(e){ alert(e.message); } finally { btn.disabled = false; }
    });

    $('#addTablesBtn').addEventListener('click', async () => {
      const count = Math.max(1, Math.min(50, Number($('#addTableCount').value||1)));
      const btn = $('#addTablesBtn'); btn.disabled = true;
      try {
        for (let i = 0; i < count; i++) await api(`/api/admin/restaurants/${encodeURIComponent(slug)}/tables`, {method:'POST', body: JSON.stringify({})});
        await load();
      } catch(e){ alert(e.message); } finally { btn.disabled=false; }
    });

    $('#printQrBtn').addEventListener('click', ()=> window.print());
    $('#itemFilter').addEventListener('input', renderItems);
    $('#editorClose').addEventListener('click', closeEditor);
    $('#editorCancel').addEventListener('click', closeEditor);
    $('#editorModal').addEventListener('click', (e)=>{ if (e.target.id === 'editorModal') closeEditor(); });
    $('#editorSave').addEventListener('click', async () => {
      if (!editorSave) return;
      const btn = $('#editorSave'); btn.disabled = true; btn.textContent = 'Saving...';
      try { await editorSave(); closeEditor(); await load(); }
      catch(e){ alert(e.message); }
      finally { btn.disabled = false; btn.textContent = 'Save'; }
    });
    document.addEventListener('keydown', (e)=>{ if (e.key === 'Escape') closeEditor(); trapFocus(e); });
  }

  bind();
  load().catch(e => { document.body.innerHTML = `<div class="container dash"><div class="empty">${esc(e.message)}</div></div>`; });
})();
