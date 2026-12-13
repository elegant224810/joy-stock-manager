/* ==========================================================================
   JOY STOCK MANAGER — Smarter Dashboard, Analytics & Advanced Business Reports
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./state.js');
  const M = global.JoyModules || (typeof require !== 'undefined' ? require('./modules.js') : null);
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  let currentReportRows = [];
  let currentReportHeaders = [];
  let currentReportTitle = 'JOY STOCK REPORT';

  /* ---------- ANALYTICS COMPUTATIONS ---------- */
  function getBestSellingProducts(fromDate = '', toDate = '', limit = 6) {
    const map = new Map();
    const inRange = d => (!fromDate || d >= fromDate) && (!toDate || d <= toDate);

    S.state.sales.forEach(s => {
      if (s.status === 'cancelled' || !inRange(s.date)) return;
      (s.items || []).forEach(line => {
        const netQty = Math.max(0, S.num(line.qty, 0) - S.num(line.returnedQty, 0));
        if (netQty <= 0) return;
        const key = line.itemId || line.name;
        const cur = map.get(key) || { itemId: line.itemId, name: line.name, qty: 0, revenue: 0, profit: 0 };
        const unitRev = S.num(line.taxableAmount, line.lineTotal) / Math.max(1, S.num(line.qty, 1));
        const rev = S.round2(unitRev * netQty);
        const cost = S.round2(S.num(line.buyPrice, 0) * netQty);
        cur.qty += netQty;
        cur.revenue = S.round2(cur.revenue + rev);
        cur.profit = S.round2(cur.profit + (rev - cost));
        map.set(key, cur);
      });
    });

    return [...map.values()].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, limit);
  }

  function getDeadStockItems(daysThreshold = S.num(S.state.settings.deadStockDays, 30), refDate = S.todayISO()) {
    // Build map of most recent non-cancelled sale date per itemId
    const lastSaleByItem = new Map();
    S.state.sales.forEach(s => {
      if (s.status === 'cancelled') return;
      (s.items || []).forEach(line => {
        const netQty = S.num(line.qty, 0) - S.num(line.returnedQty, 0);
        if (netQty <= 0 || !line.itemId) return;
        const prev = lastSaleByItem.get(line.itemId) || '';
        if (!prev || s.date > prev) lastSaleByItem.set(line.itemId, s.date);
      });
    });

    return S.state.items
      .filter(item => S.num(item.quantity, 0) > 0 && item.status !== 'inactive')
      .map(item => {
        const lastSold = lastSaleByItem.get(item.id) || item.lastSoldAt || '';
        const refSince = lastSold || item.purchaseDate || String(item.createdAt || '').slice(0, 10) || refDate;
        const idleDays = S.daysBetween(refSince, refDate);
        const capitalLocked = S.round2(S.num(item.buyPrice, 0) * S.num(item.quantity, 0));
        return { item, lastSold, idleDays, capitalLocked };
      })
      .filter(entry => entry.idleDays >= daysThreshold)
      .sort((a, b) => b.capitalLocked - a.capitalLocked || b.idleDays - a.idleDays);
  }

  function getMonthlyComparison(refDate = S.todayISO()) {
    const curMonth = refDate.slice(0, 7);
    const [yr, mo] = curMonth.split('-').map(Number);
    const prevObj = new Date(yr, mo - 2, 1);
    const prevMonth = `${prevObj.getFullYear()}-${String(prevObj.getMonth() + 1).padStart(2, '0')}`;

    const curFin = M ? M.computePeriodFinancials(curMonth + '-01', curMonth + '-31') : { netBilledAfterReturns: 0, actualNetProfit: 0 };
    const prevFin = M ? M.computePeriodFinancials(prevMonth + '-01', prevMonth + '-31') : { netBilledAfterReturns: 0, actualNetProfit: 0 };

    const revChange = S.changePct(curFin.netBilledAfterReturns, prevFin.netBilledAfterReturns);
    return {
      curMonth,
      prevMonth,
      curRevenue: curFin.netBilledAfterReturns,
      prevRevenue: prevFin.netBilledAfterReturns,
      curNetProfit: curFin.actualNetProfit,
      prevNetProfit: prevFin.actualNetProfit,
      revChangePct: revChange
    };
  }

  /* ---------- DASHBOARD RENDERER ---------- */
  function renderDashboard() {
    if (typeof document === 'undefined') return;
    const today = S.todayISO();
    const activeItems = S.state.items.filter(x => x.status !== 'inactive');
    const totalProducts = activeItems.length;
    const totalQty = activeItems.reduce((s, x) => s + S.num(x.quantity, 0), 0);
    const purchaseVal = activeItems.reduce((s, x) => s + S.num(x.buyPrice, 0) * S.num(x.quantity, 0), 0);
    const sellingVal = activeItems.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
    const potProfit = sellingVal - purchaseVal;
    const margin = sellingVal > 0 ? (potProfit / sellingVal) * 100 : 0;

    const lowItems = activeItems.filter(x => S.num(x.quantity, 0) > 0 && S.num(x.quantity, 0) <= S.minThreshold(x));
    const outItems = activeItems.filter(x => S.num(x.quantity, 0) === 0);

    const todayFin = M ? M.computePeriodFinancials(today, today) : { netBilledAfterReturns: 0, salesCount: 0, actualNetProfit: 0, expenses: 0 };
    const monthCmp = getMonthlyComparison(today);
    const deadStock = getDeadStockItems(S.num(S.state.settings.deadStockDays, 30), today);
    const deadVal = deadStock.reduce((s, d) => s + d.capitalLocked, 0);

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('kpiTodaySales', S.cash(todayFin.netBilledAfterReturns));
    setTxt('kpiTodayBills', `${todayFin.salesCount} bill(s) today`);
    setTxt('kpiTodayNetProfit', S.cash(todayFin.actualNetProfit));
    setTxt('kpiTodayExpenses', `Exp ${S.cash(todayFin.expenses)}`);
    setTxt('kpiMonthSales', S.cash(monthCmp.curRevenue));
    setTxt('kpiMonthCompare', monthCmp.revChangePct === null
      ? `Prev month: ${S.cash(monthCmp.prevRevenue)}`
      : `${S.pctText(monthCmp.revChangePct)} vs last mo`);

    setTxt('kpiProducts', totalProducts);
    setTxt('kpiQty', totalQty);
    setTxt('kpiPurchase', S.cash(purchaseVal));
    setTxt('kpiSelling', S.cash(sellingVal));
    setTxt('kpiProfit', S.cash(potProfit));
    setTxt('kpiMargin', `${margin.toFixed(1)}% margin`);
    setTxt('kpiLow', lowItems.length);
    setTxt('kpiOut', outItems.length);
    setTxt('kpiCategories', S.getAllCategories().length);
    setTxt('kpiDeadStock', deadStock.length);
    setTxt('kpiDeadValue', `${S.cash(deadVal)} idle`);

    // Expiring warranty + Backup protection reminder banner
    const alertBanner = document.getElementById('dashProtectionBanner');
    if (alertBanner) {
      const expiringWar = M ? S.state.warranties.filter(w => M.getWarrantyStatus(w, today).code === 'expiring').length : 0;
      const lastBackupAt = S.state.backupMeta.lastBackupAt;
      const hoursSinceBackup = lastBackupAt ? (Date.now() - new Date(lastBackupAt).getTime()) / 3600000 : 999;
      const msgs = [];
      if (S.state.items.length > 0 && hoursSinceBackup > 48) {
        msgs.push('No backup saved in 48+ hours — protect your shop data.');
      }
      if (expiringWar > 0) {
        msgs.push(`${expiringWar} appliance warranty expiring within 30 days.`);
      }
      if (msgs.length) {
        alertBanner.classList.remove('hidden');
        alertBanner.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="hint" style="color:var(--amber)"><b>Alert:</b> ${S.esc(msgs.join(' '))}</span>
            <div style="display:flex;gap:6px">
              ${hoursSinceBackup > 48 ? '<button type="button" class="primary btn-xs" id="bannerBackupNow">Backup Now</button>' : ''}
              ${expiringWar > 0 ? '<button type="button" class="secondary btn-xs" id="bannerOpenWarranty">Warranties</button>' : ''}
            </div>
          </div>
        `;
        document.getElementById('bannerBackupNow')?.addEventListener('click', () => global.JoyApp?.navigate('backup'));
        document.getElementById('bannerOpenWarranty')?.addEventListener('click', () => global.JoyApp?.navigate('warranty'));
      } else {
        alertBanner.classList.add('hidden');
      }
    }

    // Inventory Value by Category Bars
    const valChart = document.getElementById('dashValueChart');
    if (valChart) {
      const catTotals = new Map();
      activeItems.forEach(x => {
        const c = x.category || 'Uncategorized';
        catTotals.set(c, (catTotals.get(c) || 0) + S.num(x.sellPrice, 0) * S.num(x.quantity, 0));
      });
      const catRows = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      const maxC = Math.max(1, ...catRows.map(r => r[1]));
      valChart.innerHTML = catRows.length
        ? catRows.map(([c, v]) => `
            <div class="bar-row">
              <div class="bar-meta"><span>${S.esc(c)}</span><b>${S.cash(v)}</b></div>
              <div class="bar-track"><div class="bar-fill" style="width:${(v / maxC) * 100}%"></div></div>
            </div>
          `).join('')
        : '<p class="hint">Add products to see inventory value breakdown.</p>';
    }

    // Purchases vs Sales Last 6 Months Flow Chart
    const flowChart = document.getElementById('dashFlowChart');
    if (flowChart) {
      const months = [];
      const now = new Date();
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const label = d.toLocaleString('en-US', { month: 'short' });
        const sTotal = S.state.sales.filter(s => s.status !== 'cancelled' && String(s.date).startsWith(mk)).reduce((sum, s) => sum + S.num(s.grandTotal, 0), 0);
        const pTotal = S.state.purchases.filter(p => String(p.date).startsWith(mk)).reduce((sum, p) => sum + S.num(p.total, 0), 0);
        months.push({ mk, label, sTotal, pTotal });
      }
      const maxFlow = Math.max(1, ...months.flatMap(m => [m.sTotal, m.pTotal]));
      flowChart.innerHTML = `
        <div class="flow-chart">
          ${months.map(m => `
            <div class="flow-col" title="${m.label}: Sales ${S.cash(m.sTotal)} | Purchases ${S.cash(m.pTotal)}">
              <div class="flow-bars">
                <div class="flow-bar buy" style="height:${Math.max(3, Math.round((m.pTotal / maxFlow) * 86))}px"></div>
                <div class="flow-bar sell" style="height:${Math.max(3, Math.round((m.sTotal / maxFlow) * 86))}px"></div>
              </div>
              <span class="flow-label">${m.label}</span>
            </div>
          `).join('')}
        </div>
        <div class="flow-legend">
          <span><i style="background:var(--gold)"></i>Purchases</span>
          <span><i style="background:var(--green)"></i>Sales</span>
        </div>
      `;
    }

    // Low-Stock Alerts
    const alertsEl = document.getElementById('dashAlerts');
    if (alertsEl) {
      const alertItems = [...outItems, ...lowItems].slice(0, 5);
      alertsEl.innerHTML = alertItems.length
        ? alertItems.map(x => `
            <div class="alert-item" data-detail-id="${x.id}">
              <div>
                <b>${S.esc(x.name)}</b>
                <div class="hint">${S.esc(x.sku || x.barcode || 'No SKU')}</div>
              </div>
              <span class="badge ${Number(x.quantity) === 0 ? 'out' : 'low'}">${Number(x.quantity) === 0 ? 'Out of stock' : `${x.quantity} left`}</span>
            </div>
          `).join('')
        : '<p class="hint">All products are well stocked.</p>';
      alertsEl.querySelectorAll('[data-detail-id]').forEach(el => {
        el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId);
      });
    }

    // Dead Stock List
    const deadEl = document.getElementById('dashDeadStockList');
    if (deadEl) {
      deadEl.innerHTML = deadStock.length
        ? deadStock.slice(0, 5).map(d => `
            <div class="mini-item" data-detail-id="${d.item.id}">
              <div>
                <b>${S.esc(d.item.name)}</b>
                <div class="hint">${d.idleDays}d unsold · Qty ${d.item.quantity}</div>
              </div>
              <span class="badge low">${S.cash(d.capitalLocked)}</span>
            </div>
          `).join('')
        : '<p class="hint">No dead stock detected in the last ' + (S.state.settings.deadStockDays || 30) + ' days.</p>';
      deadEl.querySelectorAll('[data-detail-id]').forEach(el => {
        el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId);
      });
    }

    // Best-Selling Products
    const topEl = document.getElementById('dashTop');
    if (topEl) {
      const best = getBestSellingProducts('', '', 5);
      topEl.innerHTML = best.length
        ? best.map(b => `
            <div class="mini-item" ${b.itemId ? `data-detail-id="${b.itemId}"` : ''}>
              <div>
                <b>${S.esc(b.name)}</b>
                <div class="hint">${b.qty} sold · Profit ${S.cash(b.profit)}</div>
              </div>
              <span class="badge ok">${S.cash(b.revenue)}</span>
            </div>
          `).join('')
        : '<p class="hint">Complete sales to see best-selling products.</p>';
      topEl.querySelectorAll('[data-detail-id]').forEach(el => {
        el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId);
      });
    }

    // Recent Stock Movements
    const movEl = document.getElementById('dashMovements');
    if (movEl) {
      movEl.innerHTML = S.state.movements.length
        ? S.state.movements.slice(0, 5).map(m => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(m.itemName)}</b>
                <div class="hint">${S.esc(m.type)} · ${S.esc(m.date)} · ${S.esc(m.reason)}</div>
              </div>
              <span class="badge ${m.delta >= 0 ? 'ok' : 'low'}">${m.delta > 0 ? '+' : ''}${m.delta} → ${m.after}</span>
            </div>
          `).join('')
        : '<p class="hint">No stock movements logged yet.</p>';
    }

    // Recently Added
    const recEl = document.getElementById('dashRecent');
    if (recEl) {
      const recent = [...S.state.items].slice(0, 5);
      recEl.innerHTML = recent.length
        ? recent.map(x => `
            <div class="mini-item" data-detail-id="${x.id}">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <div class="mini-thumb">${x.image ? `<img src="${S.esc(x.image)}" alt="">` : S.esc(x.name.slice(0, 2).toUpperCase())}</div>
                <div style="min-width:0">
                  <b>${S.esc(x.name)}</b>
                  <div class="hint">${S.esc(x.category || 'Uncategorized')} · Stock ${x.quantity}</div>
                </div>
              </div>
              <b class="gold">${S.cash(x.sellPrice)}</b>
            </div>
          `).join('')
        : '<p class="hint">No products added yet.</p>';
      recEl.querySelectorAll('[data-detail-id]').forEach(el => {
        el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId);
      });
    }

    // Recent Transactions (Latest Bills + Purchases)
    const txEl = document.getElementById('dashTxList');
    if (txEl) {
      const combined = [
        ...S.state.sales.slice(0, 5).map(s => ({ kind: 'sale', title: `${s.invoiceNo} · ${s.customerName}`, sub: `${s.date} · ${(s.items || []).length} items · ${s.billingMode.toUpperCase()}`, amt: s.grandTotal, ok: s.status !== 'cancelled', id: s.id })),
        ...S.state.purchases.slice(0, 5).map(p => ({ kind: 'purchase', title: `${p.invoiceNo} · ${p.supplier}`, sub: `${p.date} · ${(p.items || []).length} items`, amt: p.total, ok: true, id: p.id }))
      ].slice(0, 6);

      txEl.innerHTML = combined.length
        ? combined.map(t => `
            <div class="tx-item" ${t.kind === 'sale' ? `data-dash-inv="${t.id}"` : ''}>
              <div>
                <b>${S.esc(t.title)}</b>
                <div class="hint">${S.esc(t.sub)}</div>
              </div>
              <span class="badge ${t.kind === 'sale' ? (t.ok ? 'ok' : 'out') : 'code'}">${t.kind === 'sale' ? '+' : '-'}${S.cash(t.amt)}</span>
            </div>
          `).join('')
        : '<p class="hint">No sales or purchases recorded yet.</p>';
      txEl.querySelectorAll('[data-dash-inv]').forEach(el => {
        el.onclick = () => global.JoyBilling?.openInvoiceModal(el.dataset.dashInv);
      });
    }
  }

  /* ---------- ANALYTICS VIEW (MARGINS, PRICE TRACKER, MOVEMENTS) ---------- */
  function renderAnalytics() {
    if (typeof document === 'undefined') return;
    const active = S.state.items.filter(x => x.status !== 'inactive');
    const cost = active.reduce((s, x) => s + S.num(x.buyPrice, 0) * S.num(x.quantity, 0), 0);
    const retail = active.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
    const potential = retail - cost;
    const potMargin = retail > 0 ? (potential / retail) * 100 : 0;
    const fin = M ? M.computePeriodFinancials('', '') : { actualNetProfit: 0 };

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('anCost', S.cash(cost));
    setTxt('anRetail', S.cash(retail));
    setTxt('anPotential', S.cash(potential));
    setTxt('anPotentialMargin', `${potMargin.toFixed(1)}% margin`);
    setTxt('anRealized', S.cash(fin.actualNetProfit));

    // Category Inventory Value
    const catTotals = new Map();
    active.forEach(x => {
      const c = x.category || 'Uncategorized';
      catTotals.set(c, (catTotals.get(c) || 0) + S.num(x.sellPrice, 0) * S.num(x.quantity, 0));
    });
    const catRows = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7);
    const maxCat = Math.max(1, ...catRows.map(r => r[1]));
    const anCatEl = document.getElementById('anCategoryChart');
    if (anCatEl) {
      anCatEl.innerHTML = catRows.length
        ? catRows.map(([c, v]) => `
            <div class="bar-row">
              <div class="bar-meta"><span>${S.esc(c)}</span><b>${S.cash(v)}</b></div>
              <div class="bar-track"><div class="bar-fill" style="width:${(v / maxCat) * 100}%"></div></div>
            </div>
          `).join('')
        : '<p class="hint">No inventory data yet.</p>';
    }

    // Monthly Profit / Revenue Comparison
    const anPurEl = document.getElementById('anPurchaseChart');
    if (anPurEl) {
      const months = [];
      const now = new Date();
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const pf = M ? M.computePeriodFinancials(mk + '-01', mk + '-31') : { netBilledAfterReturns: 0, actualNetProfit: 0 };
        const spent = S.state.purchases.filter(p => String(p.date).startsWith(mk)).reduce((s, p) => s + S.num(p.total, 0), 0);
        months.push({ mk, rev: pf.netBilledAfterReturns, net: pf.actualNetProfit, spent });
      }
      const maxVal = Math.max(1, ...months.flatMap(m => [m.rev, m.spent]));
      anPurEl.innerHTML = months.map(m => `
        <div class="bar-row">
          <div class="bar-meta"><span>${m.mk} · Net ${S.cash(m.net)}</span><b>Rev ${S.cash(m.rev)} / Buy ${S.cash(m.spent)}</b></div>
          <div class="bar-track"><div class="bar-fill green" style="width:${(m.rev / maxVal) * 100}%"></div></div>
        </div>
      `).join('');
    }

    // Product Margins Table
    const marginTbl = document.getElementById('anMarginTable');
    if (marginTbl) {
      const sorted = [...active].sort((a, b) => {
        const ma = a.sellPrice > 0 ? (a.sellPrice - a.buyPrice) / a.sellPrice : 0;
        const mb = b.sellPrice > 0 ? (b.sellPrice - b.buyPrice) / b.sellPrice : 0;
        return mb - ma;
      });
      marginTbl.innerHTML = sorted.length
        ? sorted.slice(0, 40).map(x => {
            const mPct = x.sellPrice > 0 ? ((x.sellPrice - x.buyPrice) / x.sellPrice) * 100 : 0;
            return `
              <tr>
                <td>${S.esc(x.name)}</td>
                <td class="num">${S.cash(x.buyPrice)}</td>
                <td class="num">${S.cash(x.sellPrice)}</td>
                <td class="num ${mPct >= 15 ? 'up' : mPct < 5 ? 'down' : ''}">${mPct.toFixed(1)}%</td>
                <td class="num">${x.quantity}</td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="5" class="table-empty">No products added yet.</td></tr>';
    }

    // Price Changes Tracker (Supplier Buy Price, Sell Price & Margin shifts)
    const priceEl = document.getElementById('anPriceChanges');
    if (priceEl) {
      priceEl.innerHTML = S.state.priceHistory.length
        ? S.state.priceHistory.slice(0, 20).map(p => {
            const buyDiff = S.round2(p.newBuyPrice - p.prevBuyPrice);
            const sellDiff = S.round2(p.newSellPrice - p.prevSellPrice);
            const marginDiff = S.round2(p.newMarginPct - p.prevMarginPct);
            return `
              <div class="tx-item" style="cursor:default">
                <div style="min-width:0">
                  <b>${S.esc(p.itemName)}</b>
                  <div class="hint">${String(p.date).slice(0, 10)} · ${S.esc(p.source)}${p.supplier ? ' (' + S.esc(p.supplier) + ')' : ''}</div>
                  <div class="hint">
                    Buy: ${S.cash(p.prevBuyPrice)} → <b>${S.cash(p.newBuyPrice)}</b> (${buyDiff >= 0 ? '+' : ''}${S.cash(buyDiff)}) ·
                    Sell: ${S.cash(p.prevSellPrice)} → <b>${S.cash(p.newSellPrice)}</b> (${sellDiff >= 0 ? '+' : ''}${S.cash(sellDiff)})
                  </div>
                </div>
                <span class="badge ${marginDiff >= 0 ? 'ok' : 'out'}">Margin ${p.newMarginPct.toFixed(1)}% (${marginDiff >= 0 ? '+' : ''}${marginDiff.toFixed(1)}%)</span>
              </div>
            `;
          }).join('')
        : '<p class="hint">No supplier or selling price changes recorded yet. Changes on purchases or product edits appear here automatically.</p>';
    }

    // Stock Movement Trend & History
    const movFilter = document.getElementById('movementFilterType')?.value || '';
    const filteredMov = S.state.movements.filter(m => !movFilter || m.type === movFilter);
    const movTbl = document.getElementById('movementHistoryTable');
    if (movTbl) {
      movTbl.innerHTML = filteredMov.length
        ? filteredMov.slice(0, 50).map(m => `
            <tr>
              <td>${S.esc(m.date)}</td>
              <td>${S.esc(m.itemName)}</td>
              <td><span class="badge">${S.esc(m.type)}</span></td>
              <td class="num">${m.before}</td>
              <td class="num ${m.delta >= 0 ? 'up' : 'down'}">${m.delta > 0 ? '+' : ''}${m.delta}</td>
              <td class="num">${m.after}</td>
              <td>${S.esc(m.reason)}</td>
            </tr>
          `).join('')
        : '<tr><td colspan="7" class="table-empty">No matching stock movements.</td></tr>';
    }

    // Low-Stock Statistics
    const lowEl = document.getElementById('anLowStats');
    if (lowEl) {
      const lowList = active.filter(x => S.num(x.quantity, 0) <= S.minThreshold(x));
      lowEl.innerHTML = lowList.length
        ? lowList.slice(0, 10).map(x => `
            <div class="bar-row">
              <div class="bar-meta"><span>${S.esc(x.name)}</span><b>${x.quantity} / min ${S.minThreshold(x)}</b></div>
              <div class="bar-track"><div class="bar-fill ${x.quantity === 0 ? 'red' : ''}" style="width:${Math.min(100, (x.quantity / Math.max(1, S.minThreshold(x))) * 100)}%"></div></div>
            </div>
          `).join('')
        : '<p class="hint">Every product is above its low-stock threshold.</p>';
    }
  }

  /* ---------- ADVANCED BUSINESS REPORTS ---------- */
  function resolvePeriodDates(periodMode, refDate, fromCustom, toCustom) {
    const today = refDate || S.todayISO();
    if (periodMode === 'daily') return { from: today, to: today, label: `Daily (${today})` };
    if (periodMode === 'weekly') {
      const from = S.addDaysISO(today, -6);
      return { from, to: today, label: `Weekly (${from} to ${today})` };
    }
    if (periodMode === 'monthly') {
      const mk = today.slice(0, 7);
      return { from: mk + '-01', to: mk + '-31', label: `Monthly (${mk})` };
    }
    if (periodMode === 'yearly') {
      const yr = today.slice(0, 4);
      return { from: yr + '-01-01', to: yr + '-12-31', label: `Yearly (${yr})` };
    }
    if (periodMode === 'custom') {
      return { from: fromCustom || '', to: toCustom || '', label: `Range (${fromCustom || 'Start'} to ${toCustom || 'Now'})` };
    }
    return { from: '', to: '', label: 'All Time' };
  }

  function buildReportData(reportType, periodMode = 'monthly', refDate = S.todayISO(), fromCustom = '', toCustom = '') {
    const { from, to, label } = resolvePeriodDates(periodMode, refDate, fromCustom, toCustom);
    const inRange = d => (!from || d >= from) && (!to || d <= to);
    const fin = M ? M.computePeriodFinancials(from, to) : {};

    let title = '';
    let headers = [];
    let rows = [];
    let summaryCards = [];

    if (reportType === 'pnl') {
      title = `Profit & Loss Report · ${label}`;
      const purchasesSpent = S.state.purchases.filter(p => inRange(p.date)).reduce((s, p) => s + S.num(p.total, 0), 0);
      const invCost = S.state.items.reduce((s, x) => s + S.num(x.buyPrice, 0) * S.num(x.quantity, 0), 0);
      const invRetail = S.state.items.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);

      summaryCards = [
        { k: 'Net Sales (Excl GST)', v: S.cash(fin.netRevenueExclGst) },
        { k: 'Gross Profit', v: S.cash(fin.grossProfit) },
        { k: 'Shop Expenses', v: S.cash(fin.expenses) },
        { k: 'Actual Net Profit', v: S.cash(fin.actualNetProfit) },
        { k: 'Supplier Spend', v: S.cash(purchasesSpent) },
        { k: 'Inventory Valuation (Cost)', v: S.cash(invCost) }
      ];
      headers = ['Metric', 'Amount (INR)', 'Notes'];
      rows = [
        ['Gross Sales Billed (Incl GST)', fin.grossSalesBilled.toFixed(2), `${fin.salesCount} active bills`],
        ['Less: Sales Returns', fin.returnsTotal.toFixed(2), 'Returned items value'],
        ['Less: GST Collected', fin.gstCollected.toFixed(2), 'Tax liability'],
        ['Net Sales Revenue (Excl GST)', fin.netRevenueExclGst.toFixed(2), 'Taxable revenue'],
        ['Less: Cost of Goods Sold (COGS)', fin.netCogs.toFixed(2), 'Purchase cost of sold units'],
        ['Gross Profit', fin.grossProfit.toFixed(2), 'Net sales minus COGS'],
        ['Less: Total Shop Expenses', fin.expenses.toFixed(2), Object.entries(fin.expenseByCategory || {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'None'],
        ['ACTUAL NET PROFIT', fin.actualNetProfit.toFixed(2), 'Gross profit minus expenses'],
        ['Purchases / Supplier Spending', purchasesSpent.toFixed(2), 'Restocking invoices in period'],
        ['Closing Inventory (Cost)', invCost.toFixed(2), `Retail value: ${invRetail.toFixed(2)}`]
      ];
    } else if (reportType === 'gst') {
      title = `GST & Non-GST Tax Report · ${label}`;
      const activeSales = S.state.sales.filter(s => s.status !== 'cancelled' && inRange(s.date));
      const gstSales = activeSales.filter(s => s.billingMode === 'gst');
      const nonGstSales = activeSales.filter(s => s.billingMode !== 'gst');
      const cgst = gstSales.reduce((s, x) => s + S.num(x.cgstTotal, 0), 0);
      const sgst = gstSales.reduce((s, x) => s + S.num(x.sgstTotal, 0), 0);
      const igst = gstSales.reduce((s, x) => s + S.num(x.igstTotal, 0), 0);
      const gstRev = gstSales.reduce((s, x) => s + S.num(x.grandTotal, 0), 0);
      const nonGstRev = nonGstSales.reduce((s, x) => s + S.num(x.grandTotal, 0), 0);

      summaryCards = [
        { k: 'GST Bills', v: `${gstSales.length} (${S.cash(gstRev)})` },
        { k: 'Non-GST Bills', v: `${nonGstSales.length} (${S.cash(nonGstRev)})` },
        { k: 'CGST + SGST', v: `${S.cash(cgst)} + ${S.cash(sgst)}` },
        { k: 'IGST', v: S.cash(igst) }
      ];
      headers = ['Date', 'Invoice No', 'Type', 'Customer', 'Cust GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'];
      rows = activeSales.map(s => [
        s.date, s.invoiceNo, s.billingMode.toUpperCase(), s.customerName, s.customerGstin || 'Unregistered',
        S.num(s.taxableTotal, 0).toFixed(2), S.num(s.cgstTotal, 0).toFixed(2), S.num(s.sgstTotal, 0).toFixed(2),
        S.num(s.igstTotal, 0).toFixed(2), S.num(s.grandTotal, 0).toFixed(2)
      ]);
    } else if (reportType === 'sales') {
      title = `Sales & Returns Report · ${label}`;
      const list = S.state.sales.filter(s => inRange(s.date));
      summaryCards = [
        { k: 'Bills in Period', v: list.length },
        { k: 'Net Billed', v: S.cash(fin.netBilledAfterReturns) },
        { k: 'Gross Profit', v: S.cash(fin.grossProfit) }
      ];
      headers = ['Date', 'Invoice No', 'Mode', 'Customer', 'Status', 'Payment', 'Paid', 'Balance Due', 'Total'];
      rows = list.map(s => [
        s.date, s.invoiceNo, s.billingMode.toUpperCase(), s.customerName, s.status, s.paymentMode,
        S.num(s.paidAmount, 0).toFixed(2), S.num(s.balanceDue, 0).toFixed(2), S.num(s.grandTotal, 0).toFixed(2)
      ]);
    } else if (reportType === 'cashbook') {
      title = `Expenses & Cashbook Report · ${label}`;
      const list = S.state.cashbook.filter(e => inRange(e.date));
      summaryCards = [
        { k: 'Total Expenses', v: S.cash(fin.expenses) },
        { k: 'Cash In (All)', v: S.cash(fin.totalCashIn) },
        { k: 'Cash Out (All)', v: S.cash(fin.totalCashOut) },
        { k: 'Net Cash Flow', v: S.cash(fin.netCashFlow) }
      ];
      headers = ['Date', 'Type', 'Category', 'Mode', 'Party', 'Amount', 'Note'];
      rows = list.map(e => [e.date, e.type, e.category, e.mode, e.party || '', S.num(e.amount, 0).toFixed(2), e.note || '']);
    } else if (reportType === 'inventory' || reportType === 'valuation' || reportType === 'deadstock') {
      const dead = getDeadStockItems(S.num(S.state.settings.deadStockDays, 30), S.todayISO());
      const sourceItems = reportType === 'deadstock' ? dead.map(d => d.item) : S.state.items;
      title = reportType === 'deadstock' ? 'Dead Stock Report' : 'Inventory Valuation Report';
      const costVal = sourceItems.reduce((s, x) => s + S.num(x.buyPrice, 0) * S.num(x.quantity, 0), 0);
      const retVal = sourceItems.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
      summaryCards = [
        { k: 'Products', v: sourceItems.length },
        { k: 'Cost Valuation', v: S.cash(costVal) },
        { k: 'Retail Valuation', v: S.cash(retVal) },
        { k: 'Potential Profit', v: S.cash(retVal - costVal) }
      ];
      headers = ['Product', 'SKU', 'Category', 'Qty', 'Buy Price', 'Sell Price', 'Cost Value', 'Retail Value'];
      rows = sourceItems.map(x => [
        x.name, x.sku || '', x.category || '', x.quantity,
        S.num(x.buyPrice, 0).toFixed(2), S.num(x.sellPrice, 0).toFixed(2),
        (S.num(x.buyPrice, 0) * S.num(x.quantity, 0)).toFixed(2),
        (S.num(x.sellPrice, 0) * S.num(x.quantity, 0)).toFixed(2)
      ]);
    } else if (reportType === 'supplier') {
      title = `Supplier Spending Report · ${label}`;
      const bySup = new Map();
      S.state.purchases.filter(p => inRange(p.date)).forEach(p => {
        const key = p.supplier || 'Unknown Supplier';
        const cur = bySup.get(key) || { supplier: key, count: 0, total: 0, paid: 0 };
        cur.count++;
        cur.total = S.round2(cur.total + S.num(p.total, 0));
        cur.paid = S.round2(cur.paid + S.num(p.paidAmount, 0));
        bySup.set(key, cur);
      });
      const list = [...bySup.values()].sort((a, b) => b.total - a.total);
      const totalSpend = list.reduce((s, r) => s + r.total, 0);
      summaryCards = [
        { k: 'Active Suppliers', v: list.length },
        { k: 'Total Spending', v: S.cash(totalSpend) }
      ];
      headers = ['Supplier', 'Invoices', 'Total Spend', 'Paid', 'Unpaid'];
      rows = list.map(r => [r.supplier, r.count, r.total.toFixed(2), r.paid.toFixed(2), (r.total - r.paid).toFixed(2)]);
    } else if (reportType === 'credits') {
      title = 'Customer Credit & Receivables Report';
      const list = S.state.credits.map(c => ({ c, bal: M ? M.getCustomerBalance(c) : 0 })).sort((a, b) => b.bal - a.bal);
      const totalRec = list.reduce((s, r) => s + Math.max(0, r.bal), 0);
      summaryCards = [
        { k: 'Credit Customers', v: list.length },
        { k: 'Total Receivable', v: S.cash(totalRec) }
      ];
      headers = ['Customer', 'Phone', 'GSTIN', 'Entries', 'Current Balance'];
      rows = list.map(r => [r.c.name, r.c.phone || '', r.c.gstin || '', (r.c.ledger || []).length, r.bal.toFixed(2)]);
    } else if (reportType === 'warranty') {
      title = 'Warranty & Serial Number Report';
      const today = S.todayISO();
      headers = ['Product', 'Serial No', 'Customer', 'Phone', 'Purchase Date', 'Months', 'Expiry Date', 'Status'];
      rows = S.state.warranties.map(w => {
        const st = M ? M.getWarrantyStatus(w, today) : { label: w.status };
        return [w.itemName, w.serialNumber, w.customerName || '', w.customerPhone || '', w.purchaseDate, w.warrantyMonths, w.expiryDate, st.label];
      });
      summaryCards = [{ k: 'Total Registered Serials', v: rows.length }];
    } else if (reportType === 'price') {
      title = `Price & Margin Change Report · ${label}`;
      const list = S.state.priceHistory.filter(p => inRange(String(p.date).slice(0, 10)));
      summaryCards = [{ k: 'Price Revisions', v: list.length }];
      headers = ['Date', 'Product', 'Supplier', 'Source', 'Old Buy', 'New Buy', 'Old Sell', 'New Sell', 'New Margin %'];
      rows = list.map(p => [
        String(p.date).slice(0, 10), p.itemName, p.supplier || '', p.source,
        p.prevBuyPrice.toFixed(2), p.newBuyPrice.toFixed(2), p.prevSellPrice.toFixed(2), p.newSellPrice.toFixed(2), p.newMarginPct.toFixed(1) + '%'
      ]);
    }

    return { title, label, summaryCards, headers, rows };
  }

  function renderReportOutput() {
    if (typeof document === 'undefined') return;
    const type = document.getElementById('reportType')?.value || 'pnl';
    const period = document.getElementById('reportPeriod')?.value || 'monthly';
    const refDate = document.getElementById('reportDate')?.value || S.todayISO();
    const fromCustom = document.getElementById('reportFrom')?.value || '';
    const toCustom = document.getElementById('reportTo')?.value || '';

    const customWrap = document.getElementById('reportCustomDates');
    if (customWrap) customWrap.classList.toggle('hidden', period !== 'custom');

    const rep = buildReportData(type, period, refDate, fromCustom, toCustom);
    currentReportTitle = rep.title;
    currentReportHeaders = rep.headers;
    currentReportRows = rep.rows;

    const out = document.getElementById('reportOutput');
    if (!out) return;
    out.innerHTML = `
      <div class="report-meta">
        <h3>${S.esc(rep.title)}</h3>
        <span>Generated ${S.todayISO()}</span>
      </div>
      ${rep.summaryCards.length ? `
        <div class="detailgrid" style="margin-bottom:10px">
          ${rep.summaryCards.map(c => `<div class="cell"><small>${S.esc(c.k)}</small><b>${S.esc(String(c.v))}</b></div>`).join('')}
        </div>
      ` : ''}
      <div class="table-wrap">
        <table>
          <thead><tr>${rep.headers.map(h => `<th>${S.esc(h)}</th>`).join('')}</tr></thead>
          <tbody>
            ${rep.rows.length
              ? rep.rows.map(r => `<tr>${r.map((val, idx) => `<td class="${idx > 0 && /^-?\d+(\.\d+)?%?$/.test(String(val)) ? 'num' : ''}">${S.esc(val)}</td>`).join('')}</tr>`).join('')
              : `<tr><td colspan="${Math.max(1, rep.headers.length)}" class="table-empty">No records for selected period.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
  }

  function wireReportEvents() {
    if (typeof document === 'undefined') return;
    const rDate = document.getElementById('reportDate');
    if (rDate && !rDate.value) rDate.value = S.todayISO();

    ['reportType', 'reportPeriod', 'reportDate', 'reportFrom', 'reportTo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.onchange = renderReportOutput;
    });
    document.getElementById('generateReportBtn')?.addEventListener('click', renderReportOutput);

    document.getElementById('exportReportCsv')?.addEventListener('click', () => {
      if (!currentReportHeaders.length) renderReportOutput();
      const csv = [
        currentReportHeaders.map(h => `"${String(h).replace(/"/g, '""')}"`).join(','),
        ...currentReportRows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
      ].join('\n');
      B?.exportFileUniversal(`joy-report-${S.todayISO()}.csv`, 'text/csv', csv);
    });

    document.getElementById('exportReportExcel')?.addEventListener('click', () => {
      if (!currentReportHeaders.length) renderReportOutput();
      const html = `<html><head><meta charset="utf-8"></head><body><h3>${S.esc(currentReportTitle)}</h3><table border="1"><thead><tr>${currentReportHeaders.map(h => `<th>${S.esc(h)}</th>`).join('')}</tr></thead><tbody>${currentReportRows.map(r => `<tr>${r.map(v => `<td>${S.esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
      B?.exportFileUniversal(`joy-report-${S.todayISO()}.xls`, 'application/vnd.ms-excel', html);
    });

    document.getElementById('exportReportPdf')?.addEventListener('click', () => {
      renderReportOutput();
      document.body.classList.add('printing-report');
      const cleanup = () => document.body.classList.remove('printing-report');
      if (window.JoyAndroid && typeof window.JoyAndroid.printCurrentPage === 'function') {
        window.JoyAndroid.printCurrentPage(currentReportTitle || 'JOY-STOCK-REPORT');
        setTimeout(cleanup, 1200);
      } else {
        window.addEventListener('afterprint', cleanup, { once: true });
        window.print();
        setTimeout(cleanup, 1500);
      }
    });

    document.getElementById('movementFilterType')?.addEventListener('change', renderAnalytics);
  }

  const api = {
    getBestSellingProducts,
    getDeadStockItems,
    getMonthlyComparison,
    resolvePeriodDates,
    buildReportData,
    renderDashboard,
    renderAnalytics,
    renderReportOutput,
    wireReportEvents
  };

  global.JoyReports = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
