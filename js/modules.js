/* ==========================================================================
   JOY STOCK MANAGER — Cashbook, Credit Ledger, Warranty, Purchases & Parties
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./state.js');
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  const EXPENSE_CATEGORIES = [
    'Electricity Bill',
    'Transport / Freight',
    'Labour / Wages',
    'Shop Rent',
    'Maintenance & Repairs',
    'Packaging & Supplies',
    'Staff & Tea',
    'Marketing',
    'Supplier Payment',
    'Customer Receipt',
    'Cash Deposit / Draw',
    'Other'
  ];

  /* ---------- 1. CUSTOMER CREDIT LEDGER (UDHAR) ---------- */
  function getCustomerBalance(cust) {
    if (!cust) return 0;
    let bal = S.num(cust.openingBalance, 0);
    (cust.ledger || []).forEach(e => {
      const amt = S.num(e.amount, 0);
      if (e.type === 'debit') bal += amt;
      else if (e.type === 'payment' || e.type === 'return_credit') bal -= amt;
      else if (e.type === 'adjustment') bal += amt;
    });
    return S.round2(bal);
  }

  function findOrCreateCreditCustomer({ customerId, name, phone, address, gstin }) {
    let cust = customerId ? S.state.credits.find(c => c.id === customerId) : null;
    const cleanPhone = String(phone || '').trim();
    const cleanName = String(name || '').trim();
    if (!cust && cleanPhone) {
      cust = S.state.credits.find(c => String(c.phone || '').trim() === cleanPhone);
    }
    if (!cust && cleanName) {
      cust = S.state.credits.find(c => c.name.trim().toLowerCase() === cleanName.toLowerCase());
    }
    if (!cust) {
      cust = {
        id: S.uid(),
        name: cleanName || 'Credit Customer',
        phone: cleanPhone,
        address: String(address || '').trim(),
        gstin: String(gstin || '').trim(),
        creditLimit: 0,
        openingBalance: 0,
        notes: '',
        createdAt: new Date().toISOString(),
        ledger: []
      };
      S.state.credits.unshift(cust);
    } else {
      if (cleanPhone && !cust.phone) cust.phone = cleanPhone;
      if (address && !cust.address) cust.address = address;
      if (gstin && !cust.gstin) cust.gstin = gstin;
    }
    return cust;
  }

  function postCreditEntry({ customerId, customerName, customerPhone, customerAddress, customerGstin, type, amount, mode, refNo, saleId, date, note }) {
    const amt = S.round2(S.num(amount, 0));
    if (amt <= 0) return null;
    const cust = findOrCreateCreditCustomer({
      customerId,
      name: customerName,
      phone: customerPhone,
      address: customerAddress,
      gstin: customerGstin
    });
    const entry = {
      id: S.uid(),
      date: date || S.todayISO(),
      createdAt: new Date().toISOString(),
      type, // 'debit' | 'payment' | 'return_credit' | 'adjustment'
      amount: amt,
      mode: mode || 'Credit Bill',
      refNo: refNo || '',
      saleId: saleId || '',
      note: note || ''
    };
    cust.ledger = cust.ledger || [];
    cust.ledger.unshift(entry);
    return { customer: cust, entry };
  }

  function recordCreditPayment({ customerId, amount, mode = 'Cash', date = S.todayISO(), note = '', postToCashbook = true }) {
    const cust = S.state.credits.find(c => c.id === customerId);
    if (!cust) return null;
    const amt = S.round2(S.num(amount, 0));
    if (amt <= 0) return null;
    const entry = {
      id: S.uid(),
      date,
      createdAt: new Date().toISOString(),
      type: 'payment',
      amount: amt,
      mode,
      refNo: '',
      saleId: '',
      note: note || `Payment received (${mode})`
    };
    cust.ledger = cust.ledger || [];
    cust.ledger.unshift(entry);

    if (postToCashbook) {
      S.state.cashbook.unshift({
        id: S.uid(),
        date,
        createdAt: new Date().toISOString(),
        type: 'cash_in',
        category: 'Customer Receipt',
        amount: amt,
        mode,
        party: cust.name,
        note: note || `Credit collection from ${cust.name}`,
        linkedId: entry.id
      });
    }
    return entry;
  }

  /* ---------- 2. DAILY CASHBOOK & NET PROFIT ENGINE ---------- */
  function computePeriodFinancials(fromDate, toDate) {
    const inRange = d => (!fromDate || d >= fromDate) && (!toDate || d <= toDate);

    let grossSalesBilled = 0;
    let gstCollected = 0;
    let netSalesExclGst = 0;
    let totalCogs = 0;
    let salesCount = 0;
    let cashSalesCollected = 0;
    let digitalSalesCollected = 0;
    let creditSalesAdded = 0;

    S.state.sales.forEach(sale => {
      if (sale.status === 'cancelled' || !inRange(sale.date)) return;
      salesCount++;
      grossSalesBilled += S.num(sale.grandTotal, 0);
      gstCollected += S.num(sale.gstTotal, 0);
      netSalesExclGst += S.num(sale.taxableTotal, sale.grandTotal);
      totalCogs += S.num(sale.totalCost, 0);
      const paid = S.num(sale.paidAmount, 0);
      if (sale.paymentMode === 'cash') cashSalesCollected += paid;
      else if (sale.paymentMode === 'partial') cashSalesCollected += paid;
      else if (sale.paymentMode === 'upi' || sale.paymentMode === 'card') digitalSalesCollected += paid;
      creditSalesAdded += S.num(sale.balanceDue, 0);
    });

    // Deduct sales returns within the period
    let returnsTotal = 0;
    let returnsGst = 0;
    let returnsCogs = 0;
    let cashRefunds = 0;
    S.state.salesReturns.forEach(ret => {
      if (!inRange(ret.date)) return;
      returnsTotal += S.num(ret.totalRefund, 0);
      (ret.items || []).forEach(ri => {
        returnsGst += S.num(ri.gstRefund, 0);
        const origItem = S.state.items.find(x => x.id === ri.itemId);
        returnsCogs += S.num(ri.buyPrice, origItem?.buyPrice || 0) * S.num(ri.qty, 0);
      });
      if (ret.refundMode === 'cash') cashRefunds += S.num(ret.totalRefund, 0);
    });

    const netBilledAfterReturns = S.round2(grossSalesBilled - returnsTotal);
    const netGst = S.round2(gstCollected - returnsGst);
    const netRevenueExclGst = S.round2(netSalesExclGst - (returnsTotal - returnsGst));
    const netCogs = S.round2(Math.max(0, totalCogs - returnsCogs));
    const grossProfit = S.round2(netRevenueExclGst - netCogs);

    let expenses = 0;
    let cashInManual = 0;
    let cashOutManual = 0;
    let cashExpenses = 0;
    const expenseByCategory = {};

    S.state.cashbook.forEach(entry => {
      if (!inRange(entry.date)) return;
      const amt = S.num(entry.amount, 0);
      if (entry.type === 'expense') {
        expenses += amt;
        const cat = entry.category || 'Other';
        expenseByCategory[cat] = S.round2((expenseByCategory[cat] || 0) + amt);
        if ((entry.mode || 'Cash') === 'Cash') cashExpenses += amt;
      } else if (entry.type === 'cash_in') {
        cashInManual += amt;
      } else if (entry.type === 'cash_out') {
        cashOutManual += amt;
      }
    });

    const actualNetProfit = S.round2(grossProfit - expenses);
    const totalCashIn = S.round2(cashSalesCollected + cashInManual);
    const totalCashOut = S.round2(cashExpenses + cashOutManual + cashRefunds);
    const netCashFlow = S.round2(totalCashIn - totalCashOut);

    return {
      salesCount,
      grossSalesBilled: S.round2(grossSalesBilled),
      returnsTotal: S.round2(returnsTotal),
      netBilledAfterReturns,
      gstCollected: netGst,
      netRevenueExclGst,
      netCogs,
      grossProfit,
      expenses: S.round2(expenses),
      expenseByCategory,
      actualNetProfit,
      cashSalesCollected: S.round2(cashSalesCollected),
      digitalSalesCollected: S.round2(digitalSalesCollected),
      creditSalesAdded: S.round2(creditSalesAdded),
      cashInManual: S.round2(cashInManual),
      cashOutManual: S.round2(cashOutManual),
      totalCashIn,
      totalCashOut,
      netCashFlow
    };
  }

  /* ---------- 3. WARRANTY & SERIAL NUMBER MANAGER ---------- */
  function getWarrantyStatus(w, refDate = S.todayISO()) {
    if (!w) return { code: 'active', label: 'Active', daysLeft: 0 };
    if (w.status === 'claimed') return { code: 'claimed', label: 'Service / Claimed', daysLeft: 0 };
    if (w.status === 'in_stock') return { code: 'in_stock', label: 'In Stock', daysLeft: 0 };
    const expiry = w.expiryDate || S.addMonthsISO(w.purchaseDate, w.warrantyMonths || 0);
    const daysLeft = S.daysBetween(refDate, expiry);
    if (daysLeft < 0) return { code: 'expired', label: `Expired (${Math.abs(daysLeft)}d ago)`, daysLeft };
    if (daysLeft <= 30) return { code: 'expiring', label: `Expiring in ${daysLeft}d`, daysLeft };
    return { code: 'active', label: `Active (${daysLeft}d left)`, daysLeft };
  }

  function addWarrantyRecord({ itemId, itemName, brand, model, serialNumber, purchaseDate, warrantyMonths, customerName, customerPhone, invoiceNo, saleId, supplier, notes, status = 'active' }) {
    const cleanSerial = String(serialNumber || '').trim();
    const pDate = purchaseDate || S.todayISO();
    const months = Math.max(0, S.num(warrantyMonths, 12));
    const expiryDate = S.addMonthsISO(pDate, months);
    const rec = {
      id: S.uid(),
      itemId: itemId || '',
      itemName: String(itemName || '').trim(),
      brand: String(brand || '').trim(),
      model: String(model || '').trim(),
      serialNumber: cleanSerial,
      purchaseDate: pDate,
      warrantyMonths: months,
      expiryDate,
      customerName: String(customerName || '').trim(),
      customerPhone: String(customerPhone || '').trim(),
      invoiceNo: String(invoiceNo || '').trim(),
      saleId: saleId || '',
      supplier: String(supplier || '').trim(),
      notes: String(notes || '').trim(),
      status,
      claims: [],
      createdAt: new Date().toISOString()
    };
    S.state.warranties.unshift(rec);
    return rec;
  }

  /* ---------- UI RENDERERS & HANDLERS ---------- */
  let activeCreditCustomerId = null;
  let activePurchaseDetailId = null;
  let activeWarrantyFilter = 'all';

  function renderCashbook() {
    if (typeof document === 'undefined') return;
    const dateInput = document.getElementById('cashbookDateFilter');
    const selectedDate = (dateInput && dateInput.value) || S.todayISO();
    if (dateInput && !dateInput.value) dateInput.value = selectedDate;

    const entryDateEl = document.getElementById('cbDate');
    if (entryDateEl && !entryDateEl.value) entryDateEl.value = selectedDate;

    const fin = computePeriodFinancials(selectedDate, selectedDate);

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('cbSalesProfit', S.cash(fin.grossProfit));
    setTxt('cbSalesMeta', `${fin.salesCount} bills · Rev ${S.cash(fin.netRevenueExclGst)}`);
    setTxt('cbExpensesTotal', S.cash(fin.expenses));
    setTxt('cbNetProfit', S.cash(fin.actualNetProfit));
    setTxt('cbNetCash', S.cash(fin.netCashFlow));
    setTxt('cbCashBreakdown', `In ${S.cash(fin.totalCashIn)} · Out ${S.cash(fin.totalCashOut)}`);

    const netCard = document.getElementById('cbNetProfitCard');
    if (netCard) {
      netCard.classList.toggle('bad', fin.actualNetProfit < 0);
      netCard.classList.toggle('accent', fin.actualNetProfit >= 0);
    }

    const typeFilter = document.getElementById('cbTypeFilter')?.value || '';
    const showAllDates = Boolean(document.getElementById('cbShowAllDates')?.checked);
    const list = S.state.cashbook.filter(e => {
      if (!showAllDates && e.date !== selectedDate) return false;
      if (typeFilter && e.type !== typeFilter) return false;
      return true;
    });

    const listEl = document.getElementById('cashbookList');
    if (!listEl) return;
    listEl.innerHTML = list.length
      ? list.map(e => {
          const isIn = e.type === 'cash_in';
          const label = e.type === 'expense' ? 'Expense' : isIn ? 'Cash In' : 'Cash Out';
          const badgeClass = isIn ? 'ok' : e.type === 'expense' ? 'out' : 'low';
          return `
            <div class="tx-item" style="cursor:default">
              <div style="min-width:0">
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <b>${S.esc(e.category || label)}</b>
                  <span class="badge ${badgeClass}">${label}</span>
                  <span class="badge">${S.esc(e.mode || 'Cash')}</span>
                </div>
                <div class="hint">${S.esc(e.date)}${e.party ? ' · ' + S.esc(e.party) : ''}${e.note ? ' · ' + S.esc(e.note) : ''}</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex:0 0 auto">
                <b style="color:${isIn ? 'var(--green)' : 'var(--red)'}">${isIn ? '+' : '-'}${S.cash(e.amount)}</b>
                <button type="button" class="danger-soft btn-xs" data-del-cb="${e.id}" title="Delete">✕</button>
              </div>
            </div>
          `;
        }).join('')
      : `<p class="hint">No cashbook entries for ${showAllDates ? 'any date' : selectedDate}.</p>`;

    listEl.querySelectorAll('[data-del-cb]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await S.askConfirm('Delete Cashbook Entry', 'Remove this cashbook / expense entry?', 'Delete');
        if (!ok) return;
        S.state.cashbook = S.state.cashbook.filter(x => x.id !== btn.dataset.delCb);
        S.persistAll(true);
        S.toast('Entry deleted');
      };
    });
  }

  function renderCredits() {
    if (typeof document === 'undefined') return;
    const q = (document.getElementById('creditSearch')?.value || '').trim().toLowerCase();
    const filterMode = document.getElementById('creditFilter')?.value || 'all';

    let totalReceivable = 0;
    let activeDebtors = 0;
    const monthPrefix = S.todayISO().slice(0, 7);
    let collectedMonth = 0;

    S.state.credits.forEach(c => {
      const bal = getCustomerBalance(c);
      if (bal > 0) { totalReceivable += bal; activeDebtors++; }
      (c.ledger || []).forEach(l => {
        if (l.type === 'payment' && String(l.date || '').startsWith(monthPrefix)) {
          collectedMonth += S.num(l.amount, 0);
        }
      });
    });

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('creditTotalReceivable', S.cash(totalReceivable));
    setTxt('creditActiveCount', `${activeDebtors} customers with balance`);
    setTxt('creditCollectedMonth', S.cash(collectedMonth));

    const filtered = S.state.credits.filter(c => {
      const bal = getCustomerBalance(c);
      if (filterMode === 'due' && bal <= 0) return false;
      if (filterMode === 'settled' && bal > 0) return false;
      if (q) {
        const txt = [c.name, c.phone, c.address, c.gstin].join(' ').toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => getCustomerBalance(b) - getCustomerBalance(a));

    const listEl = document.getElementById('creditCustomerList');
    if (!listEl) return;
    listEl.innerHTML = filtered.length
      ? filtered.map(c => {
          const bal = getCustomerBalance(c);
          const lastTx = (c.ledger || [])[0];
          return `
            <article class="entity-card" data-credit-open="${c.id}" style="cursor:pointer">
              <div class="card-head">
                <div>
                  <h3>${S.esc(c.name)}</h3>
                  <div class="hint">${S.esc(c.phone || 'No phone')}${c.gstin ? ' · GSTIN ' + S.esc(c.gstin) : ''}</div>
                </div>
                <span class="badge ${bal > 0 ? 'out' : 'ok'}">${bal > 0 ? 'Due ' + S.cash(bal) : 'Settled'}</span>
              </div>
              <div class="hint">${(c.ledger || []).length} entries${lastTx ? ` · Last: ${lastTx.date}` : ''}</div>
              <div class="actions" style="margin-top:4px">
                <button type="button" class="primary btn-xs" data-credit-pay="${c.id}" data-no-open="1">Receive Payment</button>
                <button type="button" class="secondary btn-xs" data-credit-open="${c.id}">Ledger</button>
              </div>
            </article>
          `;
        }).join('')
      : '<div class="empty">No credit customers match. Add a customer or complete a Credit / Partial sale in POS.</div>';

    listEl.querySelectorAll('[data-credit-open]').forEach(el => {
      el.onclick = e => {
        if (e.target.closest('[data-no-open]')) return;
        openCreditDetail(el.dataset.creditOpen);
      };
    });
    listEl.querySelectorAll('[data-credit-pay]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        openCreditDetail(btn.dataset.creditPay, true);
      };
    });
  }

  function openCreditDetail(customerId, focusPayment = false) {
    const cust = S.state.credits.find(c => c.id === customerId);
    if (!cust) return;
    activeCreditCustomerId = cust.id;
    const bal = getCustomerBalance(cust);

    document.getElementById('creditDetailTitle').textContent = cust.name;
    document.getElementById('creditDetailMeta').textContent =
      `${cust.phone || 'No phone'}${cust.address ? ' · ' + cust.address : ''}${cust.gstin ? ' · GSTIN: ' + cust.gstin : ''}`;
    document.getElementById('creditDetailBalance').textContent = S.cash(bal);
    document.getElementById('creditPayDate').value = S.todayISO();
    document.getElementById('creditPayAmount').value = bal > 0 ? bal : '';

    const ledgerEl = document.getElementById('creditLedgerHistory');
    const entries = cust.ledger || [];
    ledgerEl.innerHTML = entries.length
      ? entries.map(e => {
          const isPay = e.type === 'payment' || e.type === 'return_credit';
          return `
            <div class="tl-item">
              <div class="tl-rail"><span class="tl-dot" style="background:${isPay ? 'var(--green)' : 'var(--red)'}"></span><span class="tl-line"></span></div>
              <div class="tl-body">
                <div style="display:flex;justify-content:space-between;gap:8px">
                  <b>${e.type === 'debit' ? 'Credit Bill' : e.type === 'payment' ? 'Payment Received' : e.type === 'return_credit' ? 'Return Adjustment' : 'Adjustment'} ${e.refNo ? '(' + S.esc(e.refNo) + ')' : ''}</b>
                  <b style="color:${isPay ? 'var(--green)' : 'var(--red)'}">${isPay ? '-' : '+'}${S.cash(e.amount)}</b>
                </div>
                <div class="hint">${S.esc(e.date)} · ${S.esc(e.mode || '')}${e.note ? ' · ' + S.esc(e.note) : ''}</div>
              </div>
            </div>
          `;
        }).join('')
      : '<p class="hint">No transactions yet. Opening balance: ' + S.cash(cust.openingBalance) + '</p>';

    document.getElementById('creditDetailDialog').showModal();
    if (focusPayment) setTimeout(() => document.getElementById('creditPayAmount').focus(), 60);
  }

  function renderWarranties() {
    if (typeof document === 'undefined') return;
    const today = S.todayISO();
    let activeCount = 0;
    let expiringCount = 0;
    let expiredCount = 0;

    S.state.warranties.forEach(w => {
      const st = getWarrantyStatus(w, today);
      if (st.code === 'active') activeCount++;
      else if (st.code === 'expiring') { activeCount++; expiringCount++; }
      else if (st.code === 'expired') expiredCount++;
    });

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('warActiveCount', activeCount);
    setTxt('warExpiringCount', expiringCount);
    setTxt('warExpiredCount', expiredCount);

    const q = (document.getElementById('warrantySearch')?.value || '').trim().toLowerCase();
    const list = S.state.warranties.filter(w => {
      const st = getWarrantyStatus(w, today);
      if (activeWarrantyFilter !== 'all' && st.code !== activeWarrantyFilter) return false;
      if (q) {
        const txt = [w.serialNumber, w.itemName, w.brand, w.model, w.customerName, w.customerPhone, w.invoiceNo].join(' ').toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });

    const listEl = document.getElementById('warrantyList');
    if (!listEl) return;
    listEl.innerHTML = list.length
      ? list.map(w => {
          const st = getWarrantyStatus(w, today);
          const badgeCls = st.code === 'active' ? 'ok' : st.code === 'expiring' ? 'low' : st.code === 'expired' ? 'out' : 'gold';
          return `
            <article class="entity-card">
              <div class="card-head">
                <div>
                  <h3>${S.esc(w.itemName)}</h3>
                  <div class="hint">${w.brand ? S.esc(w.brand) + ' · ' : ''}SN: <span class="mono">${S.esc(w.serialNumber || 'N/A')}</span></div>
                </div>
                <span class="badge ${badgeCls}">${S.esc(st.label)}</span>
              </div>
              <div class="detailgrid" style="margin:4px 0">
                <div class="cell"><small>Purchase Date</small><b>${S.esc(w.purchaseDate)}</b></div>
                <div class="cell"><small>Expiry (${w.warrantyMonths}m)</small><b>${S.esc(w.expiryDate)}</b></div>
              </div>
              <div class="hint">${w.customerName ? 'Customer: ' + S.esc(w.customerName) : 'Stock / Unassigned'}${w.customerPhone ? ' (' + S.esc(w.customerPhone) + ')' : ''}${w.invoiceNo ? ' · Bill: ' + S.esc(w.invoiceNo) : ''}</div>
              ${w.notes ? `<div class="hint">${S.esc(w.notes)}</div>` : ''}
              <div class="actions" style="margin-top:4px">
                <button type="button" class="secondary btn-xs" data-war-claim="${w.id}">${w.status === 'claimed' ? 'Re-activate' : 'Mark Service Claim'}</button>
                <button type="button" class="danger-soft btn-xs" data-war-del="${w.id}">Delete</button>
              </div>
            </article>
          `;
        }).join('')
      : '<div class="empty">No warranty or serial records match. Record appliance serials on sales or add one above.</div>';

    listEl.querySelectorAll('[data-war-claim]').forEach(btn => {
      btn.onclick = () => {
        const w = S.state.warranties.find(x => x.id === btn.dataset.warClaim);
        if (!w) return;
        w.status = w.status === 'claimed' ? 'active' : 'claimed';
        S.persistAll(true);
        S.toast('Warranty status updated');
      };
    });
    listEl.querySelectorAll('[data-war-del]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await S.askConfirm('Delete Warranty Record', 'Remove this serial/warranty record?', 'Delete');
        if (!ok) return;
        S.state.warranties = S.state.warranties.filter(x => x.id !== btn.dataset.warDel);
        S.persistAll(true);
        S.toast('Warranty record deleted');
      };
    });
  }

  /* ---------- 4. PURCHASES (MULTI-LINE INVOICES) ---------- */
  function createPurchaseLineElement(initial = {}) {
    const div = document.createElement('div');
    div.className = 'line-item';
    const itemOpts = S.state.items.map(x =>
      `<option value="${x.id}" ${initial.itemId === x.id ? 'selected' : ''}>${S.esc(x.name)} (Stock: ${x.quantity})</option>`
    ).join('');

    div.innerHTML = `
      <div class="line-top" style="grid-column:1/-1">
        <b>Line Item</b>
        <button type="button" class="remove-line btn-xs">Remove</button>
      </div>
      <label style="margin:0">Product
        <select class="p-item">${itemOpts || '<option value="">No products yet</option>'}</select>
      </label>
      <div class="line-grid">
        <label style="margin:0">Qty
          <input class="p-qty" type="number" min="1" step="1" value="${initial.qty || 1}">
        </label>
        <label style="margin:0">Unit Cost (₹)
          <input class="p-cost" type="number" min="0" step="0.01" value="${initial.unitCost ?? ''}">
        </label>
      </div>
    `;

    const sel = div.querySelector('.p-item');
    const costInput = div.querySelector('.p-cost');
    const syncCost = () => {
      const it = S.state.items.find(x => x.id === sel.value);
      if (it && !costInput.dataset.userEdited) costInput.value = it.buyPrice;
      updatePurchaseTotals();
    };
    sel.onchange = () => { delete costInput.dataset.userEdited; syncCost(); };
    costInput.oninput = () => { costInput.dataset.userEdited = '1'; updatePurchaseTotals(); };
    div.querySelector('.p-qty').oninput = updatePurchaseTotals;
    div.querySelector('.remove-line').onclick = () => {
      div.remove();
      updatePurchaseTotals();
    };
    if (initial.unitCost === undefined) syncCost();
    return div;
  }

  function updatePurchaseTotals() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('purchaseLines');
    if (!container) return;
    let sub = 0;
    container.querySelectorAll('.line-item').forEach(row => {
      const qty = S.num(row.querySelector('.p-qty')?.value, 0);
      const cost = S.num(row.querySelector('.p-cost')?.value, 0);
      sub += qty * cost;
    });
    const exp = S.num(document.getElementById('purchaseExpense')?.value, 0);
    document.getElementById('purchaseSubtotal').textContent = S.cash(sub);
    document.getElementById('purchaseExpenseDisplay').textContent = S.cash(exp);
    document.getElementById('purchaseTotal').textContent = S.cash(sub + exp);
  }

  function renderPurchases() {
    if (typeof document === 'undefined') return;
    const pDate = document.getElementById('purchaseDate');
    if (pDate && !pDate.value) pDate.value = S.todayISO();

    const linesEl = document.getElementById('purchaseLines');
    if (linesEl && linesEl.children.length === 0 && S.state.items.length > 0) {
      linesEl.appendChild(createPurchaseLineElement());
    } else if (linesEl) {
      // Refresh item options without losing values
      linesEl.querySelectorAll('.p-item').forEach(sel => {
        const cur = sel.value;
        sel.innerHTML = S.state.items.map(x => `<option value="${x.id}">${S.esc(x.name)} (Stock: ${x.quantity})</option>`).join('') || '<option value="">No products yet</option>';
        if (S.state.items.some(x => x.id === cur)) sel.value = cur;
      });
    }
    updatePurchaseTotals();

    const badge = document.getElementById('purchasesCountBadge');
    if (badge) badge.textContent = `${S.state.purchases.length} invoices`;

    const totalSpent = S.state.purchases.reduce((s, p) => s + S.num(p.total, 0), 0);
    const spentEl = document.getElementById('purchasesTotalSpent');
    if (spentEl) spentEl.textContent = S.cash(totalSpent);

    const q = (document.getElementById('purchaseSearch')?.value || '').trim().toLowerCase();
    const list = S.state.purchases.filter(p => {
      if (!q) return true;
      const itemsText = (p.items || []).map(i => i.name).join(' ');
      return [p.invoiceNo, p.supplier, itemsText, p.notes].join(' ').toLowerCase().includes(q);
    });

    const histEl = document.getElementById('purchasesHistoryList');
    if (!histEl) return;
    histEl.innerHTML = list.length
      ? list.map(p => {
          const stBadge = p.paymentStatus === 'paid' ? 'ok' : p.paymentStatus === 'partial' ? 'low' : 'out';
          const count = (p.items || []).reduce((s, i) => s + S.num(i.qty, 0), 0);
          return `
            <div class="tx-item" data-pur-open="${p.id}">
              <div style="min-width:0">
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <b>${S.esc(p.invoiceNo || 'Purchase')} · ${S.esc(p.supplier || 'Supplier')}</b>
                  <span class="badge ${stBadge}">${S.esc(p.paymentStatus || 'unpaid')}</span>
                </div>
                <div class="hint">${S.esc(p.date)} · ${(p.items || []).length} SKU(s), ${count} units</div>
              </div>
              <b class="gold">${S.cash(p.total)}</b>
            </div>
          `;
        }).join('')
      : '<p class="hint">No purchase invoices recorded yet.</p>';

    histEl.querySelectorAll('[data-pur-open]').forEach(el => {
      el.onclick = () => openPurchaseDetail(el.dataset.purOpen);
    });
  }

  function openPurchaseDetail(id) {
    const p = S.state.purchases.find(x => x.id === id);
    if (!p) return;
    activePurchaseDetailId = p.id;
    document.getElementById('purchaseDetailTitle').textContent = `${p.invoiceNo || 'Invoice'} · ${p.supplier || 'Supplier'}`;
    document.getElementById('purchaseDetailBody').innerHTML = `
      <div class="detailgrid">
        <div class="cell"><small>Date</small><b>${S.esc(p.date)}</b></div>
        <div class="cell"><small>Payment Status</small><b>${S.esc(p.paymentStatus)}</b></div>
        <div class="cell"><small>Subtotal</small><b>${S.cash(p.subtotal)}</b></div>
        <div class="cell"><small>Expenses</small><b>${S.cash(p.expenses)}</b></div>
      </div>
      <div class="table-wrap" style="margin-top:8px">
        <table>
          <thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Cost</th><th class="num">Total</th></tr></thead>
          <tbody>
            ${(p.items || []).map(i => `
              <tr><td>${S.esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${S.cash(i.unitCost)}</td><td class="num">${S.cash(i.lineTotal)}</td></tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div style="margin-top:10px;display:flex;justify-content:space-between"><b>Grand Total</b><b class="gold">${S.cash(p.total)}</b></div>
      ${p.notes ? `<p class="hint" style="margin-top:6px">Notes: ${S.esc(p.notes)}</p>` : ''}
    `;
    const markBtn = document.getElementById('purchaseMarkPaid');
    if (markBtn) markBtn.classList.toggle('hidden', p.paymentStatus === 'paid');
    document.getElementById('purchaseDetailDialog').showModal();
  }

  /* ---------- 5. SUPPLIERS & CATEGORIES ---------- */
  function renderSuppliers() {
    if (typeof document === 'undefined') return;
    const map = new Map();
    S.state.suppliers.forEach(s => map.set(s.name.toLowerCase(), { ...s }));
    S.state.items.forEach(x => {
      if (x.supplier && !map.has(x.supplier.trim().toLowerCase())) {
        map.set(x.supplier.trim().toLowerCase(), { id: '', name: x.supplier.trim(), business: '', contact: '', phone: '', email: '', outstanding: 0, address: '', notes: '' });
      }
    });
    const q = (document.getElementById('supplierSearch')?.value || '').trim().toLowerCase();
    const list = [...map.values()]
      .filter(s => !q || [s.name, s.business, s.contact, s.phone, s.email].join(' ').toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));

    const el = document.getElementById('supplierList');
    if (!el) return;
    el.innerHTML = list.length
      ? list.map(s => {
          const prods = S.state.items.filter(x => (x.supplier || '').trim().toLowerCase() === s.name.toLowerCase());
          const pInvoices = S.state.purchases.filter(p => (p.supplier || '').trim().toLowerCase() === s.name.toLowerCase());
          const totalSpend = pInvoices.reduce((sum, p) => sum + S.num(p.total, 0), 0);
          return `
            <article class="entity-card">
              <div class="card-head">
                <div>
                  <h3>${S.esc(s.name)}</h3>
                  ${s.business ? `<div class="hint">${S.esc(s.business)}</div>` : ''}
                </div>
                <div style="display:flex;gap:5px">
                  ${s.id ? `<button type="button" class="secondary btn-xs" data-edit-sup="${s.id}">Edit</button>` : ''}
                  ${s.id ? `<button type="button" class="danger-soft btn-xs" data-del-sup="${s.id}">✕</button>` : ''}
                </div>
              </div>
              <div class="entity-stats">
                <div class="stat-mini"><small>Products</small><b>${prods.length}</b></div>
                <div class="stat-mini"><small>Spent</small><b>${S.cash(totalSpend)}</b></div>
                <div class="stat-mini"><small>Due</small><b>${S.cash(s.outstanding || 0)}</b></div>
              </div>
              ${s.phone ? `<div class="hint">Phone: ${S.esc(s.phone)}${s.contact ? ' (' + S.esc(s.contact) + ')' : ''}</div>` : ''}
              ${s.notes ? `<div class="hint">${S.esc(s.notes)}</div>` : ''}
              <button type="button" class="secondary btn-sm" data-filter-sup="${S.esc(s.name)}">View Products</button>
            </article>
          `;
        }).join('')
      : '<div class="empty">No suppliers yet. Add a supplier above.</div>';

    el.querySelectorAll('[data-filter-sup]').forEach(btn => {
      btn.onclick = () => {
        document.getElementById('searchBox').value = btn.dataset.filterSup;
        if (global.JoyApp) global.JoyApp.navigate('inventory');
      };
    });
    el.querySelectorAll('[data-edit-sup]').forEach(btn => {
      btn.onclick = () => openSupplierModal(btn.dataset.editSup);
    });
    el.querySelectorAll('[data-del-sup]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await S.askConfirm('Delete Supplier', 'Remove this supplier from directory?', 'Delete');
        if (!ok) return;
        S.state.suppliers = S.state.suppliers.filter(s => s.id !== btn.dataset.delSup);
        S.persistAll(true);
        S.toast('Supplier deleted');
      };
    });
  }

  function openSupplierModal(id = '') {
    const form = document.getElementById('supplierForm');
    form.reset();
    document.getElementById('supplierEditId').value = id;
    const s = id ? S.state.suppliers.find(x => x.id === id) : null;
    document.getElementById('supplierFormTitle').textContent = s ? 'Edit Supplier' : 'Add Supplier';
    if (s) {
      document.getElementById('supName').value = s.name || '';
      document.getElementById('supBusiness').value = s.business || '';
      document.getElementById('supContact').value = s.contact || '';
      document.getElementById('supPhone').value = s.phone || '';
      document.getElementById('supEmail').value = s.email || '';
      document.getElementById('supOutstanding').value = s.outstanding || 0;
      document.getElementById('supAddress').value = s.address || '';
      document.getElementById('supNotes').value = s.notes || '';
    }
    document.getElementById('supplierDialog').showModal();
  }

  function renderCategories() {
    if (typeof document === 'undefined') return;
    const cats = S.getAllCategories();
    const el = document.getElementById('categoryList');
    if (!el) return;
    el.innerHTML = cats.length
      ? cats.map(c => {
          const matched = S.state.items.filter(x => (x.category || '').trim() === c);
          const units = matched.reduce((s, x) => s + S.num(x.quantity, 0), 0);
          const val = matched.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
          return `
            <article class="entity-card">
              <div class="card-head">
                <h3>${S.esc(c)}</h3>
                <button type="button" class="danger-soft btn-xs" data-del-cat="${S.esc(c)}">Remove</button>
              </div>
              <div class="hint">${matched.length} products · ${units} units · Retail ${S.cash(val)}</div>
              <button type="button" class="primary btn-sm" data-open-cat="${S.esc(c)}">View Products</button>
            </article>
          `;
        }).join('')
      : '<div class="empty">No categories yet. Add one above or assign a category on a product.</div>';

    el.querySelectorAll('[data-open-cat]').forEach(btn => {
      btn.onclick = () => {
        document.getElementById('categoryFilter').value = btn.dataset.openCat;
        if (global.JoyApp) global.JoyApp.navigate('inventory');
      };
    });
    el.querySelectorAll('[data-del-cat]').forEach(btn => {
      btn.onclick = async () => {
        const cat = btn.dataset.delCat;
        const ok = await S.askConfirm('Remove Category', `Remove "${cat}"? Products will become Uncategorized.`, 'Remove');
        if (!ok) return;
        S.state.customCategories = S.state.customCategories.filter(c => c !== cat);
        S.state.items.forEach(x => { if (x.category === cat) x.category = ''; });
        S.persistAll(true);
        S.toast('Category removed');
      };
    });
  }

  function wireModuleEvents() {
    if (typeof document === 'undefined') return;

    // Cashbook
    const cbCat = document.getElementById('cbCategory');
    if (cbCat && !cbCat.options.length) {
      cbCat.innerHTML = EXPENSE_CATEGORIES.map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
    }
    const cbForm = document.getElementById('cashbookForm');
    if (cbForm) {
      cbForm.onsubmit = e => {
        e.preventDefault();
        const amount = S.num(document.getElementById('cbAmount').value, 0);
        if (amount <= 0) return S.toast('Enter valid amount', true);
        const type = document.getElementById('cbType').value;
        const date = document.getElementById('cbDate').value || S.todayISO();
        S.state.cashbook.unshift({
          id: S.uid(),
          date,
          createdAt: new Date().toISOString(),
          type,
          category: document.getElementById('cbCategory').value,
          amount: S.round2(amount),
          mode: document.getElementById('cbMode').value,
          party: document.getElementById('cbParty').value.trim(),
          note: document.getElementById('cbNote').value.trim(),
          linkedId: ''
        });
        document.getElementById('cbAmount').value = '';
        document.getElementById('cbParty').value = '';
        document.getElementById('cbNote').value = '';
        document.getElementById('cashbookDateFilter').value = date;
        S.persistAll(true);
        S.toast('Cashbook entry saved');
      };
    }
    ['cashbookDateFilter', 'cbTypeFilter', 'cbShowAllDates'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.onchange = renderCashbook;
    });

    // Credit Ledger
    document.getElementById('addCreditCustomerBtn')?.addEventListener('click', () => {
      document.getElementById('creditCustomerForm').reset();
      document.getElementById('creditCustomerDialog').showModal();
    });
    document.getElementById('closeCreditCustomerDialog')?.addEventListener('click', () => document.getElementById('creditCustomerDialog').close());
    document.getElementById('cancelCreditCustomerBtn')?.addEventListener('click', () => document.getElementById('creditCustomerDialog').close());
    document.getElementById('creditCustomerForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = document.getElementById('ccName').value.trim();
      if (!name) return;
      S.state.credits.unshift({
        id: S.uid(),
        name,
        phone: document.getElementById('ccPhone').value.trim(),
        address: document.getElementById('ccAddress').value.trim(),
        gstin: document.getElementById('ccGstin').value.trim().toUpperCase(),
        creditLimit: S.num(document.getElementById('ccLimit').value, 0),
        openingBalance: S.num(document.getElementById('ccOpening').value, 0),
        notes: document.getElementById('ccNotes').value.trim(),
        createdAt: new Date().toISOString(),
        ledger: []
      });
      document.getElementById('creditCustomerDialog').close();
      S.persistAll(true);
      S.toast('Credit customer added');
    });

    ['creditSearch', 'creditFilter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el[id === 'creditSearch' ? 'oninput' : 'onchange'] = renderCredits;
    });

    document.getElementById('closeCreditDetail')?.addEventListener('click', () => document.getElementById('creditDetailDialog').close());
    document.getElementById('creditPayForm')?.addEventListener('submit', e => {
      e.preventDefault();
      if (!activeCreditCustomerId) return;
      const amt = S.num(document.getElementById('creditPayAmount').value, 0);
      if (amt <= 0) return S.toast('Enter valid payment amount', true);
      recordCreditPayment({
        customerId: activeCreditCustomerId,
        amount: amt,
        mode: document.getElementById('creditPayMode').value,
        date: document.getElementById('creditPayDate').value || S.todayISO(),
        note: document.getElementById('creditPayNote').value.trim(),
        postToCashbook: document.getElementById('creditPostCashbook').checked
      });
      document.getElementById('creditPayNote').value = '';
      S.persistAll(true);
      openCreditDetail(activeCreditCustomerId);
      S.toast('Payment recorded');
    });
    document.getElementById('creditShareReminder')?.addEventListener('click', async () => {
      const cust = S.state.credits.find(c => c.id === activeCreditCustomerId);
      if (!cust) return;
      const bal = getCustomerBalance(cust);
      const shop = S.state.settings.shopName || 'JOY STOCK MANAGER';
      const msg = `Hello ${cust.name}, reminder from ${shop}: your current pending credit balance is ${S.cash(bal)}. Thank you!`;
      if (navigator.share) {
        try { await navigator.share({ title: 'Payment Reminder', text: msg }); return; } catch {}
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(msg);
        S.toast('Reminder copied to clipboard');
      }
    });
    document.getElementById('creditDeleteBtn')?.addEventListener('click', async () => {
      const cust = S.state.credits.find(c => c.id === activeCreditCustomerId);
      if (!cust) return;
      const ok = await S.askConfirm('Delete Customer Ledger', `Remove "${cust.name}" and all payment history?`, 'Delete');
      if (!ok) return;
      S.state.credits = S.state.credits.filter(c => c.id !== cust.id);
      document.getElementById('creditDetailDialog').close();
      S.persistAll(true);
      S.toast('Customer ledger deleted');
    });

    // Warranty & Serial Manager
    document.getElementById('warrantyForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const selId = document.getElementById('warItemSelect')?.value || '';
      const linked = S.state.items.find(x => x.id === selId);
      const name = document.getElementById('warItemName').value.trim() || linked?.name || '';
      const serial = document.getElementById('warSerial').value.trim();
      if (!name || !serial) return S.toast('Enter product name and serial number', true);
      addWarrantyRecord({
        itemId: linked?.id || '',
        itemName: name,
        brand: document.getElementById('warBrand').value.trim() || linked?.brand || '',
        model: document.getElementById('warModel').value.trim(),
        serialNumber: serial,
        purchaseDate: document.getElementById('warPurchaseDate').value || S.todayISO(),
        warrantyMonths: S.num(document.getElementById('warMonths').value, 12),
        customerName: document.getElementById('warCustName').value.trim(),
        customerPhone: document.getElementById('warCustPhone').value.trim(),
        invoiceNo: document.getElementById('warInvoice').value.trim(),
        notes: document.getElementById('warNotes').value.trim(),
        status: document.getElementById('warCustName').value.trim() ? 'active' : 'in_stock'
      });
      e.target.reset();
      document.getElementById('warPurchaseDate').value = S.todayISO();
      document.getElementById('warMonths').value = 12;
      S.persistAll(true);
      S.toast('Warranty & serial saved');
    });
    document.getElementById('warItemSelect')?.addEventListener('change', e => {
      const it = S.state.items.find(x => x.id === e.target.value);
      if (it) {
        document.getElementById('warItemName').value = it.name;
        document.getElementById('warBrand').value = it.brand || '';
        if (it.warrantyMonths) document.getElementById('warMonths').value = it.warrantyMonths;
      }
    });
    document.getElementById('warrantySearch')?.addEventListener('input', renderWarranties);
    document.querySelectorAll('#warrantyFilterChips .chip').forEach(chip => {
      chip.onclick = () => {
        activeWarrantyFilter = chip.dataset.wfilter;
        document.querySelectorAll('#warrantyFilterChips .chip').forEach(c => c.classList.toggle('active', c === chip));
        renderWarranties();
      };
    });

    // Purchases
    document.getElementById('togglePurchaseFormBtn')?.addEventListener('click', () => {
      const form = document.getElementById('purchaseForm');
      const btn = document.getElementById('togglePurchaseFormBtn');
      const hidden = form.classList.toggle('hidden');
      btn.textContent = hidden ? 'Show' : 'Hide';
    });
    document.getElementById('addPurchaseLineBtn')?.addEventListener('click', () => {
      if (!S.state.items.length) return S.toast('Add a product first', true);
      document.getElementById('purchaseLines').appendChild(createPurchaseLineElement());
      updatePurchaseTotals();
    });
    document.getElementById('purchaseExpense')?.addEventListener('input', updatePurchaseTotals);
    document.getElementById('purchaseSearch')?.addEventListener('input', renderPurchases);

    document.getElementById('purchaseForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const rows = [...document.querySelectorAll('#purchaseLines .line-item')];
      if (!rows.length) return S.toast('Add at least one line item', true);
      const supplier = document.getElementById('purchaseSupplier').value.trim();
      const invoiceNo = document.getElementById('purchaseInvoice').value.trim() || `PINV-${String(S.state.purchases.length + 1).padStart(4, '0')}`;
      const date = document.getElementById('purchaseDate').value || S.todayISO();
      const paymentStatus = document.getElementById('purchasePayment').value;
      const expenses = S.round2(S.num(document.getElementById('purchaseExpense').value, 0));
      const notes = document.getElementById('purchaseNotes').value.trim();

      const lineItems = [];
      let subtotal = 0;
      for (const row of rows) {
        const itemId = row.querySelector('.p-item')?.value;
        const item = S.state.items.find(x => x.id === itemId);
        const qty = S.num(row.querySelector('.p-qty')?.value, 0);
        const unitCost = S.round2(S.num(row.querySelector('.p-cost')?.value, 0));
        if (!item || qty <= 0) continue;

        const prevBuy = S.num(item.buyPrice, 0);
        const beforeQty = S.num(item.quantity, 0);
        item.quantity = beforeQty + qty;
        item.locations = item.locations || { 'Main Store': beforeQty };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], 0) + qty;
        if (supplier) item.supplier = supplier;
        item.updatedAt = new Date().toISOString();

        if (prevBuy !== unitCost) {
          S.recordPriceChange({
            item,
            supplier: supplier || item.supplier,
            source: `Purchase ${invoiceNo}`,
            prevBuy,
            newBuy: unitCost,
            prevSell: item.sellPrice,
            newSell: item.sellPrice
          });
          item.buyPrice = unitCost;
        }

        S.recordStockMovement({
          item,
          type: 'purchase',
          delta: qty,
          before: beforeQty,
          after: item.quantity,
          location: 'Main Store',
          reason: `Purchase ${invoiceNo}`,
          note: supplier ? `From ${supplier}` : ''
        });

        S.recordLegacyTx({
          type: 'purchase',
          itemId: item.id,
          itemName: item.name,
          barcode: item.barcode,
          qty,
          unitPrice: unitCost,
          buyCost: unitCost * qty,
          party: supplier,
          date,
          note: invoiceNo
        });

        const lineTotal = S.round2(qty * unitCost);
        subtotal += lineTotal;
        lineItems.push({
          itemId: item.id,
          name: item.name,
          qty,
          unitCost,
          prevBuyPrice: prevBuy,
          sellPrice: item.sellPrice,
          lineTotal
        });
      }

      if (!lineItems.length) return S.toast('Select valid products and quantities', true);
      const total = S.round2(subtotal + expenses);

      S.state.purchases.unshift({
        id: S.uid(),
        invoiceNo,
        supplier: supplier || 'Supplier',
        date,
        createdAt: new Date().toISOString(),
        paymentStatus,
        paidAmount: paymentStatus === 'paid' ? total : 0,
        expenses,
        items: lineItems,
        subtotal: S.round2(subtotal),
        total,
        notes
      });

      document.getElementById('purchaseForm').reset();
      document.getElementById('purchaseDate').value = S.todayISO();
      document.getElementById('purchaseLines').innerHTML = '';
      S.persistAll(true);
      S.toast(`Purchase ${invoiceNo} saved & stock updated`);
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
      S.toast('Marked as paid');
    });

    // Suppliers & Categories
    document.getElementById('toggleSupplierFormBtn')?.addEventListener('click', () => openSupplierModal(''));
    document.getElementById('closeSupplierDialog')?.addEventListener('click', () => document.getElementById('supplierDialog').close());
    document.getElementById('cancelSupplierBtn')?.addEventListener('click', () => document.getElementById('supplierDialog').close());
    document.getElementById('supplierSearch')?.addEventListener('input', renderSuppliers);
    document.getElementById('supplierForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = document.getElementById('supName').value.trim();
      if (!name) return;
      const editId = document.getElementById('supplierEditId').value;
      const payload = {
        id: editId || S.uid(),
        name,
        business: document.getElementById('supBusiness').value.trim(),
        contact: document.getElementById('supContact').value.trim(),
        phone: document.getElementById('supPhone').value.trim(),
        email: document.getElementById('supEmail').value.trim(),
        outstanding: S.num(document.getElementById('supOutstanding').value, 0),
        address: document.getElementById('supAddress').value.trim(),
        notes: document.getElementById('supNotes').value.trim()
      };
      if (editId) S.state.suppliers = S.state.suppliers.map(s => s.id === editId ? payload : s);
      else S.state.suppliers.unshift(payload);
      document.getElementById('supplierDialog').close();
      S.persistAll(true);
      S.toast('Supplier saved');
    });

    document.getElementById('categoryForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = document.getElementById('newCategoryName').value.trim();
      if (!name) return;
      if (!S.state.customCategories.includes(name)) S.state.customCategories.push(name);
      document.getElementById('newCategoryName').value = '';
      S.persistAll(true);
      S.toast('Category added');
    });
  }

  function refreshModuleSelects() {
    if (typeof document === 'undefined') return;
    const warSel = document.getElementById('warItemSelect');
    if (warSel) {
      const cur = warSel.value;
      warSel.innerHTML = `<option value="">-- Optional: link product --</option>` +
        S.state.items.map(x => `<option value="${x.id}">${S.esc(x.name)}</option>`).join('');
      if (S.state.items.some(x => x.id === cur)) warSel.value = cur;
    }
    const custDl = document.getElementById('creditCustomerDatalist');
    if (custDl) {
      custDl.innerHTML = S.state.credits.map(c => `<option value="${S.esc(c.name)}">${S.esc(c.phone || '')}</option>`).join('');
    }
  }

  const api = {
    EXPENSE_CATEGORIES,
    getCustomerBalance,
    findOrCreateCreditCustomer,
    postCreditEntry,
    recordCreditPayment,
    computePeriodFinancials,
    getWarrantyStatus,
    addWarrantyRecord,
    renderCashbook,
    renderCredits,
    openCreditDetail,
    renderWarranties,
    renderPurchases,
    renderSuppliers,
    renderCategories,
    refreshModuleSelects,
    wireModuleEvents
  };

  global.JoyModules = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
