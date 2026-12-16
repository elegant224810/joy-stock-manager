/* ==========================================================================
   JOY STOCK MANAGER V5 — Inventory Intelligence, Bulk Ops, Merge, Stock-Take & GST Purchases
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');
  const CRM = global.JoyCrm || (typeof require !== 'undefined' ? require('./crm.js') : null);
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  let activeFilter = 'all';
  let pageSize = 40;
  let currentPage = 1;
  let activePurchaseDetailId = null;
  let lastStockTakeReport = null;

  /* ---------- INVENTORY INTELLIGENCE (REORDER, STOCK-OUT FORECAST, EXPIRY) ---------- */
  function computeInventoryIntelligence(refDate = S.todayISO()) {
    const since30 = S.addDaysISO(refDate, -30);
    const sold30ByItem = new Map();

    S.state.sales.forEach(s => {
      if (s.status === 'cancelled' || s.date < since30) return;
      (s.items || []).forEach(l => {
        const net = Math.max(0, S.num(l.qty, 0) - S.num(l.returnedQty, 0));
        if (net > 0 && l.itemId) sold30ByItem.set(l.itemId, (sold30ByItem.get(l.itemId) || 0) + net);
      });
    });

    const reorderList = [];
    const expiringBatches = [];
    const slowMoving = [];

    S.state.items.filter(x => x.status !== 'inactive').forEach(item => {
      const qty = S.num(item.quantity, 0);
      const reorderPt = item.reorderPoint !== undefined ? S.num(item.reorderPoint, S.minThreshold(item)) : S.minThreshold(item);
      const sold30 = sold30ByItem.get(item.id) || 0;
      const dailyVelocity = sold30 / 30;
      const daysLeft = dailyVelocity > 0 ? Math.round(qty / dailyVelocity) : null;
      const targetMax = S.num(item.maxStock, 0) > 0 ? S.num(item.maxStock) : Math.max(reorderPt * 3, Math.ceil(dailyVelocity * 30));
      const suggestedOrderQty = qty <= reorderPt || (daysLeft !== null && daysLeft <= 10)
        ? Math.max(1, targetMax - qty)
        : 0;

      if (suggestedOrderQty > 0) {
        reorderList.push({ item, qty, reorderPt, dailyVelocity, daysLeft, suggestedOrderQty });
      }
      if (item.expiryDate && qty > 0) {
        const expDays = S.daysBetween(refDate, item.expiryDate);
        if (expDays <= 30) expiringBatches.push({ item, expDays, qty });
      }
      if (qty > 0 && sold30 === 0) {
        slowMoving.push({ item, qty, capital: S.round2(qty * S.num(item.buyPrice, 0)) });
      }
    });

    return { reorderList, expiringBatches, slowMoving, sold30ByItem };
  }

  /* ---------- BULK PRICE / STOCK ADJUSTMENT & MERGE ---------- */
  function applyBulkPriceAdjustment({ category = '', pctChange = 0, flatChange = 0, mode = 'pct', field = 'sellPrice' }) {
    if (!S.hasPermission('editPrices')) return { ok: false, error: 'Permission denied: Owner/Manager required to modify prices.' };
    const factor = 1 + S.num(pctChange, 0) / 100;
    if (mode === 'pct' && factor <= 0) return { ok: false, error: 'Invalid percentage' };
    let updated = 0;
    S.state.items.forEach(item => {
      if (category && item.category !== category) return;
      const prevBuy = item.buyPrice;
      const prevSell = item.sellPrice;
      const calcNext = cur => mode === 'flat' ? Math.max(0, S.round2(cur + S.num(flatChange, 0))) : Math.max(0, S.round2(cur * factor));
      if (field === 'sellPrice' || field === 'both') item.sellPrice = calcNext(item.sellPrice);
      if (field === 'buyPrice' || field === 'both') item.buyPrice = calcNext(item.buyPrice);
      item.updatedAt = new Date().toISOString();
      S.recordPriceChange({ item, source: `Bulk Update (${mode === 'flat' ? `${flatChange >= 0 ? '+' : ''}₹${flatChange}` : `${pctChange > 0 ? '+' : ''}${pctChange}%`})`, prevBuy, newBuy: item.buyPrice, prevSell, newSell: item.sellPrice });
      updated++;
    });
    S.logAudit({ category: 'inventory', action: 'BULK_PRICE_UPDATE', detail: `${updated} items (${field}) updated`, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, updated };
  }

  function applyBulkStockAdjustment({ category = '', mode = 'add', qty = 0, location = 'Main Store', reason = 'Bulk stock adjustment' }) {
    if (!S.hasPermission('adjustStock')) return { ok: false, error: 'Permission denied: Owner/Manager required to adjust stock.' };
    const amt = Math.max(0, S.round3(S.num(qty, 0)));
    let updated = 0;
    S.state.items.forEach(item => {
      if (item.productType === 'service') return;
      if (category && item.category !== category) return;
      const before = S.num(item.quantity, 0);
      let after = before;
      if (mode === 'add') after = S.round3(before + amt);
      else if (mode === 'deduct') after = Math.max(0, S.round3(before - amt));
      else if (mode === 'set') after = amt;
      if (after === before) return;
      item.quantity = after;
      item.locations = item.locations || { 'Main Store': before };
      item.locations[location] = Math.max(0, S.round3(S.num(item.locations[location], location === 'Main Store' ? before : 0) + (after - before)));
      item.updatedAt = new Date().toISOString();
      S.recordStockMovement({ item, type: after >= before ? 'in' : 'out', delta: S.round3(after - before), before, after, location, reason });
      updated++;
    });
    S.logAudit({ category: 'inventory', action: 'BULK_STOCK_ADJUST', detail: `${updated} item(s) adjusted (${mode} ${amt})`, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, updated };
  }

  function detectDuplicateProducts() {
    const groups = [];
    const seenPairs = new Set();
    const items = S.state.items;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        const key = `${a.id}|${b.id}`;
        if (seenPairs.has(key)) continue;
        const reasons = [];
        const aCodes = S.getItemAllBarcodes(a).map(x => x.toLowerCase());
        const bCodes = S.getItemAllBarcodes(b).map(x => x.toLowerCase());
        const commonCode = aCodes.find(c => bCodes.includes(c));
        if (commonCode) reasons.push(`Duplicate Barcode (${commonCode})`);
        if (a.sku && b.sku && a.sku.trim().toLowerCase() === b.sku.trim().toLowerCase()) reasons.push(`Duplicate SKU (${a.sku})`);
        const na = String(a.name || '').trim().toLowerCase();
        const nb = String(b.name || '').trim().toLowerCase();
        if (na && nb && (na === nb || (na.length >= 5 && nb.length >= 5 && (na.includes(nb) || nb.includes(na))))) {
          reasons.push('Similar Name');
        }
        if (reasons.length) {
          seenPairs.add(key);
          groups.push({ primary: a, duplicate: b, reasons });
        }
      }
    }
    return groups;
  }

  function mergeProducts(masterId, duplicateId) {
    if (!S.hasPermission('adjustStock')) return { ok: false, error: 'Permission denied: Owner/Manager required.' };
    if (!masterId || !duplicateId || masterId === duplicateId) return { ok: false, error: 'Select two distinct products.' };
    const master = S.state.items.find(x => x.id === masterId);
    const dup = S.state.items.find(x => x.id === duplicateId);
    if (!master || !dup) return { ok: false, error: 'Product not found.' };

    const before = S.num(master.quantity, 0);
    const addQty = S.num(dup.quantity, 0);
    master.quantity = S.round3(before + addQty);
    master.locations = master.locations || { 'Main Store': before };
    for (const [loc, q] of Object.entries(dup.locations || {})) {
      master.locations[loc] = S.round3(S.num(master.locations[loc], 0) + S.num(q, 0));
    }

    const extraCodes = S.getItemAllBarcodes(dup).filter(c => c.toLowerCase() !== String(master.barcode || '').trim().toLowerCase());
    master.alternateBarcodes = S.cleanStringArray([...(master.alternateBarcodes || []), ...extraCodes], 64, 15);
    master.tags = S.cleanStringArray([...(master.tags || []), ...(dup.tags || [])], 32, 15);
    master.gallery = [...new Set([...(master.gallery || []), ...(dup.gallery || [])])].slice(0, 6);
    if (!master.image && dup.image) master.image = dup.image;
    if (!master.description && dup.description) master.description = dup.description;
    master.batches = [...(master.batches || []), ...(dup.batches || [])];
    master.serialNumbers = [...(master.serialNumbers || []), ...(dup.serialNumbers || [])];
    master.stockHistory = [...(master.stockHistory || []), ...(dup.stockHistory || [])];
    master.updatedAt = new Date().toISOString();

    // Relink sales, purchases, warranties, priceHistory references
    S.state.sales.forEach(s => (s.items || []).forEach(l => { if (l.itemId === dup.id) l.itemId = master.id; }));
    S.state.purchases.forEach(p => (p.items || []).forEach(l => { if (l.itemId === dup.id) l.itemId = master.id; }));
    S.state.warranties.forEach(w => { if (w.itemId === dup.id) w.itemId = master.id; });
    S.state.priceHistory.forEach(ph => { if (ph.itemId === dup.id) ph.itemId = master.id; });

    if (addQty > 0) {
      S.recordStockMovement({ item: master, type: 'in', delta: addQty, before, after: master.quantity, reason: `Merged from "${dup.name}"` });
    }
    S.state.items = S.state.items.filter(x => x.id !== dup.id);
    S.logAudit({ category: 'inventory', action: 'PRODUCT_MERGED', detail: `Merged "${dup.name}" into "${master.name}"`, targetId: master.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, master };
  }

  function printBarcodeLabels(itemsSubset = null) {
    const list = (itemsSubset || S.state.items.filter(x => x.barcode || x.sku)).slice(0, 48);
    if (!list.length) return S.toast('No products with barcodes/SKUs found', true);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Barcode Labels</title><style>body{font-family:sans-serif;padding:12px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.lbl{border:1px dashed #666;padding:8px;text-align:center;border-radius:6px}.name{font-weight:700;font-size:12px}.code{font-family:monospace;font-size:13px;letter-spacing:2px;margin:4px 0}.price{font-weight:800;font-size:14px}</style></head><body><h3>JOY STOCK — Barcode Price Labels</h3><div class="grid">${list.map(x => `<div class="lbl"><div class="name">${S.esc(x.name)}</div><div class="code">*${S.esc(x.barcode || x.sku)}*</div><div class="price">${S.cash(x.sellPrice)}</div><div style="font-size:10px">${S.esc(x.sku || '')}</div></div>`).join('')}</div></body></html>`;
    if (window.JoyAndroid?.shareFile) {
      window.JoyAndroid.shareFile(`barcode-labels-${S.todayISO()}.html`, 'text/html', html);
    } else {
      B?.exportFileUniversal(`barcode-labels-${S.todayISO()}.html`, 'text/html', html);
    }
  }

  /* ---------- INVENTORY LIST WITH PAGINATION ---------- */
  function renderProducts() {
    if (typeof document === 'undefined') return;
    const cats = S.getAllCategories();
    const prevCat = document.getElementById('categoryFilter')?.value || '';
    if (document.getElementById('categoryFilter')) {
      document.getElementById('categoryFilter').innerHTML = `<option value="">All categories</option>` + cats.map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
      if (cats.includes(prevCat)) document.getElementById('categoryFilter').value = prevCat;
    }

    const brands = S.getAllBrands();
    const prevBrand = document.getElementById('brandFilter')?.value || '';
    if (document.getElementById('brandFilter')) {
      document.getElementById('brandFilter').innerHTML = `<option value="">All brands</option>` + brands.map(b => `<option value="${S.esc(b)}">${S.esc(b)}</option>`).join('');
      if (brands.includes(prevBrand)) document.getElementById('brandFilter').value = prevBrand;
    }

    const tags = S.getAllTags();
    const prevTag = document.getElementById('tagFilter')?.value || '';
    if (document.getElementById('tagFilter')) {
      document.getElementById('tagFilter').innerHTML = `<option value="">All tags</option>` + tags.map(t => `<option value="${S.esc(t)}">${S.esc(t)}</option>`).join('');
      if (tags.includes(prevTag)) document.getElementById('tagFilter').value = prevTag;
    }

    const q = (document.getElementById('searchBox')?.value || '').trim().toLowerCase();
    document.getElementById('clearSearchBtn')?.classList.toggle('hidden', !q);
    global.JoyApp?.renderBarcodeMatchBanner(document.getElementById('searchBox')?.value || '');

    const catF = document.getElementById('categoryFilter')?.value || '';
    const brandF = document.getElementById('brandFilter')?.value || '';
    const tagF = document.getElementById('tagFilter')?.value || '';
    const today = S.todayISO();

    let list = S.state.items.filter(x => {
      const searchHay = [
        x.name, x.sku, x.barcode, ...(x.alternateBarcodes || []),
        x.supplier, x.category, x.subcategory, x.brand, x.modelNumber, x.partNumber,
        x.hsn, x.batchNo, x.description, ...(x.tags || [])
      ].join(' ').toLowerCase();
      if (q && !searchHay.includes(q)) return false;
      if (catF && (x.category || '') !== catF) return false;
      if (brandF && (x.brand || '') !== brandF) return false;
      if (tagF && !(x.tags || []).includes(tagF)) return false;
      const qty = S.num(x.quantity, 0);
      const min = S.minThreshold(x);
      if (activeFilter === 'drafts') return x.status === 'draft';
      if (x.status === 'draft') return false;
      if (activeFilter === 'service') return x.productType === 'service';
      if (activeFilter === 'in') return x.productType === 'service' || qty > min;
      if (activeFilter === 'low') return x.productType !== 'service' && qty > 0 && qty <= min;
      if (activeFilter === 'out') return x.productType !== 'service' && qty === 0;
      if (activeFilter === 'barcode') return S.getItemAllBarcodes(x).length > 0;
      if (activeFilter === 'expiring') return Boolean(x.expiryDate && S.daysBetween(today, x.expiryDate) <= 30);
      return true;
    });

    const sort = document.getElementById('sortSelect')?.value || 'newest';
    if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'low-qty') list = [...list].sort((a, b) => S.num(a.quantity) - S.num(b.quantity));
    else if (sort === 'high-price') list = [...list].sort((a, b) => S.num(b.sellPrice) - S.num(a.sellPrice));
    else if (sort === 'value') list = [...list].sort((a, b) => (S.num(b.sellPrice) * S.num(b.quantity)) - (S.num(a.sellPrice) * S.num(a.quantity)));

    const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    const paged = list.slice((currentPage - 1) * pageSize, currentPage * pageSize);

    document.getElementById('inventoryMeta').textContent = `${list.length} product(s) · Page ${currentPage}/${totalPages}`;
    document.getElementById('emptyState')?.classList.toggle('hidden', list.length > 0);
    document.getElementById('loadSampleBtn')?.classList.toggle('hidden', S.state.items.length > 0);

    const grid = document.getElementById('productList');
    if (grid) {
      grid.innerHTML = paged.map(x => {
        const qty = S.num(x.quantity, 0);
        const min = S.minThreshold(x);
        const isService = x.productType === 'service';
        const stateCls = isService ? '' : qty === 0 ? 'is-out' : qty <= min ? 'is-low' : 'is-in';
        const badge = isService
          ? '<span class="badge gold">Service</span>'
          : qty === 0
            ? '<span class="badge out">OUT OF STOCK</span>'
            : qty <= min
              ? `<span class="badge low">LOW STOCK (${qty}/${min})</span>`
              : '<span class="badge ok">In Stock</span>';
        const draftBadge = x.status === 'draft' ? '<span class="badge gold">DRAFT</span>' : '';
        const expBadge = x.expiryDate && S.daysBetween(today, x.expiryDate) <= 30 ? `<span class="badge out">Exp ${S.esc(x.expiryDate)}</span>` : '';
        const allBarcodes = S.getItemAllBarcodes(x);
        const thumb = x.image ? `<img src="${S.esc(x.image)}" alt="${S.esc(x.name)}" loading="lazy">` : S.esc((x.name || '?').slice(0, 2).toUpperCase());
        const metaExtra = [x.category, x.subcategory, x.modelNumber ? `Model ${x.modelNumber}` : ''].filter(Boolean).join(' · ');
        return `
          <article class="product-card ${stateCls}" data-id="${x.id}">
            <div class="prod-top">
              <div class="prod-thumb">${thumb}</div>
              <div class="prod-info">
                <h3>${S.esc(x.name)}</h3>
                ${x.description ? `<p class="prod-desc">${S.esc(x.description)}</p>` : ''}
                ${metaExtra ? `<div class="hint" style="font-size:11px;margin-bottom:4px">${S.esc(metaExtra)}</div>` : ''}
                <div class="prod-badges">
                  ${draftBadge}
                  ${badge}
                  ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
                  ${allBarcodes.map(bc => `<span class="badge code">${S.esc(bc)}</span>`).join('')}
                  <span class="badge">GST ${x.gstRate ?? 18}%</span>
                  ${expBadge}
                </div>
              </div>
            </div>
            <div class="prod-bottom">
              <div class="prod-prices">
                <div><span>Buy</span><b>${S.cash(x.buyPrice)}</b></div>
                <div><span>Sell</span><b class="sell-price">${S.cash(x.sellPrice)}</b></div>
              </div>
              <div class="qty-ctrl" data-no-open="1">
                <button type="button" data-qact="dec" data-id="${x.id}" aria-label="Decrease quantity">−</button>
                <span data-qedit="${x.id}" title="Tap to adjust/transfer stock">${qty} ${S.esc(x.unit || 'pcs')}</span>
                <button type="button" data-qact="inc" data-id="${x.id}" aria-label="Increase quantity">+</button>
              </div>
            </div>
          </article>
        `;
      }).join('');

      grid.querySelectorAll('.product-card').forEach(c => c.onclick = e => { if (!e.target.closest('[data-no-open]')) global.JoyApp?.openDetail(c.dataset.id); });
      grid.querySelectorAll('[data-qact]').forEach(b => b.onclick = e => { e.stopPropagation(); global.JoyApp?.adjustQty(b.dataset.id, b.dataset.qact === 'inc' ? 1 : -1); });
      grid.querySelectorAll('[data-qedit]').forEach(sp => sp.onclick = e => { e.stopPropagation(); global.JoyApp?.openStockModal(sp.dataset.qedit); });
    }

    const pager = document.getElementById('inventoryPager');
    if (pager) {
      pager.classList.toggle('hidden', totalPages <= 1);
      document.getElementById('invPrevPageBtn').disabled = currentPage <= 1;
      document.getElementById('invNextPageBtn').disabled = currentPage >= totalPages;
      document.getElementById('invPageLabel').textContent = `Page ${currentPage} of ${totalPages}`;
    }

    // Reorder Recommendations strip
    const intel = computeInventoryIntelligence(today);
    const reEl = document.getElementById('reorderAlertsList');
    if (reEl) {
      reEl.innerHTML = intel.reorderList.length
        ? intel.reorderList.slice(0, 6).map(r => `
            <div class="tx-item" style="cursor:default">
              <div><b>${S.esc(r.item.name)}</b><div class="hint">Stock ${r.qty} / Reorder ${r.reorderPt}${r.daysLeft !== null ? ` · ~${r.daysLeft}d left` : ''}</div></div>
              <span class="badge gold">Order +${r.suggestedOrderQty}</span>
            </div>
          `).join('')
        : '<p class="hint">All products are above reorder levels.</p>';
    }
  }

  /* ---------- PURCHASES (MULTI-LINE + GST/ITC + PO/GRN) ---------- */
  function createPurchaseLineElement(initial = {}) {
    const div = document.createElement('div');
    div.className = 'line-item';
    const itemOpts = S.state.items.map(x => `<option value="${x.id}" ${initial.itemId === x.id ? 'selected' : ''}>${S.esc(x.name)} (Qty: ${x.quantity})</option>`).join('');
    div.innerHTML = `
      <div class="line-top" style="grid-column:1/-1"><b>Line Item</b><button type="button" class="remove-line btn-xs">Remove</button></div>
      <label style="margin:0">Product<select class="p-item">${itemOpts || '<option value="">No products</option>'}</select></label>
      <div class="line-grid">
        <label style="margin:0">Qty<input class="p-qty" type="number" min="0.001" step="any" value="${initial.qty || 1}"></label>
        <label style="margin:0">Unit Cost (₹)<input class="p-cost" type="number" min="0" step="0.01" value="${initial.unitCost ?? ''}"></label>
        <label style="margin:0">GST %<select class="p-gst">${[0, 3, 5, 12, 18, 28].map(r => `<option value="${r}" ${Number(initial.gstRate ?? 18) === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
        <label style="margin:0;display:flex;align-items:center;gap:5px;padding-top:16px"><input type="checkbox" class="p-itc" ${initial.itcEligible !== false ? 'checked' : ''} style="width:auto;min-height:0"><span>ITC Eligible</span></label>
      </div>
    `;
    const sel = div.querySelector('.p-item');
    const costInp = div.querySelector('.p-cost');
    const gstSel = div.querySelector('.p-gst');
    const itcChk = div.querySelector('.p-itc');
    const syncCost = () => {
      const it = S.state.items.find(x => x.id === sel.value);
      if (it && !costInp.dataset.edited) {
        costInp.value = it.buyPrice;
        if (gstSel) gstSel.value = it.purchaseGstRate ?? it.gstRate ?? 18;
        if (itcChk) itcChk.checked = it.itcEligible !== false;
      }
      updatePurchaseTotals();
    };
    sel.onchange = () => { delete costInp.dataset.edited; syncCost(); };
    costInp.oninput = () => { costInp.dataset.edited = '1'; updatePurchaseTotals(); };
    div.querySelector('.p-qty').oninput = updatePurchaseTotals;
    gstSel.onchange = updatePurchaseTotals;
    itcChk.onchange = updatePurchaseTotals;
    div.querySelector('.remove-line').onclick = () => { div.remove(); updatePurchaseTotals(); };
    if (initial.unitCost === undefined) syncCost();
    return div;
  }

  function updatePurchaseTotals() {
    if (typeof document === 'undefined') return;
    let sub = 0, gstTot = 0, itcTot = 0;
    document.querySelectorAll('#purchaseLines .line-item').forEach(r => {
      const lineSub = S.round2(S.num(r.querySelector('.p-qty')?.value, 0) * S.num(r.querySelector('.p-cost')?.value, 0));
      const gstPct = S.num(r.querySelector('.p-gst')?.value, 0);
      const lineGst = S.round2((lineSub * gstPct) / 100);
      sub = S.round2(sub + lineSub);
      gstTot = S.round2(gstTot + lineGst);
      if (r.querySelector('.p-itc')?.checked) itcTot = S.round2(itcTot + lineGst);
    });
    const exp = S.num(document.getElementById('purchaseExpense')?.value, 0);
    if (document.getElementById('purchaseSubtotal')) document.getElementById('purchaseSubtotal').textContent = S.cash(sub);
    if (document.getElementById('purchaseGstDisplay')) document.getElementById('purchaseGstDisplay').textContent = `${S.cash(gstTot)} (ITC ${S.cash(itcTot)})`;
    if (document.getElementById('purchaseExpenseDisplay')) document.getElementById('purchaseExpenseDisplay').textContent = S.cash(exp);
    if (document.getElementById('purchaseTotal')) document.getElementById('purchaseTotal').textContent = S.cash(sub + gstTot + exp);
  }

  function renderPurchases() {
    if (typeof document === 'undefined') return;
    const pDate = document.getElementById('purchaseDate');
    if (pDate && !pDate.value) pDate.value = S.todayISO();
    const linesEl = document.getElementById('purchaseLines');
    if (linesEl && linesEl.children.length === 0 && S.state.items.length > 0) linesEl.appendChild(createPurchaseLineElement());
    updatePurchaseTotals();

    const badge = document.getElementById('purchasesCountBadge');
    if (badge) badge.textContent = `${S.state.purchases.length} invoices`;
    const totalSpent = S.state.purchases.reduce((s, p) => s + S.num(p.total, 0), 0);
    if (document.getElementById('purchasesTotalSpent')) document.getElementById('purchasesTotalSpent').textContent = S.cash(totalSpent);

    const q = (document.getElementById('purchaseSearch')?.value || '').trim().toLowerCase();
    const list = S.state.purchases.filter(p => !q || [p.invoiceNo, p.supplier, p.notes, ...(p.items || []).map(i => i.name)].join(' ').toLowerCase().includes(q));
    const histEl = document.getElementById('purchasesHistoryList');
    if (histEl) {
      histEl.innerHTML = list.length
        ? list.map(p => `<div class="tx-item" data-pur-open="${p.id}"><div><b>${S.esc(p.invoiceNo)} · ${S.esc(p.supplier)}</b> <span class="badge ${p.paymentStatus === 'paid' ? 'ok' : 'out'}">${S.esc(p.paymentStatus)}</span><div class="hint">${p.date} · ${(p.items || []).length} items</div></div><div style="display:flex;align-items:center;gap:6px"><b class="gold">${S.cash(p.total)}</b><button type="button" class="danger-soft btn-xs" data-pur-del="${p.id}" title="Delete purchase">✕</button></div></div>`).join('')
        : '<p class="hint">No purchase invoices recorded yet.</p>';
      histEl.querySelectorAll('[data-pur-open]').forEach(el => el.onclick = e => { if (!e.target.closest('[data-pur-del]')) openPurchaseDetail(el.dataset.purOpen); });
      histEl.querySelectorAll('[data-pur-del]').forEach(btn => btn.onclick = async e => {
        e.stopPropagation();
        const p = S.state.purchases.find(x => x.id === btn.dataset.purDel);
        if (!p || !await S.askConfirm('Delete Purchase', `Delete "${p.invoiceNo}"? Purchased stock and supplier payable balance will be reversed.`, 'Delete')) return;
        const res = deletePurchaseRecord(p.id);
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`Deleted ${p.invoiceNo}`);
      });
    }
  }

  function deletePurchaseRecord(purchaseId) {
    if (!S.hasPermission('adjustStock')) return { ok: false, error: 'Permission denied: Owner/Manager required to delete purchases.' };
    const p = S.state.purchases.find(x => x.id === purchaseId);
    if (!p) return { ok: false, error: 'Purchase invoice not found' };
    if (S.isDateInClosedFY(p.date)) return { ok: false, error: 'Cannot delete purchase in a closed financial year.' };

    (p.items || []).forEach(line => {
      const qty = S.num(line.qty, 0);
      if (qty <= 0) return;
      const item = S.state.items.find(x => x.id === line.itemId);
      if (item && item.productType !== 'service') {
        const before = S.num(item.quantity, 0);
        item.quantity = Math.max(0, S.round3(before - qty));
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = Math.max(0, S.round3(S.num(item.locations['Main Store'], before) - qty));
        S.recordStockMovement({ item, type: 'out', delta: -qty, before, after: item.quantity, reason: `Deleted Purchase ${p.invoiceNo}` });
      }
    });

    const unpaidDue = S.round2(Math.max(0, S.num(p.total, 0) - S.num(p.paidAmount, 0)));
    if (unpaidDue > 0 && p.supplier && CRM?.adjustSupplierPayable) {
      CRM.adjustSupplierPayable(p.supplier, -unpaidDue);
    }

    S.state.purchases = S.state.purchases.filter(x => x.id !== p.id);
    S.logAudit({ category: 'inventory', action: 'PURCHASE_DELETED', detail: `${p.invoiceNo} (${S.cash(p.total)})`, targetId: p.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true };
  }

  function openPurchaseDetail(id) {
    const p = S.state.purchases.find(x => x.id === id);
    if (!p) return;
    activePurchaseDetailId = p.id;
    document.getElementById('purchaseDetailTitle').textContent = `${p.invoiceNo} · ${p.supplier}`;
    document.getElementById('purchaseDetailBody').innerHTML = `
      <div class="detailgrid">
        <div class="cell"><small>Date</small><b>${S.esc(p.date)}</b></div>
        <div class="cell"><small>Status</small><b>${S.esc(p.paymentStatus)}</b></div>
        <div class="cell"><small>Purchase GST</small><b>${S.cash(p.gstTotal || 0)}</b></div>
        <div class="cell"><small>ITC Eligible</small><b>${S.cash(p.itcEligibleAmount || 0)}</b></div>
      </div>
      ${p.supplierGstin ? `<p class="hint">Supplier GSTIN: <b>${S.esc(p.supplierGstin)}</b> · ${p.supplyType === 'inter' ? 'IGST' : 'CGST + SGST'}</p>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Cost</th><th class="num">GST</th><th class="num">Total</th></tr></thead><tbody>${(p.items || []).map(i => `<tr><td>${S.esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${S.cash(i.unitCost)}</td><td class="num">${S.num(i.gstRate, 0)}%</td><td class="num">${S.cash(i.lineTotal)}</td></tr>`).join('')}</tbody></table></div>
      <div style="margin-top:8px;display:flex;justify-content:space-between"><b>Total (incl. exp ${S.cash(p.expenses)})</b><b class="gold">${S.cash(p.total)}</b></div>
    `;
    document.getElementById('purchaseMarkPaid')?.classList.toggle('hidden', p.paymentStatus === 'paid');
    document.getElementById('purchaseDetailDialog').showModal();
  }

  function wireInventoryEvents() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('#filterChips .chip').forEach(c => c.onclick = () => {
      activeFilter = c.dataset.filter;
      currentPage = 1;
      document.querySelectorAll('#filterChips .chip').forEach(x => x.classList.toggle('active', x === c));
      renderProducts();
    });
    document.getElementById('invPrevPageBtn')?.addEventListener('click', () => { if (currentPage > 1) { currentPage--; renderProducts(); } });
    document.getElementById('invNextPageBtn')?.addEventListener('click', () => { currentPage++; renderProducts(); });

    ['printLabelsBtn'].forEach(id => document.getElementById(id)?.addEventListener('click', () => printBarcodeLabels()));
    document.getElementById('tagFilter')?.addEventListener('change', () => { currentPage = 1; renderProducts(); });
    document.getElementById('invTransferBtn')?.addEventListener('click', () => {
      global.JoyApp?.openStockModal('');
      const stSel = document.getElementById('stockType');
      if (stSel) { stSel.value = 'transfer'; stSel.dispatchEvent(new Event('change')); }
    });

    // Bulk Price Modal
    document.getElementById('bulkPriceBtn')?.addEventListener('click', () => {
      const catSel = document.getElementById('bpCategory');
      if (catSel) catSel.innerHTML = `<option value="">All Categories</option>` + S.getAllCategories().map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
      document.getElementById('bulkPriceDialog')?.showModal();
    });
    document.getElementById('closeBulkPrice')?.addEventListener('click', () => document.getElementById('bulkPriceDialog')?.close());
    document.getElementById('cancelBulkPriceBtn')?.addEventListener('click', () => document.getElementById('bulkPriceDialog')?.close());
    document.getElementById('bulkPriceForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const mode = document.getElementById('bpMode').value;
      const val = S.num(document.getElementById('bpValue').value, 0);
      const res = applyBulkPriceAdjustment({
        category: document.getElementById('bpCategory').value,
        field: document.getElementById('bpField').value,
        mode,
        pctChange: mode === 'pct' ? val : 0,
        flatChange: mode === 'flat' ? val : 0
      });
      if (!res.ok) return S.toast(res.error, true);
      document.getElementById('bulkPriceDialog').close();
      S.toast(`Updated prices for ${res.updated} product(s)`);
    });

    // Bulk Stock Adjustment Modal
    document.getElementById('bulkStockBtn')?.addEventListener('click', () => {
      const catSel = document.getElementById('bsCategory');
      if (catSel) catSel.innerHTML = `<option value="">All Categories</option>` + S.getAllCategories().map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
      const locSel = document.getElementById('bsLocation');
      if (locSel) locSel.innerHTML = (S.state.settings.locations || ['Main Store']).map(l => `<option value="${S.esc(l)}">${S.esc(l)}</option>`).join('');
      document.getElementById('bulkStockDialog')?.showModal();
    });
    document.getElementById('closeBulkStock')?.addEventListener('click', () => document.getElementById('bulkStockDialog')?.close());
    document.getElementById('cancelBulkStockBtn')?.addEventListener('click', () => document.getElementById('bulkStockDialog')?.close());
    document.getElementById('bulkStockForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const res = applyBulkStockAdjustment({
        category: document.getElementById('bsCategory').value,
        mode: document.getElementById('bsMode').value,
        qty: S.num(document.getElementById('bsQty').value, 0),
        location: document.getElementById('bsLocation').value || 'Main Store',
        reason: document.getElementById('bsReason').value || 'Bulk stock adjustment'
      });
      if (!res.ok) return S.toast(res.error, true);
      document.getElementById('bulkStockDialog').close();
      S.toast(`Adjusted stock for ${res.updated} product(s)`);
    });

    // Duplicate & Merge Modal
    const renderDupMergeDialog = () => {
      const dups = detectDuplicateProducts();
      const listEl = document.getElementById('dupMergeList');
      if (listEl) {
        listEl.innerHTML = dups.length
          ? dups.map((g, idx) => `
              <div class="pos-line">
                <b>${S.esc(g.primary.name)} ↔ ${S.esc(g.duplicate.name)}</b>
                <div class="hint">${S.esc(g.reasons.join(' · '))} · Stock: ${g.primary.quantity} + ${g.duplicate.quantity}</div>
                <div class="actions" style="margin-top:6px">
                  <button type="button" class="primary btn-xs" data-merge-pair="${idx}" data-keep="primary">Keep "${S.esc(g.primary.name.slice(0, 18))}"</button>
                  <button type="button" class="secondary btn-xs" data-merge-pair="${idx}" data-keep="duplicate">Keep "${S.esc(g.duplicate.name.slice(0, 18))}"</button>
                </div>
              </div>
            `).join('')
          : '<p class="hint">Zero duplicate barcodes, SKUs or matching names detected.</p>';
        listEl.querySelectorAll('[data-merge-pair]').forEach(b => b.onclick = async () => {
          const g = dups[Number(b.dataset.mergePair)];
          const master = b.dataset.keep === 'primary' ? g.primary : g.duplicate;
          const dup = b.dataset.keep === 'primary' ? g.duplicate : g.primary;
          if (!await S.askConfirm('Merge Duplicate Product', `Merge "${dup.name}" into "${master.name}"? Quantities, barcodes, and history will be combined.`, 'Merge')) return;
          const res = mergeProducts(master.id, dup.id);
          if (!res.ok) return S.toast(res.error, true);
          S.toast(`Merged into ${master.name}`);
          renderDupMergeDialog();
        });
      }
      const opts = S.state.items.map(x => `<option value="${x.id}">${S.esc(x.name)} (${x.sku || 'No SKU'})</option>`).join('');
      if (document.getElementById('mergeMasterSelect')) document.getElementById('mergeMasterSelect').innerHTML = opts;
      if (document.getElementById('mergeDupSelect')) document.getElementById('mergeDupSelect').innerHTML = opts;
    };
    document.getElementById('duplicateMergeBtn')?.addEventListener('click', () => {
      renderDupMergeDialog();
      document.getElementById('duplicateMergeDialog')?.showModal();
    });
    document.getElementById('closeDupMerge')?.addEventListener('click', () => document.getElementById('duplicateMergeDialog')?.close());
    document.getElementById('manualMergeBtn')?.addEventListener('click', async () => {
      const mId = document.getElementById('mergeMasterSelect')?.value;
      const dId = document.getElementById('mergeDupSelect')?.value;
      const res = mergeProducts(mId, dId);
      if (!res.ok) return S.toast(res.error, true);
      S.toast('Products merged successfully');
      renderDupMergeDialog();
    });

    // Physical Stock-Take with Discrepancy Report
    const refreshStockTakeDiscrepancy = () => {
      let changes = 0, surplusQty = 0, shortageQty = 0, valueDiff = 0;
      const rows = [];
      document.querySelectorAll('#stockTakeBody [data-st-id]').forEach(inp => {
        const item = S.state.items.find(x => x.id === inp.dataset.stId);
        if (!item) return;
        const sys = S.num(item.quantity, 0);
        const cnt = Math.max(0, S.round3(S.num(inp.value, 0)));
        const diff = S.round3(cnt - sys);
        const val = S.round2(diff * S.num(item.buyPrice, 0));
        if (diff !== 0) {
          changes++;
          if (diff > 0) surplusQty += diff; else shortageQty += Math.abs(diff);
          valueDiff = S.round2(valueDiff + val);
          rows.push({ name: item.name, sku: item.sku || '', sys, cnt, diff, val });
        }
      });
      lastStockTakeReport = { date: S.todayISO(), changes, surplusQty: S.round3(surplusQty), shortageQty: S.round3(shortageQty), valueDiff, rows };
      const sumEl = document.getElementById('stockTakeSummary');
      if (sumEl) {
        sumEl.innerHTML = changes
          ? `<b>Discrepancies: ${changes} SKU(s)</b> · Surplus +${lastStockTakeReport.surplusQty} · Shortage -${lastStockTakeReport.shortageQty} · Net Value Impact: <b style="color:${valueDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${valueDiff >= 0 ? '+' : ''}${S.cash(valueDiff)}</b>`
          : 'Counts match system stock (0 discrepancies).';
      }
    };
    const renderStockTakeRows = () => {
      const listEl = document.getElementById('stockTakeBody');
      if (!listEl) return;
      const q = (document.getElementById('stockTakeSearch')?.value || '').trim().toLowerCase();
      const filtered = S.state.items.filter(x => x.productType !== 'service' && (!q || [x.name, x.sku, x.barcode].join(' ').toLowerCase().includes(q))).slice(0, 120);
      listEl.innerHTML = filtered.map(x => `
        <div class="tx-item" style="cursor:default">
          <div><b>${S.esc(x.name)}</b><div class="hint">System Qty: ${x.quantity} ${S.esc(x.unit || 'pcs')} · Buy ${S.cash(x.buyPrice)}</div></div>
          <input type="number" min="0" step="any" value="${x.quantity}" data-st-id="${x.id}" style="width:92px">
        </div>
      `).join('');
      listEl.querySelectorAll('[data-st-id]').forEach(inp => { inp.oninput = refreshStockTakeDiscrepancy; });
      refreshStockTakeDiscrepancy();
    };
    document.getElementById('stockTakeBtn')?.addEventListener('click', () => {
      renderStockTakeRows();
      document.getElementById('stockTakeDialog').showModal();
    });
    document.getElementById('stockTakeSearch')?.addEventListener('input', renderStockTakeRows);
    document.getElementById('exportStockTakeBtn')?.addEventListener('click', () => {
      refreshStockTakeDiscrepancy();
      if (!lastStockTakeReport) return;
      const csvRows = lastStockTakeReport.rows.map(r => [r.name, r.sku, r.sys, r.cnt, r.diff, r.val.toFixed(2)].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
      B?.exportFileUniversal(`stock-take-discrepancy-${S.todayISO()}.csv`, 'text/csv', ['Product,SKU,SystemQty,CountedQty,VarianceQty,VarianceValue', ...csvRows].join('\n'));
    });
    document.getElementById('closeStockTake')?.addEventListener('click', () => document.getElementById('stockTakeDialog').close());
    document.getElementById('applyStockTakeBtn')?.addEventListener('click', () => {
      if (!S.hasPermission('adjustStock')) return S.toast('Permission denied: Stock adjustment approval required.', true);
      refreshStockTakeDiscrepancy();
      let adjusted = 0;
      document.querySelectorAll('#stockTakeBody [data-st-id]').forEach(inp => {
        const item = S.state.items.find(x => x.id === inp.dataset.stId);
        const counted = Math.max(0, S.round3(S.num(inp.value, 0)));
        if (item && counted !== S.num(item.quantity, 0)) {
          const before = S.num(item.quantity, 0);
          item.quantity = counted;
          item.locations = item.locations || { 'Main Store': before };
          item.locations['Main Store'] = Math.max(0, S.round3(S.num(item.locations['Main Store'], before) + (counted - before)));
          S.recordStockMovement({ item, type: 'adjustment', delta: S.round3(counted - before), before, after: counted, reason: 'Physical Stock-Take' });
          adjusted++;
        }
      });
      if (lastStockTakeReport) {
        S.state.stockTakes.unshift({ id: S.uid(), createdAt: new Date().toISOString(), ...lastStockTakeReport });
        if (S.state.stockTakes.length > 50) S.state.stockTakes.length = 50;
      }
      document.getElementById('stockTakeDialog').close();
      S.logAudit({ category: 'inventory', action: 'STOCK_TAKE', detail: `Reconciled ${adjusted} SKU(s)` });
      S.persistAll(true);
      S.toast(`Stock-take reconciled ${adjusted} product(s)`);
    });

    // Purchases
    document.getElementById('togglePurchaseFormBtn')?.addEventListener('click', () => {
      const hidden = document.getElementById('purchaseForm').classList.toggle('hidden');
      document.getElementById('togglePurchaseFormBtn').textContent = hidden ? 'Show' : 'Hide';
    });
    document.getElementById('addPurchaseLineBtn')?.addEventListener('click', () => {
      if (!S.state.items.length) return S.toast('Add a product first', true);
      document.getElementById('purchaseLines').appendChild(createPurchaseLineElement());
      updatePurchaseTotals();
    });
    document.getElementById('purchaseExpense')?.addEventListener('input', updatePurchaseTotals);
    document.getElementById('purchaseSearch')?.addEventListener('input', renderPurchases);

    document.getElementById('saveAsPoBtn')?.addEventListener('click', () => {
      const rows = [...document.querySelectorAll('#purchaseLines .line-item')];
      const items = rows.map(r => {
        const it = S.state.items.find(x => x.id === r.querySelector('.p-item')?.value);
        const qty = S.num(r.querySelector('.p-qty')?.value, 0);
        const unitCost = S.num(r.querySelector('.p-cost')?.value, 0);
        return it && qty > 0 ? { itemId: it.id, name: it.name, qty, unitCost } : null;
      }).filter(Boolean);
      if (!items.length) return S.toast('Add items first', true);
      const po = CRM.createPurchaseOrder({ supplierName: document.getElementById('purchaseSupplier').value, expectedDate: document.getElementById('purchaseDate').value, items, notes: document.getElementById('purchaseNotes').value });
      S.persistAll(true);
      S.toast(`Purchase Order ${po.poNo} created`);
    });

    document.getElementById('purchaseForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const rows = [...document.querySelectorAll('#purchaseLines .line-item')];
      const supplier = C.sanitizeText(document.getElementById('purchaseSupplier').value, 80);
      const supplierGstin = C.sanitizeText(document.getElementById('purchaseSupplierGstin')?.value || '', 15).toUpperCase();
      if (supplierGstin && !C.validateGSTIN(supplierGstin).valid) return S.toast('Invalid supplier GSTIN', true);
      const supplyType = document.getElementById('purchaseSupplyType')?.value || 'intra';
      const invoiceNo = C.sanitizeText(document.getElementById('purchaseInvoice').value, 40) || `PINV-${String(S.state.purchases.length + 1).padStart(4, '0')}`;
      const date = document.getElementById('purchaseDate').value || S.todayISO();
      const paymentStatus = document.getElementById('purchasePayment').value;
      const expenses = S.round2(S.num(document.getElementById('purchaseExpense').value, 0));
      const notes = C.sanitizeText(document.getElementById('purchaseNotes').value, 200);

      const lineItems = [];
      let subtotal = 0, gstTotal = 0, itcEligibleAmount = 0;
      for (const row of rows) {
        const item = S.state.items.find(x => x.id === row.querySelector('.p-item')?.value);
        const qty = S.round3(S.num(row.querySelector('.p-qty')?.value, 0));
        const unitCost = S.round2(S.num(row.querySelector('.p-cost')?.value, 0));
        const gstRate = S.num(row.querySelector('.p-gst')?.value, item?.purchaseGstRate ?? item?.gstRate ?? 18);
        const itcEligible = row.querySelector('.p-itc') ? Boolean(row.querySelector('.p-itc').checked) : true;
        if (!item || qty <= 0) continue;
        const prevBuy = S.num(item.buyPrice, 0);
        const before = S.num(item.quantity, 0);
        item.quantity = S.round3(before + qty);
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.round3(S.num(item.locations['Main Store'], before) + qty);
        if (supplier) item.supplier = supplier;
        if (prevBuy !== unitCost) {
          S.recordPriceChange({ item, supplier: supplier || item.supplier, source: `Purchase ${invoiceNo}`, prevBuy, newBuy: unitCost, prevSell: item.sellPrice, newSell: item.sellPrice });
          item.buyPrice = unitCost;
        }
        S.recordStockMovement({ item, type: 'purchase', delta: qty, before, after: item.quantity, reason: `Purchase ${invoiceNo}`, note: supplier });
        const taxableAmount = S.round2(qty * unitCost);
        const lineGst = S.round2((taxableAmount * gstRate) / 100);
        const lineTotal = S.round2(taxableAmount + lineGst);
        subtotal = S.round2(subtotal + taxableAmount);
        gstTotal = S.round2(gstTotal + lineGst);
        if (itcEligible) itcEligibleAmount = S.round2(itcEligibleAmount + lineGst);
        lineItems.push({ itemId: item.id, name: item.name, hsn: item.hsn || '', qty, unitCost, prevBuyPrice: prevBuy, gstRate, taxableAmount, gstAmount: lineGst, itcEligible, lineTotal });
      }
      if (!lineItems.length) return S.toast('Add valid purchase items', true);
      const cgstTotal = supplyType === 'inter' ? 0 : S.round2(gstTotal / 2);
      const sgstTotal = supplyType === 'inter' ? 0 : S.round2(gstTotal - cgstTotal);
      const igstTotal = supplyType === 'inter' ? gstTotal : 0;
      const total = S.round2(subtotal + gstTotal + expenses);
      const paidAmount = paymentStatus === 'paid' ? total : paymentStatus === 'partial' ? S.round2(S.num(document.getElementById('purchasePaidAmount')?.value, 0)) : 0;
      const dueAmt = S.round2(Math.max(0, total - paidAmount));

      S.state.purchases.unshift({
        id: S.uid(), invoiceNo, supplier: supplier || 'Supplier', supplierGstin, supplyType,
        date, createdAt: new Date().toISOString(), paymentStatus, paidAmount, expenses,
        items: lineItems, subtotal, taxableTotal: subtotal, cgstTotal, sgstTotal, igstTotal,
        gstTotal, itcEligibleAmount, total, notes
      });
      if (dueAmt > 0 && supplier && CRM?.adjustSupplierPayable) {
        CRM.adjustSupplierPayable(supplier, dueAmt);
      }
      document.getElementById('purchaseForm').reset();
      document.getElementById('purchaseDate').value = S.todayISO();
      document.getElementById('purchaseLines').innerHTML = '';
      S.logAudit({ category: 'inventory', action: 'PURCHASE_SAVED', detail: `${invoiceNo} (${S.cash(total)})` });
      S.persistAll(true);
      S.toast(`Purchase ${invoiceNo} saved`);
    });

    document.getElementById('closePurchaseDetail')?.addEventListener('click', () => document.getElementById('purchaseDetailDialog').close());
    document.getElementById('closePurchaseDetailBtn')?.addEventListener('click', () => document.getElementById('purchaseDetailDialog').close());
    document.getElementById('purchaseMarkPaid')?.addEventListener('click', () => {
      const p = S.state.purchases.find(x => x.id === activePurchaseDetailId);
      if (!p) return;
      const remaining = S.round2(Math.max(0, S.num(p.total, 0) - S.num(p.paidAmount, 0)));
      p.paymentStatus = 'paid';
      p.paidAmount = p.total;
      if (remaining > 0 && p.supplier && CRM?.adjustSupplierPayable) {
        CRM.adjustSupplierPayable(p.supplier, -remaining);
      }
      S.persistAll(true);
      openPurchaseDetail(p.id);
    });
    document.getElementById('purchaseDeleteBtn')?.addEventListener('click', async () => {
      const p = S.state.purchases.find(x => x.id === activePurchaseDetailId);
      if (!p || !await S.askConfirm('Delete Purchase', `Delete "${p.invoiceNo}"? Purchased stock and supplier payable balance will be reversed.`, 'Delete')) return;
      const res = deletePurchaseRecord(p.id);
      if (!res.ok) return S.toast(res.error, true);
      document.getElementById('purchaseDetailDialog').close();
      S.toast(`Deleted ${p.invoiceNo}`);
    });
  }

  const api = {
    computeInventoryIntelligence,
    applyBulkPriceAdjustment,
    applyBulkStockAdjustment,
    detectDuplicateProducts,
    mergeProducts,
    printBarcodeLabels,
    openPurchaseDetail,
    deletePurchaseRecord,
    renderProducts,
    renderPurchases,
    wireInventoryEvents,
    setActiveFilter: f => { activeFilter = f; currentPage = 1; }
  };

  global.JoyInventory = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
