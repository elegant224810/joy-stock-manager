/* ==========================================================================
   JOY STOCK MANAGER V4 — Master Application Controller (Royal Gold Edition)
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState;
  const C = global.JoyCrypto;
  const I18n = global.JoyI18n;
  const Auth = global.JoyAuth;
  const B = global.JoyBackup;
  const Sync = global.JoySync;
  const CRM = global.JoyCrm;
  const ACC = global.JoyAccounting;
  const INV = global.JoyInventory;
  const Bill = global.JoyBilling;
  const Scan = global.JoyScanner;
  const Rep = global.JoyReports;
  const Diag = global.JoyDiagnostics;

  const $ = id => document.getElementById(id);

  let currentView = 'dashboard';
  let detailItemId = null;
  let currentImageData = '';

  /* ---------- THEME & LANGUAGE ---------- */
  function applyTheme(theme) {
    const next = S.VALID_THEMES.includes(theme) ? theme : 'royal-dark';
    document.documentElement.dataset.theme = next;
    S.state.settings.theme = next;
    if ($('settingsTheme')) $('settingsTheme').value = next;
    if ($('settingsDarkToggle')) $('settingsDarkToggle').checked = next === 'royal-dark';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = next.includes('light') ? '#faf9f5' : '#0b0b0d';
    try { localStorage.setItem('joy-stock-theme', next); } catch {}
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
    if (targetId === 'diagnostics') Diag?.renderDiagnosticsView();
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
    if (!S.hasPermission('adjustStock')) {
      return S.toast('Permission denied: Owner/Manager approval required to adjust stock.', true);
    }
    const item = S.state.items.find(x => x.id === id);
    if (!item) return;
    const before = S.num(item.quantity, 0);
    const next = Math.max(0, before + delta);
    if (next === before) return;
    item.quantity = next;
    item.locations = item.locations || { 'Main Store': before };
    item.locations['Main Store'] = Math.max(0, S.num(item.locations['Main Store'], before) + (next - before));
    item.updatedAt = new Date().toISOString();
    S.recordStockMovement({ item, type: delta >= 0 ? 'in' : 'out', delta: next - before, before, after: next, reason });
    S.persistAll(true);
    S.toast(`${item.name}: Qty ${next}`);
  }

  function openStockModal(itemId = '') {
    if (!S.hasPermission('adjustStock')) {
      return S.toast('Permission denied: Stock adjustment approval required.', true);
    }
    const form = $('stockForm');
    form.reset();
    const wrap = $('stockProductWrap');
    const sel = $('stockProductSelect');
    sel.innerHTML = S.state.items.map(x => `<option value="${x.id}">${S.esc(x.name)} (Qty: ${x.quantity})</option>`).join('');
    if (itemId) { $('stockItemId').value = itemId; sel.value = itemId; wrap.classList.add('hidden'); }
    else { $('stockItemId').value = ''; wrap.classList.remove('hidden'); }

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
    $('stockCurrentQty').textContent = item ? `Current total: ${item.quantity} ${item.unit || 'pcs'}` : 'Select a product';
    const isTransfer = $('stockType').value === 'transfer';
    $('stockTransferWrap').classList.toggle('hidden', !isTransfer);
    $('stockLocationWrap').classList.toggle('hidden', isTransfer);
  }

  /* ---------- BARCODE MATCH BANNER & GLOBAL SEARCH ---------- */
  function renderBarcodeMatchBanner(query) {
    const banner = $('barcodeMatchBanner');
    if (!banner) return;
    const q = query.trim();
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
      banner.querySelectorAll('[data-bqact]').forEach(b => b.onclick = () => adjustQty(b.dataset.id, b.dataset.bqact === 'inc' ? 1 : -1));
      banner.querySelectorAll('[data-bbact]').forEach(b => b.onclick = () => {
        if (b.dataset.bbact === 'detail') openDetail(b.dataset.id);
        else if (b.dataset.bbact === 'edit') startEditItem(b.dataset.id);
        else if (b.dataset.bbact === 'bill' && Bill?.addProductToCart(b.dataset.id, 1)) navigate('sales');
      });
      return;
    }
    if (q.length >= 4 && /^[0-9a-zA-Z\-_]+$/.test(q) && /\d/.test(q) && !S.state.items.some(x => [x.name, x.sku, x.barcode].join(' ').toLowerCase().includes(q.toLowerCase()))) {
      banner.className = 'match-banner not-found';
      banner.innerHTML = `<div><small>BARCODE NOT FOUND</small><p style="margin:4px 0">No product matches <span class="badge code">${S.esc(q)}</span></p><button type="button" class="primary btn-sm" id="bannerAddBarcode">＋ Add Product with Barcode</button></div>`;
      $('bannerAddBarcode').onclick = () => startAddWithBarcode(q);
      return;
    }
    banner.className = 'match-banner hidden';
    banner.innerHTML = '';
  }

  function renderGlobalSearchResults(query) {
    const box = $('globalSearchResults');
    if (!box) return;
    const q = String(query || '').trim().toLowerCase();
    if (q.length < 2) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    const hits = [];
    S.state.items.filter(x => [x.name, x.sku, x.barcode, x.brand, x.hsn].join(' ').toLowerCase().includes(q)).slice(0, 4).forEach(x => {
      hits.push({ label: x.name, meta: `Product · Stock ${x.quantity} · ${S.cash(x.sellPrice)}`, act: () => openDetail(x.id) });
    });
    S.state.sales.filter(s => [s.invoiceNo, s.customerName, s.customerPhone].join(' ').toLowerCase().includes(q)).slice(0, 3).forEach(s => {
      hits.push({ label: `${s.invoiceNo} · ${s.customerName}`, meta: `Bill · ${s.date} · ${S.cash(s.grandTotal)}`, act: () => Bill.openInvoiceModal(s.id) });
    });
    S.state.credits.filter(c => [c.name, c.phone].join(' ').toLowerCase().includes(q)).slice(0, 3).forEach(c => {
      hits.push({ label: c.name, meta: `Customer · Balance ${S.cash(CRM.getCustomerBalance(c))}`, act: () => CRM.openCreditDetail(c.id) });
    });
    S.state.warranties.filter(w => [w.serialNumber, w.itemName, w.customerName].join(' ').toLowerCase().includes(q)).slice(0, 2).forEach(w => {
      hits.push({ label: `SN: ${w.serialNumber}`, meta: `Warranty · ${w.itemName}`, act: () => navigate('warranty') });
    });

    box.classList.remove('hidden');
    box.innerHTML = hits.length
      ? hits.map((h, i) => `<div class="mini-item" data-gs-idx="${i}"><div><b>${S.esc(h.label)}</b><div class="hint">${S.esc(h.meta)}</div></div><span>→</span></div>`).join('')
      : '<p class="hint" style="padding:8px">No matching records across inventory, bills, customers or serials.</p>';
    box.querySelectorAll('[data-gs-idx]').forEach(el => el.onclick = () => { box.classList.add('hidden'); hits[+el.dataset.gsIdx].act(); });
  }

  /* ---------- PRODUCT FORM & DETAIL ---------- */
  function updateDatalists() {
    $('categoryDatalist').innerHTML = S.getAllCategories().map(c => `<option value="${S.esc(c)}">`).join('');
    $('brandDatalist').innerHTML = S.getAllBrands().map(b => `<option value="${S.esc(b)}">`).join('');
    $('supplierDatalist').innerHTML = S.getAllSupplierNames().map(s => `<option value="${S.esc(s)}">`).join('');
    $('unitDatalist').innerHTML = S.getAllUnits().map(u => `<option value="${S.esc(u)}">`).join('');
  }

  function setImagePreview(src) {
    const clean = C.sanitizeImageUrl(src || '');
    currentImageData = clean;
    $('imagePreviewBox').innerHTML = clean ? `<img src="${S.esc(clean)}" alt="Preview">` : `<span>No photo</span>`;
    if ($('clearImageBtn')) $('clearImageBtn').disabled = !clean;
  }

  function readImageFileToPreview(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas'), max = 360, scale = Math.min(1, max / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        setImagePreview(canvas.toDataURL('image/jpeg', 0.80));
      };
      img.onerror = () => S.toast('Could not load selected image', true);
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function resetForm() {
    $('itemForm').reset();
    $('itemId').value = '';
    $('purchaseDate').value = S.todayISO();
    $('quantity').value = 1;
    $('minStock').value = S.state.settings.defaultLowStock || 5;
    $('maxStock').value = 0;
    $('reorderPoint').value = S.state.settings.defaultLowStock || 5;
    $('gstRate').value = 18;
    $('warrantyMonths').value = 12;
    $('trackWarranty').checked = false;
    $('unit').value = 'pcs';
    $('formTitle').textContent = 'Add New Product';
    $('qtyEditHint').classList.add('hidden');
    if ($('imageFile')) $('imageFile').value = '';
    if ($('cameraImageFile')) $('cameraImageFile').value = '';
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
    ['name', 'sku', 'barcode', 'category', 'brand', 'supplier', 'description', 'hsn', 'gstRate', 'mrp', 'buyPrice', 'sellPrice', 'marketPrice', 'quantity', 'minStock', 'maxStock', 'reorderPoint', 'unit', 'batchNo', 'expiryDate', 'purchaseDate', 'status', 'warrantyMonths']
      .forEach(k => { if ($(k)) $(k).value = x[k] ?? ''; });
    $('trackWarranty').checked = Boolean(x.trackWarranty);
    if (asDuplicate) { $('itemId').value = ''; $('name').value = x.name + ' (Copy)'; $('sku').value = S.genSKU(x.name); $('barcode').value = ''; }
    setImagePreview(x.image || '');
    $('formTitle').textContent = asDuplicate ? 'Duplicate Product' : 'Edit Product';
    $('qtyEditHint').classList.toggle('hidden', asDuplicate);
    navigate('product-form');
  }

  function openDetail(id) {
    const x = S.state.items.find(i => i.id === id);
    if (!x) return;
    detailItemId = x.id;
    const canSeeProfit = S.hasPermission('viewProfit');
    const markup = S.changePct(x.sellPrice, x.buyPrice);
    const stockLogs = (x.stockHistory || []).slice(0, 10);
    const priceLogs = S.state.priceHistory.filter(p => p.itemId === x.id).slice(0, 10);
    const itemSales = S.state.sales.filter(s => s.status !== 'cancelled' && (s.items || []).some(l => l.itemId === x.id)).slice(0, 8);

    $('detailName').textContent = x.name;
    $('detailBody').innerHTML = `
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:10px">
        <div class="prod-thumb">${x.image ? `<img src="${S.esc(x.image)}" alt="">` : S.esc(x.name.slice(0, 2).toUpperCase())}</div>
        <div>
          <div class="prod-badges">
            ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
            ${x.barcode ? `<span class="badge code">${S.esc(x.barcode)}</span>` : ''}
            ${x.category ? `<span class="badge">${S.esc(x.category)}</span>` : ''}
            <span class="badge gold">GST ${x.gstRate ?? 18}%</span>
          </div>
          <div class="hint" style="margin-top:4px">Supplier: ${S.esc(x.supplier || 'N/A')}${x.hsn ? ' · HSN: ' + S.esc(x.hsn) : ''}${x.batchNo ? ' · Batch: ' + S.esc(x.batchNo) : ''}</div>
        </div>
      </div>
      <div class="tabs" id="detailTabs">
        <button type="button" class="tab-btn active" data-dtab="overview">Overview</button>
        <button type="button" class="tab-btn" data-dtab="stock">Stock Log (${stockLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="price">Price History (${priceLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="sales">Bills (${itemSales.length})</button>
      </div>
      <div id="dtab-overview">
        <div class="detailgrid">
          <div class="cell"><small>Available Stock</small><b>${x.quantity} ${S.esc(x.unit || 'pcs')}</b></div>
          <div class="cell"><small>Min / Reorder / Max</small><b>${S.minThreshold(x)} / ${x.reorderPoint ?? S.minThreshold(x)} / ${x.maxStock || '—'}</b></div>
          <div class="cell"><small>Buy Price</small><b>${S.cash(x.buyPrice)}</b></div>
          <div class="cell"><small>Sell / MRP</small><b>${S.cash(x.sellPrice)}${x.mrp ? ' / ' + S.cash(x.mrp) : ''}</b></div>
          <div class="cell"><small>Profit / Unit</small><b>${canSeeProfit ? `${S.cash(x.sellPrice - x.buyPrice)} (${S.pctText(markup)})` : 'Restricted'}</b></div>
          <div class="cell"><small>Expiry / Warranty</small><b>${x.expiryDate || (x.trackWarranty ? `${x.warrantyMonths || 12}m War` : '—')}</b></div>
        </div>
      </div>
      <div id="dtab-stock" class="hidden">
        ${stockLogs.length ? stockLogs.map(s => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${s.delta > 0 ? '+' : ''}${s.delta} → ${s.after}</b><div class="hint">${String(s.date).slice(0, 10)} · ${S.esc(s.note || s.type)}</div></div></div>`).join('') : '<p class="hint">No stock log.</p>'}
      </div>
      <div id="dtab-price" class="hidden">
        ${priceLogs.length ? priceLogs.map(p => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${String(p.date).slice(0, 10)} · ${S.esc(p.source)}</b><div class="hint">Buy ${S.cash(p.prevBuyPrice)}→${S.cash(p.newBuyPrice)} · Sell ${S.cash(p.prevSellPrice)}→${S.cash(p.newSellPrice)}</div></div><span class="badge gold">${p.newMarginPct.toFixed(1)}%</span></div>`).join('') : '<p class="hint">No price history.</p>'}
      </div>
      <div id="dtab-sales" class="hidden">
        ${itemSales.length ? itemSales.map(s => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${S.esc(s.invoiceNo)} · ${S.esc(s.customerName)}</b><div class="hint">${s.date}</div></div><b>${S.cash(s.grandTotal)}</b></div>`).join('') : '<p class="hint">No bills yet.</p>'}
      </div>
    `;
    $('detailTabs').querySelectorAll('[data-dtab]').forEach(btn => {
      btn.onclick = () => {
        $('detailTabs').querySelectorAll('[data-dtab]').forEach(b => b.classList.toggle('active', b === btn));
        ['overview', 'stock', 'price', 'sales'].forEach(t => $('dtab-' + t)?.classList.toggle('hidden', t !== btn.dataset.dtab));
      };
    });
    $('detailDialog').showModal();
  }

  /* ---------- CSV EXPORT / IMPORT ---------- */
  function exportProductsCsv() {
    if (!S.hasPermission('exportData')) return S.toast('Permission denied: Export disabled for this role.', true);
    const headers = ['Name', 'SKU', 'Barcode', 'Category', 'Brand', 'Supplier', 'HSN', 'GSTRate', 'MRP', 'BuyPrice', 'SellPrice', 'Quantity', 'MinStock', 'ReorderPoint', 'Unit', 'BatchNo', 'ExpiryDate', 'WarrantyMonths'];
    const rows = S.state.items.map(x => [
      x.name, x.sku || '', x.barcode || '', x.category || '', x.brand || '', x.supplier || '',
      x.hsn || '', x.gstRate ?? 18, x.mrp || '', x.buyPrice, x.sellPrice, x.quantity,
      x.minStock ?? 5, x.reorderPoint ?? 5, x.unit || 'pcs', x.batchNo || '', x.expiryDate || '', x.warrantyMonths || 0
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
    B.exportFileUniversal(`joy-stock-products-${S.todayISO()}.csv`, 'text/csv', [headers.join(','), ...rows].join('\n'));
  }

  function parseCsvRow(line) {
    const out = []; let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
      else if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  async function importProductsCsv(file) {
    try {
      const lines = (await file.text()).split(/\r?\n/).filter(l => l.trim());
      if (lines.length < 2) return S.toast('CSV has no rows', true);
      const headers = parseCsvRow(lines[0]).map(h => h.toLowerCase());
      const idxOf = (...ns) => ns.map(n => headers.indexOf(n)).find(i => i >= 0) ?? -1;
      const iName = idxOf('name', 'product', 'product name');
      if (iName < 0) return S.toast('Missing "Name" column in CSV', true);
      let added = 0;
      for (let r = 1; r < lines.length; r++) {
        const cols = parseCsvRow(lines[r]);
        const name = C.sanitizeText(cols[iName], 120);
        if (!name) continue;
        const get = (...ns) => { const i = idxOf(...ns); return i >= 0 ? cols[i] : ''; };
        const warM = S.num(get('warrantymonths', 'warranty'), 0);
        S.state.items.unshift(S.normalizeItem({
          name, sku: get('sku') || S.genSKU(name), barcode: get('barcode'), category: get('category'),
          brand: get('brand'), supplier: get('supplier'), hsn: get('hsn'),
          gstRate: get('gstrate', 'gst') === '' ? 18 : S.num(get('gstrate', 'gst'), 18),
          mrp: get('mrp') === '' ? '' : S.num(get('mrp'), 0),
          buyPrice: Math.max(0, S.num(get('buyprice', 'buy'), 0)),
          sellPrice: Math.max(0, S.num(get('sellprice', 'sell'), 0)),
          quantity: Math.max(0, S.num(get('quantity', 'qty'), 0)),
          minStock: get('minstock') === '' ? 5 : S.num(get('minstock'), 5),
          reorderPoint: get('reorderpoint') === '' ? 5 : S.num(get('reorderpoint'), 5),
          unit: get('unit') || 'pcs', batchNo: get('batchno'), expiryDate: get('expirydate'),
          trackWarranty: warM > 0, warrantyMonths: warM
        }));
        added++;
      }
      S.logAudit({ category: 'inventory', action: 'CSV_IMPORT', detail: `Imported ${added} products` });
      await S.persistAll(true);
      S.toast(`Imported ${added} sanitized product(s)`);
    } catch (e) {
      S.toast('CSV import error: ' + e.message, true);
    }
  }

  /* ---------- SAMPLE DATA ---------- */
  function loadSampleShopData() {
    const today = S.todayISO();
    const oldDate = S.addDaysISO(today, -45);
    const fridgeId = S.uid(), coolerId = S.uid(), cableId = S.uid(), mouseId = S.uid();

    S.state.items = [
      S.normalizeItem({ id: fridgeId, name: 'Samsung 253L Frost-Free Refrigerator', sku: 'SAM-253L', barcode: '8901234560011', category: 'Appliances', brand: 'Samsung', supplier: 'Apex Appliance Distributors', hsn: '8418', gstRate: 18, mrp: 28990, buyPrice: 21500, sellPrice: 25990, quantity: 4, minStock: 2, reorderPoint: 2, maxStock: 10, trackWarranty: true, warrantyMonths: 24, purchaseDate: today }),
      S.normalizeItem({ id: coolerId, name: 'Symphony Jumbo 70L Air Cooler', sku: 'SYM-70L', barcode: '8901234560028', category: 'Coolers', brand: 'Symphony', supplier: 'Apex Appliance Distributors', hsn: '8479', gstRate: 18, mrp: 11490, buyPrice: 7800, sellPrice: 9990, quantity: 6, minStock: 3, reorderPoint: 3, maxStock: 15, trackWarranty: true, warrantyMonths: 12, purchaseDate: today }),
      S.normalizeItem({ id: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', barcode: '8901234567890', category: 'Accessories', brand: 'JoyTech', supplier: 'Metro Electronics Hub', hsn: '8544', gstRate: 18, mrp: 249, buyPrice: 95, sellPrice: 199, quantity: 18, minStock: 5, reorderPoint: 6, maxStock: 50, purchaseDate: today }),
      S.normalizeItem({ id: mouseId, name: 'Wireless Silent Optical Mouse', sku: 'MOU-3094', barcode: '6920261234567', category: 'Accessories', brand: 'LogiPro', supplier: 'Metro Electronics Hub', hsn: '8471', gstRate: 18, mrp: 599, buyPrice: 260, sellPrice: 499, quantity: 9, minStock: 4, reorderPoint: 4, maxStock: 25, trackWarranty: true, warrantyMonths: 12, purchaseDate: oldDate })
    ];
    S.state.settings.customCategories = ['Appliances', 'Coolers', 'Accessories'];
    S.state.suppliers = [
      { id: S.uid(), name: 'Apex Appliance Distributors', business: 'Apex Distributors Pvt Ltd', contact: 'Vikram Shah', phone: '+91 98200 11223', email: 'sales@apexdist.in', outstanding: 0, address: 'Mumbai, MH' },
      { id: S.uid(), name: 'Metro Electronics Hub', business: 'Metro Hub LLP', contact: 'Rohan Mehta', phone: '+91 98111 44556', email: 'orders@metrohub.in', outstanding: 12000, address: 'Pune, MH' }
    ];

    Bill.commitSaleRecord({
      cartLines: [
        { itemId: coolerId, name: 'Symphony Jumbo 70L Air Cooler', sku: 'SYM-70L', hsn: '8479', qty: 1, unitPrice: 9990, buyPrice: 7800, gstRate: 18, serialNumbers: ['SYM-2026-88412'], warrantyMonths: 12 },
        { itemId: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', hsn: '8544', qty: 2, unitPrice: 199, buyPrice: 95, gstRate: 18 }
      ],
      billingMode: 'gst', gstInclusive: true, supplyType: 'intra', date: today,
      customerName: 'Amit Sharma', customerPhone: '+91 98220 77889', paymentMode: 'partial', paidAmount: 6000
    });
    Bill.commitSaleRecord({
      cartLines: [{ itemId: cableId, name: 'USB-C Braided Fast Cable 1.5m', sku: 'USB-1042', qty: 3, unitPrice: 190, buyPrice: 95, gstRate: 0 }],
      billingMode: 'non-gst', date: today, customerName: 'Walk-in Customer', paymentMode: 'cash'
    });
    CRM.addWarrantyRecord({
      itemId: fridgeId, itemName: 'Samsung 253L Frost-Free Refrigerator', brand: 'Samsung', model: 'SAM-253L',
      serialNumber: 'SAM-RF-994021', purchaseDate: S.addDaysISO(S.addMonthsISO(today, -24), 15),
      warrantyMonths: 24, customerName: 'Priya Patel', customerPhone: '+91 97650 33221', invoiceNo: 'GST-0000'
    });
    S.state.cashbook.unshift(
      { id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'expense', category: 'Electricity Bill', amount: 850, mode: 'UPI', party: 'MSEDCL', note: 'Shop electricity', approved: true },
      { id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'expense', category: 'Transport / Freight', amount: 400, mode: 'Cash', party: 'Tempo', note: 'Cooler delivery', approved: true }
    );
    S.recordPriceChange({ item: S.state.items[0], supplier: 'Apex Appliance Distributors', source: 'Purchase PINV-001', prevBuy: 20500, newBuy: 21500, prevSell: 24990, newSell: 25990 });
    S.persistAll(true);
    S.toast('Sample shop & appliance data loaded!');
  }

  /* ---------- SETTINGS RENDER & WIRE ---------- */
  function renderSettings() {
    const st = S.state.settings;
    const setV = (id, v) => { if ($(id)) $(id).value = v ?? ''; };
    setV('settingsShopName', st.shopName);
    setV('settingsShopPhone', st.shopPhone);
    setV('settingsShopEmail', st.shopEmail);
    setV('settingsShopAddress', st.shopAddress);
    setV('settingsShopGstin', st.shopGstin);
    setV('settingsShopState', st.shopState);
    setV('settingsShopStateCode', st.shopStateCode);
    setV('settingsShopUpiId', st.shopUpiId);
    setV('settingsDefaultBillMode', st.defaultBillingMode);
    setV('settingsInvoiceTemplate', st.invoiceTemplate);
    setV('settingsGstPrefix', st.gstPrefix);
    setV('settingsNextGstSeq', st.nextGstSeq);
    setV('settingsNonGstPrefix', st.nonGstPrefix);
    setV('settingsNextNonGstSeq', st.nextNonGstSeq);
    setV('settingsInvoiceFooter', st.invoiceFooter);
    setV('settingsLowStock', st.defaultLowStock);
    setV('settingsDeadStockDays', st.deadStockDays);
    setV('settingsLanguage', st.language);
    if ($('settingsGstInclusive')) $('settingsGstInclusive').checked = Boolean(st.defaultGstInclusive);
    if ($('settingsBeep')) $('settingsBeep').checked = Boolean(st.scannerBeep);
    if ($('settingsFyClosedBadge')) $('settingsFyClosedBadge').textContent = st.fyClosedUntil ? `Locked through ${st.fyClosedUntil}` : 'Open';

    const locList = $('locationList');
    if (locList) {
      locList.innerHTML = (st.locations || ['Main Store']).map(l => `<span class="badge gold">${S.esc(l)} ${l !== 'Main Store' ? `<button type="button" class="link-btn" data-del-loc="${S.esc(l)}">✕</button>` : ''}</span>`).join('');
      locList.querySelectorAll('[data-del-loc]').forEach(b => b.onclick = () => { st.locations = st.locations.filter(x => x !== b.dataset.delLoc); S.persistAll(true); });
    }
    Auth?.renderSecurityAndUsers();
  }

  function wireSettingsEvents() {
    const bindSetting = (id, key, transform = v => v) => {
      const el = $(id);
      if (!el) return;
      el.onchange = () => {
        const val = el.type === 'checkbox' ? el.checked : transform(el.value);
        if (key === 'shopGstin') {
          const check = C.validateGSTIN(val);
          if (!check.valid) { S.toast(check.error, true); return; }
        }
        S.state.settings[key] = val;
        if (key === 'language') I18n?.applyTranslations();
        S.persistAll(true);
      };
    };
    bindSetting('settingsShopName', 'shopName', v => C.sanitizeText(v, 60) || 'JOY STOCK MANAGER');
    bindSetting('settingsShopPhone', 'shopPhone', v => C.sanitizeText(v, 24));
    bindSetting('settingsShopEmail', 'shopEmail', v => C.sanitizeText(v, 80));
    bindSetting('settingsShopAddress', 'shopAddress', v => C.sanitizeText(v, 240));
    bindSetting('settingsShopGstin', 'shopGstin', v => C.sanitizeText(v, 15).toUpperCase());
    bindSetting('settingsShopState', 'shopState', v => C.sanitizeText(v, 50));
    bindSetting('settingsShopStateCode', 'shopStateCode', v => C.sanitizeText(v, 4));
    bindSetting('settingsShopUpiId', 'shopUpiId', v => C.sanitizeText(v, 80));
    bindSetting('settingsDefaultBillMode', 'defaultBillingMode');
    bindSetting('settingsInvoiceTemplate', 'invoiceTemplate');
    bindSetting('settingsGstInclusive', 'defaultGstInclusive');
    bindSetting('settingsGstPrefix', 'gstPrefix', v => C.sanitizeText(v, 12) || 'GST-');
    bindSetting('settingsNextGstSeq', 'nextGstSeq', v => Math.max(1, S.num(v, 1)));
    bindSetting('settingsNonGstPrefix', 'nonGstPrefix', v => C.sanitizeText(v, 12) || 'BILL-');
    bindSetting('settingsNextNonGstSeq', 'nextNonGstSeq', v => Math.max(1, S.num(v, 1)));
    bindSetting('settingsInvoiceFooter', 'invoiceFooter', v => C.sanitizeText(v, 200));
    bindSetting('settingsLowStock', 'defaultLowStock', v => Math.max(0, S.num(v, 5)));
    bindSetting('settingsDeadStockDays', 'deadStockDays', v => Math.max(1, S.num(v, 30)));
    bindSetting('settingsBeep', 'scannerBeep');
    bindSetting('settingsLanguage', 'language');

    $('locationForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = C.sanitizeText($('newLocationName').value, 40);
      if (!name) return;
      if (!S.state.settings.locations.includes(name)) S.state.settings.locations.push(name);
      $('newLocationName').value = '';
      S.persistAll(true);
    });
  }

  function wireMainEvents() {
    applyTheme(S.state.settings.theme || 'royal-dark');
    I18n?.applyTranslations();
    $('settingsTheme').onchange = e => { applyTheme(e.target.value); S.persistAll(false, ['meta']); };
    $('settingsDarkToggle').onchange = e => { applyTheme(e.target.checked ? 'royal-dark' : 'royal-light'); S.persistAll(false, ['meta']); };
    $('themeToggle').onclick = () => { applyTheme(document.documentElement.dataset.theme === 'royal-light' ? 'royal-dark' : 'royal-light'); S.persistAll(false, ['meta']); };
    $('langQuickToggle')?.addEventListener('click', () => {
      S.state.settings.language = S.state.settings.language === 'hi' ? 'en' : 'hi';
      I18n?.applyTranslations();
      S.persistAll(true);
    });

    document.querySelectorAll('[data-nav]').forEach(el => { el.onclick = () => navigate(el.dataset.nav); });
    document.querySelectorAll('[data-qa]').forEach(btn => {
      btn.onclick = () => {
        const qa = btn.dataset.qa;
        if (qa === 'add') { resetForm(); navigate('product-form'); }
        else if (qa === 'scan') { Scan.setScanMode('cart'); navigate('scanner'); Scan.startCam(); }
        else if (qa === 'stock') openStockModal('');
        else if (qa === 'ai') { navigate('analytics'); setTimeout(() => $('aiQueryInput')?.focus(), 100); }
        else navigate(qa);
      };
    });

    $('moreMenuBtn').onclick = () => $('moreDialog').showModal();
    $('closeMoreBtn').onclick = () => $('moreDialog').close();
    $('dashAddBtn').onclick = () => { resetForm(); navigate('product-form'); };
    $('dashScanBtn').onclick = () => { Scan.setScanMode('search'); navigate('scanner'); Scan.startCam(); };
    $('dashSearch')?.addEventListener('input', e => renderGlobalSearchResults(e.target.value));
    $('dashSearch')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); $('searchBox').value = $('dashSearch').value; navigate('inventory'); INV.renderProducts(); }
    });
    $('viewAlertsBtn').onclick = () => { INV.setActiveFilter('low'); navigate('inventory'); INV.renderProducts(); };

    $('prodAddBtn').onclick = () => { resetForm(); navigate('product-form'); };
    $('prodScanBtn').onclick = () => { Scan.setScanMode('search'); navigate('scanner'); Scan.startCam(); };
    $('searchBox').oninput = () => INV.renderProducts();
    $('clearSearchBtn').onclick = () => { $('searchBox').value = ''; INV.renderProducts(); $('searchBox').focus(); };
    $('categoryFilter').onchange = () => INV.renderProducts();
    $('brandFilter').onchange = () => INV.renderProducts();
    $('sortSelect').onchange = () => INV.renderProducts();
    $('loadSampleBtn').onclick = loadSampleShopData;
    $('exportProductsBtn').onclick = exportProductsCsv;
    $('exportCsvBtn')?.addEventListener('click', exportProductsCsv);
    $('importProductsFile')?.addEventListener('change', e => { if (e.target.files?.[0]) importProductsCsv(e.target.files[0]); e.target.value = ''; });
    $('importCsvFile')?.addEventListener('change', e => { if (e.target.files?.[0]) importProductsCsv(e.target.files[0]); e.target.value = ''; });

    // Product form
    $('cancelEdit').onclick = () => { resetForm(); navigate('inventory'); };
    $('scanForFormBtn').onclick = () => { Scan.setScanMode('form'); navigate('scanner'); Scan.startCam(); };
    window.onAndroidPhotoCaptured = res => {
      if (res && res.ok && res.dataUrl) {
        const safe = C.sanitizeImageUrl(res.dataUrl);
        if (safe) {
          setImagePreview(safe);
          S.toast('Product photo added');
        } else {
          S.toast('Captured photo format unsupported', true);
        }
      } else if (res && !res.cancelled && res.error) {
        S.toast(res.error, true);
      }
    };
    $('takePhotoBtn').onclick = () => {
      if (window.JoyAndroid && typeof window.JoyAndroid.captureProductPhoto === 'function') {
        window.JoyAndroid.captureProductPhoto();
      } else {
        $('cameraImageFile').click();
      }
    };
    $('imagePreviewBox').onclick = () => $('takePhotoBtn').click();
    $('clearImageBtn').onclick = () => {
      $('imageFile').value = '';
      $('cameraImageFile').value = '';
      setImagePreview('');
    };
    $('cameraImageFile').onchange = e => { readImageFileToPreview(e.target.files?.[0]); e.target.value = ''; };
    $('imageFile').onchange = e => { readImageFileToPreview(e.target.files?.[0]); e.target.value = ''; };

    $('itemForm').onsubmit = e => {
      e.preventDefault();
      const id = $('itemId').value || S.uid();
      const old = S.state.items.find(x => x.id === id);
      const name = C.sanitizeText($('name').value, 120);
      if (!name) return S.toast('Enter product name', true);
      const barcode = C.sanitizeText($('barcode').value, 64);
      const dup = S.state.items.find(y => barcode && y.barcode && y.barcode.trim().toLowerCase() === barcode.toLowerCase() && y.id !== id);
      if (dup) return S.toast('Duplicate barcode belongs to ' + dup.name, true);

      const newBuy = Math.max(0, S.num($('buyPrice').value, 0));
      const newSell = Math.max(0, S.num($('sellPrice').value, 0));
      if (old && (old.buyPrice !== newBuy || old.sellPrice !== newSell) && !S.hasPermission('editPrices')) {
        return S.toast('Permission denied: Price modification requires Owner/Manager role.', true);
      }
      const newQty = Math.max(0, S.num($('quantity').value, 0));
      if (old && old.quantity !== newQty && !S.hasPermission('adjustStock')) {
        return S.toast('Permission denied: Stock adjustment requires Owner/Manager role.', true);
      }

      const itemObj = S.normalizeItem({
        ...(old || {}),
        id, name,
        sku: $('sku').value.trim() || old?.sku || S.genSKU(name),
        barcode,
        category: $('category').value.trim(),
        brand: $('brand').value.trim(),
        supplier: $('supplier').value.trim(),
        description: $('description').value.trim(),
        hsn: $('hsn').value.trim(),
        gstRate: $('gstRate').value === '' ? 18 : S.num($('gstRate').value, 18),
        mrp: $('mrp')?.value === '' ? '' : S.num($('mrp').value, 0),
        buyPrice: newBuy,
        sellPrice: newSell,
        marketPrice: $('marketPrice').value === '' ? '' : S.num($('marketPrice').value, 0),
        quantity: newQty,
        minStock: $('minStock').value === '' ? (S.state.settings.defaultLowStock || 5) : S.num($('minStock').value, 5),
        maxStock: $('maxStock')?.value === '' ? 0 : S.num($('maxStock').value, 0),
        reorderPoint: $('reorderPoint')?.value === '' ? S.num($('minStock').value, 5) : S.num($('reorderPoint').value, 5),
        unit: $('unit').value.trim() || 'pcs',
        batchNo: $('batchNo')?.value.trim() || '',
        expiryDate: $('expiryDate')?.value || '',
        trackWarranty: $('trackWarranty').checked,
        warrantyMonths: $('trackWarranty').checked ? Math.max(1, S.num($('warrantyMonths').value, 12)) : 0,
        purchaseDate: $('purchaseDate').value || S.todayISO(),
        status: $('status').value || 'active',
        image: currentImageData,
        updatedAt: new Date().toISOString()
      });

      if (old) {
        if (S.num(old.quantity, 0) !== newQty) {
          S.recordStockMovement({ item: itemObj, type: 'correction', delta: newQty - S.num(old.quantity, 0), before: S.num(old.quantity, 0), after: newQty, reason: 'Edited in form' });
        }
        S.recordPriceChange({ item: itemObj, supplier: itemObj.supplier, source: 'Product Edit', prevBuy: old.buyPrice, newBuy, prevSell: old.sellPrice, newSell });
        S.state.items = S.state.items.map(y => y.id === id ? itemObj : y);
      } else {
        S.recordStockMovement({ item: itemObj, type: 'in', delta: newQty, before: 0, after: newQty, reason: 'Initial stock' });
        S.state.items.unshift(itemObj);
      }
      Sync?.queueSyncMutation('product', itemObj.id);
      S.persistAll(true);
      resetForm();
      navigate('inventory');
      S.toast('Product saved');
    };

    $('closeDetail').onclick = () => $('detailDialog').close();
    $('editDetail').onclick = () => { if (detailItemId) { $('detailDialog').close(); startEditItem(detailItemId, false); } };
    $('duplicateDetail').onclick = () => { if (detailItemId) { $('detailDialog').close(); startEditItem(detailItemId, true); } };
    $('detailAdjustBtn').onclick = () => { if (detailItemId) { $('detailDialog').close(); openStockModal(detailItemId); } };
    $('detailSellBtn').onclick = () => { if (detailItemId) { $('detailDialog').close(); if (Bill?.addProductToCart(detailItemId, 1)) navigate('sales'); } };
    $('detailPurchaseBtn').onclick = () => { if (detailItemId) { $('detailDialog').close(); navigate('purchases'); } };
    $('deleteDetail').onclick = async () => {
      if (!S.hasPermission('adjustStock')) return S.toast('Permission denied', true);
      const it = S.state.items.find(x => x.id === detailItemId);
      if (!it || !await S.askConfirm('Delete Product', `Remove "${it.name}"?`, 'Delete')) return;
      S.state.items = S.state.items.filter(x => x.id !== it.id);
      $('detailDialog').close();
      S.logAudit({ category: 'inventory', action: 'PRODUCT_DELETED', detail: it.name, targetId: it.id, severity: 'warn' });
      S.persistAll(true);
    };

    $('stockCancel').onclick = () => $('stockDialog').close();
    $('stockCancelBtn').onclick = () => $('stockDialog').close();
    $('stockProductSelect').onchange = syncStockModalInfo;
    $('stockType').onchange = syncStockModalInfo;
    $('stockForm').onsubmit = e => {
      e.preventDefault();
      const id = $('stockItemId').value || $('stockProductSelect').value;
      const item = S.state.items.find(x => x.id === id);
      if (!item) return;
      const type = $('stockType').value;
      const qty = Math.max(0, S.num($('stockQty').value, 0));
      const reason = C.sanitizeText($('stockReason').value, 120) || type;
      const note = C.sanitizeText($('stockNote').value, 200);
      const before = S.num(item.quantity, 0);
      item.locations = item.locations || { 'Main Store': before };
      if (type === 'transfer') {
        const fL = $('stockFromLocation').value, tL = $('stockToLocation').value;
        if (fL === tL) return S.toast('Pick different locations', true);
        item.locations[fL] = Math.max(0, S.num(item.locations[fL], 0) - qty);
        item.locations[tL] = S.num(item.locations[tL], 0) + qty;
        S.recordStockMovement({ item, type: 'transfer', delta: 0, before, after: before, fromLocation: fL, toLocation: tL, reason: `${fL} → ${tL}`, note });
      } else {
        const loc = $('stockLocation').value || 'Main Store';
        let after = before;
        if (type === 'in' || type === 'returned') after = before + qty;
        else if (type === 'out' || type === 'damaged') after = Math.max(0, before - qty);
        else if (type === 'adjustment') after = qty;
        item.quantity = after;
        item.locations[loc] = Math.max(0, S.num(item.locations[loc], before) + (after - before));
        S.recordStockMovement({ item, type, delta: after - before, before, after, location: loc, reason, note });
      }
      $('stockDialog').close();
      S.persistAll(true);
      S.toast('Stock movement recorded');
    };
  }

  function renderAll() {
    updateDatalists();
    Rep?.renderDashboard();
    INV?.renderProducts();
    Bill?.renderSalesView();
    INV?.renderPurchases();
    ACC?.renderCashbook();
    CRM?.renderCredits();
    CRM?.renderWarranties();
    CRM?.renderSuppliers();
    CRM?.renderCategories();
    CRM?.refreshCrmSelects();
    Rep?.renderAnalytics();
    Rep?.renderReportOutput();
    renderSettings();
    B?.renderBackupView();
    Sync?.updateSyncUiState();
  }

  async function bootstrap() {
    await S.initDatabase();
    S.setRenderCallback(renderAll);
    wireMainEvents();
    wireSettingsEvents();
    Auth?.wireAuthEvents();
    Bill?.wireBillingEvents();
    Scan?.wireScannerEvents();
    CRM?.wireCrmEvents();
    ACC?.wireAccountingEvents();
    INV?.wireInventoryEvents();
    Rep?.wireAnalyticsAndReportEvents();
    B?.wireBackupEvents();
    Sync?.wireSyncEvents();
    Diag?.wireDiagnosticsEvents();

    resetForm();
    renderAll();

    if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.hostname.includes('appassets')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    setTimeout(() => { B?.runScheduledBackups(false); }, 600);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') B?.runScheduledBackups(false);
    });
  }

  global.JoyApp = { navigate, adjustQty, openDetail, startAddWithBarcode, startEditItem, openStockModal, renderBarcodeMatchBanner, renderAll };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootstrap);
  else bootstrap();
})(window);
