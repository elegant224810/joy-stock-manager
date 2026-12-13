/* ==========================================================================
   JOY STOCK MANAGER — Royal Gold Edition v3.0 Main Controller
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState;
  const B = global.JoyBackup;
  const M = global.JoyModules;
  const Bill = global.JoyBilling;
  const Scan = global.JoyScanner;
  const Rep = global.JoyReports;

  const $ = id => document.getElementById(id);

  let currentView = 'dashboard';
  let activeFilter = 'all';
  let detailItemId = null;
  let currentImageData = '';

  /* ---------- THEME ---------- */
  function applyTheme(theme) {
    const next = S.VALID_THEMES.includes(theme) ? theme : 'royal-dark';
    document.documentElement.dataset.theme = next;
    if ($('settingsTheme')) $('settingsTheme').value = next;
    if ($('settingsDarkToggle')) $('settingsDarkToggle').checked = next === 'royal-dark';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = next.includes('light') ? '#faf9f5' : '#0b0b0d';
    try { localStorage.setItem(S.KEYS.theme, next); } catch {}
  }

  /* ---------- NAVIGATION & ANDROID BACK ---------- */
  function navigate(viewId) {
    const targetId = viewId === 'products' ? 'inventory' : viewId === 'add' ? 'product-form' : viewId;
    currentView = targetId;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${targetId}`));
    document.querySelectorAll('.bnav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === targetId));
    if ($('moreDialog')?.open) $('moreDialog').close();
    if (targetId !== 'scanner') Scan?.stopCam();
    if (targetId === 'backup') B?.renderBackupView();
    if (targetId === 'reports') Rep?.renderReportOutput();
    if (targetId === 'analytics') Rep?.renderAnalytics();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  window.handleAndroidBack = function () {
    const openDialogs = [...document.querySelectorAll('dialog[open]')];
    if (openDialogs.length) {
      openDialogs[openDialogs.length - 1].close();
      return true;
    }
    if (currentView !== 'dashboard') {
      navigate('dashboard');
      return true;
    }
    return false;
  };

  /* ---------- STOCK ADJUSTMENTS ---------- */
  function adjustQty(id, delta, reason = 'Quick adjustment') {
    const item = S.state.items.find(x => x.id === id);
    if (!item) return;
    const before = S.num(item.quantity, 0);
    const next = Math.max(0, before + delta);
    if (next === before) return;
    item.quantity = next;
    item.locations = item.locations || { 'Main Store': before };
    item.locations['Main Store'] = Math.max(0, S.num(item.locations['Main Store'], before) + (next - before));
    item.updatedAt = new Date().toISOString();
    S.recordStockMovement({
      item,
      type: delta >= 0 ? 'in' : 'out',
      delta: next - before,
      before,
      after: next,
      location: 'Main Store',
      reason
    });
    S.persistAll(true);
    S.toast(`${item.name}: Qty ${next}`);
  }

  function openStockModal(itemId = '') {
    const form = $('stockForm');
    form.reset();
    const wrap = $('stockProductWrap');
    const sel = $('stockProductSelect');
    sel.innerHTML = S.state.items.map(x => `<option value="${x.id}">${S.esc(x.name)} (Qty: ${x.quantity})</option>`).join('');
    if (itemId) {
      $('stockItemId').value = itemId;
      sel.value = itemId;
      wrap.classList.add('hidden');
    } else {
      $('stockItemId').value = '';
      wrap.classList.remove('hidden');
    }

    const locs = S.state.settings.locations || ['Main Store'];
    const locOpts = locs.map(l => `<option value="${S.esc(l)}">${S.esc(l)}</option>`).join('');
    $('stockLocation').innerHTML = locOpts;
    $('stockFromLocation').innerHTML = locOpts;
    $('stockToLocation').innerHTML = locOpts;
    if (locs.length > 1) $('stockToLocation').value = locs[1];

    syncStockModalInfo();
    $('stockDialog').showModal();
  }

  function syncStockModalInfo() {
    const id = $('stockItemId').value || $('stockProductSelect').value;
    const item = S.state.items.find(x => x.id === id);
    $('stockItemName').textContent = item ? item.name : 'Update stock';
    $('stockCurrentQty').textContent = item ? `Current total quantity: ${item.quantity} ${item.unit || 'pcs'}` : 'Select a product';
    const isTransfer = $('stockType').value === 'transfer';
    $('stockTransferWrap').classList.toggle('hidden', !isTransfer);
    $('stockLocationWrap').classList.toggle('hidden', isTransfer);
  }

  /* ---------- INVENTORY VIEW ---------- */
  function syncFilterChips() {
    document.querySelectorAll('#filterChips .chip').forEach(c => {
      c.classList.toggle('active', c.dataset.filter === activeFilter);
    });
  }

  function renderBarcodeMatchBanner(query) {
    const banner = $('barcodeMatchBanner');
    if (!banner) return;
    const q = query.trim();
    const looksLikeCode = q.length >= 4 && /^[0-9a-zA-Z\-_]+$/.test(q);
    const exact = S.findByBarcodeOrSku(q);

    if (exact && q.length >= 3) {
      banner.className = 'match-banner';
      banner.innerHTML = `
        <div class="match-head">
          <div>
            <small>DIRECT CODE MATCH</small>
            <h3 style="margin:4px 0">${S.esc(exact.name)}</h3>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${exact.barcode ? `<span class="badge code">${S.esc(exact.barcode)}</span>` : ''}
              <span class="badge">Stock: ${exact.quantity}</span>
              <span class="badge gold">Sell: ${S.cash(exact.sellPrice)}</span>
            </div>
          </div>
          <div class="qty-ctrl">
            <button type="button" data-bqact="dec" data-id="${exact.id}">−</button>
            <span>${exact.quantity}</span>
            <button type="button" data-bqact="inc" data-id="${exact.id}">+</button>
          </div>
        </div>
        <div class="match-actions">
          <button type="button" class="primary btn-sm" data-bbact="bill" data-id="${exact.id}">＋ Add to Bill</button>
          <button type="button" class="secondary btn-sm" data-bbact="detail" data-id="${exact.id}">Details</button>
          <button type="button" class="secondary btn-sm" data-bbact="edit" data-id="${exact.id}">Edit</button>
        </div>
      `;
      banner.querySelectorAll('[data-bqact]').forEach(btn => {
        btn.onclick = () => adjustQty(btn.dataset.id, btn.dataset.bqact === 'inc' ? 1 : -1);
      });
      banner.querySelectorAll('[data-bbact]').forEach(btn => {
        btn.onclick = () => {
          if (btn.dataset.bbact === 'detail') openDetail(btn.dataset.id);
          else if (btn.dataset.bbact === 'edit') startEditItem(btn.dataset.id);
          else if (btn.dataset.bbact === 'bill') {
            if (Bill?.addProductToCart(btn.dataset.id, 1)) {
              navigate('sales');
              S.toast(`Added ${exact.name} to bill`);
            }
          }
        };
      });
      return;
    }

    if (looksLikeCode && /\d/.test(q) && !S.state.items.some(x => [x.name, x.sku, x.barcode, x.supplier, x.brand].join(' ').toLowerCase().includes(q.toLowerCase()))) {
      banner.className = 'match-banner not-found';
      banner.innerHTML = `
        <div>
          <small>BARCODE NOT FOUND</small>
          <p style="margin:4px 0">No product matches code <span class="badge code">${S.esc(q)}</span></p>
          <button type="button" class="primary btn-sm" id="bannerAddBarcode">＋ Add Product with Barcode</button>
        </div>
      `;
      $('bannerAddBarcode').onclick = () => startAddWithBarcode(q);
      return;
    }

    banner.className = 'match-banner hidden';
    banner.innerHTML = '';
  }

  function renderProducts() {
    const cats = S.getAllCategories();
    const prevCat = $('categoryFilter').value;
    $('categoryFilter').innerHTML = `<option value="">All categories</option>` +
      cats.map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
    if (cats.includes(prevCat)) $('categoryFilter').value = prevCat;

    const brands = S.getAllBrands();
    const prevBrand = $('brandFilter').value;
    $('brandFilter').innerHTML = `<option value="">All brands</option>` +
      brands.map(b => `<option value="${S.esc(b)}">${S.esc(b)}</option>`).join('');
    if (brands.includes(prevBrand)) $('brandFilter').value = prevBrand;

    const q = $('searchBox').value.trim().toLowerCase();
    $('clearSearchBtn').classList.toggle('hidden', !q);
    renderBarcodeMatchBanner($('searchBox').value);

    const catFilter = $('categoryFilter').value;
    const brandFilter = $('brandFilter').value;

    let list = S.state.items.filter(x => {
      const text = [x.name, x.sku, x.barcode, x.supplier, x.category, x.brand, x.hsn].join(' ').toLowerCase();
      if (q && !text.includes(q)) return false;
      if (catFilter && (x.category || '') !== catFilter) return false;
      if (brandFilter && (x.brand || '') !== brandFilter) return false;
      const qty = S.num(x.quantity, 0);
      const min = S.minThreshold(x);
      if (activeFilter === 'in') return qty > min;
      if (activeFilter === 'low') return qty > 0 && qty <= min;
      if (activeFilter === 'out') return qty === 0;
      if (activeFilter === 'barcode') return Boolean(String(x.barcode || '').trim());
      return true;
    });

    const sort = $('sortSelect').value;
    if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'low-qty') list = [...list].sort((a, b) => S.num(a.quantity) - S.num(b.quantity));
    else if (sort === 'high-price') list = [...list].sort((a, b) => S.num(b.sellPrice) - S.num(a.sellPrice));
    else if (sort === 'value') list = [...list].sort((a, b) => (S.num(b.sellPrice) * S.num(b.quantity)) - (S.num(a.sellPrice) * S.num(a.quantity)));

    $('inventoryMeta').textContent = `${list.length} product(s) · ${list.reduce((s, x) => s + S.num(x.quantity, 0), 0)} units`;
    $('emptyState').classList.toggle('hidden', list.length > 0);
    $('loadSampleBtn').classList.toggle('hidden', S.state.items.length > 0);

    $('productList').innerHTML = list.map(x => {
      const qty = S.num(x.quantity, 0);
      const min = S.minThreshold(x);
      const stockBadge = qty === 0
        ? '<span class="badge out">Out</span>'
        : qty <= min
          ? '<span class="badge low">Low</span>'
          : '';
      const thumb = x.image
        ? `<img src="${S.esc(x.image)}" alt="${S.esc(x.name)}">`
        : S.esc((x.name || '?').slice(0, 2).toUpperCase());

      return `
        <article class="product-card" data-id="${x.id}">
          <div class="prod-top">
            <div class="prod-thumb">${thumb}</div>
            <div class="prod-info">
              <h3>${S.esc(x.name)}</h3>
              <div class="prod-badges">
                ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
                ${x.barcode ? `<span class="badge code">${S.esc(x.barcode)}</span>` : ''}
                ${x.category ? `<span class="badge">${S.esc(x.category)}</span>` : ''}
                <span class="badge">GST ${x.gstRate ?? 18}%</span>
                ${x.trackWarranty ? `<span class="badge gold">${x.warrantyMonths || 12}m War</span>` : ''}
                ${stockBadge}
              </div>
            </div>
          </div>
          <div class="prod-bottom">
            <div class="prod-prices">
              <div><span>Buy</span><b>${S.cash(x.buyPrice)}</b></div>
              <div><span>Sell</span><b>${S.cash(x.sellPrice)}</b></div>
            </div>
            <div class="qty-ctrl" data-no-open="1">
              <button type="button" data-qact="dec" data-id="${x.id}" aria-label="Decrease">−</button>
              <span>${qty}</span>
              <button type="button" data-qact="inc" data-id="${x.id}" aria-label="Increase">+</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    $('productList').querySelectorAll('.product-card').forEach(card => {
      card.onclick = e => {
        if (e.target.closest('[data-no-open]')) return;
        openDetail(card.dataset.id);
      };
    });
    $('productList').querySelectorAll('[data-qact]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        adjustQty(btn.dataset.id, btn.dataset.qact === 'inc' ? 1 : -1);
      };
    });
  }

  /* ---------- ADD / EDIT PRODUCT FORM ---------- */
  function updateDatalists() {
    $('categoryDatalist').innerHTML = S.getAllCategories().map(c => `<option value="${S.esc(c)}">`).join('');
    $('brandDatalist').innerHTML = S.getAllBrands().map(b => `<option value="${S.esc(b)}">`).join('');
    $('supplierDatalist').innerHTML = S.getAllSupplierNames().map(s => `<option value="${S.esc(s)}">`).join('');
    $('unitDatalist').innerHTML = S.getAllUnits().map(u => `<option value="${S.esc(u)}">`).join('');
  }

  function setImagePreview(src) {
    currentImageData = src || '';
    $('imagePreviewBox').innerHTML = src
      ? `<img src="${S.esc(src)}" alt="Preview">`
      : `<span>No image</span>`;
  }

  function resetForm() {
    $('itemForm').reset();
    $('itemId').value = '';
    $('purchaseDate').value = S.todayISO();
    $('quantity').value = 1;
    $('minStock').value = S.state.settings.defaultLowStock || 5;
    $('gstRate').value = 18;
    $('warrantyMonths').value = 12;
    $('trackWarranty').checked = false;
    $('unit').value = 'pcs';
    $('formTitle').textContent = 'Add New Product';
    $('qtyEditHint').classList.add('hidden');
    setImagePreview('');
  }

  function startAddWithBarcode(code) {
    resetForm();
    $('barcode').value = code;
    navigate('product-form');
    $('name').focus();
  }

  function startEditItem(id, asDuplicate = false) {
    const x = S.state.items.find(i => i.id === id);
    if (!x) return;
    resetForm();
    if (!asDuplicate) $('itemId').value = x.id;
    ['name', 'sku', 'barcode', 'category', 'brand', 'supplier', 'description', 'hsn', 'gstRate', 'buyPrice', 'sellPrice', 'marketPrice', 'quantity', 'minStock', 'unit', 'purchaseDate', 'status', 'warrantyMonths']
      .forEach(k => { if ($(k)) $(k).value = x[k] ?? ''; });
    $('trackWarranty').checked = Boolean(x.trackWarranty);
    if (asDuplicate) {
      $('itemId').value = '';
      $('name').value = x.name + ' (Copy)';
      $('sku').value = S.genSKU(x.name);
      $('barcode').value = '';
    }
    $('imageUrl').value = (x.image && !x.image.startsWith('data:')) ? x.image : '';
    setImagePreview(x.image || '');
    $('formTitle').textContent = asDuplicate ? 'Duplicate Product' : 'Edit Product';
    $('qtyEditHint').classList.toggle('hidden', asDuplicate);
    navigate('product-form');
  }

  /* ---------- PRODUCT DETAIL MODAL ---------- */
  function openDetail(id) {
    const x = S.state.items.find(i => i.id === id);
    if (!x) return;
    detailItemId = x.id;
    const markup = S.changePct(x.sellPrice, x.buyPrice);
    const marketDelta = x.marketPrice === '' || x.marketPrice === undefined ? null : S.changePct(x.marketPrice, x.buyPrice);
    const itemSales = S.state.sales.filter(s => s.status !== 'cancelled' && (s.items || []).some(l => l.itemId === x.id)).slice(0, 8);
    const stockLogs = (x.stockHistory || []).slice(0, 10);
    const priceLogs = S.state.priceHistory.filter(p => p.itemId === x.id).slice(0, 10);

    $('detailName').textContent = x.name;
    $('detailBody').innerHTML = `
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:10px">
        <div class="prod-thumb">${x.image ? `<img src="${S.esc(x.image)}" alt="">` : S.esc(x.name.slice(0, 2).toUpperCase())}</div>
        <div>
          <div class="prod-badges">
            ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
            ${x.barcode ? `<span class="badge code">${S.esc(x.barcode)}</span>` : ''}
            ${x.category ? `<span class="badge">${S.esc(x.category)}</span>` : ''}
            ${x.brand ? `<span class="badge">${S.esc(x.brand)}</span>` : ''}
            <span class="badge gold">GST ${x.gstRate ?? 18}%</span>
          </div>
          <div class="hint" style="margin-top:4px">Supplier: ${S.esc(x.supplier || 'Not specified')}${x.hsn ? ' · HSN: ' + S.esc(x.hsn) : ''}</div>
        </div>
      </div>
      ${x.description ? `<p class="hint" style="margin-bottom:8px">${S.esc(x.description)}</p>` : ''}
      <div class="tabs" id="detailTabs">
        <button type="button" class="tab-btn active" data-dtab="overview">Overview</button>
        <button type="button" class="tab-btn" data-dtab="stock">Stock Log (${stockLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="price">Price History (${priceLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="sales">Bills (${itemSales.length})</button>
      </div>
      <div id="dtab-overview">
        <div class="detailgrid">
          <div class="cell"><small>Available Stock</small><b>${x.quantity} ${S.esc(x.unit || 'pcs')}</b></div>
          <div class="cell"><small>Buy Price</small><b>${S.cash(x.buyPrice)}</b></div>
          <div class="cell"><small>Selling Price</small><b>${S.cash(x.sellPrice)}</b></div>
          <div class="cell"><small>Profit / Unit</small><b>${S.cash(x.sellPrice - x.buyPrice)} (${S.pctText(markup)})</b></div>
          <div class="cell"><small>Market Value</small><b>${x.marketPrice === '' ? 'Not set' : S.cash(x.marketPrice)}</b></div>
          <div class="cell"><small>Market vs Buy</small><b>${S.pctText(marketDelta)}</b></div>
          <div class="cell"><small>Warranty</small><b>${x.trackWarranty ? `${x.warrantyMonths || 12} months` : 'Not tracked'}</b></div>
          <div class="cell"><small>Last Sold</small><b>${x.lastSoldAt || 'Never'}</b></div>
        </div>
      </div>
      <div id="dtab-stock" class="hidden">
        ${stockLogs.length
          ? `<div class="timeline">${stockLogs.map(s => `
              <div class="tl-item">
                <div class="tl-rail"><span class="tl-dot"></span><span class="tl-line"></span></div>
                <div class="tl-body">
                  <b>${s.delta > 0 ? '+' : ''}${s.delta} → Qty ${s.after}</b>
                  <div class="hint">${String(s.date).slice(0, 10)} · ${S.esc(s.note || s.type)}</div>
                </div>
              </div>
            `).join('')}</div>`
          : '<p class="hint">No stock change log yet.</p>'}
      </div>
      <div id="dtab-price" class="hidden">
        ${priceLogs.length
          ? priceLogs.map(p => `
              <div class="tx-item" style="cursor:default;margin-bottom:6px">
                <div>
                  <b>${String(p.date).slice(0, 10)} · ${S.esc(p.source)}</b>
                  <div class="hint">Buy: ${S.cash(p.prevBuyPrice)} → ${S.cash(p.newBuyPrice)} · Sell: ${S.cash(p.prevSellPrice)} → ${S.cash(p.newSellPrice)}</div>
                </div>
                <span class="badge gold">${p.newMarginPct.toFixed(1)}% margin</span>
              </div>
            `).join('')
          : '<p class="hint">No buy/sell price changes recorded yet.</p>'}
      </div>
      <div id="dtab-sales" class="hidden">
        ${itemSales.length
          ? itemSales.map(s => {
              const line = (s.items || []).find(l => l.itemId === x.id);
              return `<div class="tx-item" style="cursor:default;margin-bottom:6px"><div><b>${S.esc(s.invoiceNo)} · ${S.esc(s.customerName)}</b><div class="hint">${s.date} · Qty ${line?.qty || 1}</div></div><b>${S.cash(line?.lineTotal || s.grandTotal)}</b></div>`;
            }).join('')
          : '<p class="hint">No sales recorded for this item.</p>'}
      </div>
    `;

    $('detailTabs').querySelectorAll('[data-dtab]').forEach(btn => {
      btn.onclick = () => {
        $('detailTabs').querySelectorAll('[data-dtab]').forEach(b => b.classList.toggle('active', b === btn));
        ['overview', 'stock', 'price', 'sales'].forEach(t => {
          $('dtab-' + t)?.classList.toggle('hidden', t !== btn.dataset.dtab);
        });
      };
    });

    $('detailDialog').showModal();
  }

  /* ---------- CSV EXPORT / IMPORT ---------- */
  function exportProductsCsv() {
    const headers = ['Name', 'SKU', 'Barcode', 'Category', 'Brand', 'Supplier', 'HSN', 'GSTRate', 'BuyPrice', 'SellPrice', 'Quantity', 'MinStock', 'Unit', 'PurchaseDate', 'WarrantyMonths'];
    const rows = S.state.items.map(x => [
      x.name, x.sku || '', x.barcode || '', x.category || '', x.brand || '', x.supplier || '',
      x.hsn || '', x.gstRate ?? 18, x.buyPrice, x.sellPrice, x.quantity, x.minStock ?? 5, x.unit || 'pcs', x.purchaseDate || '', x.warrantyMonths || 0
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
    B.exportFileUniversal(`joy-stock-products-${S.todayISO()}.csv`, 'text/csv', [headers.join(','), ...rows].join('\n'));
  }

  function parseCsvRow(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  async function importProductsCsv(file) {
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter(l => l.trim());
      if (lines.length < 2) return S.toast('CSV has no data rows', true);
      const headers = parseCsvRow(lines[0]).map(h => h.toLowerCase());
      const idxOf = (...names) => names.map(n => headers.indexOf(n)).find(i => i >= 0) ?? -1;
      const iName = idxOf('name', 'product', 'product name');
      if (iName < 0) return S.toast('CSV must contain a "Name" column', true);

      let added = 0;
      for (let r = 1; r < lines.length; r++) {
        const cols = parseCsvRow(lines[r]);
        const name = cols[iName];
        if (!name) continue;
        const get = (...ns) => { const i = idxOf(...ns); return i >= 0 ? cols[i] : ''; };
        const warMonths = S.num(get('warrantymonths', 'warranty'), 0);
        S.state.items.unshift(S.normalizeItem({
          name,
          sku: get('sku') || S.genSKU(name),
          barcode: get('barcode'),
          category: get('category'),
          brand: get('brand'),
          supplier: get('supplier'),
          hsn: get('hsn'),
          gstRate: get('gstrate', 'gst') === '' ? 18 : S.num(get('gstrate', 'gst'), 18),
          buyPrice: S.num(get('buyprice', 'buy'), 0),
          sellPrice: S.num(get('sellprice', 'sell'), 0),
          quantity: S.num(get('quantity', 'qty'), 0),
          minStock: get('minstock') === '' ? 5 : S.num(get('minstock'), 5),
          unit: get('unit') || 'pcs',
          purchaseDate: get('purchasedate') || S.todayISO(),
          trackWarranty: warMonths > 0,
          warrantyMonths: warMonths
        }));
        added++;
      }
      S.persistAll(true);
      S.toast(`Imported ${added} product(s) from CSV`);
    } catch (e) {
      S.toast('CSV import error: ' + e.message, true);
    }
  }

  /* ---------- SAMPLE SHOP & APPLIANCE DATA ---------- */
  function loadSampleShopData() {
    const today = S.todayISO();
    const oldDate = S.addDaysISO(today, -45);
    const fridgeId = S.uid();
    const coolerId = S.uid();
    const washerId = S.uid();
    const cableId = S.uid();
    const mouseId = S.uid();

    S.state.items = [
      S.normalizeItem({
        id: fridgeId, name: 'Samsung 253L Frost-Free Refrigerator', sku: 'SAM-253L', barcode: '8901234560011',
        category: 'Appliances', brand: 'Samsung', supplier: 'Apex Appliance Distributors',
        hsn: '8418', gstRate: 18, trackWarranty: true, warrantyMonths: 24,
        buyPrice: 21500, sellPrice: 25990, marketPrice: 26500, quantity: 4, minStock: 2, unit: 'pcs', purchaseDate: today
      }),
      S.normalizeItem({
        id: coolerId, name: 'Symphony Jumbo 70L Desert Air Cooler', sku: 'SYM-70L', barcode: '8901234560028',
        category: 'Coolers', brand: 'Symphony', supplier: 'Apex Appliance Distributors',
        hsn: '8479', gstRate: 18, trackWarranty: true, warrantyMonths: 12,
        buyPrice: 7800, sellPrice: 9990, marketPrice: 10500, quantity: 6, minStock: 3, unit: 'pcs', purchaseDate: today
      }),
      S.normalizeItem({
        id: washerId, name: 'LG 7Kg Inverter Front-Load Washing Machine', sku: 'LG-7KG-FL', barcode: '8901234560035',
        category: 'Appliances', brand: 'LG', supplier: 'Metro Electronics Hub',
        hsn: '8450', gstRate: 18, trackWarranty: true, warrantyMonths: 24,
        buyPrice: 24500, sellPrice: 29990, marketPrice: 31000, quantity: 2, minStock: 2, unit: 'pcs', purchaseDate: oldDate
      }),
      S.normalizeItem({
        id: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', barcode: '8901234567890',
        category: 'Accessories', brand: 'JoyTech', supplier: 'Metro Electronics Hub',
        hsn: '8544', gstRate: 18, trackWarranty: false, warrantyMonths: 0,
        buyPrice: 95, sellPrice: 199, marketPrice: 120, quantity: 18, minStock: 5, unit: 'pcs', purchaseDate: today
      }),
      S.normalizeItem({
        id: mouseId, name: 'Wireless Silent Optical Mouse', sku: 'MOU-3094', barcode: '6920261234567',
        category: 'Accessories', brand: 'LogiPro', supplier: 'Metro Electronics Hub',
        hsn: '8471', gstRate: 18, trackWarranty: true, warrantyMonths: 12,
        buyPrice: 260, sellPrice: 499, marketPrice: 310, quantity: 9, minStock: 4, unit: 'pcs', purchaseDate: oldDate
      })
    ];

    S.state.customCategories = ['Appliances', 'Coolers', 'Accessories'];
    S.state.suppliers = [
      { id: S.uid(), name: 'Apex Appliance Distributors', business: 'Apex Distributors Pvt Ltd', contact: 'Vikram Shah', phone: '+91 98200 11223', email: 'sales@apexdist.in', outstanding: 0, address: 'Mumbai, MH', notes: 'Home appliances & cooling' },
      { id: S.uid(), name: 'Metro Electronics Hub', business: 'Metro Hub LLP', contact: 'Rohan Mehta', phone: '+91 98111 44556', email: 'orders@metrohub.in', outstanding: 12000, address: 'Pune, MH', notes: 'Net 15 days' }
    ];

    // Add 1 sample GST bill + 1 Non-GST bill + 1 Cashbook expense + 1 Credit customer + Warranty records + Price history
    const saleRes = Bill.commitSaleRecord({
      cartLines: [
        { itemId: coolerId, name: 'Symphony Jumbo 70L Desert Air Cooler', sku: 'SYM-70L', barcode: '8901234560028', hsn: '8479', qty: 1, unitPrice: 9990, buyPrice: 7800, discountType: 'flat', discountValue: 190, gstRate: 18, serialNumbers: ['SYM-2026-88412'], warrantyMonths: 12 },
        { itemId: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', barcode: '8901234567890', hsn: '8544', qty: 2, unitPrice: 199, buyPrice: 95, discountType: 'flat', discountValue: 0, gstRate: 18, serialNumbers: [], warrantyMonths: 0 }
      ],
      billingMode: 'gst',
      gstInclusive: true,
      supplyType: 'intra',
      date: today,
      customerName: 'Amit Sharma',
      customerPhone: '+91 98220 77889',
      customerAddress: 'MG Road, Nashik',
      paymentMode: 'partial',
      paidAmount: 6000
    });

    Bill.commitSaleRecord({
      cartLines: [
        { itemId: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', barcode: '8901234567890', hsn: '8544', qty: 3, unitPrice: 190, buyPrice: 95, discountType: 'flat', discountValue: 0, gstRate: 0, serialNumbers: [], warrantyMonths: 0 }
      ],
      billingMode: 'non-gst',
      date: today,
      customerName: 'Walk-in Customer',
      paymentMode: 'cash'
    });

    // Add an expiring warranty sample for immediate visibility
    M.addWarrantyRecord({
      itemId: fridgeId,
      itemName: 'Samsung 253L Frost-Free Refrigerator',
      brand: 'Samsung',
      model: 'SAM-253L',
      serialNumber: 'SAM-RF-994021',
      purchaseDate: S.addDaysISO(S.addMonthsISO(today, -24), 15),
      warrantyMonths: 24,
      customerName: 'Priya Patel',
      customerPhone: '+91 97650 33221',
      invoiceNo: 'GST-0000',
      supplier: 'Apex Appliance Distributors',
      notes: 'Demo expiring warranty reminder'
    });

    // Sample Cashbook expenses
    S.state.cashbook.unshift(
      { id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'expense', category: 'Electricity Bill', amount: 850, mode: 'UPI', party: 'MSEDCL', note: 'Shop monthly electricity bill', linkedId: '' },
      { id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'expense', category: 'Transport / Freight', amount: 400, mode: 'Cash', party: 'Tempo Delivery', note: 'Cooler delivery cartage', linkedId: '' },
      { id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'expense', category: 'Labour / Wages', amount: 500, mode: 'Cash', party: 'Helper Raju', note: 'Loading & installation help', linkedId: '' }
    );

    // Sample Price History entry
    S.recordPriceChange({
      item: S.state.items[0],
      supplier: 'Apex Appliance Distributors',
      source: 'Purchase PINV-001',
      prevBuy: 20500,
      newBuy: 21500,
      prevSell: 24990,
      newSell: 25990
    });

    if (saleRes.ok) {
      S.persistAll(true);
      S.toast('Sample shop & appliance data loaded!');
    }
  }

  /* ---------- SETTINGS VIEW ---------- */
  function renderSettings() {
    const st = S.state.settings;
    const setVal = (id, v) => { if ($(id)) $(id).value = v ?? ''; };
    setVal('settingsShopName', st.shopName);
    setVal('settingsShopPhone', st.shopPhone);
    setVal('settingsShopEmail', st.shopEmail);
    setVal('settingsShopAddress', st.shopAddress);
    setVal('settingsShopGstin', st.shopGstin);
    setVal('settingsShopState', st.shopState);
    setVal('settingsShopStateCode', st.shopStateCode);
    setVal('settingsDefaultBillMode', st.defaultBillingMode);
    setVal('settingsGstPrefix', st.gstPrefix);
    setVal('settingsNextGstSeq', st.nextGstSeq);
    setVal('settingsNonGstPrefix', st.nonGstPrefix);
    setVal('settingsNextNonGstSeq', st.nextNonGstSeq);
    setVal('settingsInvoiceFooter', st.invoiceFooter);
    setVal('settingsLowStock', st.defaultLowStock);
    setVal('settingsDeadStockDays', st.deadStockDays);
    if ($('settingsGstInclusive')) $('settingsGstInclusive').checked = Boolean(st.defaultGstInclusive);
    if ($('settingsBeep')) $('settingsBeep').checked = Boolean(st.scannerBeep);

    // Update topbar shop title
    const brandH1 = document.querySelector('.brand h1');
    if (brandH1 && st.shopName && st.shopName !== 'JOY STOCK MANAGER') {
      brandH1.textContent = st.shopName.slice(0, 18);
    }

    const locList = $('locationList');
    if (locList) {
      locList.innerHTML = (st.locations || ['Main Store']).map(l => `
        <span class="badge gold">
          ${S.esc(l)}
          ${l !== 'Main Store' ? `<button type="button" class="link-btn" data-del-loc="${S.esc(l)}" style="padding:0 2px;font-size:11px">✕</button>` : ''}
        </span>
      `).join('');
      locList.querySelectorAll('[data-del-loc]').forEach(btn => {
        btn.onclick = () => {
          st.locations = st.locations.filter(x => x !== btn.dataset.delLoc);
          S.persistAll(true);
        };
      });
    }
  }

  function wireSettingsEvents() {
    const bindSetting = (id, key, transform = v => v) => {
      const el = $(id);
      if (!el) return;
      el.onchange = () => {
        const val = el.type === 'checkbox' ? el.checked : transform(el.value);
        S.state.settings[key] = val;
        S.persistAll(true);
      };
    };

    bindSetting('settingsShopName', 'shopName', v => v.trim() || 'JOY STOCK MANAGER');
    bindSetting('settingsShopPhone', 'shopPhone', v => v.trim());
    bindSetting('settingsShopEmail', 'shopEmail', v => v.trim());
    bindSetting('settingsShopAddress', 'shopAddress', v => v.trim());
    bindSetting('settingsShopGstin', 'shopGstin', v => v.trim().toUpperCase());
    bindSetting('settingsShopState', 'shopState', v => v.trim());
    bindSetting('settingsShopStateCode', 'shopStateCode', v => v.trim());
    bindSetting('settingsDefaultBillMode', 'defaultBillingMode');
    bindSetting('settingsGstInclusive', 'defaultGstInclusive');
    bindSetting('settingsGstPrefix', 'gstPrefix', v => v.trim() || 'GST-');
    bindSetting('settingsNextGstSeq', 'nextGstSeq', v => Math.max(1, S.num(v, 1)));
    bindSetting('settingsNonGstPrefix', 'nonGstPrefix', v => v.trim() || 'BILL-');
    bindSetting('settingsNextNonGstSeq', 'nextNonGstSeq', v => Math.max(1, S.num(v, 1)));
    bindSetting('settingsInvoiceFooter', 'invoiceFooter', v => v.trim());
    bindSetting('settingsLowStock', 'defaultLowStock', v => Math.max(0, S.num(v, 5)));
    bindSetting('settingsDeadStockDays', 'deadStockDays', v => Math.max(1, S.num(v, 30)));
    bindSetting('settingsBeep', 'scannerBeep');

    $('locationForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = $('newLocationName').value.trim();
      if (!name) return;
      if (!S.state.settings.locations.includes(name)) S.state.settings.locations.push(name);
      $('newLocationName').value = '';
      S.persistAll(true);
      S.toast('Location added');
    });
  }

  /* ---------- WIRE MAIN EVENTS ---------- */
  function wireMainEvents() {
    applyTheme((typeof localStorage !== 'undefined' && localStorage.getItem(S.KEYS.theme)) || 'royal-dark');
    $('settingsTheme').onchange = e => applyTheme(e.target.value);
    $('settingsDarkToggle').onchange = e => applyTheme(e.target.checked ? 'royal-dark' : 'royal-light');
    $('themeToggle').onclick = () => applyTheme(document.documentElement.dataset.theme === 'royal-light' ? 'royal-dark' : 'royal-light');

    document.querySelectorAll('[data-nav]').forEach(el => {
      el.onclick = () => navigate(el.dataset.nav);
    });
    document.querySelectorAll('[data-qa]').forEach(btn => {
      btn.onclick = () => {
        const qa = btn.dataset.qa;
        if (qa === 'add') { resetForm(); navigate('product-form'); }
        else if (qa === 'scan') { Scan.setScanMode('cart'); navigate('scanner'); Scan.startCam(); }
        else if (qa === 'stock') openStockModal('');
        else navigate(qa);
      };
    });

    $('moreMenuBtn').onclick = () => $('moreDialog').showModal();
    $('closeMoreBtn').onclick = () => $('moreDialog').close();

    // Dashboard controls
    $('dashAddBtn').onclick = () => { resetForm(); navigate('product-form'); };
    $('dashScanBtn').onclick = () => { Scan.setScanMode('search'); navigate('scanner'); Scan.startCam(); };
    $('dashSearch')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('searchBox').value = $('dashSearch').value;
        navigate('inventory');
        renderProducts();
      }
    });
    $('viewAlertsBtn').onclick = () => {
      activeFilter = 'low';
      syncFilterChips();
      navigate('inventory');
    };

    // Inventory controls
    $('prodAddBtn').onclick = () => { resetForm(); navigate('product-form'); };
    $('prodScanBtn').onclick = () => { Scan.setScanMode('search'); navigate('scanner'); Scan.startCam(); };
    $('searchBox').oninput = renderProducts;
    $('searchBox').onkeydown = e => {
      if (e.key === 'Enter') {
        const match = S.findByBarcodeOrSku($('searchBox').value);
        if (match) { e.preventDefault(); openDetail(match.id); }
      }
    };
    $('clearSearchBtn').onclick = () => { $('searchBox').value = ''; renderProducts(); $('searchBox').focus(); };
    $('categoryFilter').onchange = renderProducts;
    $('brandFilter').onchange = renderProducts;
    $('sortSelect').onchange = renderProducts;
    document.querySelectorAll('#filterChips .chip').forEach(chip => {
      chip.onclick = () => {
        activeFilter = chip.dataset.filter;
        syncFilterChips();
        renderProducts();
      };
    });
    $('loadSampleBtn').onclick = loadSampleShopData;
    $('exportProductsBtn').onclick = exportProductsCsv;
    $('exportCsvBtn')?.addEventListener('click', exportProductsCsv);
    $('importProductsFile')?.addEventListener('change', e => {
      if (e.target.files?.[0]) importProductsCsv(e.target.files[0]);
      e.target.value = '';
    });
    $('importCsvFile')?.addEventListener('change', e => {
      if (e.target.files?.[0]) importProductsCsv(e.target.files[0]);
      e.target.value = '';
    });

    // Product Form
    $('cancelEdit').onclick = () => { resetForm(); navigate('inventory'); };
    $('scanForFormBtn').onclick = () => { Scan.setScanMode('form'); navigate('scanner'); Scan.startCam(); };
    $('imageUrl').oninput = e => setImagePreview(e.target.value.trim());
    $('clearImageBtn').onclick = () => { $('imageUrl').value = ''; $('imageFile').value = ''; setImagePreview(''); };
    $('imageFile').onchange = e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const max = 240;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          $('imageUrl').value = '';
          setImagePreview(canvas.toDataURL('image/jpeg', 0.78));
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    };

    $('itemForm').onsubmit = e => {
      e.preventDefault();
      const id = $('itemId').value || S.uid();
      const old = S.state.items.find(x => x.id === id);
      const name = $('name').value.trim();
      if (!name) return S.toast('Enter product name', true);

      const barcode = $('barcode').value.trim();
      const duplicate = S.state.items.find(y => barcode && y.barcode && y.barcode.trim().toLowerCase() === barcode.toLowerCase() && y.id !== id);
      if (duplicate) return S.toast('Barcode already belongs to ' + duplicate.name, true);

      const newQty = S.num($('quantity').value, 0);
      const newBuy = S.num($('buyPrice').value, 0);
      const newSell = S.num($('sellPrice').value, 0);
      const supplierName = $('supplier').value.trim();

      const itemObj = S.normalizeItem({
        ...(old || {}),
        id,
        name,
        sku: $('sku').value.trim() || old?.sku || S.genSKU(name),
        barcode,
        category: $('category').value.trim(),
        brand: $('brand').value.trim(),
        supplier: supplierName,
        description: $('description').value.trim(),
        hsn: $('hsn').value.trim(),
        gstRate: $('gstRate').value === '' ? 18 : S.num($('gstRate').value, 18),
        trackWarranty: $('trackWarranty').checked,
        warrantyMonths: $('trackWarranty').checked ? Math.max(1, S.num($('warrantyMonths').value, 12)) : 0,
        buyPrice: newBuy,
        sellPrice: newSell,
        marketPrice: $('marketPrice').value === '' ? '' : S.num($('marketPrice').value, 0),
        quantity: newQty,
        minStock: $('minStock').value === '' ? (S.state.settings.defaultLowStock || 5) : S.num($('minStock').value, 5),
        unit: $('unit').value.trim() || 'pcs',
        purchaseDate: $('purchaseDate').value || S.todayISO(),
        status: $('status').value || 'active',
        image: currentImageData || $('imageUrl').value.trim(),
        updatedAt: new Date().toISOString()
      });

      if (old) {
        if (S.num(old.quantity, 0) !== newQty) {
          S.recordStockMovement({
            item: itemObj,
            type: 'correction',
            delta: newQty - S.num(old.quantity, 0),
            before: S.num(old.quantity, 0),
            after: newQty,
            reason: 'Edited in product form'
          });
        }
        S.recordPriceChange({
          item: itemObj,
          supplier: supplierName,
          source: 'Product Edit',
          prevBuy: old.buyPrice,
          newBuy,
          prevSell: old.sellPrice,
          newSell
        });
        S.state.items = S.state.items.map(y => y.id === id ? itemObj : y);
      } else {
        S.recordStockMovement({
          item: itemObj,
          type: 'in',
          delta: newQty,
          before: 0,
          after: newQty,
          reason: 'Initial stock'
        });
        S.state.items.unshift(itemObj);
      }

      S.persistAll(true);
      resetForm();
      navigate('inventory');
      S.toast('Product saved');
    };

    // Detail Dialog Actions
    $('closeDetail').onclick = () => $('detailDialog').close();
    $('editDetail').onclick = () => { if (detailItemId) { $('detailDialog').close(); startEditItem(detailItemId, false); } };
    $('duplicateDetail').onclick = () => { if (detailItemId) { $('detailDialog').close(); startEditItem(detailItemId, true); } };
    $('detailAdjustBtn').onclick = () => { if (detailItemId) { $('detailDialog').close(); openStockModal(detailItemId); } };
    $('detailSellBtn').onclick = () => {
      if (!detailItemId) return;
      $('detailDialog').close();
      if (Bill?.addProductToCart(detailItemId, 1)) {
        navigate('sales');
        S.toast('Added to bill');
      }
    };
    $('detailPurchaseBtn').onclick = () => {
      if (!detailItemId) return;
      $('detailDialog').close();
      navigate('purchases');
    };
    $('deleteDetail').onclick = async () => {
      const it = S.state.items.find(x => x.id === detailItemId);
      if (!it) return;
      const ok = await S.askConfirm('Delete Product', `Remove "${it.name}" from inventory?`, 'Delete');
      if (!ok) return;
      S.state.items = S.state.items.filter(x => x.id !== it.id);
      $('detailDialog').close();
      S.persistAll(true);
      S.toast('Product deleted');
    };

    // Stock Movement Modal
    $('stockCancel').onclick = () => $('stockDialog').close();
    $('stockCancelBtn').onclick = () => $('stockDialog').close();
    $('stockProductSelect').onchange = syncStockModalInfo;
    $('stockType').onchange = syncStockModalInfo;
    $('stockForm').onsubmit = e => {
      e.preventDefault();
      const id = $('stockItemId').value || $('stockProductSelect').value;
      const item = S.state.items.find(x => x.id === id);
      if (!item) return S.toast('Choose a product', true);
      const type = $('stockType').value;
      const qty = Math.max(0, S.num($('stockQty').value, 0));
      const reason = $('stockReason').value.trim() || type;
      const note = $('stockNote').value.trim();
      const before = S.num(item.quantity, 0);
      item.locations = item.locations || { 'Main Store': before };

      if (type === 'transfer') {
        const fromL = $('stockFromLocation').value;
        const toL = $('stockToLocation').value;
        if (fromL === toL) return S.toast('Select different source and target locations', true);
        item.locations[fromL] = Math.max(0, S.num(item.locations[fromL], 0) - qty);
        item.locations[toL] = S.num(item.locations[toL], 0) + qty;
        S.recordStockMovement({ item, type: 'transfer', delta: 0, before, after: before, fromLocation: fromL, toLocation: toL, reason: `${fromL} → ${toL}`, note });
      } else {
        const loc = $('stockLocation').value || 'Main Store';
        let after = before;
        if (type === 'in' || type === 'returned') after = before + qty;
        else if (type === 'out' || type === 'damaged') after = Math.max(0, before - qty);
        else if (type === 'adjustment') after = qty;
        const delta = after - before;
        item.quantity = after;
        item.locations[loc] = Math.max(0, S.num(item.locations[loc], before) + delta);
        S.recordStockMovement({ item, type, delta, before, after, location: loc, reason, note });
      }
      item.updatedAt = new Date().toISOString();
      $('stockDialog').close();
      S.persistAll(true);
      S.toast('Stock movement saved');
    };
  }

  function renderAll() {
    updateDatalists();
    Rep?.renderDashboard();
    renderProducts();
    Bill?.renderSalesView();
    M?.renderPurchases();
    M?.renderCashbook();
    M?.renderCredits();
    M?.renderWarranties();
    M?.renderSuppliers();
    M?.renderCategories();
    M?.refreshModuleSelects();
    Rep?.renderAnalytics();
    Rep?.renderReportOutput();
    renderSettings();
    B?.renderBackupView();
  }

  function init() {
    S.setRenderCallback(renderAll);
    wireMainEvents();
    wireSettingsEvents();
    Bill?.wireBillingEvents();
    Scan?.wireScannerEvents();
    M?.wireModuleEvents();
    Rep?.wireReportEvents();
    B?.wireBackupEvents();

    resetForm();
    renderAll();

    if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.hostname.includes('appassets')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Run automatic daily backup safely after UI renders
    setTimeout(() => { B?.runAutoBackupIfNeeded(false); }, 600);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') B?.runAutoBackupIfNeeded(false);
    });
  }

  global.JoyApp = {
    navigate,
    adjustQty,
    openDetail,
    startAddWithBarcode,
    startEditItem,
    openStockModal,
    renderAll
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
