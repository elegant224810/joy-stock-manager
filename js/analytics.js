/* ==========================================================================
   JOY STOCK MANAGER V5 — Dashboard Metrics, Monthly Profit Chart, Reports & AI
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const ACC = global.JoyAccounting || (typeof require !== 'undefined' ? require('./accounting.js') : null);
  const CRM = global.JoyCrm || (typeof require !== 'undefined' ? require('./crm.js') : null);
  const INV = global.JoyInventory || (typeof require !== 'undefined' ? require('./inventory.js') : null);
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  let currentReportHeaders = [];
  let currentReportRows = [];
  let currentReportTitle = 'JOY STOCK REPORT';
  let sessionAiApiKey = ''; // Optional user-supplied cloud AI key, kept in session memory only

  /* ---------- ANALYTICS COMPUTATIONS ---------- */
  function getBestSellingProducts(fromDate = '', toDate = '', limit = 6) {
    const map = new Map();
    const inRange = d => (!fromDate || d >= fromDate) && (!toDate || d <= toDate);
    S.state.sales.forEach(s => {
      if (s.status === 'cancelled' || !inRange(s.date)) return;
      (s.items || []).forEach(l => {
        const netQty = Math.max(0, S.num(l.qty, 0) - S.num(l.returnedQty, 0));
        if (netQty <= 0) return;
        const key = l.itemId || l.name;
        const cur = map.get(key) || { itemId: l.itemId, name: l.name, qty: 0, revenue: 0, profit: 0 };
        const rev = S.round2((S.num(l.taxableAmount, l.lineTotal) / Math.max(1, S.num(l.qty, 1))) * netQty);
        const cost = S.round2(S.num(l.buyPrice, 0) * netQty);
        cur.qty += netQty;
        cur.revenue = S.round2(cur.revenue + rev);
        cur.profit = S.round2(cur.profit + (rev - cost));
        map.set(key, cur);
      });
    });
    return [...map.values()].sort((a, b) => b.profit - a.profit || b.qty - a.qty).slice(0, limit);
  }

  function getDeadStockItems(daysThreshold = S.num(S.state.settings.deadStockDays, 30), refDate = S.todayISO()) {
    const lastSale = new Map();
    S.state.sales.forEach(s => {
      if (s.status === 'cancelled') return;
      (s.items || []).forEach(l => {
        if ((S.num(l.qty, 0) - S.num(l.returnedQty, 0)) > 0 && l.itemId) {
          const prev = lastSale.get(l.itemId) || '';
          if (!prev || s.date > prev) lastSale.set(l.itemId, s.date);
        }
      });
    });
    return S.state.items
      .filter(it => S.num(it.quantity, 0) > 0 && it.status !== 'inactive')
      .map(item => {
        const lastSold = lastSale.get(item.id) || item.lastSoldAt || '';
        const since = lastSold || item.purchaseDate || String(item.createdAt || '').slice(0, 10) || refDate;
        const idleDays = S.daysBetween(since, refDate);
        return { item, lastSold, idleDays, capitalLocked: S.round2(S.num(item.buyPrice, 0) * S.num(item.quantity, 0)) };
      })
      .filter(e => e.idleDays >= daysThreshold)
      .sort((a, b) => b.capitalLocked - a.capitalLocked);
  }

  function getMonthlyComparison(refDate = S.todayISO()) {
    const curMonth = refDate.slice(0, 7);
    const [yr, mo] = curMonth.split('-').map(Number);
    const prevObj = new Date(yr, mo - 2, 1);
    const prevMonth = `${prevObj.getFullYear()}-${String(prevObj.getMonth() + 1).padStart(2, '0')}`;
    const curFin = ACC ? ACC.computePeriodFinancials(curMonth + '-01', curMonth + '-31') : { netBilledAfterReturns: 0, actualNetProfit: 0 };
    const prevFin = ACC ? ACC.computePeriodFinancials(prevMonth + '-01', prevMonth + '-31') : { netBilledAfterReturns: 0, actualNetProfit: 0 };
    return {
      curMonth, prevMonth,
      curRevenue: curFin.netBilledAfterReturns, prevRevenue: prevFin.netBilledAfterReturns,
      curNetProfit: curFin.actualNetProfit, prevNetProfit: prevFin.actualNetProfit,
      revChangePct: S.changePct(curFin.netBilledAfterReturns, prevFin.netBilledAfterReturns)
    };
  }

  function computeForecasts(refDate = S.todayISO()) {
    const last30From = S.addDaysISO(refDate, -29);
    const fin30 = ACC ? ACC.computePeriodFinancials(last30From, refDate) : { netBilledAfterReturns: 0, actualNetProfit: 0 };
    const projectedNext30Sales = S.round2(fin30.netBilledAfterReturns);
    const projectedNext30NetProfit = S.round2(fin30.actualNetProfit);
    const intel = INV ? INV.computeInventoryIntelligence(refDate) : { reorderList: [] };
    return {
      projectedNext30Sales,
      projectedNext30NetProfit,
      shortagesSoon: intel.reorderList.filter(r => r.daysLeft !== null && r.daysLeft <= 14)
    };
  }

  /* ---------- OFFLINE SMART AI BUSINESS ASSISTANT (READ-ONLY & RBAC-AWARE) ---------- */
  function answerBusinessQueryOffline(rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    const today = S.todayISO();
    const canSeeProfit = S.hasPermission('viewProfit');
    const todayFin = ACC.computePeriodFinancials(today, today);
    const monthCmp = getMonthlyComparison(today);
    const best = getBestSellingProducts('', '', 5);
    const dead = getDeadStockItems(S.num(S.state.settings.deadStockDays, 30), today);
    const intel = INV ? INV.computeInventoryIntelligence(today) : { reorderList: [] };
    const forecasts = computeForecasts(today);

    if (!q) return 'Ask me about today\'s profit, best-selling products, dead stock, restocking, supplier prices, overdue credits, or expenses.';

    if (q.includes('profit') || q.includes('earn') || q.includes('today')) {
      if (!canSeeProfit) return `Access restricted: Your role (${S.getActiveUser().role}) does not have permission to view profit figures. Today's Sales: ${S.cash(todayFin.netBilledAfterReturns)} across ${todayFin.salesCount} bill(s).`;
      return `Today (${today}):\n• Sales Billed: ${S.cash(todayFin.netBilledAfterReturns)} (${todayFin.salesCount} bills)\n• Gross Profit: ${S.cash(todayFin.grossProfit)}\n• Shop Expenses: ${S.cash(todayFin.expenses)}\n• Actual Net Profit: ${S.cash(todayFin.actualNetProfit)}\n\nThis month net profit so far: ${S.cash(monthCmp.curNetProfit)}.`;
    }

    if (q.includes('most profit') || q.includes('best') || q.includes('top')) {
      if (!best.length) return 'No completed sales recorded yet to rank top products.';
      return 'Top Performing Products:\n' + best.map((b, i) => `${i + 1}. ${b.name} — ${b.qty} sold · Rev ${S.cash(b.revenue)}${canSeeProfit ? ` · Profit ${S.cash(b.profit)}` : ''}`).join('\n');
    }

    if (q.includes('slow') || q.includes('dead')) {
      if (!dead.length) return 'No slow-moving or dead stock found above your threshold.';
      return `Slow / Dead Stock (${dead.length} items):\n` + dead.slice(0, 6).map(d => `• ${d.item.name} — ${d.idleDays} days unsold · Qty ${d.item.quantity} (${S.cash(d.capitalLocked)} locked)`).join('\n');
    }

    if (q.includes('restock') || q.includes('shortage') || q.includes('reorder') || q.includes('low')) {
      if (!intel.reorderList.length) return 'All inventory items are currently above their reorder levels.';
      return `Restock & Shortage Forecast (${intel.reorderList.length} items):\n` + intel.reorderList.slice(0, 8).map(r => `• ${r.item.name}: Stock ${r.qty} (Reorder at ${r.reorderPt})${r.daysLeft !== null ? ` · ~${r.daysLeft}d left` : ''} → Suggested Order: +${r.suggestedOrderQty}`).join('\n');
    }

    if (q.includes('supplier') || q.includes('price')) {
      const bySup = new Map();
      S.state.purchases.forEach(p => {
        const s = p.supplier || 'Unknown';
        bySup.set(s, S.round2((bySup.get(s) || 0) + S.num(p.total, 0)));
      });
      const hikes = S.state.priceHistory.slice(0, 5);
      let out = bySup.size
        ? 'Supplier Spending:\n' + [...bySup.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `• ${k}: ${S.cash(v)}`).join('\n')
        : 'No supplier purchases recorded yet.';
      if (hikes.length) {
        out += '\n\nRecent Price Shifts:\n' + hikes.map(h => `• ${h.itemName} (${h.supplier || 'N/A'}): Buy ${S.cash(h.prevBuyPrice)} → ${S.cash(h.newBuyPrice)}`).join('\n');
      }
      return out;
    }

    if (q.includes('outstanding') || q.includes('credit') || q.includes('overdue') || q.includes('udhar')) {
      const dues = S.state.credits.map(c => ({ name: c.name, phone: c.phone, bal: CRM.getCustomerBalance(c) })).filter(c => c.bal > 0).sort((a, b) => b.bal - a.bal);
      const total = dues.reduce((s, d) => s + d.bal, 0);
      if (!dues.length) return 'Great news — total outstanding customer credit is ₹0!';
      return `Total Receivable: ${S.cash(total)} across ${dues.length} customer(s):\n` + dues.slice(0, 7).map(d => `• ${d.name} (${d.phone || 'No phone'}): ${S.cash(d.bal)}`).join('\n');
    }

    if (q.includes('expense') || q.includes('spend')) {
      const monthFin = ACC.computePeriodFinancials(today.slice(0, 7) + '-01', today.slice(0, 7) + '-31');
      const cats = Object.entries(monthFin.expenseByCategory || {}).sort((a, b) => b[1] - a[1]);
      if (!cats.length) return 'No shop expenses recorded this month.';
      return `This Month Expenses (${S.cash(monthFin.expenses)}):\n` + cats.map(([k, v]) => `• ${k}: ${S.cash(v)}`).join('\n');
    }

    // Default Monthly Business Summary
    return `Monthly Summary (${monthCmp.curMonth}):\n• Revenue: ${S.cash(monthCmp.curRevenue)} (${S.pctText(monthCmp.revChangePct)} vs last month)\n${canSeeProfit ? `• Net Profit: ${S.cash(monthCmp.curNetProfit)}\n` : ''}• Restock Needed: ${intel.reorderList.length} item(s)\n• 30-Day Sales Forecast: ${S.cash(forecasts.projectedNext30Sales)}\n• Open Udhar Receivables: ${S.cash(S.state.credits.reduce((s, c) => s + Math.max(0, CRM.getCustomerBalance(c)), 0))}`;
  }

  async function askAiAssistant(query) {
    const offlineAnswer = answerBusinessQueryOffline(query);
    if (S.state.settings.aiMode === 'gemini' && sessionAiApiKey && navigator.onLine) {
      try {
        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(sessionAiApiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `You are a concise Indian retail assistant. Use ONLY these verified numbers from the shop database (do not invent numbers or claim to modify records):\n\n${offlineAnswer}\n\nShop owner question: ${query}` }] }]
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (txt) return txt;
        }
      } catch {}
    }
    return offlineAnswer;
  }

  /* ---------- DASHBOARD & ANALYTICS RENDERERS ---------- */
  function renderDashboard() {
    if (typeof document === 'undefined') return;
    const today = S.todayISO();
    const active = S.state.items.filter(x => x.status !== 'inactive' && x.status !== 'draft');
    const totalQty = active.reduce((s, x) => s + S.num(x.quantity, 0), 0);
    const costVal = active.reduce((s, x) => s + S.effectiveBuyCost(x) * S.num(x.quantity, 0), 0);
    const sellVal = active.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
    const potProfit = sellVal - costVal;
    const margin = sellVal > 0 ? (potProfit / sellVal) * 100 : 0;
    const lowItems = active.filter(x => x.productType !== 'service' && S.num(x.quantity, 0) > 0 && S.num(x.quantity, 0) <= S.minThreshold(x));
    const outItems = active.filter(x => x.productType !== 'service' && S.num(x.quantity, 0) === 0);

    const canSeeProfit = S.hasPermission('viewProfit');
    const todayFin = ACC ? ACC.computePeriodFinancials(today, today) : { netBilledAfterReturns: 0, salesCount: 0, grossProfit: 0, netCogs: 0, actualNetProfit: 0, expenses: 0, totalMoneyReceived: 0, cashSales: 0, upiTotal: 0, cardTotal: 0, bankTotal: 0 };
    const allFin = ACC ? ACC.computePeriodFinancials('', '') : { actualNetProfit: 0, netGstPayable: 0, gstCollected: 0, itcEligibleTotal: 0 };
    const monthCmp = getMonthlyComparison(today);
    const dead = getDeadStockItems(S.num(S.state.settings.deadStockDays, 30), today);

    const pendingReceivables = S.state.credits.reduce((s, c) => s + Math.max(0, CRM ? CRM.getCustomerBalance(c) : 0), 0);
    const debtorsCount = S.state.credits.filter(c => (CRM ? CRM.getCustomerBalance(c) : 0) > 0).length;
    const supplierDues = S.state.suppliers.reduce((s, sup) => s + Math.max(0, S.num(sup.outstanding, 0)), 0);
    const supDueCount = S.state.suppliers.filter(sup => S.num(sup.outstanding, 0) > 0).length;

    const setT = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setT('kpiTodaySales', S.cash(todayFin.netBilledAfterReturns));
    setT('kpiTodayBills', `${todayFin.salesCount} bill(s) · Revenue ≠ Profit`);
    setT('kpiTodayGrossProfit', canSeeProfit ? S.cash(todayFin.grossProfit) : 'Hidden');
    setT('kpiTodayCogs', `Before exp · COGS ${S.cash(todayFin.netCogs)}`);
    setT('kpiTodayExpensesVal', S.cash(todayFin.expenses));
    setT('kpiTodayNetProfit', canSeeProfit ? S.cash(todayFin.actualNetProfit) : 'Hidden');
    setT('kpiTodayExpenses', `After expenses · Net Profit`);

    setT('kpiCashReceivedToday', S.cash(todayFin.totalMoneyReceived));
    setT('kpiCashReceivedMeta', `Cash+UPI+Card+Bank (≠ Credit)`);
    setT('kpiPendingPayments', S.cash(pendingReceivables));
    setT('kpiPendingMeta', `${debtorsCount} customer(s) owe`);
    setT('kpiSupplierDues', S.cash(supplierDues));
    setT('kpiSupplierMeta', `${supDueCount} supplier(s) due`);

    setT('kpiMonthSales', S.cash(monthCmp.curRevenue));
    setT('kpiMonthCompare', monthCmp.revChangePct === null ? `Prev: ${S.cash(monthCmp.prevRevenue)}` : `${S.pctText(monthCmp.revChangePct)} vs last mo`);
    setT('kpiDeadStock', dead.length);
    setT('kpiDeadValue', `${S.cash(dead.reduce((s, d) => s + d.capitalLocked, 0))} idle`);

    setT('kpiProducts', active.length);
    setT('kpiQty', S.round3(totalQty));
    setT('kpiPurchase', S.cash(costVal));
    setT('kpiSelling', S.cash(sellVal));
    setT('kpiProfit', canSeeProfit ? S.cash(potProfit) : 'Hidden');
    setT('kpiMargin', canSeeProfit ? `${margin.toFixed(1)}% expected (≠ realized)` : 'Role restricted');
    setT('kpiRealizedAll', canSeeProfit ? S.cash(allFin.actualNetProfit) : 'Hidden');
    setT('kpiLow', lowItems.length);
    setT('kpiOut', outItems.length);
    setT('kpiCategories', S.getAllCategories().length);

    // Protection & Expiry alerts banner
    const banner = document.getElementById('dashProtectionBanner');
    if (banner) {
      const expWar = CRM ? S.state.warranties.filter(w => CRM.getWarrantyStatus(w, today).code === 'expiring').length : 0;
      const hrs = S.state.backupMeta.lastBackupAt ? (Date.now() - new Date(S.state.backupMeta.lastBackupAt).getTime()) / 3600000 : 999;
      const msgs = [];
      if (S.state.items.length > 0 && hrs > 48) msgs.push('Encrypted backup is due.');
      if (expWar > 0) msgs.push(`${expWar} warranty expiring ≤30d.`);
      if (S.state.backupMeta.lastFailure) msgs.push(S.state.backupMeta.lastFailure);
      banner.classList.toggle('hidden', !msgs.length);
      if (msgs.length) {
        banner.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><span class="hint" style="color:var(--amber)"><b>Attention:</b> ${S.esc(msgs.join(' '))}</span><button type="button" class="primary btn-xs" id="bannerFixBtn">Open Backup</button></div>`;
        document.getElementById('bannerFixBtn')?.addEventListener('click', () => global.JoyApp?.navigate('backup'));
      }
    }

    // Customizable dashboard visibility
    const w = S.state.settings.dashboardWidgets || {};
    document.getElementById('dashChartsRow')?.classList.toggle('hidden', w.charts === false);
    document.getElementById('dashBestDeadRow')?.classList.toggle('hidden', w.bestDead === false);

    // Value chart
    const valChart = document.getElementById('dashValueChart');
    if (valChart) {
      const cats = new Map();
      active.forEach(x => { const c = x.category || 'Uncategorized'; cats.set(c, (cats.get(c) || 0) + S.num(x.sellPrice) * S.num(x.quantity)); });
      const rows = [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      const maxC = Math.max(1, ...rows.map(r => r[1]));
      valChart.innerHTML = rows.length ? rows.map(([c, v]) => `<div class="bar-row"><div class="bar-meta"><span>${S.esc(c)}</span><b>${S.cash(v)}</b></div><div class="bar-track"><div class="bar-fill" style="width:${(v / maxC) * 100}%"></div></div></div>`).join('') : '<p class="hint">Add products to view category valuation.</p>';
    }

    // 6-Month Monthly Profit Chart (Revenue vs Costs vs Profit)
    const flowChart = document.getElementById('dashFlowChart');
    if (flowChart) {
      const months = [], now = new Date();
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const pf = ACC ? ACC.computePeriodFinancials(mk + '-01', mk + '-31') : { netRevenueExclGst: 0, netCogs: 0, expenses: 0, actualNetProfit: 0 };
        const rev = Math.max(0, pf.netRevenueExclGst);
        const cost = Math.max(0, S.round2(pf.netCogs + pf.expenses));
        const profit = Math.max(0, canSeeProfit ? pf.actualNetProfit : 0);
        months.push({ label: d.toLocaleString('en-US', { month: 'short' }), rev, cost, profit });
      }
      const maxF = Math.max(1, ...months.flatMap(m => [m.rev, m.cost, m.profit]));
      flowChart.innerHTML = `<div class="flow-chart">${months.map(m => `<div class="flow-col"><div class="flow-bars"><div class="flow-bar buy" style="height:${Math.max(3, Math.round((m.rev / maxF) * 86))}px" title="Revenue: ${S.cash(m.rev)}"></div><div class="flow-bar cost" style="height:${Math.max(3, Math.round((m.cost / maxF) * 86))}px" title="Costs: ${S.cash(m.cost)}"></div><div class="flow-bar sell" style="height:${Math.max(3, Math.round((m.profit / maxF) * 86))}px" title="Profit: ${S.cash(m.profit)}"></div></div><span class="flow-label">${m.label}</span></div>`).join('')}</div><div class="flow-legend"><span><i style="background:var(--gold)"></i>Revenue</span><span><i style="background:var(--red)"></i>Costs (COGS+Exp)</span><span><i style="background:var(--green)"></i>Net Profit</span></div>`;
    }

    const topEl = document.getElementById('dashTop');
    if (topEl) {
      const best = getBestSellingProducts('', '', 5);
      topEl.innerHTML = best.length ? best.map(b => `<div class="mini-item"><div><b>${S.esc(b.name)}</b><div class="hint">${b.qty} sold${canSeeProfit ? ` · Profit ${S.cash(b.profit)}` : ''}</div></div><span class="badge ok">${S.cash(b.revenue)}</span></div>`).join('') : '<p class="hint">Complete sales to see top products.</p>';
    }
    const deadEl = document.getElementById('dashDeadStockList');
    if (deadEl) {
      deadEl.innerHTML = dead.length ? dead.slice(0, 5).map(d => `<div class="mini-item"><div><b>${S.esc(d.item.name)}</b><div class="hint">${d.idleDays}d unsold · Qty ${d.item.quantity}</div></div><span class="badge low">${S.cash(d.capitalLocked)}</span></div>`).join('') : '<p class="hint">No dead stock detected.</p>';
    }
    const alertsEl = document.getElementById('dashAlerts');
    if (alertsEl) {
      const aItems = [...outItems, ...lowItems].slice(0, 5);
      alertsEl.innerHTML = aItems.length ? aItems.map(x => `<div class="alert-item" data-detail-id="${x.id}"><div><b>${S.esc(x.name)}</b><div class="hint">${S.esc(x.sku || '')}</div></div><span class="badge ${x.quantity === 0 ? 'out' : 'low'}">${x.quantity === 0 ? 'Out' : `${x.quantity} left`}</span></div>`).join('') : '<p class="hint">Stock healthy.</p>';
      alertsEl.querySelectorAll('[data-detail-id]').forEach(el => el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId));
    }
    const movEl = document.getElementById('dashMovements');
    if (movEl) {
      movEl.innerHTML = S.state.movements.length ? S.state.movements.slice(0, 5).map(m => `<div class="tx-item" style="cursor:default"><div><b>${S.esc(m.itemName)}</b><div class="hint">${S.esc(m.type)} · ${m.date} · ${S.esc(m.reason)}</div></div><span class="badge ${m.delta >= 0 ? 'ok' : 'low'}">${m.delta > 0 ? '+' : ''}${m.delta} → ${m.after}</span></div>`).join('') : '<p class="hint">No movements yet.</p>';
    }
    const recEl = document.getElementById('dashRecent');
    if (recEl) {
      recEl.innerHTML = S.state.items.length ? S.state.items.slice(0, 5).map(x => `<div class="mini-item" data-detail-id="${x.id}"><div><b>${S.esc(x.name)}</b><div class="hint">${S.esc(x.category || 'Uncategorized')} · Stock ${x.quantity}</div></div><b class="gold">${S.cash(x.sellPrice)}</b></div>`).join('') : '<p class="hint">No products yet.</p>';
      recEl.querySelectorAll('[data-detail-id]').forEach(el => el.onclick = () => global.JoyApp?.openDetail(el.dataset.detailId));
    }
    const txEl = document.getElementById('dashTxList');
    if (txEl) {
      const comb = [
        ...S.state.sales.slice(0, 5).map(s => ({ k: 's', ts: s.createdAt || s.date, title: `${s.invoiceNo} · ${s.customerName}`, sub: `Bill · ${s.date}`, amt: s.grandTotal, id: s.id })),
        ...S.state.purchases.slice(0, 5).map(p => ({ k: 'p', ts: p.createdAt || p.date, title: `${p.invoiceNo} · ${p.supplier}`, sub: `Purchase · ${p.date}`, amt: p.total, id: p.id })),
        ...S.state.salesReturns.slice(0, 4).map(r => ({ k: 'r', ts: r.createdAt || r.date, title: `${r.returnNo} · ${r.customerName}`, sub: `Return (${r.invoiceNo}) · ${r.date}`, amt: r.totalRefund, id: r.id }))
      ].sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || ''))).slice(0, 8);
      txEl.innerHTML = comb.length
        ? comb.map(t => `<div class="tx-item" ${t.k === 's' ? `data-dinv="${t.id}"` : t.k === 'p' ? `data-dpur="${t.id}"` : 'style="cursor:default"'}><div><b>${S.esc(t.title)}</b><div class="hint">${S.esc(t.sub)}</div></div><div style="display:flex;align-items:center;gap:6px;flex:0 0 auto"><span class="badge ${t.k === 's' ? 'ok' : t.k === 'r' ? 'low' : 'code'}">${t.k === 's' ? '+' : '-'}${S.cash(t.amt)}</span><button type="button" class="danger-soft btn-xs" data-del-tx="${t.k}:${S.esc(t.id)}" title="Delete transaction">✕</button></div></div>`).join('')
        : '<p class="hint">No recent bills, purchases or returns.</p>';
      txEl.querySelectorAll('[data-dinv]').forEach(el => el.onclick = e => { if (!e.target.closest('[data-del-tx]')) global.JoyBilling?.openInvoiceModal(el.dataset.dinv); });
      txEl.querySelectorAll('[data-dpur]').forEach(el => el.onclick = e => { if (!e.target.closest('[data-del-tx]')) global.JoyInventory?.openPurchaseDetail?.(el.dataset.dpur); });
      txEl.querySelectorAll('[data-del-tx]').forEach(btn => btn.onclick = async e => {
        e.stopPropagation();
        const [kind, id] = btn.dataset.delTx.split(':');
        const label = kind === 's' ? 'Bill' : kind === 'p' ? 'Purchase' : 'Sales Return';
        if (!await S.askConfirm(`Delete ${label}`, `Remove this ${label.toLowerCase()} from recent transactions? Associated stock & balance changes will be reversed.`, 'Delete')) return;
        let res = { ok: false, error: 'Action unavailable' };
        if (kind === 's') res = global.JoyBilling?.deleteSaleRecord?.(id) || res;
        else if (kind === 'p') res = global.JoyInventory?.deletePurchaseRecord?.(id) || res;
        else if (kind === 'r') res = global.JoyBilling?.deleteSalesReturnRecord?.(id) || res;
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`${label} deleted`);
      });
    }
  }

  function renderAnalytics() {
    if (typeof document === 'undefined') return;
    const active = S.state.items.filter(x => x.status !== 'inactive');
    const cost = active.reduce((s, x) => s + S.num(x.buyPrice) * S.num(x.quantity), 0);
    const retail = active.reduce((s, x) => s + S.num(x.sellPrice) * S.num(x.quantity), 0);
    const fin = ACC ? ACC.computePeriodFinancials('', '') : { actualNetProfit: 0 };
    const forecast = computeForecasts();

    const setT = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setT('anCost', S.cash(cost));
    setT('anRetail', S.cash(retail));
    setT('anPotential', S.hasPermission('viewProfit') ? S.cash(retail - cost) : 'Restricted');
    setT('anRealized', S.hasPermission('viewProfit') ? S.cash(fin.actualNetProfit) : 'Restricted');
    setT('anForecastSales', S.cash(forecast.projectedNext30Sales));
    setT('anForecastProfit', S.hasPermission('viewProfit') ? S.cash(forecast.projectedNext30NetProfit) : 'Restricted');

    // Brand performance
    const brandMap = new Map();
    active.forEach(x => { const b = x.brand || 'Unbranded'; brandMap.set(b, (brandMap.get(b) || 0) + S.num(x.sellPrice) * S.num(x.quantity)); });
    const brandRows = [...brandMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxB = Math.max(1, ...brandRows.map(r => r[1]));
    const anCat = document.getElementById('anCategoryChart');
    if (anCat) anCat.innerHTML = brandRows.length ? brandRows.map(([b, v]) => `<div class="bar-row"><div class="bar-meta"><span>${S.esc(b)}</span><b>${S.cash(v)}</b></div><div class="bar-track"><div class="bar-fill" style="width:${(v / maxB) * 100}%"></div></div></div>`).join('') : '<p class="hint">No brand data yet.</p>';

    const anPur = document.getElementById('anPurchaseChart');
    if (anPur) {
      const months = [], now = new Date();
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const pf = ACC.computePeriodFinancials(mk + '-01', mk + '-31');
        months.push({ mk, rev: pf.netBilledAfterReturns, net: pf.actualNetProfit });
      }
      const maxR = Math.max(1, ...months.map(m => m.rev));
      anPur.innerHTML = months.map(m => `<div class="bar-row"><div class="bar-meta"><span>${m.mk} · Net ${S.hasPermission('viewProfit') ? S.cash(m.net) : '—'}</span><b>${S.cash(m.rev)}</b></div><div class="bar-track"><div class="bar-fill green" style="width:${(m.rev / maxR) * 100}%"></div></div></div>`).join('');
    }

    const marginTbl = document.getElementById('anMarginTable');
    if (marginTbl) {
      marginTbl.innerHTML = active.length ? active.slice(0, 40).map(x => {
        const mPct = x.sellPrice > 0 ? ((x.sellPrice - x.buyPrice) / x.sellPrice) * 100 : 0;
        return `<tr><td>${S.esc(x.name)}</td><td class="num">${S.cash(x.buyPrice)}</td><td class="num">${S.cash(x.sellPrice)}</td><td class="num">${mPct.toFixed(1)}%</td><td class="num">${x.quantity}</td></tr>`;
      }).join('') : '<tr><td colspan="5" class="table-empty">No products yet.</td></tr>';
    }

    const priceEl = document.getElementById('anPriceChanges');
    if (priceEl) {
      priceEl.innerHTML = S.state.priceHistory.length ? S.state.priceHistory.slice(0, 20).map(p => `<div class="tx-item" style="cursor:default"><div><b>${S.esc(p.itemName)}</b><div class="hint">${String(p.date).slice(0, 10)} · ${S.esc(p.source)} · Buy ${S.cash(p.prevBuyPrice)}→${S.cash(p.newBuyPrice)}</div></div><span class="badge gold">${p.newMarginPct.toFixed(1)}%</span></div>`).join('') : '<p class="hint">No price shifts recorded yet.</p>';
    }

    const movFilter = document.getElementById('movementFilterType')?.value || '';
    const movTbl = document.getElementById('movementHistoryTable');
    if (movTbl) {
      const mList = S.state.movements.filter(m => !movFilter || m.type === movFilter).slice(0, 50);
      movTbl.innerHTML = mList.length ? mList.map(m => `<tr><td>${m.date}</td><td>${S.esc(m.itemName)}</td><td><span class="badge">${S.esc(m.type)}</span></td><td class="num">${m.before}</td><td class="num">${m.delta > 0 ? '+' : ''}${m.delta}</td><td class="num">${m.after}</td><td>${S.esc(m.reason)}</td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">No movements.</td></tr>';
    }
  }

  /* ---------- ADVANCED REPORTS (P&L, GST, CASH FLOW, REGISTERS) ---------- */
  function resolvePeriodDates(periodMode, refDate, fromC, toC) {
    const today = refDate || S.todayISO();
    if (periodMode === 'daily') return { from: today, to: today, label: `Daily (${today})` };
    if (periodMode === 'weekly') { const f = S.addDaysISO(today, -6); return { from: f, to: today, label: `Weekly (${f} to ${today})` }; }
    if (periodMode === 'monthly') { const mk = today.slice(0, 7); return { from: mk + '-01', to: mk + '-31', label: `Monthly (${mk})` }; }
    if (periodMode === 'yearly') { const yr = today.slice(0, 4); return { from: yr + '-01-01', to: yr + '-12-31', label: `Yearly (${yr})` }; }
    if (periodMode === 'custom') return { from: fromC || '', to: toC || '', label: `${fromC || 'Start'} to ${toC || 'Now'}` };
    return { from: '', to: '', label: 'All Time' };
  }

  function buildReportData(reportType, periodMode = 'monthly', refDate = S.todayISO(), fromC = '', toC = '') {
    const { from, to, label } = resolvePeriodDates(periodMode, refDate, fromC, toC);
    const inRange = d => (!from || d >= from) && (!to || d <= to);
    const fin = ACC.computePeriodFinancials(from, to);

    let title = '', headers = [], rows = [], summaryCards = [];
    if (reportType === 'pnl') {
      title = `Profit & Loss Statement · ${label}`;
      summaryCards = [
        { k: 'Net Sales (Excl GST)', v: S.cash(fin.netRevenueExclGst) },
        { k: 'Gross Profit', v: S.cash(fin.grossProfit) },
        { k: 'Shop Expenses', v: S.cash(fin.expenses) },
        { k: 'Actual Net Profit', v: S.cash(fin.actualNetProfit) }
      ];
      headers = ['Account Line', 'Amount (INR)', 'Notes'];
      rows = [
        ['Gross Sales Billed', fin.grossSalesBilled.toFixed(2), `${fin.salesCount} active bills`],
        ['Less: Sales Returns & Credit Notes', (fin.returnsTotal + fin.creditNotesTotal).toFixed(2), 'Returns & adjustments'],
        ['Less: Output GST', fin.gstCollected.toFixed(2), 'Tax payable'],
        ['Net Sales Revenue', fin.netRevenueExclGst.toFixed(2), 'Excl. GST'],
        ['Less: Cost of Goods Sold', fin.netCogs.toFixed(2), 'Purchase cost'],
        ['Gross Profit', fin.grossProfit.toFixed(2), 'Revenue minus COGS'],
        ['Less: Operating Expenses', fin.expenses.toFixed(2), Object.entries(fin.expenseByCategory).map(([k, v]) => `${k}: ${v}`).join('; ') || 'None'],
        ['ACTUAL NET PROFIT', fin.actualNetProfit.toFixed(2), 'Gross profit minus operating expenses']
      ];
    } else if (reportType === 'cashflow') {
      title = `Cash Flow & Payment Channels · ${label}`;
      summaryCards = [
        { k: 'Cash Inflow', v: S.cash(fin.totalCashIn) },
        { k: 'Cash Outflow', v: S.cash(fin.totalCashOut) },
        { k: 'UPI / Card / Bank', v: S.cash(fin.upiTotal + fin.cardTotal + fin.bankTotal) },
        { k: 'Net Cash Flow', v: S.cash(fin.netCashFlow) }
      ];
      headers = ['Flow Category', 'Amount (INR)'];
      rows = [
        ['Cash Sales Received', fin.cashSales.toFixed(2)],
        ['UPI Collections', fin.upiTotal.toFixed(2)],
        ['Card Collections', fin.cardTotal.toFixed(2)],
        ['Bank Collections', fin.bankTotal.toFixed(2)],
        ['Total Cash Outflow (Expenses + Refunds + Payments)', fin.totalCashOut.toFixed(2)],
        ['NET PHYSICAL CASH FLOW', fin.netCashFlow.toFixed(2)]
      ];
    } else if (reportType === 'gst') {
      title = `Sales GST & Tax Summary · ${label}`;
      const list = S.state.sales.filter(s => s.status !== 'cancelled' && inRange(s.date));
      headers = ['Date', 'Invoice No', 'Mode', 'Customer', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'];
      rows = list.map(s => [s.date, s.invoiceNo, s.billingMode.toUpperCase(), s.customerName, s.customerGstin || 'B2C', S.num(s.taxableTotal).toFixed(2), S.num(s.cgstTotal).toFixed(2), S.num(s.sgstTotal).toFixed(2), S.num(s.igstTotal).toFixed(2), S.num(s.grandTotal).toFixed(2)]);
      summaryCards = [
        { k: 'Output GST', v: S.cash(fin.gstCollected) },
        { k: 'Eligible ITC', v: S.cash(fin.itcEligibleTotal) },
        { k: 'Net GST Payable', v: S.cash(fin.netGstPayable) }
      ];
    } else if (reportType === 'gst_purchase') {
      title = `Purchase GST & Input Tax Credit (ITC) · ${label}`;
      const list = S.state.purchases.filter(p => inRange(p.date));
      headers = ['Date', 'Invoice', 'Supplier', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total GST', 'ITC Eligible'];
      rows = list.map(p => [p.date, p.invoiceNo, p.supplier, p.supplierGstin || '—', S.num(p.taxableTotal, p.subtotal).toFixed(2), S.num(p.cgstTotal).toFixed(2), S.num(p.sgstTotal).toFixed(2), S.num(p.igstTotal).toFixed(2), S.num(p.gstTotal).toFixed(2), S.num(p.itcEligibleAmount).toFixed(2)]);
      summaryCards = [
        { k: 'Input GST Paid', v: S.cash(fin.purchaseGstTotal) },
        { k: 'ITC Claimable', v: S.cash(fin.itcEligibleTotal) },
        { k: 'Output GST', v: S.cash(fin.gstCollected) },
        { k: 'Net GST Liability', v: S.cash(fin.netGstPayable) }
      ];
    } else if (reportType === 'category_stock') {
      title = `Category-Level Stock Valuation`;
      const cats = S.getAllCategories();
      headers = ['Category', 'Default GST %', 'Products', 'Units', 'Cost Value', 'Retail Value', 'Expected Profit'];
      rows = cats.map(c => {
        const meta = S.getCategoryMeta(c);
        const items = S.state.items.filter(x => (x.category || '').trim() === c);
        const units = S.round3(items.reduce((s, x) => s + S.num(x.quantity, 0), 0));
        const costV = S.round2(items.reduce((s, x) => s + S.effectiveBuyCost(x) * S.num(x.quantity, 0), 0));
        const retV = S.round2(items.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0));
        return [c, meta.defaultGstRate + '%', items.length, units, costV.toFixed(2), retV.toFixed(2), (retV - costV).toFixed(2)];
      });
      summaryCards = [{ k: 'Categories', v: cats.length }];
    } else if (reportType === 'purchase') {
      title = `Purchase Register · ${label}`;
      const list = S.state.purchases.filter(p => inRange(p.date));
      headers = ['Date', 'Invoice', 'Supplier', 'Status', 'Taxable', 'GST', 'Expenses', 'Total'];
      rows = list.map(p => [p.date, p.invoiceNo, p.supplier, p.paymentStatus, S.num(p.taxableTotal, p.subtotal).toFixed(2), S.num(p.gstTotal).toFixed(2), S.num(p.expenses).toFixed(2), S.num(p.total).toFixed(2)]);
      summaryCards = [{ k: 'Invoices', v: list.length }, { k: 'Total Spend', v: S.cash(list.reduce((s, p) => s + S.num(p.total), 0)) }];
    } else if (reportType === 'valuation' || reportType === 'deadstock') {
      const dead = getDeadStockItems(S.num(S.state.settings.deadStockDays, 30), S.todayISO());
      const src = reportType === 'deadstock' ? dead.map(d => d.item) : S.state.items;
      title = reportType === 'deadstock' ? 'Dead Stock Report' : 'Inventory Valuation';
      headers = ['Product', 'SKU', 'Qty', 'Buy Price', 'Sell Price', 'Cost Value', 'Retail Value'];
      rows = src.map(x => [x.name, x.sku || '', x.quantity, S.num(x.buyPrice).toFixed(2), S.num(x.sellPrice).toFixed(2), (x.buyPrice * x.quantity).toFixed(2), (x.sellPrice * x.quantity).toFixed(2)]);
      summaryCards = [{ k: 'Items', v: src.length }, { k: 'Cost Value', v: S.cash(src.reduce((s, x) => s + x.buyPrice * x.quantity, 0)) }];
    } else {
      title = `Sales Register · ${label}`;
      const list = S.state.sales.filter(s => inRange(s.date));
      headers = ['Date', 'Invoice', 'Mode', 'Customer', 'Status', 'Paid', 'Due', 'Total'];
      rows = list.map(s => [s.date, s.invoiceNo, s.billingMode, s.customerName, s.status, S.num(s.paidAmount).toFixed(2), S.num(s.balanceDue).toFixed(2), S.num(s.grandTotal).toFixed(2)]);
      summaryCards = [{ k: 'Bills', v: list.length }, { k: 'Net Billed', v: S.cash(fin.netBilledAfterReturns) }];
    }
    return { title, summaryCards, headers, rows };
  }

  function renderReportOutput() {
    if (typeof document === 'undefined') return;
    const type = document.getElementById('reportType')?.value || 'pnl';
    const period = document.getElementById('reportPeriod')?.value || 'monthly';
    const refDate = document.getElementById('reportDate')?.value || S.todayISO();
    document.getElementById('reportCustomDates')?.classList.toggle('hidden', period !== 'custom');

    const rep = buildReportData(type, period, refDate, document.getElementById('reportFrom')?.value, document.getElementById('reportTo')?.value);
    currentReportTitle = rep.title;
    currentReportHeaders = rep.headers;
    currentReportRows = rep.rows;

    const out = document.getElementById('reportOutput');
    if (out) {
      out.innerHTML = `
        <div class="report-meta"><h3>${S.esc(rep.title)}</h3><span>${S.todayISO()}</span></div>
        <div class="detailgrid" style="margin-bottom:10px">${rep.summaryCards.map(c => `<div class="cell"><small>${S.esc(c.k)}</small><b>${S.esc(String(c.v))}</b></div>`).join('')}</div>
        <div class="table-wrap"><table><thead><tr>${rep.headers.map(h => `<th>${S.esc(h)}</th>`).join('')}</tr></thead><tbody>${rep.rows.length ? rep.rows.map(r => `<tr>${r.map(v => `<td>${S.esc(v)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${Math.max(1, rep.headers.length)}" class="table-empty">No data.</td></tr>`}</tbody></table></div>
      `;
    }
  }

  function wireAnalyticsAndReportEvents() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('reportDate')) document.getElementById('reportDate').value = S.todayISO();
    ['reportType', 'reportPeriod', 'reportDate', 'reportFrom', 'reportTo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.onchange = renderReportOutput;
    });
    document.getElementById('generateReportBtn')?.addEventListener('click', renderReportOutput);
    document.getElementById('exportReportCsv')?.addEventListener('click', () => {
      if (!currentReportHeaders.length) renderReportOutput();
      const csv = [currentReportHeaders.join(','), ...currentReportRows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\n');
      B?.exportFileUniversal(`joy-report-${S.todayISO()}.csv`, 'text/csv', csv);
    });
    document.getElementById('exportReportExcel')?.addEventListener('click', () => {
      if (!currentReportHeaders.length) renderReportOutput();
      const html = `<html><body><h3>${S.esc(currentReportTitle)}</h3><table border="1"><thead><tr>${currentReportHeaders.map(h => `<th>${S.esc(h)}</th>`).join('')}</tr></thead><tbody>${currentReportRows.map(r => `<tr>${r.map(v => `<td>${S.esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
      B?.exportFileUniversal(`joy-report-${S.todayISO()}.xls`, 'application/vnd.ms-excel', html);
    });
    document.getElementById('exportReportPdf')?.addEventListener('click', () => {
      renderReportOutput();
      document.body.classList.add('printing-report');
      const cleanup = () => document.body.classList.remove('printing-report');
      if (window.JoyAndroid?.printCurrentPage) { window.JoyAndroid.printCurrentPage(currentReportTitle); setTimeout(cleanup, 1200); }
      else { window.addEventListener('afterprint', cleanup, { once: true }); window.print(); setTimeout(cleanup, 1500); }
    });
    document.getElementById('movementFilterType')?.addEventListener('change', renderAnalytics);

    // AI Business Assistant events
    document.getElementById('aiForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const inp = document.getElementById('aiQueryInput');
      const q = inp.value.trim();
      if (!q) return;
      const ans = await askAiAssistant(q);
      const out = document.getElementById('aiAnswerBox');
      if (out) { out.classList.remove('hidden'); out.textContent = ans; }
    });
    document.querySelectorAll('[data-ai-prompt]').forEach(btn => {
      btn.onclick = async () => {
        document.getElementById('aiQueryInput').value = btn.dataset.aiPrompt;
        const ans = await askAiAssistant(btn.dataset.aiPrompt);
        const out = document.getElementById('aiAnswerBox');
        if (out) { out.classList.remove('hidden'); out.textContent = ans; }
      };
    });
    document.getElementById('aiSetSessionKeyBtn')?.addEventListener('click', async () => {
      const k = await S.askPrompt('Optional Gemini API Key', 'Stored in RAM for this session only (never saved to backups or localStorage)', '', 'password');
      if (k) { sessionAiApiKey = k.trim(); S.state.settings.aiMode = 'gemini'; S.toast('Session cloud AI enabled'); }
    });
  }

  const api = {
    getBestSellingProducts,
    getDeadStockItems,
    getMonthlyComparison,
    computeForecasts,
    answerBusinessQueryOffline,
    askAiAssistant,
    renderDashboard,
    renderAnalytics,
    buildReportData,
    renderReportOutput,
    wireAnalyticsAndReportEvents
  };

  global.JoyReports = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
