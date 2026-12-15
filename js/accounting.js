/* ==========================================================================
   JOY STOCK MANAGER V5 — Accounting, GST/ITC, Cash/UPI/Card/Bank Recon & Notes
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');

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

  /* ---------- PERIOD FINANCIALS, GST/ITC & CASH FLOW ---------- */
  function computePeriodFinancials(fromDate, toDate) {
    const inRange = d => (!fromDate || d >= fromDate) && (!toDate || d <= toDate);

    let grossSalesBilled = 0, gstCollected = 0, cgstCollected = 0, sgstCollected = 0, igstCollected = 0;
    let netSalesExclGst = 0, totalCogs = 0, salesCount = 0;
    let cashSales = 0, upiSales = 0, cardSales = 0, bankSales = 0, creditSalesAdded = 0;

    S.state.sales.forEach(sale => {
      if (sale.status === 'cancelled' || !inRange(sale.date)) return;
      salesCount++;
      grossSalesBilled += S.num(sale.grandTotal, 0);
      gstCollected += S.num(sale.gstTotal, 0);
      cgstCollected += S.num(sale.cgstTotal, 0);
      sgstCollected += S.num(sale.sgstTotal, 0);
      igstCollected += S.num(sale.igstTotal, 0);
      netSalesExclGst += S.num(sale.taxableTotal, sale.grandTotal);
      totalCogs += S.num(sale.totalCost, 0);

      if (sale.splitPayments) {
        cashSales += S.num(sale.splitPayments.cash, 0);
        upiSales += S.num(sale.splitPayments.upi, 0);
        cardSales += S.num(sale.splitPayments.card, 0);
        bankSales += S.num(sale.splitPayments.bank, 0);
      } else {
        const paid = S.num(sale.paidAmount, 0);
        if (sale.paymentMode === 'cash' || sale.paymentMode === 'partial') cashSales += paid;
        else if (sale.paymentMode === 'upi') upiSales += paid;
        else if (sale.paymentMode === 'card') cardSales += paid;
        else if (sale.paymentMode === 'bank') bankSales += paid;
      }
      creditSalesAdded += S.num(sale.balanceDue, 0);
    });

    let returnsTotal = 0, returnsGst = 0, returnsCogs = 0, cashRefunds = 0, upiRefunds = 0, cardRefunds = 0, bankRefunds = 0;
    S.state.salesReturns.forEach(ret => {
      if (!inRange(ret.date)) return;
      returnsTotal += S.num(ret.totalRefund, 0);
      (ret.items || []).forEach(ri => {
        returnsGst += S.num(ri.gstRefund, 0);
        const orig = S.state.items.find(x => x.id === ri.itemId);
        returnsCogs += S.num(ri.buyPrice, orig?.buyPrice || 0) * S.num(ri.qty, 0);
      });
      if (ret.refundMode === 'cash') cashRefunds += S.num(ret.totalRefund, 0);
      else if (ret.refundMode === 'upi') upiRefunds += S.num(ret.totalRefund, 0);
      else if (ret.refundMode === 'card') cardRefunds += S.num(ret.totalRefund, 0);
      else if (ret.refundMode === 'bank') bankRefunds += S.num(ret.totalRefund, 0);
    });

    // Purchase GST & Input Tax Credit (ITC)
    let purchaseCount = 0, purchaseSubtotal = 0, purchaseGstTotal = 0, itcEligibleTotal = 0, purchaseTotalSpent = 0;
    S.state.purchases.forEach(p => {
      if (!inRange(p.date)) return;
      purchaseCount++;
      purchaseSubtotal += S.num(p.taxableTotal, S.num(p.subtotal, 0));
      purchaseGstTotal += S.num(p.gstTotal, 0);
      itcEligibleTotal += S.num(p.itcEligibleAmount, 0);
      purchaseTotalSpent += S.num(p.total, 0);
    });

    // Credit & Debit notes impact
    let creditNotesTotal = 0, debitNotesTotal = 0, creditNotesGst = 0, debitNotesGst = 0;
    S.state.notes.forEach(n => {
      if (!inRange(n.date)) return;
      if (n.noteType === 'credit_note') {
        creditNotesTotal += S.num(n.amount, 0);
        creditNotesGst += S.num(n.gstAmount, 0);
      }
      if (n.noteType === 'debit_note') {
        debitNotesTotal += S.num(n.amount, 0);
        debitNotesGst += S.num(n.gstAmount, 0);
      }
    });

    const netBilledAfterReturns = S.round2(grossSalesBilled - returnsTotal - creditNotesTotal);
    const netOutputGst = S.round2(Math.max(0, gstCollected - returnsGst - creditNotesGst));
    const netItc = S.round2(Math.max(0, itcEligibleTotal - debitNotesGst));
    const netGstPayable = S.round2(Math.max(0, netOutputGst - netItc));
    const netRevenueExclGst = S.round2(netSalesExclGst - (returnsTotal - returnsGst) - (creditNotesTotal - creditNotesGst));
    const netCogs = S.round2(Math.max(0, totalCogs - returnsCogs));
    const grossProfit = S.round2(netRevenueExclGst - netCogs);

    let expenses = 0, cashInManual = 0, cashOutManual = 0, cashExpenses = 0, upiIn = 0, cardIn = 0, bankIn = 0;
    const expenseByCategory = {};

    S.state.cashbook.forEach(e => {
      if (!inRange(e.date)) return;
      const amt = S.num(e.amount, 0);
      if (e.type === 'expense') {
        expenses += amt;
        const cat = e.category || 'Other';
        expenseByCategory[cat] = S.round2((expenseByCategory[cat] || 0) + amt);
        if ((e.mode || 'Cash') === 'Cash') cashExpenses += amt;
      } else if (e.type === 'cash_in') {
        if ((e.mode || 'Cash') === 'Cash') cashInManual += amt;
        else if (e.mode === 'UPI') upiIn += amt;
        else if (e.mode === 'Card') cardIn += amt;
        else bankIn += amt;
      } else if (e.type === 'cash_out') {
        if ((e.mode || 'Cash') === 'Cash') cashOutManual += amt;
      }
    });

    const actualNetProfit = S.round2(grossProfit - expenses);
    const totalCashIn = S.round2(cashSales + cashInManual);
    const totalCashOut = S.round2(cashExpenses + cashOutManual + cashRefunds);
    const netCashFlow = S.round2(totalCashIn - totalCashOut);
    const upiTotal = S.round2(Math.max(0, upiSales + upiIn - upiRefunds));
    const cardTotal = S.round2(Math.max(0, cardSales + cardIn - cardRefunds));
    const bankTotal = S.round2(Math.max(0, bankSales + bankIn - bankRefunds));
    const totalMoneyReceived = S.round2(totalCashIn + upiTotal + cardTotal + bankTotal);

    return {
      salesCount,
      grossSalesBilled: S.round2(grossSalesBilled),
      returnsTotal: S.round2(returnsTotal),
      creditNotesTotal: S.round2(creditNotesTotal),
      debitNotesTotal: S.round2(debitNotesTotal),
      netBilledAfterReturns,
      gstCollected: netOutputGst,
      cgstCollected: S.round2(cgstCollected),
      sgstCollected: S.round2(sgstCollected),
      igstCollected: S.round2(igstCollected),
      purchaseCount,
      purchaseSubtotal: S.round2(purchaseSubtotal),
      purchaseGstTotal: S.round2(purchaseGstTotal),
      itcEligibleTotal: netItc,
      netGstPayable,
      purchaseTotalSpent: S.round2(purchaseTotalSpent),
      netRevenueExclGst,
      netCogs,
      grossProfit,
      expenses: S.round2(expenses),
      expenseByCategory,
      actualNetProfit,
      cashSales: S.round2(cashSales),
      upiTotal,
      cardTotal,
      bankTotal,
      totalMoneyReceived,
      creditSalesAdded: S.round2(creditSalesAdded),
      totalCashIn,
      totalCashOut,
      netCashFlow
    };
  }

  /* ---------- CREDIT / DEBIT NOTES & FINANCIAL YEAR CLOSING ---------- */
  function issueAccountingNote({ noteType, partyName, refInvoice, amount, gstAmount = 0, reason, date = S.todayISO(), adjustPartyLedger = false }) {
    if (S.isDateInClosedFY(date)) return { ok: false, error: 'Selected date falls in a closed financial year.' };
    const prefix = noteType === 'credit_note' ? 'CN-' : noteType === 'debit_note' ? 'DN-' : 'QT-';
    const refNo = `${prefix}${String(S.state.notes.length + 1).padStart(4, '0')}`;
    const amt = S.round2(S.num(amount, 0));
    const cleanParty = C.sanitizeText(partyName || 'Party', 80);
    const note = {
      id: S.uid(),
      noteType,
      refNo,
      date,
      partyName: cleanParty,
      refInvoice: C.sanitizeText(refInvoice || '', 40),
      amount: amt,
      gstAmount: S.round2(S.num(gstAmount, 0)),
      reason: C.sanitizeText(reason || '', 200),
      createdAt: new Date().toISOString()
    };
    S.state.notes.unshift(note);

    if (adjustPartyLedger && amt > 0) {
      if (noteType === 'credit_note' && global.JoyCrm) {
        global.JoyCrm.postCreditEntry({
          customerName: cleanParty,
          type: 'return_credit',
          amount: amt,
          mode: 'Credit Note',
          refNo,
          date,
          note: note.reason || `Credit Note ${refNo}`
        });
      } else if (noteType === 'debit_note') {
        const sup = S.state.suppliers.find(s => s.name.toLowerCase() === cleanParty.toLowerCase());
        if (sup) {
          sup.outstanding = S.round2(Math.max(0, S.num(sup.outstanding, 0) - amt));
        }
      }
    }

    S.logAudit({ category: 'accounting', action: `${noteType.toUpperCase()}_ISSUED`, detail: `${refNo} (${S.cash(note.amount)})`, targetId: note.id });
    S.persistAll(true);
    return { ok: true, note };
  }

  function closeFinancialYear(fyEndDate) {
    if (!S.hasPermission('manageBackups')) return { ok: false, error: 'Owner/Manager permission required.' };
    if (!fyEndDate || fyEndDate <= (S.state.settings.fyClosedUntil || '')) {
      return { ok: false, error: 'Select a valid FY closing date after any previous closing.' };
    }
    const fin = computePeriodFinancials('', fyEndDate);
    S.state.fyClosings.unshift({
      id: S.uid(),
      closedUntil: fyEndDate,
      closedAt: new Date().toISOString(),
      summary: {
        netRevenue: fin.netRevenueExclGst,
        grossProfit: fin.grossProfit,
        expenses: fin.expenses,
        actualNetProfit: fin.actualNetProfit
      }
    });
    S.state.settings.fyClosedUntil = fyEndDate;
    S.logAudit({ category: 'accounting', action: 'FY_CLOSED', detail: `Books locked through ${fyEndDate}`, severity: 'warn' });
    S.persistAll(true);
    return { ok: true };
  }

  /* ---------- RENDER CASHBOOK & RECONCILIATION ---------- */
  function renderCashbook() {
    if (typeof document === 'undefined') return;
    const dateInput = document.getElementById('cashbookDateFilter');
    const selectedDate = (dateInput && dateInput.value) || S.todayISO();
    if (dateInput && !dateInput.value) dateInput.value = selectedDate;
    const cbDate = document.getElementById('cbDate');
    if (cbDate && !cbDate.value) cbDate.value = selectedDate;

    const fin = computePeriodFinancials(selectedDate, selectedDate);
    const setT = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setT('cbSalesProfit', S.cash(fin.grossProfit));
    setT('cbSalesMeta', `${fin.salesCount} bills · Rev ${S.cash(fin.netRevenueExclGst)}`);
    setT('cbExpensesTotal', S.cash(fin.expenses));
    setT('cbNetProfit', S.cash(fin.actualNetProfit));
    setT('cbNetCash', S.cash(fin.netCashFlow));
    setT('cbCashBreakdown', `Cash ${S.cash(fin.totalCashIn)} in / ${S.cash(fin.totalCashOut)} out`);

    // Drawer reconciliation readout
    const openingFloat = S.num(document.getElementById('reconOpeningCash')?.value, 0);
    setT('reconExpectedCash', S.cash(openingFloat + fin.netCashFlow));
    setT('reconExpectedUpi', S.cash(fin.upiTotal));
    setT('reconExpectedCard', S.cash(fin.cardTotal));
    setT('reconExpectedBank', S.cash(fin.bankTotal));

    const reconHist = document.getElementById('reconciliationHistoryList');
    if (reconHist) {
      reconHist.innerHTML = S.state.reconciliations.length
        ? S.state.reconciliations.slice(0, 8).map(r => `
            <div class="tx-item" style="cursor:default">
              <div><b>${S.esc(r.date)} · Expected ${S.cash(r.expected)} · Counted ${S.cash(r.counted)}</b><div class="hint">UPI ${S.cash(r.upi)} · Card ${S.cash(r.card)} · Bank ${S.cash(r.bank)}</div></div>
              <span class="badge ${r.diff === 0 ? 'ok' : 'low'}">${r.diff === 0 ? 'Exact' : (r.diff > 0 ? '+' : '') + S.cash(r.diff)}</span>
            </div>
          `).join('')
        : '<p class="hint">No drawer reconciliations saved yet.</p>';
    }

    const netCard = document.getElementById('cbNetProfitCard');
    if (netCard) {
      netCard.classList.toggle('bad', fin.actualNetProfit < 0);
      netCard.classList.toggle('accent', fin.actualNetProfit >= 0);
    }

    const typeFilter = document.getElementById('cbTypeFilter')?.value || '';
    const showAll = Boolean(document.getElementById('cbShowAllDates')?.checked);
    const list = S.state.cashbook.filter(e => {
      if (!showAll && e.date !== selectedDate) return false;
      if (typeFilter && e.type !== typeFilter) return false;
      return true;
    });

    const listEl = document.getElementById('cashbookList');
    if (listEl) {
      listEl.innerHTML = list.length
        ? list.map(e => {
            const isIn = e.type === 'cash_in';
            const label = e.type === 'expense' ? 'Expense' : isIn ? 'Cash In' : 'Cash Out';
            const badgeCls = isIn ? 'ok' : e.type === 'expense' ? 'out' : 'low';
            return `
              <div class="tx-item" style="cursor:default">
                <div style="min-width:0">
                  <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
                    <b>${S.esc(e.category || label)}</b>
                    <span class="badge ${badgeCls}">${label}</span>
                    <span class="badge">${S.esc(e.mode || 'Cash')}</span>
                    ${e.recurring ? '<span class="badge gold">Recurring</span>' : ''}
                  </div>
                  <div class="hint">${S.esc(e.date)}${e.party ? ' · ' + S.esc(e.party) : ''}${e.note ? ' · ' + S.esc(e.note) : ''}</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex:0 0 auto">
                  <b style="color:${isIn ? 'var(--green)' : 'var(--red)'}">${isIn ? '+' : '-'}${S.cash(e.amount)}</b>
                  <button type="button" class="danger-soft btn-xs" data-del-cb="${e.id}">✕</button>
                </div>
              </div>
            `;
          }).join('')
        : `<p class="hint">No entries for ${showAll ? 'any date' : selectedDate}.</p>`;

      listEl.querySelectorAll('[data-del-cb]').forEach(btn => {
        btn.onclick = async () => {
          const item = S.state.cashbook.find(x => x.id === btn.dataset.delCb);
          if (item && S.isDateInClosedFY(item.date)) return S.toast('Cannot delete entries in a closed financial year', true);
          if (!await S.askConfirm('Delete Entry', 'Remove this cashbook entry?', 'Delete')) return;
          S.state.cashbook = S.state.cashbook.filter(x => x.id !== btn.dataset.delCb);
          S.logAudit({ category: 'accounting', action: 'CASHBOOK_DELETED', targetId: btn.dataset.delCb, severity: 'warn' });
          S.persistAll(true);
        };
      });
    }

    const notesEl = document.getElementById('accountingNotesList');
    if (notesEl) {
      notesEl.innerHTML = S.state.notes.filter(n => n.noteType === 'credit_note' || n.noteType === 'debit_note').length
        ? S.state.notes.filter(n => n.noteType === 'credit_note' || n.noteType === 'debit_note').slice(0, 15).map(n => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(n.refNo)} · ${S.esc(n.partyName)}</b>
                <div class="hint">${n.date} · ${S.esc(n.noteType.replace('_', ' ').toUpperCase())} ${n.gstAmount ? `· GST ${S.cash(n.gstAmount)}` : ''}${n.refInvoice ? ' · Ref ' + S.esc(n.refInvoice) : ''}</div>
              </div>
              <b class="gold">${S.cash(n.amount)}</b>
            </div>
          `).join('')
        : '<p class="hint">No credit or debit notes issued.</p>';
    }
  }

  function wireAccountingEvents() {
    if (typeof document === 'undefined') return;
    const cbCat = document.getElementById('cbCategory');
    if (cbCat && !cbCat.options.length) {
      cbCat.innerHTML = EXPENSE_CATEGORIES.map(c => `<option value="${S.esc(c)}">${S.esc(c)}</option>`).join('');
    }
    document.getElementById('cashbookForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const date = document.getElementById('cbDate').value || S.todayISO();
      if (S.isDateInClosedFY(date)) return S.toast('Date is inside closed financial year!', true);
      const amount = S.num(document.getElementById('cbAmount').value, 0);
      if (amount <= 0) return S.toast('Enter valid amount', true);
      S.state.cashbook.unshift({
        id: S.uid(),
        date,
        createdAt: new Date().toISOString(),
        type: document.getElementById('cbType').value,
        category: document.getElementById('cbCategory').value,
        amount: S.round2(amount),
        mode: document.getElementById('cbMode').value,
        party: C.sanitizeText(document.getElementById('cbParty').value, 80),
        note: C.sanitizeText(document.getElementById('cbNote').value, 200),
        recurring: Boolean(document.getElementById('cbRecurring')?.checked),
        approved: true
      });
      document.getElementById('cbAmount').value = '';
      document.getElementById('cbParty').value = '';
      document.getElementById('cbNote').value = '';
      document.getElementById('cashbookDateFilter').value = date;
      S.persistAll(true);
      S.toast('Cashbook entry saved');
    });

    ['cashbookDateFilter', 'cbTypeFilter', 'cbShowAllDates', 'reconOpeningCash'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el[id === 'reconOpeningCash' ? 'oninput' : 'onchange'] = renderCashbook;
    });

    document.getElementById('reconVerifyBtn')?.addEventListener('click', () => {
      const d = document.getElementById('cashbookDateFilter').value || S.todayISO();
      const fin = computePeriodFinancials(d, d);
      const opening = S.num(document.getElementById('reconOpeningCash')?.value, 0);
      const expected = S.round2(opening + fin.netCashFlow);
      const counted = S.num(document.getElementById('reconCountedCash').value, 0);
      const diff = S.round2(counted - expected);
      const msg = diff === 0 ? 'Cash drawer matches exactly (₹0 variance)!' : `Cash variance: ${diff > 0 ? '+' : ''}${S.cash(diff)}`;
      document.getElementById('reconResult').textContent = msg;
      S.state.reconciliations.unshift({
        id: S.uid(), date: d, createdAt: new Date().toISOString(),
        opening, expected, counted, diff,
        upi: fin.upiTotal, card: fin.cardTotal, bank: fin.bankTotal
      });
      if (S.state.reconciliations.length > 90) S.state.reconciliations.length = 90;
      S.logAudit({ category: 'accounting', action: 'DRAWER_RECONCILED', detail: `${d}: ${msg}` });
      S.persistAll(true);
      S.toast(diff === 0 ? 'Drawer balanced!' : 'Reconciliation saved with variance');
    });

    document.getElementById('issueNoteForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const res = issueAccountingNote({
        noteType: document.getElementById('noteTypeSelect').value,
        partyName: document.getElementById('noteParty').value,
        refInvoice: document.getElementById('noteRefInvoice').value,
        amount: S.num(document.getElementById('noteAmount').value, 0),
        gstAmount: S.num(document.getElementById('noteGstAmount')?.value, 0),
        reason: document.getElementById('noteReason').value,
        date: document.getElementById('noteDate').value || S.todayISO(),
        adjustPartyLedger: Boolean(document.getElementById('noteAdjustLedger')?.checked)
      });
      if (!res.ok) return S.toast(res.error, true);
      e.target.reset();
      S.toast(`${res.note.refNo} issued`);
    });

    document.getElementById('closeFyBtn')?.addEventListener('click', async () => {
      const d = document.getElementById('closeFyDate').value;
      if (!d) return S.toast('Choose FY closing date', true);
      if (!await S.askConfirm('Close Financial Year', `Lock all accounting records up to ${d}? Locked bills and cashbook entries cannot be modified afterward.`, 'Lock Period')) return;
      const res = closeFinancialYear(d);
      if (!res.ok) return S.toast(res.error, true);
      S.toast(`Financial year closed through ${d}`);
    });
  }

  const api = {
    EXPENSE_CATEGORIES,
    computePeriodFinancials,
    issueAccountingNote,
    closeFinancialYear,
    renderCashbook,
    wireAccountingEvents
  };

  global.JoyAccounting = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
