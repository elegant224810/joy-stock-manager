/* ==========================================================================
   JOY STOCK MANAGER V5 — Master Application Controller (Royal Gold Edition)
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
  let currentGallery = [];
  let currentAltBarcodes = [];
  let currentVariants = [];
  let currentBatches = [];
  let currentSerials = [];
  let currentFormStep = 1;
  let formDirty = false;
  let pendingCsvImportRows = [];

  /* ---------- THEME, NETWORK & LANGUAGE ---------- */
  function updateNetworkBadge() {
    const b = $('netStatusBadge');
    if (!b) return;
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    b.textContent = online ? 'Online' : 'Offline';
    b.className = 'badge dot ' + (online ? 'ok' : 'low');
  }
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
  async function navigate(viewId, { skipDirtyCheck = false } = {}) {
    const targetId = viewId === 'products' ? 'inventory' : viewId === 'add' ? 'product-form' : viewId;
    if (!skipDirtyCheck && currentView === 'product-form' && targetId !== 'product-form' && formDirty) {
      const ok = await S.askConfirm('Unsaved Product Changes', 'You have unsaved changes in the product form. Discard and leave?', 'Discard');
      if (!ok) return false;
      formDirty = false;
    }
    currentView = targetId;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${targetId}`));
    document.querySelectorAll('.bnav-item, .bnav-scan, .bnav-add').forEach(b => {
      const match = b.id === 'bnavAddBtn' ? targetId === 'product-form' : b.dataset.nav === targetId;
      b.classList.toggle('active', match);
    });
    if ($('moreDialog')?.open) $('moreDialog').close();
    if (targetId !== 'scanner') Scan?.stopCam();
    if (targetId === 'backup') B?.renderBackupView();
    if (targetId === 'reports') Rep?.renderReportOutput();
    if (targetId === 'analytics') Rep?.renderAnalytics();
    if (targetId === 'diagnostics') Diag?.renderDiagnosticsView();
    if (targetId === 'hsn') CRM?.renderHsnDirectory?.();
    if (targetId === 'categories') CRM?.renderCategories?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return true;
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
    if (item.productType === 'service') return S.toast('Services do not track physical stock.', true);
    const before = S.num(item.quantity, 0);
    const next = Math.max(0, S.round3(before + delta));
    if (next === before) return;
    item.quantity = next;
    item.locations = item.locations || { 'Main Store': before };
    item.locations['Main Store'] = Math.max(0, S.round3(S.num(item.locations['Main Store'], before) + (next - before)));
    item.updatedAt = new Date().toISOString();
    S.recordStockMovement({ item, type: delta >= 0 ? 'in' : 'out', delta: S.round3(next - before), before, after: next, reason });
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

  /* ---------- V5 PRODUCT FORM: STEPPER, GALLERY, VARIANTS, BATCHES & DETAIL ---------- */
  function updateDatalists() {
    $('categoryDatalist').innerHTML = S.getAllCategories().map(c => `<option value="${S.esc(c)}">`).join('');
    $('brandDatalist').innerHTML = S.getAllBrands().map(b => `<option value="${S.esc(b)}">`).join('');
    $('supplierDatalist').innerHTML = S.getAllSupplierNames().map(s => `<option value="${S.esc(s)}">`).join('');
    $('unitDatalist').innerHTML = S.getAllUnits().map(u => `<option value="${S.esc(u)}">`).join('');
    if ($('hsnDatalist')) {
      $('hsnDatalist').innerHTML = (S.state.hsnCodes || []).map(h => `<option value="${S.esc(h.code)}">${S.esc(h.description)} (${h.gstRate}%)</option>`).join('');
    }
  }

  function populateFormCategories(selectedCat = '', selectedSub = '') {
    const sel = $('category');
    if (!sel) return;
    const cats = S.getAllCategories();
    const allCats = selectedCat && !cats.includes(selectedCat) ? [selectedCat, ...cats] : cats;
    sel.innerHTML = `<option value="">-- Select category --</option>` + allCats.map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
    sel.value = selectedCat || '';
    populateFormSubcategories(sel.value, selectedSub);
  }

  function populateFormSubcategories(cat, selectedSub = '') {
    const subSel = $('subcategory');
    if (!subSel) return;
    const subs = cat ? S.getCategoryMeta(cat).subcategories : [];
    const allSubs = selectedSub && !subs.includes(selectedSub) ? [selectedSub, ...subs] : subs;
    subSel.innerHTML = `<option value="">-- Optional subcategory --</option>` + allSubs.map(s => `<option value="${S.esc(s)}">${S.esc(s)}</option>`).join('');
    subSel.value = selectedSub || '';
  }

  function populateFormSuppliers(selectedId = '', selectedName = '') {
    const sel = $('supplierSelect');
    if (!sel) return;
    const q = ($('supplierSearchInput')?.value || '').trim().toLowerCase();
    const list = S.state.suppliers.filter(s => !q || [s.name, s.business, s.phone, s.gstin].join(' ').toLowerCase().includes(q));
    sel.innerHTML = `<option value="">-- No supplier linked --</option>` + list.map(s => `<option value="${S.esc(s.id)}">${S.esc(s.name)}${s.phone ? ' · ' + S.esc(s.phone) : ''}</option>`).join('');
    if (selectedId && list.some(s => s.id === selectedId)) sel.value = selectedId;
    else if (selectedName) {
      const byName = list.find(s => s.name.toLowerCase() === selectedName.toLowerCase());
      if (byName) sel.value = byName.id;
    }
  }

  function setImagePreview(src) {
    const clean = C.sanitizeImageUrl(src || '');
    currentImageData = clean;
    if (clean && !currentGallery.includes(clean)) {
      currentGallery = [clean, ...currentGallery].slice(0, 6);
    }
    $('imagePreviewBox').innerHTML = clean ? `<img src="${S.esc(clean)}" alt="Preview">` : `<span>No photo</span>`;
    if ($('clearImageBtn')) $('clearImageBtn').disabled = !currentGallery.length;
    renderGalleryStrip();
  }

  function renderGalleryStrip() {
    const strip = $('imageGalleryStrip');
    if (!strip) return;
    strip.classList.toggle('hidden', currentGallery.length === 0);
    strip.innerHTML = currentGallery.map((img, i) => `
      <div class="gallery-thumb ${img === currentImageData ? 'primary-img' : ''}" data-gal-pick="${i}" title="Tap to set as primary image">
        <img src="${S.esc(img)}" alt="Photo ${i + 1}">
        <button type="button" class="gal-del" data-gal-del="${i}" title="Remove photo">✕</button>
      </div>
    `).join('');
    strip.querySelectorAll('[data-gal-pick]').forEach(el => {
      el.onclick = e => {
        if (e.target.closest('[data-gal-del]')) return;
        currentImageData = currentGallery[Number(el.dataset.galPick)] || '';
        $('imagePreviewBox').innerHTML = currentImageData ? `<img src="${S.esc(currentImageData)}" alt="Preview">` : `<span>No photo</span>`;
        renderGalleryStrip();
        formDirty = true;
      };
    });
    strip.querySelectorAll('[data-gal-del]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const idx = Number(btn.dataset.galDel);
        const removed = currentGallery[idx];
        currentGallery.splice(idx, 1);
        if (currentImageData === removed) currentImageData = currentGallery[0] || '';
        setImagePreview(currentImageData);
        formDirty = true;
      };
    });
  }

  function readImageFilesToGallery(files) {
    if (!files || !files.length) return;
    [...files].slice(0, 6 - currentGallery.length).forEach(file => {
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas'), max = 360, scale = Math.min(1, max / Math.max(img.width, img.height));
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.80);
          if (currentGallery.length < 6) currentGallery.push(dataUrl);
          if (!currentImageData) currentImageData = dataUrl;
          setImagePreview(currentImageData);
          formDirty = true;
        };
        img.onerror = () => S.toast('Could not load selected image', true);
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderAltBarcodeList() {
    const el = $('altBarcodeList');
    if (!el) return;
    el.innerHTML = currentAltBarcodes.map((b, i) => `
      <span class="badge code">${S.esc(b)} <button type="button" class="link-btn" data-del-altbc="${i}" style="color:var(--red);padding:0 3px">✕</button></span>
    `).join('');
    el.querySelectorAll('[data-del-altbc]').forEach(b => b.onclick = () => {
      currentAltBarcodes.splice(Number(b.dataset.delAltbc), 1);
      renderAltBarcodeList();
      checkLiveDuplicatesAndValidation();
      formDirty = true;
    });
  }

  function renderVariantsForm() {
    const el = $('variantsFormList');
    if (!el) return;
    el.innerHTML = currentVariants.map((v, i) => `
      <div class="line-item" style="grid-template-columns:1fr">
        <div class="line-top"><b>Variant #${i + 1}</b><button type="button" class="remove-line btn-xs" data-del-var="${i}">Remove</button></div>
        <div class="three">
          <label style="margin:0">Size<input value="${S.esc(v.size)}" data-vf="${i}:size" placeholder="e.g. XL / 253L"></label>
          <label style="margin:0">Colour<input value="${S.esc(v.color)}" data-vf="${i}:color" placeholder="e.g. Silver"></label>
          <label style="margin:0">Model/Opt<input value="${S.esc(v.model)}" data-vf="${i}:model" placeholder="e.g. Pro"></label>
        </div>
        <div class="three">
          <label style="margin:0">Var SKU<input value="${S.esc(v.sku)}" data-vf="${i}:sku"></label>
          <label style="margin:0">Var Barcode<input value="${S.esc(v.barcode)}" data-vf="${i}:barcode"></label>
          <label style="margin:0">Qty<input type="number" step="any" min="0" value="${v.quantity}" data-vf="${i}:quantity"></label>
        </div>
        <div class="two">
          <label style="margin:0">Buy Price (₹)<input type="number" step="0.01" min="0" value="${v.buyPrice}" data-vf="${i}:buyPrice"></label>
          <label style="margin:0">Sell Price (₹)<input type="number" step="0.01" min="0" value="${v.sellPrice}" data-vf="${i}:sellPrice"></label>
        </div>
      </div>
    `).join('');
    el.querySelectorAll('[data-del-var]').forEach(b => b.onclick = () => {
      currentVariants.splice(Number(b.dataset.delVar), 1);
      renderVariantsForm();
      formDirty = true;
    });
    el.querySelectorAll('[data-vf]').forEach(inp => inp.oninput = () => {
      const [idx, key] = inp.dataset.vf.split(':');
      const v = currentVariants[Number(idx)];
      if (!v) return;
      v[key] = ['quantity', 'buyPrice', 'sellPrice'].includes(key) ? S.num(inp.value, 0) : inp.value;
      formDirty = true;
    });
  }

  function renderBatchesForm() {
    const el = $('batchesFormList');
    if (!el) return;
    el.innerHTML = currentBatches.map((b, i) => `
      <div class="line-item" style="grid-template-columns:1fr">
        <div class="line-top"><b>Batch #${i + 1}</b><button type="button" class="remove-line btn-xs" data-del-batch="${i}">Remove</button></div>
        <div class="three">
          <label style="margin:0">Batch No.<input value="${S.esc(b.batchNo)}" data-bf="${i}:batchNo" placeholder="B-001"></label>
          <label style="margin:0">Qty<input type="number" step="any" min="0" value="${b.quantity}" data-bf="${i}:quantity"></label>
          <label style="margin:0">Buy Cost (₹)<input type="number" step="0.01" min="0" value="${b.buyPrice}" data-bf="${i}:buyPrice"></label>
        </div>
        <div class="three">
          <label style="margin:0">Purchase Date<input type="date" value="${S.esc(b.purchaseDate)}" data-bf="${i}:purchaseDate"></label>
          <label style="margin:0">Expiry Date<input type="date" value="${S.esc(b.expiryDate)}" data-bf="${i}:expiryDate"></label>
          <label style="margin:0">Location<input value="${S.esc(b.location)}" data-bf="${i}:location"></label>
        </div>
      </div>
    `).join('');
    el.querySelectorAll('[data-del-batch]').forEach(b => b.onclick = () => {
      currentBatches.splice(Number(b.dataset.delBatch), 1);
      renderBatchesForm();
      formDirty = true;
    });
    el.querySelectorAll('[data-bf]').forEach(inp => inp.oninput = () => {
      const [idx, key] = inp.dataset.bf.split(':');
      const b = currentBatches[Number(idx)];
      if (!b) return;
      b[key] = ['quantity', 'buyPrice'].includes(key) ? S.num(inp.value, 0) : inp.value;
      formDirty = true;
    });
  }

  function renderSerialsForm() {
    const el = $('serialNumbersFormList');
    if (!el) return;
    el.innerHTML = currentSerials.map((s, i) => `
      <span class="badge code">${S.esc(s.serial)} <button type="button" class="link-btn" data-del-ser="${i}" style="color:var(--red);padding:0 3px">✕</button></span>
    `).join('');
    el.querySelectorAll('[data-del-ser]').forEach(b => b.onclick = () => {
      currentSerials.splice(Number(b.dataset.delSer), 1);
      renderSerialsForm();
      formDirty = true;
    });
  }

  function renderLocationStockInputs(locationsMap = null) {
    const wrap = $('locationStockInputs');
    if (!wrap) return;
    const locs = S.state.settings.locations || ['Main Store'];
    const totalQty = S.num($('quantity')?.value, 0);
    wrap.innerHTML = locs.map((l, idx) => {
      const val = locationsMap ? S.num(locationsMap[l], 0) : (idx === 0 ? totalQty : 0);
      return `<label style="margin:4px 0">${S.esc(l)}<input type="number" min="0" step="any" data-loc-qty="${S.esc(l)}" value="${val}"></label>`;
    }).join('');
    wrap.querySelectorAll('[data-loc-qty]').forEach(inp => inp.oninput = () => { formDirty = true; });
  }

  function computeFormPricing() {
    const buy = Math.max(0, S.num($('buyPrice')?.value, 0));
    const discVal = Math.max(0, S.num($('purchaseDiscount')?.value, 0));
    const discType = $('purchaseDiscountType')?.value || 'flat';
    const discAmt = discType === 'pct' ? S.round2(buy * Math.min(100, discVal) / 100) : S.round2(Math.min(buy, discVal));
    const extra = Math.max(0, S.num($('purchaseExtraExpense')?.value, 0));
    const effectiveCost = S.round2(Math.max(0, buy - discAmt + extra));

    const sell = Math.max(0, S.num($('sellPrice')?.value, 0));
    const mrp = S.num($('mrp')?.value, 0);
    const minSell = S.num($('minSellPrice')?.value, 0);
    const gstRate = Math.max(0, S.num($('gstRate')?.value, 18));
    const incl = Boolean($('prodGstInclusive')?.checked);

    let taxableValue = sell, gstAmount = 0, grossSelling = sell;
    if (gstRate > 0) {
      if (incl) {
        taxableValue = S.round2(sell / (1 + gstRate / 100));
        gstAmount = S.round2(sell - taxableValue);
        grossSelling = sell;
      } else {
        taxableValue = sell;
        gstAmount = S.round2((sell * gstRate) / 100);
        grossSelling = S.round2(taxableValue + gstAmount);
      }
    }

    const profitPerUnit = S.round2(taxableValue - effectiveCost);
    const profitPct = taxableValue > 0 ? S.round2((profitPerUnit / taxableValue) * 100) : 0;
    const qty = Math.max(0, S.num($('quantity')?.value, 0));
    const totalGrossMargin = S.round2(profitPerUnit * qty);

    const warnings = [];
    if (sell > 0 && taxableValue < effectiveCost) warnings.push('Selling price (excl. GST) is below effective purchase cost!');
    if (minSell > 0 && sell < minSell) warnings.push('Selling price is below Minimum Selling Price.');
    if (mrp > 0 && grossSelling > mrp) warnings.push('Selling price incl. GST exceeds MRP.');

    return { effectiveCost, taxableValue, gstAmount, grossSelling, profitPerUnit, profitPct, totalGrossMargin, warnings };
  }

  function renderPricingCalcBox() {
    const box = $('v5PricingCalcBox');
    if (!box) return;
    const c = computeFormPricing();
    box.innerHTML = `
      <div class="totals-row"><span>Effective Purchase Cost / Unit</span><b>${S.cash(c.effectiveCost)}</b></div>
      <div class="totals-row"><span>Taxable Selling Value</span><b>${S.cash(c.taxableValue)}</b></div>
      <div class="totals-row"><span>GST Amount (${$('gstRate')?.value || 18}%)</span><b>${S.cash(c.gstAmount)} (Final ${S.cash(c.grossSelling)})</b></div>
      <div class="totals-row"><span>Profit / Unit</span><b class="${c.profitPerUnit >= 0 ? 'up' : 'down'}">${S.cash(c.profitPerUnit)} (${c.profitPct.toFixed(1)}%)</b></div>
      <div class="totals-row grand"><span>Total Expected Gross Margin (on Qty)</span><b>${S.cash(c.totalGrossMargin)}</b></div>
      ${c.warnings.length ? `<div class="hint" style="color:var(--red);margin-top:4px">⚠ ${S.esc(c.warnings.join(' '))}</div>` : ''}
    `;
  }

  function checkLiveDuplicatesAndValidation() {
    const id = $('itemId')?.value || '';
    const name = ($('name')?.value || '').trim();
    const sku = ($('sku')?.value || '').trim();
    const barcode = ($('barcode')?.value || '').trim();
    const res = S.findDuplicateItems({ id, name, sku, barcode, alternateBarcodes: currentAltBarcodes });

    if ($('nameValMsg')) $('nameValMsg').textContent = name ? '' : 'Product name is required';
    if ($('skuValMsg')) $('skuValMsg').textContent = res.skuMatches.length ? `Duplicate SKU belongs to ${res.skuMatches[0].name}` : '';
    if ($('barcodeValMsg')) $('barcodeValMsg').textContent = res.barcodeMatches.length ? `Duplicate barcode belongs to ${res.barcodeMatches[0].item.name}` : '';

    const warnBanner = $('duplicateWarnBanner');
    if (warnBanner) {
      const msgs = [];
      if (res.barcodeMatches.length) msgs.push(`Barcode collision with "${res.barcodeMatches[0].item.name}"`);
      if (res.skuMatches.length) msgs.push(`SKU matches "${res.skuMatches[0].name}"`);
      if (res.nameMatches.length) msgs.push(`Similar product exists: "${res.nameMatches[0].name}"`);
      warnBanner.classList.toggle('hidden', msgs.length === 0);
      warnBanner.innerHTML = msgs.length
        ? `<small>DUPLICATE CHECK WARNING</small><p class="hint" style="margin:4px 0 0;color:var(--amber)">${S.esc(msgs.join(' · '))}</p>`
        : '';
    }
    return res;
  }

  function renderFinalReviewBox() {
    const box = $('v5FinalReviewBox');
    if (!box) return;
    const calc = computeFormPricing();
    const name = $('name')?.value.trim() || '—';
    const sku = $('sku')?.value.trim() || '(Auto-generate on save)';
    const cat = $('category')?.value || 'Uncategorized';
    const sub = $('subcategory')?.value || '';
    const supSel = $('supplierSelect');
    const supName = supSel?.selectedOptions?.[0]?.textContent || 'None';
    const qty = S.num($('quantity')?.value, 0);
    const unit = $('unit')?.value.trim() || 'pcs';
    box.innerHTML = `
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">
        <div class="prod-thumb">${currentImageData ? `<img src="${S.esc(currentImageData)}" alt="">` : S.esc(name.slice(0, 2).toUpperCase())}</div>
        <div>
          <b style="font-size:15px">${S.esc(name)}</b>
          <div class="hint">${S.esc(cat)}${sub ? ' › ' + S.esc(sub) : ''} · SKU: ${S.esc(sku)} · ${$('productType')?.value === 'service' ? 'Service' : 'Goods'}</div>
        </div>
      </div>
      <div class="detailgrid">
        <div class="cell"><small>Effective Buy</small><b>${S.cash(calc.effectiveCost)}</b></div>
        <div class="cell"><small>Sell Price</small><b class="sell-price">${S.cash($('sellPrice')?.value || 0)}</b></div>
        <div class="cell"><small>Profit / Unit</small><b>${S.cash(calc.profitPerUnit)} (${calc.profitPct.toFixed(1)}%)</b></div>
        <div class="cell"><small>Stock / Unit</small><b>${qty} ${S.esc(unit)}</b></div>
        <div class="cell"><small>GST / HSN</small><b>${$('gstRate')?.value || 18}% · ${S.esc($('hsn')?.value || '—')}</b></div>
        <div class="cell"><small>Supplier &amp; Date</small><b>${S.esc(supName)} · ${S.esc($('purchaseDate')?.value || 'No date')}</b></div>
      </div>
      <div class="hint">Images: ${currentGallery.length} · Alt Barcodes: ${currentAltBarcodes.length} · Variants: ${currentVariants.length} · Batches: ${currentBatches.length} · Serials: ${currentSerials.length}</div>
    `;
  }

  function setFormStep(step) {
    currentFormStep = Math.max(1, Math.min(5, Number(step) || 1));
    document.querySelectorAll('[data-step-pane]').forEach(p => p.classList.toggle('active', Number(p.dataset.stepPane) === currentFormStep));
    document.querySelectorAll('#v5FormStepper .v5-step-pill').forEach(pill => {
      const s = Number(pill.dataset.step);
      pill.classList.toggle('active', s === currentFormStep);
      pill.classList.toggle('done', s < currentFormStep);
    });
    if ($('v5StepBadge')) $('v5StepBadge').textContent = `Step ${currentFormStep} / 5`;
    if ($('v5StepProgressFill')) $('v5StepProgressFill').style.width = `${currentFormStep * 20}%`;
    $('v5PrevBtn')?.classList.toggle('hidden', currentFormStep <= 1);
    $('v5NextBtn')?.classList.toggle('hidden', currentFormStep >= 5);
    if (currentFormStep === 2) renderPricingCalcBox();
    if (currentFormStep === 5) renderFinalReviewBox();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function syncConditionalWarrantyExpiry() {
    $('warrantyFieldsWrap')?.classList.toggle('hidden', !$('trackWarranty')?.checked);
    $('expiryFieldsWrap')?.classList.toggle('hidden', !$('hasExpiry')?.checked);
  }

  function resetForm() {
    $('itemForm').reset();
    $('itemId').value = '';
    // Only auto-fill today's purchaseDate for brand-new products
    $('purchaseDate').value = S.todayISO();
    $('quantity').value = 1;
    $('minStock').value = S.state.settings.defaultLowStock || 5;
    $('maxStock').value = 0;
    $('reorderPoint').value = S.state.settings.defaultLowStock || 5;
    $('gstRate').value = 18;
    if ($('purchaseGstRate')) $('purchaseGstRate').value = 18;
    if ($('itcEligible')) $('itcEligible').checked = true;
    if ($('prodGstInclusive')) $('prodGstInclusive').checked = Boolean(S.state.settings.defaultGstInclusive);
    $('warrantyMonths').value = 12;
    $('trackWarranty').checked = false;
    if ($('hasExpiry')) $('hasExpiry').checked = false;
    $('unit').value = 'pcs';
    $('formTitle').textContent = 'Add New Product';
    $('qtyEditHint').classList.add('hidden');
    if ($('imageFile')) $('imageFile').value = '';
    if ($('cameraImageFile')) $('cameraImageFile').value = '';
    currentGallery = [];
    currentImageData = '';
    currentAltBarcodes = [];
    currentVariants = [];
    currentBatches = [];
    currentSerials = [];
    populateFormCategories('', '');
    populateFormSuppliers('', '');
    setImagePreview('');
    renderAltBarcodeList();
    renderVariantsForm();
    renderBatchesForm();
    renderSerialsForm();
    renderLocationStockInputs(null);
    syncConditionalWarrantyExpiry();
    renderPricingCalcBox();
    checkLiveDuplicatesAndValidation();
    setFormStep(1);
    formDirty = false;
  }

  function startAddWithBarcode(code) {
    resetForm();
    $('barcode').value = code;
    checkLiveDuplicatesAndValidation();
    navigate('product-form', { skipDirtyCheck: true });
    $('name').focus();
  }

  function startEditItem(id, asDuplicate = false) {
    const x = S.state.items.find(i => i.id === id);
    if (!x) return;
    resetForm();
    if (!asDuplicate) $('itemId').value = x.id;
    [
      'name', 'sku', 'barcode', 'brand', 'modelNumber', 'partNumber', 'productType',
      'description', 'hsn', 'gstRate', 'purchaseGstRate', 'mrp', 'buyPrice',
      'purchaseDiscount', 'purchaseDiscountType', 'purchaseExtraExpense',
      'sellPrice', 'minSellPrice', 'wholesalePrice', 'dealerPrice', 'marketPrice',
      'quantity', 'minStock', 'maxStock', 'reorderPoint', 'unit', 'batchNo',
      'expiryDate', 'status', 'warrantyMonths', 'warrantyNotes'
    ].forEach(k => { if ($(k)) $(k).value = x[k] ?? ''; });

    // Strictly preserve stored purchaseDate when editing (never auto-overwrite with today!)
    if ($('purchaseDate')) $('purchaseDate').value = asDuplicate ? S.todayISO() : (x.purchaseDate || '');
    if ($('tagsInput')) $('tagsInput').value = (x.tags || []).join(', ');
    if ($('productNotes')) $('productNotes').value = x.notes || '';
    if ($('itcEligible')) $('itcEligible').checked = x.itcEligible !== false;
    if ($('prodGstInclusive')) $('prodGstInclusive').checked = Boolean(x.gstInclusive);
    $('trackWarranty').checked = Boolean(x.trackWarranty);
    if ($('hasExpiry')) $('hasExpiry').checked = Boolean(x.hasExpiry || x.expiryDate);

    populateFormCategories(x.category || '', x.subcategory || '');
    populateFormSuppliers(x.supplierId || '', x.supplier || '');

    currentGallery = Array.isArray(x.gallery) ? [...x.gallery] : (x.image ? [x.image] : []);
    currentImageData = x.image || currentGallery[0] || '';
    currentAltBarcodes = Array.isArray(x.alternateBarcodes) ? [...x.alternateBarcodes] : [];
    currentVariants = Array.isArray(x.variants) ? JSON.parse(JSON.stringify(x.variants)) : [];
    currentBatches = Array.isArray(x.batches) ? JSON.parse(JSON.stringify(x.batches)) : [];
    currentSerials = Array.isArray(x.serialNumbers) ? JSON.parse(JSON.stringify(x.serialNumbers)) : [];

    if (asDuplicate) {
      $('itemId').value = '';
      $('name').value = x.name + ' (Copy)';
      $('sku').value = S.genSKU(x.name);
      $('barcode').value = '';
      currentAltBarcodes = [];
    }

    setImagePreview(currentImageData);
    renderAltBarcodeList();
    renderVariantsForm();
    renderBatchesForm();
    renderSerialsForm();
    renderLocationStockInputs(x.locations || null);
    syncConditionalWarrantyExpiry();
    renderPricingCalcBox();
    checkLiveDuplicatesAndValidation();
    $('formTitle').textContent = asDuplicate ? 'Duplicate Product' : 'Edit Product';
    $('qtyEditHint').classList.toggle('hidden', asDuplicate);
    setFormStep(1);
    formDirty = false;
    navigate('product-form', { skipDirtyCheck: true });
  }

  function addAlternateBarcodeFromScan(code) {
    const clean = C.sanitizeText(code, 64);
    if (!clean) return;
    if (clean.toLowerCase() === $('barcode').value.trim().toLowerCase() || currentAltBarcodes.some(b => b.toLowerCase() === clean.toLowerCase())) {
      S.toast('Barcode already added on this product', true);
    } else {
      currentAltBarcodes.push(clean);
      renderAltBarcodeList();
      checkLiveDuplicatesAndValidation();
      formDirty = true;
      S.toast(`Added alternate barcode ${clean}`);
    }
    navigate('product-form', { skipDirtyCheck: true });
  }

  function openDetail(id) {
    const x = S.state.items.find(i => i.id === id);
    if (!x) return;
    detailItemId = x.id;
    const canSeeProfit = S.hasPermission('viewProfit');
    const effCost = S.effectiveBuyCost(x);
    const markup = S.changePct(x.sellPrice, effCost);
    const stockLogs = (x.stockHistory || []).slice(0, 15);
    const priceLogs = S.state.priceHistory.filter(p => p.itemId === x.id).slice(0, 15);
    const itemSales = S.state.sales.filter(s => s.status !== 'cancelled' && (s.items || []).some(l => l.itemId === x.id)).slice(0, 12);
    const itemPurchases = S.state.purchases.filter(p => (p.items || []).some(l => l.itemId === x.id)).slice(0, 10);
    const itemWarranties = S.state.warranties.filter(w => w.itemId === x.id || (x.serialNumbers || []).some(sn => sn.serial === w.serialNumber));
    const supRecord = (x.supplierId && S.state.suppliers.find(s => s.id === x.supplierId)) || S.state.suppliers.find(s => s.name.toLowerCase() === String(x.supplier || '').toLowerCase());
    const allBarcodes = S.getItemAllBarcodes(x);
    const galleryImgs = x.gallery?.length ? x.gallery : (x.image ? [x.image] : []);

    $('detailName').textContent = x.name;
    $('detailBody').innerHTML = `
      <div style="display:flex;gap:12px;align-items:flex-start;margin-bottom:10px">
        <div class="prod-thumb">${x.image ? `<img src="${S.esc(x.image)}" alt="">` : S.esc(x.name.slice(0, 2).toUpperCase())}</div>
        <div style="min-width:0;flex:1">
          <div class="prod-badges">
            ${x.status === 'draft' ? '<span class="badge gold">DRAFT</span>' : ''}
            <span class="badge">${x.productType === 'service' ? 'Service' : 'Goods'}</span>
            ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
            ${allBarcodes.map(bc => `<span class="badge code">${S.esc(bc)}</span>`).join('')}
            ${x.category ? `<span class="badge">${S.esc(x.category)}${x.subcategory ? ' › ' + S.esc(x.subcategory) : ''}</span>` : ''}
            <span class="badge gold">GST ${x.gstRate ?? 18}%</span>
          </div>
          <div class="hint" style="margin-top:4px">
            ${x.brand ? 'Brand: ' + S.esc(x.brand) + ' · ' : ''}${x.modelNumber ? 'Model: ' + S.esc(x.modelNumber) + ' · ' : ''}${x.partNumber ? 'Part: ' + S.esc(x.partNumber) + ' · ' : ''}${x.hsn ? 'HSN: ' + S.esc(x.hsn) : ''}
          </div>
          ${x.description ? `<p class="hint" style="margin:5px 0 0;color:var(--text)">${S.esc(x.description)}</p>` : ''}
        </div>
      </div>
      ${galleryImgs.length > 1 ? `<div class="gallery-strip" style="margin-bottom:8px">${galleryImgs.map(im => `<div class="gallery-thumb"><img src="${S.esc(im)}" alt=""></div>`).join('')}</div>` : ''}
      <div class="tabs" id="detailTabs">
        <button type="button" class="tab-btn active" data-dtab="overview">Overview</button>
        <button type="button" class="tab-btn" data-dtab="stock">Stock Log (${stockLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="price">Price History (${priceLogs.length})</button>
        <button type="button" class="tab-btn" data-dtab="sales">Bills (${itemSales.length})</button>
        <button type="button" class="tab-btn" data-dtab="warranty">Warranty (${itemWarranties.length})</button>
        <button type="button" class="tab-btn" data-dtab="suppliers">Suppliers (${itemPurchases.length})</button>
      </div>
      <div id="dtab-overview">
        <div class="detailgrid">
          <div class="cell"><small>Available Stock</small><b>${x.quantity} ${S.esc(x.unit || 'pcs')}</b></div>
          <div class="cell"><small>Min / Reorder / Max</small><b>${S.minThreshold(x)} / ${x.reorderPoint ?? S.minThreshold(x)} / ${x.maxStock || '—'}</b></div>
          <div class="cell"><small>Buy / Effective Cost</small><b>${S.cash(x.buyPrice)}${effCost !== x.buyPrice ? ' / ' + S.cash(effCost) : ''}</b></div>
          <div class="cell"><small>Sell / MRP</small><b class="sell-price">${S.cash(x.sellPrice)}${x.mrp ? ' / ' + S.cash(x.mrp) : ''}</b></div>
          <div class="cell"><small>Profit / Unit</small><b>${canSeeProfit ? `${S.cash(x.sellPrice - effCost)} (${S.pctText(markup)})` : 'Restricted'}</b></div>
          <div class="cell"><small>Wholesale / Dealer / Min</small><b>${x.wholesalePrice ? S.cash(x.wholesalePrice) : '—'} / ${x.dealerPrice ? S.cash(x.dealerPrice) : '—'} / ${x.minSellPrice ? S.cash(x.minSellPrice) : '—'}</b></div>
          <div class="cell"><small>Purchase Date</small><b>${x.purchaseDate || 'Not set'}</b></div>
          <div class="cell"><small>Expiry / Warranty</small><b>${x.expiryDate || (x.trackWarranty ? `${x.warrantyMonths || 12}m War` : '—')}</b></div>
        </div>
        ${Object.keys(x.locations || {}).length ? `<div class="hint" style="margin-top:6px"><b>Locations:</b> ${Object.entries(x.locations).map(([k, v]) => `${S.esc(k)}: ${v}`).join(' · ')}</div>` : ''}
        ${x.batches?.length ? `<div class="hint" style="margin-top:4px"><b>Batches:</b> ${x.batches.map(b => `${S.esc(b.batchNo || 'Batch')} (${b.quantity} · Exp ${b.expiryDate || '—'})`).join(', ')}</div>` : ''}
        ${x.variants?.length ? `<div class="hint" style="margin-top:4px"><b>Variants:</b> ${x.variants.map(v => `${S.esc([v.size, v.color, v.model].filter(Boolean).join('/'))} (${v.quantity} @ ${S.cash(v.sellPrice)})`).join(', ')}</div>` : ''}
        ${x.tags?.length ? `<div class="hint" style="margin-top:4px"><b>Tags:</b> ${x.tags.map(t => S.esc(t)).join(', ')}</div>` : ''}
        ${x.notes ? `<div class="hint" style="margin-top:4px"><b>Notes:</b> ${S.esc(x.notes)}</div>` : ''}
      </div>
      <div id="dtab-stock" class="hidden">
        ${stockLogs.length ? stockLogs.map(s => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${s.delta > 0 ? '+' : ''}${s.delta} → ${s.after}</b><div class="hint">${String(s.date).slice(0, 10)} · ${S.esc(s.location || 'Main Store')} · ${S.esc(s.note || s.type)}</div></div></div>`).join('') : '<p class="hint">No stock log.</p>'}
      </div>
      <div id="dtab-price" class="hidden">
        ${priceLogs.length ? priceLogs.map(p => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${String(p.date).slice(0, 10)} · ${S.esc(p.source)}</b><div class="hint">Buy ${S.cash(p.prevBuyPrice)}→${S.cash(p.newBuyPrice)} · Sell ${S.cash(p.prevSellPrice)}→${S.cash(p.newSellPrice)}</div></div><span class="badge gold">${p.newMarginPct.toFixed(1)}%</span></div>`).join('') : '<p class="hint">No price history.</p>'}
      </div>
      <div id="dtab-sales" class="hidden">
        ${itemSales.length ? itemSales.map(s => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${S.esc(s.invoiceNo)} · ${S.esc(s.customerName)}</b><div class="hint">${s.date}</div></div><b>${S.cash(s.grandTotal)}</b></div>`).join('') : '<p class="hint">No bills yet.</p>'}
      </div>
      <div id="dtab-warranty" class="hidden">
        ${(x.serialNumbers || []).length ? `<div class="hint" style="margin-bottom:6px"><b>In-Stock Serials:</b> ${(x.serialNumbers).map(s => S.esc(s.serial)).join(', ')}</div>` : ''}
        ${itemWarranties.length ? itemWarranties.map(w => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>SN: ${S.esc(w.serialNumber)}</b><div class="hint">${S.esc(w.customerName || 'In Stock')} · Exp: ${S.esc(w.expiryDate)} · Status: ${S.esc(w.repairStatus || w.status)}</div></div><span class="badge gold">${w.warrantyMonths}m</span></div>`).join('') : '<p class="hint">No warranties registered for this item.</p>'}
      </div>
      <div id="dtab-suppliers" class="hidden">
        ${supRecord ? `<div class="pos-line" style="margin-bottom:8px"><b>${S.esc(supRecord.name)}</b><div class="hint">${S.esc(supRecord.phone || '')}${supRecord.gstin ? ' · GSTIN ' + S.esc(supRecord.gstin) : ''} · Payable: ${S.cash(supRecord.outstanding || 0)}</div></div>` : `<p class="hint">Primary Supplier: ${S.esc(x.supplier || 'Not linked')}</p>`}
        ${itemPurchases.length ? itemPurchases.map(p => `<div class="tx-item" style="cursor:default;margin-bottom:5px"><div><b>${S.esc(p.invoiceNo)} · ${S.esc(p.supplier)}</b><div class="hint">${p.date}</div></div><b>${S.cash(p.total)}</b></div>`).join('') : '<p class="hint">No purchase invoices recorded for this item yet.</p>'}
      </div>
    `;
    $('detailTabs').querySelectorAll('[data-dtab]').forEach(btn => {
      btn.onclick = () => {
        $('detailTabs').querySelectorAll('[data-dtab]').forEach(b => b.classList.toggle('active', b === btn));
        ['overview', 'stock', 'price', 'sales', 'warranty', 'suppliers'].forEach(t => $('dtab-' + t)?.classList.toggle('hidden', t !== btn.dataset.dtab));
      };
    });
    $('detailDialog').showModal();
  }

  /* ---------- CSV EXPORT / VALIDATED IMPORT ---------- */
  function exportProductsCsv() {
    if (!S.hasPermission('exportData')) return S.toast('Permission denied: Export disabled for this role.', true);
    const headers = ['Name', 'SKU', 'Barcode', 'AlternateBarcodes', 'Category', 'Subcategory', 'Brand', 'ModelNumber', 'PartNumber', 'ProductType', 'Supplier', 'HSN', 'GSTRate', 'MRP', 'BuyPrice', 'SellPrice', 'MinSellPrice', 'WholesalePrice', 'DealerPrice', 'Quantity', 'MinStock', 'ReorderPoint', 'MaxStock', 'Unit', 'BatchNo', 'ExpiryDate', 'PurchaseDate', 'WarrantyMonths', 'Tags', 'Description'];
    const rows = S.state.items.map(x => [
      x.name, x.sku || '', x.barcode || '', (x.alternateBarcodes || []).join('|'), x.category || '', x.subcategory || '', x.brand || '',
      x.modelNumber || '', x.partNumber || '', x.productType || 'goods', x.supplier || '', x.hsn || '', x.gstRate ?? 18,
      x.mrp || '', x.buyPrice, x.sellPrice, x.minSellPrice || '', x.wholesalePrice || '', x.dealerPrice || '',
      x.quantity, x.minStock ?? 5, x.reorderPoint ?? 5, x.maxStock || 0, x.unit || 'pcs', x.batchNo || '',
      x.expiryDate || '', x.purchaseDate || '', x.warrantyMonths || 0, (x.tags || []).join('|'), x.description || ''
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

      const validItems = [];
      const issues = [];
      const seenSkus = new Set(S.state.items.map(x => String(x.sku || '').toLowerCase()).filter(Boolean));
      const seenBarcodes = new Set(S.state.items.flatMap(x => S.getItemAllBarcodes(x).map(b => b.toLowerCase())));

      for (let r = 1; r < lines.length; r++) {
        const cols = parseCsvRow(lines[r]);
        const name = C.sanitizeText(cols[iName], 120);
        if (!name) { issues.push(`Row ${r + 1}: Missing product name (skipped)`); continue; }
        const get = (...ns) => { const i = idxOf(...ns); return i >= 0 ? cols[i] : ''; };
        const sku = C.sanitizeText(get('sku'), 48) || S.genSKU(name);
        const bc = C.sanitizeText(get('barcode'), 64);
        if (seenSkus.has(sku.toLowerCase())) { issues.push(`Row ${r + 1} (${name}): Duplicate SKU "${sku}" (skipped)`); continue; }
        if (bc && seenBarcodes.has(bc.toLowerCase())) { issues.push(`Row ${r + 1} (${name}): Duplicate barcode "${bc}" (skipped)`); continue; }

        const buyPrice = S.num(get('buyprice', 'buy'), -1);
        const sellPrice = S.num(get('sellprice', 'sell'), -1);
        const qty = S.num(get('quantity', 'qty'), 0);
        if (buyPrice < 0 || sellPrice < 0 || qty < 0) { issues.push(`Row ${r + 1} (${name}): Negative price or quantity (skipped)`); continue; }

        seenSkus.add(sku.toLowerCase());
        if (bc) seenBarcodes.add(bc.toLowerCase());

        const warM = S.num(get('warrantymonths', 'warranty'), 0);
        validItems.push(S.normalizeItem({
          name, sku, barcode: bc,
          alternateBarcodes: get('alternatebarcodes') ? get('alternatebarcodes').split('|') : [],
          category: get('category'), subcategory: get('subcategory'),
          brand: get('brand'), modelNumber: get('modelnumber'), partNumber: get('partnumber'),
          productType: get('producttype') === 'service' ? 'service' : 'goods',
          supplier: get('supplier'), hsn: get('hsn'),
          gstRate: get('gstrate', 'gst') === '' ? 18 : S.num(get('gstrate', 'gst'), 18),
          mrp: get('mrp') === '' ? '' : S.num(get('mrp'), 0),
          buyPrice, sellPrice,
          minSellPrice: get('minsellprice') === '' ? '' : S.num(get('minsellprice'), 0),
          wholesalePrice: get('wholesaleprice') === '' ? '' : S.num(get('wholesaleprice'), 0),
          dealerPrice: get('dealerprice') === '' ? '' : S.num(get('dealerprice'), 0),
          quantity: qty,
          minStock: get('minstock') === '' ? 5 : S.num(get('minstock'), 5),
          reorderPoint: get('reorderpoint') === '' ? 5 : S.num(get('reorderpoint'), 5),
          maxStock: get('maxstock') === '' ? 0 : S.num(get('maxstock'), 0),
          unit: get('unit') || 'pcs', batchNo: get('batchno'), expiryDate: get('expirydate'),
          purchaseDate: get('purchasedate') || '',
          tags: get('tags') ? get('tags').split('|') : [],
          description: get('description'),
          trackWarranty: warM > 0, warrantyMonths: warM
        }));
      }

      pendingCsvImportRows = validItems;
      const body = $('csvImportPreviewBody');
      if (body && $('csvImportDialog')) {
        body.innerHTML = `
          <div class="detailgrid" style="margin-top:0">
            <div class="cell"><small>Valid Products</small><b class="up">${validItems.length}</b></div>
            <div class="cell"><small>Validation Issues</small><b class="${issues.length ? 'down' : ''}">${issues.length}</b></div>
          </div>
          ${issues.length ? `<div class="match-banner not-found" style="margin-bottom:8px"><small>SKIPPED / ERRORS</small>${issues.slice(0, 12).map(m => `<div class="hint">• ${S.esc(m)}</div>`).join('')}</div>` : ''}
          <div class="table-wrap"><table><thead><tr><th>Name</th><th>SKU</th><th>Barcode</th><th class="num">Buy</th><th class="num">Sell</th><th class="num">Qty</th></tr></thead><tbody>
            ${validItems.slice(0, 20).map(x => `<tr><td>${S.esc(x.name)}</td><td>${S.esc(x.sku)}</td><td>${S.esc(x.barcode || '—')}</td><td class="num">${S.cash(x.buyPrice)}</td><td class="num">${S.cash(x.sellPrice)}</td><td class="num">${x.quantity}</td></tr>`).join('') || '<tr><td colspan="6" class="table-empty">No valid rows to import.</td></tr>'}
          </tbody></table></div>
        `;
        $('csvImportDialog').showModal();
      }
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
    $('bnavAddBtn')?.addEventListener('click', () => { resetForm(); navigate('product-form'); });
    $('dashScanBtn').onclick = () => { Scan.setScanMode('search'); navigate('scanner'); Scan.startCam(); };
    $('dashSearch')?.addEventListener('input', e => renderGlobalSearchResults(e.target.value));
    $('dashSearch')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); $('searchBox').value = $('dashSearch').value; navigate('inventory'); INV.renderProducts(); }
    });
    $('viewAlertsBtn').onclick = () => { INV.setActiveFilter('low'); navigate('inventory'); INV.renderProducts(); };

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
    $('closeCsvImport')?.addEventListener('click', () => $('csvImportDialog').close());
    $('cancelCsvImportBtn')?.addEventListener('click', () => $('csvImportDialog').close());
    $('confirmCsvImportBtn')?.addEventListener('click', async () => {
      if (!pendingCsvImportRows.length) return $('csvImportDialog').close();
      pendingCsvImportRows.forEach(it => S.state.items.unshift(it));
      const cnt = pendingCsvImportRows.length;
      pendingCsvImportRows = [];
      $('csvImportDialog').close();
      S.logAudit({ category: 'inventory', action: 'CSV_IMPORT', detail: `Imported ${cnt} validated products` });
      await S.persistAll(true);
      S.toast(`Imported ${cnt} validated product(s)`);
    });

    // V5 5-Step Product Form Wiring
    document.querySelectorAll('#v5FormStepper .v5-step-pill').forEach(p => {
      p.onclick = () => setFormStep(Number(p.dataset.step));
    });
    $('v5PrevBtn')?.addEventListener('click', () => setFormStep(currentFormStep - 1));
    $('v5NextBtn')?.addEventListener('click', () => {
      if (currentFormStep === 1 && !$('name').value.trim()) {
        checkLiveDuplicatesAndValidation();
        $('name').focus();
        return S.toast('Enter Product Name first', true);
      }
      if (currentFormStep === 2 && ($('buyPrice').value === '' || $('sellPrice').value === '')) {
        return S.toast('Enter Buy Price and Sell Price', true);
      }
      setFormStep(currentFormStep + 1);
    });
    $('itemForm')?.addEventListener('input', () => {
      formDirty = true;
      renderPricingCalcBox();
      checkLiveDuplicatesAndValidation();
    });
    $('itemForm')?.addEventListener('change', () => {
      formDirty = true;
      renderPricingCalcBox();
      checkLiveDuplicatesAndValidation();
    });
    $('category')?.addEventListener('change', () => {
      const cat = $('category').value;
      populateFormSubcategories(cat, '');
      if (cat && !$('itemId').value) {
        const meta = S.getCategoryMeta(cat);
        if ($('gstRate')) $('gstRate').value = String(meta.defaultGstRate);
        if ($('purchaseGstRate')) $('purchaseGstRate').value = String(meta.defaultGstRate);
        if (meta.defaultHsn && $('hsn') && !$('hsn').value) $('hsn').value = meta.defaultHsn;
      }
    });
    $('quickAddCatBtn')?.addEventListener('click', async () => {
      const name = await S.askPrompt('New Category', 'Enter category name');
      if (!name) return;
      S.state.settings.customCategories = S.state.settings.customCategories || [];
      if (!S.state.settings.customCategories.includes(name)) S.state.settings.customCategories.push(name);
      populateFormCategories(name, '');
      S.persistAll(false, ['meta']);
    });
    $('quickAddSubBtn')?.addEventListener('click', async () => {
      const cat = $('category').value;
      if (!cat) return S.toast('Select a category first', true);
      const sub = await S.askPrompt(`Add Subcategory to ${cat}`, 'Enter subcategory name');
      if (!sub) return;
      S.state.settings.categoryMeta = S.state.settings.categoryMeta || {};
      const cur = S.state.settings.categoryMeta[cat] || { subcategories: [], defaultGstRate: 18, defaultHsn: '' };
      if (!cur.subcategories.includes(sub)) cur.subcategories.push(sub);
      S.state.settings.categoryMeta[cat] = cur;
      populateFormSubcategories(cat, sub);
      S.persistAll(false, ['meta']);
    });
    $('autoSkuBtn')?.addEventListener('click', () => {
      $('sku').value = S.genSKU($('name').value || 'ITM');
      checkLiveDuplicatesAndValidation();
      formDirty = true;
    });
    $('addAltBarcodeBtn')?.addEventListener('click', () => {
      const val = C.sanitizeText($('altBarcodeInput').value, 64);
      if (!val) return;
      if (val.toLowerCase() === $('barcode').value.trim().toLowerCase() || currentAltBarcodes.some(b => b.toLowerCase() === val.toLowerCase())) {
        return S.toast('Barcode already added', true);
      }
      currentAltBarcodes.push(val);
      $('altBarcodeInput').value = '';
      renderAltBarcodeList();
      checkLiveDuplicatesAndValidation();
      formDirty = true;
    });
    $('scanAltBarcodeBtn')?.addEventListener('click', () => { Scan.setScanMode('alt-form'); navigate('scanner', { skipDirtyCheck: true }); Scan.startCam(); });
    $('addVariantBtn')?.addEventListener('click', () => {
      currentVariants.push({ id: S.uid(), name: '', size: '', color: '', model: '', sku: '', barcode: '', buyPrice: S.num($('buyPrice').value, 0), sellPrice: S.num($('sellPrice').value, 0), quantity: 0 });
      renderVariantsForm();
      formDirty = true;
    });
    $('addBatchBtn')?.addEventListener('click', () => {
      currentBatches.push({ id: S.uid(), batchNo: `B-${currentBatches.length + 1}`, quantity: 1, buyPrice: S.num($('buyPrice').value, 0), purchaseDate: S.todayISO(), expiryDate: '', location: 'Main Store' });
      renderBatchesForm();
      formDirty = true;
    });
    $('syncBatchesQtyBtn')?.addEventListener('click', () => {
      const sum = S.round3(currentBatches.reduce((s, b) => s + S.num(b.quantity, 0), 0));
      $('quantity').value = sum;
      formDirty = true;
      S.toast(`Synced quantity to ${sum} from batches`);
    });
    $('trackWarranty')?.addEventListener('change', syncConditionalWarrantyExpiry);
    $('hasExpiry')?.addEventListener('change', syncConditionalWarrantyExpiry);
    $('addSerialItemBtn')?.addEventListener('click', () => {
      const sn = C.sanitizeText($('serialItemInput').value, 64);
      if (!sn) return;
      if (currentSerials.some(s => s.serial.toLowerCase() === sn.toLowerCase())) return S.toast('Serial already added', true);
      currentSerials.push({ id: S.uid(), serial: sn, batchNo: $('batchNo').value.trim(), status: 'in_stock', notes: '' });
      $('serialItemInput').value = '';
      renderSerialsForm();
      formDirty = true;
    });
    $('supplierSearchInput')?.addEventListener('input', () => populateFormSuppliers($('supplierSelect').value, ''));
    $('quickAddSupBtn')?.addEventListener('click', async () => {
      const sName = await S.askPrompt('Quick Add Supplier', 'Supplier name');
      if (!sName) return;
      const phone = await S.askPrompt('Supplier Phone (optional)', 'Phone number', '');
      const sup = { id: S.uid(), name: C.sanitizeText(sName, 80), business: '', contact: '', phone: C.sanitizeText(phone || '', 24), email: '', gstin: '', outstanding: 0, address: '', notes: '' };
      S.state.suppliers.unshift(sup);
      populateFormSuppliers(sup.id, sup.name);
      S.persistAll(false, ['suppliers']);
      S.toast(`Supplier "${sup.name}" added to CRM`);
    });

    $('cancelEdit').onclick = async () => {
      const ok = await navigate('inventory');
      if (ok) resetForm();
    };
    $('scanForFormBtn').onclick = () => { Scan.setScanMode('form'); navigate('scanner', { skipDirtyCheck: true }); Scan.startCam(); };
    window.onAndroidPhotoCaptured = res => {
      if (res && res.ok && res.dataUrl) {
        const safe = C.sanitizeImageUrl(res.dataUrl);
        if (safe) {
          setImagePreview(safe);
          formDirty = true;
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
      currentGallery = [];
      setImagePreview('');
      formDirty = true;
    };
    $('cameraImageFile').onchange = e => { readImageFilesToGallery(e.target.files); e.target.value = ''; };
    $('imageFile').onchange = e => { readImageFilesToGallery(e.target.files); e.target.value = ''; };

    const saveProductFromForm = async ({ asDraft = false, addAnother = false } = {}) => {
      const id = $('itemId').value || S.uid();
      const old = S.state.items.find(x => x.id === id);
      const name = C.sanitizeText($('name').value, 120);
      if (!name) {
        setFormStep(1);
        $('name').focus();
        return S.toast('Enter product name', true);
      }

      const skuVal = $('sku').value.trim() || old?.sku || S.genSKU(name);
      const barcode = C.sanitizeText($('barcode').value, 64);
      const dups = S.findDuplicateItems({ id, name, sku: skuVal, barcode, alternateBarcodes: currentAltBarcodes });
      if (dups.barcodeMatches.length) {
        setFormStep(1);
        return S.toast(`Duplicate barcode (${dups.barcodeMatches[0].code}) belongs to ${dups.barcodeMatches[0].item.name}`, true);
      }
      if (dups.skuMatches.length) {
        setFormStep(1);
        return S.toast(`Duplicate SKU (${skuVal}) belongs to ${dups.skuMatches[0].name}`, true);
      }

      const newBuy = Math.max(0, S.num($('buyPrice').value, 0));
      const newSell = Math.max(0, S.num($('sellPrice').value, 0));
      if (old && (old.buyPrice !== newBuy || old.sellPrice !== newSell) && !S.hasPermission('editPrices')) {
        return S.toast('Permission denied: Price modification requires Owner/Manager role.', true);
      }
      const newQty = Math.max(0, S.round3(S.num($('quantity').value, 0)));
      if (old && S.num(old.quantity, 0) !== newQty && !S.hasPermission('adjustStock')) {
        return S.toast('Permission denied: Stock adjustment requires Owner/Manager role.', true);
      }

      const saveBtn = $('saveProductBtn');
      const prevBtnTxt = saveBtn ? saveBtn.textContent : 'Save Product';
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }

      try {
        const supId = $('supplierSelect')?.value || '';
        const supObj = supId ? S.state.suppliers.find(s => s.id === supId) : null;
        const locsMap = {};
        document.querySelectorAll('#locationStockInputs [data-loc-qty]').forEach(inp => {
          locsMap[inp.dataset.locQty] = Math.max(0, S.round3(S.num(inp.value, 0)));
        });
        if (!Object.keys(locsMap).length) locsMap['Main Store'] = newQty;
        else if (!old && Object.values(locsMap).reduce((a, b) => a + b, 0) === 0 && newQty > 0) {
          locsMap['Main Store'] = newQty;
        }

        // Preserve stored purchaseDate strictly on Edit
        const preservedPurchaseDate = old
          ? $('purchaseDate').value
          : ($('purchaseDate').value || S.todayISO());

        const itemObj = S.normalizeItem({
          ...(old || {}),
          id, name,
          sku: skuVal,
          barcode,
          alternateBarcodes: currentAltBarcodes,
          category: $('category').value.trim(),
          subcategory: $('subcategory')?.value.trim() || '',
          brand: $('brand').value.trim(),
          modelNumber: $('modelNumber')?.value.trim() || '',
          partNumber: $('partNumber')?.value.trim() || '',
          productType: $('productType')?.value || 'goods',
          tags: S.cleanStringArray($('tagsInput')?.value || '', 32, 15),
          supplierId: supObj?.id || '',
          supplier: supObj?.name || old?.supplier || '',
          description: $('description').value.trim(),
          notes: $('productNotes')?.value.trim() || '',
          hsn: $('hsn').value.trim(),
          gstRate: $('gstRate').value === '' ? 18 : S.num($('gstRate').value, 18),
          purchaseGstRate: $('purchaseGstRate')?.value === '' ? S.num($('gstRate').value, 18) : S.num($('purchaseGstRate').value, 18),
          gstInclusive: Boolean($('prodGstInclusive')?.checked),
          itcEligible: Boolean($('itcEligible')?.checked),
          mrp: $('mrp')?.value === '' ? '' : S.num($('mrp').value, 0),
          buyPrice: newBuy,
          purchaseDiscount: S.num($('purchaseDiscount')?.value, 0),
          purchaseDiscountType: $('purchaseDiscountType')?.value || 'flat',
          purchaseExtraExpense: S.num($('purchaseExtraExpense')?.value, 0),
          sellPrice: newSell,
          minSellPrice: $('minSellPrice')?.value === '' ? '' : S.num($('minSellPrice').value, 0),
          wholesalePrice: $('wholesalePrice')?.value === '' ? '' : S.num($('wholesalePrice').value, 0),
          dealerPrice: $('dealerPrice')?.value === '' ? '' : S.num($('dealerPrice').value, 0),
          marketPrice: $('marketPrice')?.value === '' ? '' : S.num($('marketPrice').value, 0),
          quantity: newQty,
          minStock: $('minStock').value === '' ? (S.state.settings.defaultLowStock || 5) : S.num($('minStock').value, 5),
          maxStock: $('maxStock')?.value === '' ? 0 : S.num($('maxStock').value, 0),
          reorderPoint: $('reorderPoint')?.value === '' ? S.num($('minStock').value, 5) : S.num($('reorderPoint').value, 5),
          unit: $('unit').value.trim() || 'pcs',
          batchNo: $('batchNo')?.value.trim() || '',
          batches: currentBatches,
          variants: currentVariants,
          serialNumbers: currentSerials,
          hasExpiry: Boolean($('hasExpiry')?.checked),
          expiryDate: $('hasExpiry')?.checked ? ($('expiryDate')?.value || '') : '',
          trackWarranty: $('trackWarranty').checked,
          warrantyMonths: $('trackWarranty').checked ? Math.max(1, S.num($('warrantyMonths').value, 12)) : 0,
          warrantyNotes: $('warrantyNotes')?.value.trim() || '',
          purchaseDate: preservedPurchaseDate,
          status: asDraft ? 'draft' : ($('status').value || 'active'),
          locations: locsMap,
          image: currentImageData,
          gallery: currentGallery,
          updatedAt: new Date().toISOString()
        });

        if (old) {
          if (S.num(old.quantity, 0) !== newQty) {
            S.recordStockMovement({ item: itemObj, type: 'correction', delta: S.round3(newQty - S.num(old.quantity, 0)), before: S.num(old.quantity, 0), after: newQty, reason: 'Edited in form' });
          }
          S.recordPriceChange({ item: itemObj, supplier: itemObj.supplier, source: 'Product Edit', prevBuy: old.buyPrice, newBuy, prevSell: old.sellPrice, newSell });
          S.state.items = S.state.items.map(y => y.id === id ? itemObj : y);
        } else {
          if (newQty > 0) S.recordStockMovement({ item: itemObj, type: 'in', delta: newQty, before: 0, after: newQty, reason: 'Initial stock' });
          S.state.items.unshift(itemObj);
        }
        Sync?.queueSyncMutation('product', itemObj.id);
        formDirty = false;
        await S.persistAll(true);
        resetForm();
        if (addAnother) {
          S.toast(asDraft ? 'Draft saved! Add next product.' : 'Product saved! Add next product.');
        } else {
          await navigate('inventory', { skipDirtyCheck: true });
          S.toast(asDraft ? 'Saved as Draft' : 'Product saved!');
        }
      } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = prevBtnTxt; }
      }
    };

    $('itemForm').onsubmit = e => { e.preventDefault(); saveProductFromForm({ asDraft: $('status').value === 'draft', addAnother: false }); };
    $('saveAndAnotherBtn')?.addEventListener('click', () => saveProductFromForm({ asDraft: false, addAnother: true }));
    $('saveDraftBtn')?.addEventListener('click', () => saveProductFromForm({ asDraft: true, addAnother: false }));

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
      const qty = Math.max(0, S.round3(S.num($('stockQty').value, 0)));
      const reason = C.sanitizeText($('stockReason').value, 120) || type;
      const note = C.sanitizeText($('stockNote').value, 200);
      const before = S.num(item.quantity, 0);
      item.locations = item.locations || { 'Main Store': before };
      if (type === 'transfer') {
        const fL = $('stockFromLocation').value, tL = $('stockToLocation').value;
        if (fL === tL) return S.toast('Pick different locations', true);
        const availAtFrom = S.num(item.locations[fL], 0);
        if (qty <= 0 || qty > availAtFrom) return S.toast(`Only ${availAtFrom} available at ${fL}`, true);
        item.locations[fL] = S.round3(Math.max(0, availAtFrom - qty));
        item.locations[tL] = S.round3(S.num(item.locations[tL], 0) + qty);
        S.recordStockMovement({ item, type: 'transfer', delta: 0, before, after: before, fromLocation: fL, toLocation: tL, reason: `${fL} → ${tL} (${qty})`, note });
      } else {
        const loc = $('stockLocation').value || 'Main Store';
        let after = before;
        if (type === 'in' || type === 'returned') after = S.round3(before + qty);
        else if (type === 'out' || type === 'damaged') after = S.round3(Math.max(0, before - qty));
        else if (type === 'adjustment') after = qty;
        item.quantity = after;
        item.locations[loc] = S.round3(Math.max(0, S.num(item.locations[loc], loc === 'Main Store' ? before : 0) + (after - before)));
        S.recordStockMovement({ item, type, delta: S.round3(after - before), before, after, location: loc, reason, note });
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
    CRM?.renderHsnDirectory?.();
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
    updateNetworkBadge();
    window.addEventListener('online', updateNetworkBadge);
    window.addEventListener('offline', updateNetworkBadge);

    if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.hostname.includes('appassets')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    setTimeout(() => { B?.runScheduledBackups(false); }, 600);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') B?.runScheduledBackups(false);
    });
  }

  global.JoyApp = { navigate, adjustQty, openDetail, startAddWithBarcode, startEditItem, openStockModal, renderBarcodeMatchBanner, addAlternateBarcodeFromScan, renderAll };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootstrap);
  else bootstrap();
})(window);
