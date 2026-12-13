/* ==========================================================================
   JOY STOCK MANAGER V4 — Inventory Intelligence, Reorder, Stock-Take & Purchases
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

  /* ---------- BULK PRICE UPDATE & BARCODE LABELS ---------- */
  function applyBulkPriceAdjustment({ category = '', pctChange = 0, field = 'sellPrice' }) {
    if (!S.hasPermission('editPrices')) return { ok: false, error: 'Permission denied: Owner/Manager required to modify prices.' };
    const factor = 1 + S.num(pctChange, 0) / 100;
    if (factor <= 0) return { ok: false, error: 'Invalid percentage' };
    let updated = 0;
    S.state.items.forEach(item => {
      if (category && item.category !== category) return;
      const prevBuy = item.buyPrice;
      const prevSell = item.sellPrice;
      if (field === 'sellPrice' || field === 'both') item.sellPrice = S.round2(item.sellPrice * factor);
      if (field === 'buyPrice' || field === 'both') item.buyPrice = S.round2(item.buyPrice * factor);
      S.recordPriceChange({ item, source: `Bulk Update (${pctChange > 0 ? '+' : ''}${pctChange}%)`, prevBuy, newBuy: item.buyPrice, prevSell, newSell: item.sellPrice });
      updated++;
    });
    S.logAudit({ category: 'inventory', action: 'BULK_PRICE_UPDATE', detail: `${updated} items adjusted by ${pctChange}%`, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, updated };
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

    const q = (document.getElementById('searchBox')?.value || '').trim().toLowerCase();
    document.getElementById('clearSearchBtn')?.classList.toggle('hidden', !q);
    global.JoyApp?.renderBarcodeMatchBanner(document.getElementById('searchBox')?.value || '');

    const catF = document.getElementById('categoryFilter')?.value || '';
    const brandF = document.getElementById('brandFilter')?.value || '';
    const today = S.todayISO();

    let list = S.state.items.filter(x => {
      if (q && ![x.name, x.sku, x.barcode, x.supplier, x.category, x.brand, x.hsn, x.batchNo].join(' ').toLowerCase().includes(q)) return false;
      if (catF && (x.category || '') !== catF) return false;
      if (brandF && (x.brand || '') !== brandF) return false;
      const qty = S.num(x.quantity, 0);
      const min = S.minThreshold(x);
      if (activeFilter === 'in') return qty > min;
      if (activeFilter === 'low') return qty > 0 && qty <= min;
      if (activeFilter === 'out') return qty === 0;
      if (activeFilter === 'barcode') return Boolean(String(x.barcode || '').trim());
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
        const badge = qty === 0 ? '<span class="badge out">Out</span>' : qty <= min ? '<span class="badge low">Low</span>' : '';
        const expBadge = x.expiryDate && S.daysBetween(today, x.expiryDate) <= 30 ? `<span class="badge out">Exp ${S.esc(x.expiryDate)}</span>` : '';
        const thumb = x.image ? `<img src="${S.esc(x.image)}" alt="${S.esc(x.name)}" loading="lazy">` : S.esc((x.name || '?').slice(0, 2).toUpperCase());
        return `
          <article class="product-card" data-id="${x.id}">
            <div class="prod-top">
              <div class="prod-thumb">${thumb}</div>
              <div class="prod-info">
                <h3>${S.esc(x.name)}</h3>
                <div class="prod-badges">
                  ${x.sku ? `<span class="badge">${S.esc(x.sku)}</span>` : ''}
                  ${x.barcode ? `<span class="badge code">${S.esc(x.barcode)}</span>` : ''}
                  <span class="badge">GST ${x.gstRate ?? 18}%</span>
                  ${badge}${expBadge}
                </div>
              </div>
            </div>
            <div class="prod-bottom">
              <div class="prod-prices">
                <div><span>Buy</span><b>${S.cash(x.buyPrice)}</b></div>
                <div><span>Sell</span><b>${S.cash(x.sellPrice)}</b></div>
              </div>
              <div class="qty-ctrl" data-no-open="1">
                <button type="button" data-qact="dec" data-id="${x.id}">−</button>
                <span>${qty}</span>
                <button type="button" data-qact="inc" data-id="${x.id}">+</button>
              </div>
            </div>
          </article>
        `;
      }).join('');

      grid.querySelectorAll('.product-card').forEach(c => c.onclick = e => { if (!e.target.closest('[data-no-open]')) global.JoyApp?.openDetail(c.dataset.id); });
      grid.querySelectorAll('[data-qact]').forEach(b => b.onclick = e => { e.stopPropagation(); global.JoyApp?.adjustQty(b.dataset.id, b.dataset.qact === 'inc' ? 1 : -1); });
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

  /* ---------- PURCHASES (MULTI-LINE + PO/GRN) ---------- */
  function createPurchaseLineElement(initial = {}) {
    const div = document.createElement('div');
    div.className = 'line-item';
    const itemOpts = S.state.items.map(x => `<option value="${x.id}" ${initial.itemId === x.id ? 'selected' : ''}>${S.esc(x.name)} (Qty: ${x.quantity})</option>`).join('');
    div.innerHTML = `
      <div class="line-top" style="grid-column:1/-1"><b>Line Item</b><button type="button" class="remove-line btn-xs">Remove</button></div>
      <label style="margin:0">Product<select class="p-item">${itemOpts || '<option value="">No products</option>'}</select></label>
      <div class="line-grid">
        <label style="margin:0">Qty<input class="p-qty" type="number" min="1" step="1" value="${initial.qty || 1}"></label>
        <label style="margin:0">Unit Cost (₹)<input class="p-cost" type="number" min="0" step="0.01" value="${initial.unitCost ?? ''}"></label>
      </div>
    `;
    const sel = div.querySelector('.p-item');
    const costInp = div.querySelector('.p-cost');
    const syncCost = () => { const it = S.state.items.find(x => x.id === sel.value); if (it && !costInp.dataset.edited) costInp.value = it.buyPrice; updatePurchaseTotals(); };
    sel.onchange = () => { delete costInp.dataset.edited; syncCost(); };
    costInp.oninput = () => { costInp.dataset.edited = '1'; updatePurchaseTotals(); };
    div.querySelector('.p-qty').oninput = updatePurchaseTotals;
    div.querySelector('.remove-line').onclick = () => { div.remove(); updatePurchaseTotals(); };
    if (initial.unitCost === undefined) syncCost();
    return div;
  }

  function updatePurchaseTotals() {
    if (typeof document === 'undefined') return;
    let sub = 0;
    document.querySelectorAll('#purchaseLines .line-item').forEach(r => {
      sub += S.num(r.querySelector('.p-qty')?.value, 0) * S.num(r.querySelector('.p-cost')?.value, 0);
    });
    const exp = S.num(document.getElementById('purchaseExpense')?.value, 0);
    if (document.getElementById('purchaseSubtotal')) document.getElementById('purchaseSubtotal').textContent = S.cash(sub);
    if (document.getElementById('purchaseExpenseDisplay')) document.getElementById('purchaseExpenseDisplay').textContent = S.cash(exp);
    if (document.getElementById('purchaseTotal')) document.getElementById('purchaseTotal').textContent = S.cash(sub + exp);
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
        ? list.map(p => `<div class="tx-item" data-pur-open="${p.id}"><div><b>${S.esc(p.invoiceNo)} · ${S.esc(p.supplier)}</b> <span class="badge ${p.paymentStatus === 'paid' ? 'ok' : 'out'}">${S.esc(p.paymentStatus)}</span><div class="hint">${p.date} · ${(p.items || []).length} items</div></div><b class="gold">${S.cash(p.total)}</b></div>`).join('')
        : '<p class="hint">No purchase invoices recorded yet.</p>';
      histEl.querySelectorAll('[data-pur-open]').forEach(el => el.onclick = () => openPurchaseDetail(el.dataset.purOpen));
    }
  }

  function openPurchaseDetail(id) {
    const p = S.state.purchases.find(x => x.id === id);
    if (!p) return;
    activePurchaseDetailId = p.id;
    document.getElementById('purchaseDetailTitle').textContent = `${p.invoiceNo} · ${p.supplier}`;
    document.getElementById('purchaseDetailBody').innerHTML = `
      <div class="detailgrid"><div class="cell"><small>Date</small><b>${S.esc(p.date)}</b></div><div class="cell"><small>Status</small><b>${S.esc(p.paymentStatus)}</b></div></div>
      <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Cost</th><th class="num">Total</th></tr></thead><tbody>${(p.items || []).map(i => `<tr><td>${S.esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${S.cash(i.unitCost)}</td><td class="num">${S.cash(i.lineTotal)}</td></tr>`).join('')}</tbody></table></div>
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

    document.getElementById('printLabelsBtn')?.addEventListener('click', () => printBarcodeLabels());
    document.getElementById('bulkPriceBtn')?.addEventListener('click', async () => {
      const pct = await S.askPrompt('Bulk Selling Price Adjustment (%)', 'Enter % change (e.g. 5 or -10)', '5');
      if (pct === null) return;
      const res = applyBulkPriceAdjustment({ pctChange: S.num(pct, 0), field: 'sellPrice' });
      if (!res.ok) return S.toast(res.error, true);
      S.toast(`Updated prices for ${res.updated} products`);
    });
    document.getElementById('stockTakeBtn')?.addEventListener('click', () => {
      const listEl = document.getElementById('stockTakeBody');
      if (!listEl) return;
      listEl.innerHTML = S.state.items.slice(0, 60).map(x => `
        <div class="tx-item" style="cursor:default">
          <div><b>${S.esc(x.name)}</b><div class="hint">System Qty: ${x.quantity}</div></div>
          <input type="number" min="0" value="${x.quantity}" data-st-id="${x.id}" style="width:82px">
        </div>
      `).join('');
      document.getElementById('stockTakeDialog').showModal();
    });
    document.getElementById('closeStockTake')?.addEventListener('click', () => document.getElementById('stockTakeDialog').close());
    document.getElementById('applyStockTakeBtn')?.addEventListener('click', () => {
      if (!S.hasPermission('adjustStock')) return S.toast('Permission denied: Stock adjustment approval required.', true);
      let adjusted = 0;
      document.querySelectorAll('#stockTakeBody [data-st-id]').forEach(inp => {
        const item = S.state.items.find(x => x.id === inp.dataset.stId);
        const counted = Math.max(0, S.num(inp.value, 0));
        if (item && counted !== S.num(item.quantity, 0)) {
          const before = S.num(item.quantity, 0);
          item.quantity = counted;
          S.recordStockMovement({ item, type: 'adjustment', delta: counted - before, before, after: counted, reason: 'Physical Stock-Take' });
          adjusted++;
        }
      });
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
      const invoiceNo = C.sanitizeText(document.getElementById('purchaseInvoice').value, 40) || `PINV-${String(S.state.purchases.length + 1).padStart(4, '0')}`;
      const date = document.getElementById('purchaseDate').value || S.todayISO();
      const paymentStatus = document.getElementById('purchasePayment').value;
      const expenses = S.round2(S.num(document.getElementById('purchaseExpense').value, 0));
      const notes = C.sanitizeText(document.getElementById('purchaseNotes').value, 200);

      const lineItems = [];
      let subtotal = 0;
      for (const row of rows) {
        const item = S.state.items.find(x => x.id === row.querySelector('.p-item')?.value);
        const qty = S.num(row.querySelector('.p-qty')?.value, 0);
        const unitCost = S.round2(S.num(row.querySelector('.p-cost')?.value, 0));
        if (!item || qty <= 0) continue;
        const prevBuy = S.num(item.buyPrice, 0);
        const before = S.num(item.quantity, 0);
        item.quantity = before + qty;
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], before) + qty;
        if (supplier) item.supplier = supplier;
        if (prevBuy !== unitCost) {
          S.recordPriceChange({ item, supplier: supplier || item.supplier, source: `Purchase ${invoiceNo}`, prevBuy, newBuy: unitCost, prevSell: item.sellPrice, newSell: item.sellPrice });
          item.buyPrice = unitCost;
        }
        S.recordStockMovement({ item, type: 'purchase', delta: qty, before, after: item.quantity, reason: `Purchase ${invoiceNo}`, note: supplier });
        const lineTotal = S.round2(qty * unitCost);
        subtotal += lineTotal;
        lineItems.push({ itemId: item.id, name: item.name, qty, unitCost, prevBuyPrice: prevBuy, lineTotal });
      }
      if (!lineItems.length) return S.toast('Add valid purchase items', true);
      const total = S.round2(subtotal + expenses);
      S.state.purchases.unshift({ id: S.uid(), invoiceNo, supplier: supplier || 'Supplier', date, createdAt: new Date().toISOString(), paymentStatus, paidAmount: paymentStatus === 'paid' ? total : 0, expenses, items: lineItems, subtotal: S.round2(subtotal), total, notes });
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
      p.paymentStatus = 'paid';
      p.paidAmount = p.total;
      S.persistAll(true);
      openPurchaseDetail(p.id);
    });
  }

  const api = {
    computeInventoryIntelligence,
    applyBulkPriceAdjustment,
    printBarcodeLabels,
    renderProducts,
    renderPurchases,
    wireInventoryEvents,
    setActiveFilter: f => { activeFilter = f; currentPage = 1; }
  };

  global.JoyInventory = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
