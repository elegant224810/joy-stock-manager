/* ==========================================================================
   JOY STOCK MANAGER V4 — Customer & Supplier CRM, PO/GRN, Warranty & Service
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');

  let activeCreditCustomerId = null;
  let activeWarrantyFilter = 'all';

  /* ---------- 1. CUSTOMER CRM, LOYALTY & UDHAR ---------- */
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

  function getCustomerLifetimeSpend(cust) {
    if (!cust) return 0;
    return S.round2(
      S.state.sales
        .filter(s => s.status !== 'cancelled' && (s.customerId === cust.id || (cust.phone && s.customerPhone === cust.phone) || s.customerName?.toLowerCase() === cust.name?.toLowerCase()))
        .reduce((sum, s) => sum + S.num(s.grandTotal, 0), 0)
    );
  }

  function findOrCreateCreditCustomer({ customerId, name, phone, address, gstin, group = 'Retail' }) {
    let cust = customerId ? S.state.credits.find(c => c.id === customerId) : null;
    const cleanPhone = C.sanitizeText(phone || '', 24);
    const cleanName = C.sanitizeText(name || '', 80);
    if (!cust && cleanPhone) cust = S.state.credits.find(c => String(c.phone || '').trim() === cleanPhone);
    if (!cust && cleanName) cust = S.state.credits.find(c => c.name.trim().toLowerCase() === cleanName.toLowerCase());

    if (!cust) {
      cust = {
        id: S.uid(),
        name: cleanName || 'Credit Customer',
        phone: cleanPhone,
        address: C.sanitizeText(address || '', 240),
        gstin: C.sanitizeText(gstin || '', 15).toUpperCase(),
        group: group || 'Retail',
        loyaltyPoints: 0,
        creditLimit: 0,
        openingBalance: 0,
        notes: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ledger: []
      };
      S.state.credits.unshift(cust);
    } else {
      if (cleanPhone && !cust.phone) cust.phone = cleanPhone;
      if (address && !cust.address) cust.address = C.sanitizeText(address, 240);
      if (gstin && !cust.gstin) cust.gstin = C.sanitizeText(gstin, 15).toUpperCase();
      cust.updatedAt = new Date().toISOString();
    }
    return cust;
  }

  function postCreditEntry({ customerId, customerName, customerPhone, customerAddress, customerGstin, type, amount, mode, refNo, saleId, date, note }) {
    const amt = S.round2(S.num(amount, 0));
    if (amt <= 0) return null;
    const cust = findOrCreateCreditCustomer({ customerId, name: customerName, phone: customerPhone, address: customerAddress, gstin: customerGstin });
    const entry = {
      id: S.uid(),
      date: date || S.todayISO(),
      createdAt: new Date().toISOString(),
      type,
      amount: amt,
      mode: mode || 'Credit Bill',
      refNo: refNo || '',
      saleId: saleId || '',
      note: C.sanitizeText(note || '', 200)
    };
    cust.ledger = cust.ledger || [];
    cust.ledger.unshift(entry);
    cust.updatedAt = new Date().toISOString();
    return { customer: cust, entry };
  }

  function awardLoyaltyPoints(customerId, billTotal, redeemPoints = 0) {
    const cust = S.state.credits.find(c => c.id === customerId);
    if (!cust) return;
    const earned = Math.floor(S.num(billTotal, 0) / 100); // 1 pt per Rs.100
    cust.loyaltyPoints = Math.max(0, S.num(cust.loyaltyPoints, 0) - S.num(redeemPoints, 0) + earned);
    cust.updatedAt = new Date().toISOString();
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
      note: C.sanitizeText(note || `Payment received (${mode})`, 200)
    };
    cust.ledger = cust.ledger || [];
    cust.ledger.unshift(entry);
    cust.updatedAt = new Date().toISOString();

    S.state.payments.unshift({
      id: S.uid(), partyType: 'customer', partyId: cust.id, partyName: cust.name,
      date, amount: amt, mode, direction: 'in', note: entry.note
    });

    if (postToCashbook) {
      S.state.cashbook.unshift({
        id: S.uid(), date, createdAt: new Date().toISOString(),
        type: 'cash_in', category: 'Customer Receipt', amount: amt, mode,
        party: cust.name, note: entry.note, linkedId: entry.id, approved: true
      });
    }
    S.logAudit({ category: 'crm', action: 'CUSTOMER_PAYMENT', detail: `${cust.name} paid ${S.cash(amt)} (${mode})`, targetId: cust.id });
    return entry;
  }

  /* ---------- 2. SUPPLIER CRM, PURCHASE ORDERS (PO) & GRN ---------- */
  function adjustSupplierPayable(supplierName, delta, supplierId = '') {
    const d = S.round2(S.num(delta, 0));
    if (!d) return;
    let sup = supplierId ? S.state.suppliers.find(s => s.id === supplierId) : null;
    if (!sup && supplierName) {
      sup = S.state.suppliers.find(s => s.name.trim().toLowerCase() === String(supplierName).trim().toLowerCase());
    }
    if (!sup && supplierName) {
      sup = { id: S.uid(), name: C.sanitizeText(supplierName, 80), business: '', contact: '', phone: '', email: '', gstin: '', outstanding: 0, address: '', notes: '', paymentHistory: [] };
      S.state.suppliers.unshift(sup);
    }
    if (sup) {
      sup.outstanding = S.round2(Math.max(0, S.num(sup.outstanding, 0) + d));
    }
    return sup;
  }

  function createPurchaseOrder({ supplierName, expectedDate, items, notes }) {
    const poNo = `PO-${String(S.state.purchaseOrders.length + 1).padStart(4, '0')}`;
    const total = S.round2((items || []).reduce((s, l) => s + S.num(l.qty, 0) * S.num(l.unitCost, 0), 0));
    const po = {
      id: S.uid(),
      poNo,
      supplier: C.sanitizeText(supplierName || 'Supplier', 80),
      date: S.todayISO(),
      expectedDate: expectedDate || S.todayISO(),
      items: items || [],
      total,
      status: 'pending', // 'pending' | 'received' | 'cancelled'
      notes: C.sanitizeText(notes || '', 200),
      createdAt: new Date().toISOString()
    };
    S.state.purchaseOrders.unshift(po);
    S.logAudit({ category: 'crm', action: 'PO_CREATED', detail: `${poNo} for ${po.supplier} (${S.cash(total)})`, targetId: po.id });
    return po;
  }

  function convertPoToGrn(poId) {
    const po = S.state.purchaseOrders.find(p => p.id === poId);
    if (!po || po.status !== 'pending') return { ok: false, error: 'PO not pending' };
    const grnNo = `GRN-${String(S.state.purchases.length + 1).padStart(4, '0')}`;
    const today = S.todayISO();
    const lines = [];
    let subtotal = 0, gstTotal = 0, itcTotal = 0;

    for (const l of (po.items || [])) {
      const item = S.state.items.find(x => x.id === l.itemId);
      if (!item || l.qty <= 0) continue;
      const before = S.num(item.quantity, 0);
      const prevBuy = S.num(item.buyPrice, 0);
      const qty = S.round3(S.num(l.qty, 0));
      const unitCost = S.round2(S.num(l.unitCost, prevBuy));
      const gstRate = S.num(l.gstRate, item.purchaseGstRate ?? item.gstRate ?? 18);
      item.quantity = S.round3(before + qty);
      item.locations = item.locations || { 'Main Store': before };
      item.locations['Main Store'] = S.round3(S.num(item.locations['Main Store'], before) + qty);
      if (prevBuy !== unitCost) {
        S.recordPriceChange({ item, supplier: po.supplier, source: `GRN ${grnNo}`, prevBuy, newBuy: unitCost, prevSell: item.sellPrice, newSell: item.sellPrice });
        item.buyPrice = unitCost;
      }
      S.recordStockMovement({ item, type: 'purchase', delta: qty, before, after: item.quantity, reason: `GRN ${grnNo} (from ${po.poNo})` });
      const taxable = S.round2(qty * unitCost);
      const lineGst = S.round2((taxable * gstRate) / 100);
      const lineTotal = S.round2(taxable + lineGst);
      subtotal = S.round2(subtotal + taxable);
      gstTotal = S.round2(gstTotal + lineGst);
      if (item.itcEligible !== false) itcTotal = S.round2(itcTotal + lineGst);
      lines.push({ itemId: item.id, name: item.name, hsn: item.hsn || '', qty, unitCost, prevBuyPrice: prevBuy, gstRate, taxableAmount: taxable, gstAmount: lineGst, itcEligible: item.itcEligible !== false, lineTotal });
    }

    const cgstTotal = S.round2(gstTotal / 2);
    const sgstTotal = S.round2(gstTotal - cgstTotal);
    const grandTotal = S.round2(subtotal + gstTotal);
    const purchase = {
      id: S.uid(), invoiceNo: grnNo, poRef: po.poNo, supplier: po.supplier, date: today,
      createdAt: new Date().toISOString(), paymentStatus: 'unpaid', paidAmount: 0,
      supplyType: 'intra', expenses: 0, items: lines, subtotal, taxableTotal: subtotal,
      cgstTotal, sgstTotal, igstTotal: 0, gstTotal, itcEligibleAmount: itcTotal,
      total: grandTotal, notes: `Received against ${po.poNo}`
    };
    S.state.purchases.unshift(purchase);
    adjustSupplierPayable(po.supplier, grandTotal);
    po.status = 'received';
    po.grnNo = grnNo;
    S.logAudit({ category: 'crm', action: 'GRN_RECEIVED', detail: `${grnNo} converted from ${po.poNo}`, targetId: purchase.id });
    S.persistAll(true);
    return { ok: true, purchase };
  }

  function deleteSupplier(supplierId = '', supplierName = '') {
    const cleanName = String(supplierName || '').trim().toLowerCase();
    const target = supplierId ? S.state.suppliers.find(s => s.id === supplierId) : S.state.suppliers.find(s => s.name.trim().toLowerCase() === cleanName);
    const label = target?.name || supplierName || 'Supplier';
    if (!target && !cleanName) return false;

    if (target) {
      S.state.suppliers = S.state.suppliers.filter(s => s.id !== target.id);
    }
    const matchName = (target?.name || supplierName || '').trim().toLowerCase();
    S.state.items.forEach(x => {
      if ((supplierId && x.supplierId === supplierId) || (matchName && String(x.supplier || '').trim().toLowerCase() === matchName)) {
        x.supplierId = '';
        x.supplier = '';
      }
    });
    S.logAudit({ category: 'crm', action: 'SUPPLIER_DELETED', detail: label, targetId: supplierId || '', severity: 'warn' });
    S.persistAll(true);
    return true;
  }

  function recordSupplierPayment(supplierId, amount, mode = 'Bank', note = '') {
    const sup = S.state.suppliers.find(s => s.id === supplierId);
    if (!sup) return false;
    const amt = S.round2(S.num(amount, 0));
    if (amt <= 0) return false;
    sup.outstanding = S.round2(Math.max(0, S.num(sup.outstanding, 0) - amt));
    sup.paymentHistory = sup.paymentHistory || [];
    sup.paymentHistory.unshift({ id: S.uid(), date: S.todayISO(), amount: amt, mode, note: C.sanitizeText(note, 150) });
    S.state.payments.unshift({ id: S.uid(), partyType: 'supplier', partyId: sup.id, partyName: sup.name, date: S.todayISO(), amount: amt, mode, direction: 'out', note });
    S.state.cashbook.unshift({ id: S.uid(), date: S.todayISO(), createdAt: new Date().toISOString(), type: 'cash_out', category: 'Supplier Payment', amount: amt, mode, party: sup.name, note: note || `Paid ${sup.name}`, approved: true });
    S.logAudit({ category: 'crm', action: 'SUPPLIER_PAYMENT', detail: `Paid ${sup.name} ${S.cash(amt)}`, targetId: sup.id });
    S.persistAll(true);
    return true;
  }

  /* ---------- 3. WARRANTY & SERVICE REPAIR MANAGER ---------- */
  function getWarrantyStatus(w, refDate = S.todayISO()) {
    if (!w) return { code: 'active', label: 'Active', daysLeft: 0 };
    if (w.repairStatus === 'in_service' || w.status === 'claimed') return { code: 'claimed', label: `Service (${w.repairStatus || 'Claimed'})`, daysLeft: 0 };
    if (w.status === 'in_stock') return { code: 'in_stock', label: 'In Stock', daysLeft: 0 };
    const expiry = w.expiryDate || S.addMonthsISO(w.purchaseDate, w.warrantyMonths || 0);
    const daysLeft = S.daysBetween(refDate, expiry);
    if (daysLeft < 0) return { code: 'expired', label: `Expired (${Math.abs(daysLeft)}d ago)`, daysLeft };
    if (daysLeft <= 30) return { code: 'expiring', label: `Expiring in ${daysLeft}d`, daysLeft };
    return { code: 'active', label: `Active (${daysLeft}d left)`, daysLeft };
  }

  function addWarrantyRecord({ itemId, itemName, brand, model, serialNumber, purchaseDate, warrantyMonths, customerName, customerPhone, invoiceNo, saleId, supplier, installCharge = 0, serviceCharge = 0, notes = '', status = 'active' }) {
    const pDate = purchaseDate || S.todayISO();
    const months = Math.max(0, S.num(warrantyMonths, 12));
    const rec = {
      id: S.uid(),
      itemId: itemId || '',
      itemName: C.sanitizeText(itemName || '', 120),
      brand: C.sanitizeText(brand || '', 60),
      model: C.sanitizeText(model || '', 60),
      serialNumber: C.sanitizeText(serialNumber || '', 64),
      purchaseDate: pDate,
      warrantyMonths: months,
      expiryDate: S.addMonthsISO(pDate, months),
      customerName: C.sanitizeText(customerName || '', 80),
      customerPhone: C.sanitizeText(customerPhone || '', 24),
      invoiceNo: C.sanitizeText(invoiceNo || '', 40),
      saleId: saleId || '',
      supplier: C.sanitizeText(supplier || '', 80),
      installCharge: S.round2(S.num(installCharge, 0)),
      serviceCharge: S.round2(S.num(serviceCharge, 0)),
      repairStatus: 'none', // 'none' | 'pending' | 'in_service' | 'resolved'
      notes: C.sanitizeText(notes || '', 250),
      status,
      claims: [],
      createdAt: new Date().toISOString()
    };
    S.state.warranties.unshift(rec);
    return rec;
  }

  function addServiceClaim(warrantyId, { issue, resolution = '', repairStatus = 'in_service', serviceCharge = 0 }) {
    const w = S.state.warranties.find(x => x.id === warrantyId);
    if (!w) return false;
    w.repairStatus = repairStatus;
    w.status = repairStatus === 'resolved' ? 'active' : 'claimed';
    w.serviceCharge = S.round2(S.num(w.serviceCharge, 0) + S.num(serviceCharge, 0));
    w.claims = w.claims || [];
    w.claims.unshift({ id: S.uid(), date: S.todayISO(), issue: C.sanitizeText(issue, 200), resolution: C.sanitizeText(resolution, 200), status: repairStatus, charge: S.round2(S.num(serviceCharge, 0)) });
    S.logAudit({ category: 'warranty', action: 'SERVICE_LOGGED', detail: `${w.serialNumber}: ${issue}`, targetId: w.id });
    S.persistAll(true);
    return true;
  }

  /* ---------- UI RENDERERS ---------- */
  function renderCredits() {
    if (typeof document === 'undefined') return;
    const q = (document.getElementById('creditSearch')?.value || '').trim().toLowerCase();
    const filterMode = document.getElementById('creditFilter')?.value || 'all';

    let totalReceivable = 0, activeDebtors = 0, collectedMonth = 0;
    const mk = S.todayISO().slice(0, 7);
    S.state.credits.forEach(c => {
      const bal = getCustomerBalance(c);
      if (bal > 0) { totalReceivable += bal; activeDebtors++; }
      (c.ledger || []).forEach(l => {
        if (l.type === 'payment' && String(l.date || '').startsWith(mk)) collectedMonth += S.num(l.amount, 0);
      });
    });

    const setT = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setT('creditTotalReceivable', S.cash(totalReceivable));
    setT('creditActiveCount', `${activeDebtors} customers with balance`);
    setT('creditCollectedMonth', S.cash(collectedMonth));

    const filtered = S.state.credits.filter(c => {
      const bal = getCustomerBalance(c);
      if (filterMode === 'due' && bal <= 0) return false;
      if (filterMode === 'settled' && bal > 0) return false;
      if (filterMode === 'vip' && (c.group || 'Retail') !== 'VIP') return false;
      if (q && ![c.name, c.phone, c.address, c.gstin, c.group].join(' ').toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => getCustomerBalance(b) - getCustomerBalance(a));

    const listEl = document.getElementById('creditCustomerList');
    if (!listEl) return;
    listEl.innerHTML = filtered.length
      ? filtered.map(c => {
          const bal = getCustomerBalance(c);
          const ltv = getCustomerLifetimeSpend(c);
          return `
            <article class="entity-card" data-credit-open="${c.id}" style="cursor:pointer">
              <div class="card-head">
                <div>
                  <h3>${S.esc(c.name)}</h3>
                  <div class="hint">${S.esc(c.phone || 'No phone')} · ${S.esc(c.group || 'Retail')}</div>
                </div>
                <span class="badge ${bal > 0 ? 'out' : 'ok'}">${bal > 0 ? 'Due ' + S.cash(bal) : 'Settled'}</span>
              </div>
              <div class="entity-stats">
                <div class="stat-mini"><small>Lifetime</small><b>${S.cash(ltv)}</b></div>
                <div class="stat-mini"><small>Loyalty Pts</small><b>${S.num(c.loyaltyPoints, 0)}</b></div>
                <div class="stat-mini"><small>Limit</small><b>${c.creditLimit ? S.cash(c.creditLimit) : 'None'}</b></div>
              </div>
              <div class="actions" style="margin-top:4px">
                <button type="button" class="primary btn-xs" data-credit-pay="${c.id}" data-no-open="1">Receive Pay</button>
                <button type="button" class="secondary btn-xs" data-credit-wa="${c.id}" data-no-open="1">WhatsApp Reminder</button>
              </div>
            </article>
          `;
        }).join('')
      : '<div class="empty">No customers match. Add a customer or complete a POS bill.</div>';

    listEl.querySelectorAll('[data-credit-open]').forEach(el => {
      el.onclick = e => { if (!e.target.closest('[data-no-open]')) openCreditDetail(el.dataset.creditOpen); };
    });
    listEl.querySelectorAll('[data-credit-pay]').forEach(b => b.onclick = e => { e.stopPropagation(); openCreditDetail(b.dataset.creditPay, true); });
    listEl.querySelectorAll('[data-credit-wa]').forEach(b => b.onclick = e => { e.stopPropagation(); shareCustomerReminder(b.dataset.creditWa); });
  }

  async function shareCustomerReminder(customerId) {
    const cust = S.state.credits.find(c => c.id === customerId);
    if (!cust) return;
    const bal = getCustomerBalance(cust);
    const shop = S.state.settings.shopName || 'JOY STOCK MANAGER';
    const msg = `Namaste ${cust.name}, friendly payment reminder from ${shop}: your current pending balance is ${S.cash(bal)}. Thank you!`;
    if (typeof window !== 'undefined' && window.JoyAndroid?.openExternalShareText) {
      window.JoyAndroid.openExternalShareText(msg);
      return;
    }
    if (cust.phone) {
      const digits = cust.phone.replace(/\D/g, '');
      if (digits.length >= 10) {
        window.open(`https://wa.me/${digits}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
        return;
      }
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(msg);
      S.toast('Reminder copied to clipboard');
    }
  }

  function openCreditDetail(customerId, focusPay = false) {
    const cust = S.state.credits.find(c => c.id === customerId);
    if (!cust) return;
    activeCreditCustomerId = cust.id;
    const bal = getCustomerBalance(cust);
    const ltv = getCustomerLifetimeSpend(cust);
    document.getElementById('creditDetailTitle').textContent = cust.name;
    document.getElementById('creditDetailMeta').textContent = `${cust.phone || 'No phone'} · Group: ${cust.group || 'Retail'} · Loyalty: ${S.num(cust.loyaltyPoints, 0)} pts · Lifetime: ${S.cash(ltv)}`;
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
                  <b>${e.type === 'debit' ? 'Credit Bill' : e.type === 'payment' ? 'Payment' : 'Adjustment'} ${e.refNo ? '(' + S.esc(e.refNo) + ')' : ''}</b>
                  <b style="color:${isPay ? 'var(--green)' : 'var(--red)'}">${isPay ? '-' : '+'}${S.cash(e.amount)}</b>
                </div>
                <div class="hint">${S.esc(e.date)} · ${S.esc(e.mode || '')}${e.note ? ' · ' + S.esc(e.note) : ''}</div>
              </div>
            </div>
          `;
        }).join('')
      : '<p class="hint">No ledger transactions yet.</p>';

    document.getElementById('creditDetailDialog').showModal();
    if (focusPay) setTimeout(() => document.getElementById('creditPayAmount').focus(), 60);
  }

  function renderWarranties() {
    if (typeof document === 'undefined') return;
    const today = S.todayISO();
    let active = 0, expiring = 0, expired = 0;
    S.state.warranties.forEach(w => {
      const st = getWarrantyStatus(w, today);
      if (st.code === 'active') active++;
      else if (st.code === 'expiring') { active++; expiring++; }
      else if (st.code === 'expired') expired++;
    });
    const setT = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setT('warActiveCount', active);
    setT('warExpiringCount', expiring);
    setT('warExpiredCount', expired);

    const q = (document.getElementById('warrantySearch')?.value || '').trim().toLowerCase();
    const list = S.state.warranties.filter(w => {
      const st = getWarrantyStatus(w, today);
      if (activeWarrantyFilter !== 'all' && st.code !== activeWarrantyFilter) return false;
      if (q && ![w.serialNumber, w.itemName, w.brand, w.model, w.customerName, w.customerPhone, w.invoiceNo].join(' ').toLowerCase().includes(q)) return false;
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
                <div class="cell"><small>Start</small><b>${S.esc(w.purchaseDate)}</b></div>
                <div class="cell"><small>Expiry (${w.warrantyMonths}m)</small><b>${S.esc(w.expiryDate)}</b></div>
                ${w.installCharge || w.serviceCharge ? `<div class="cell"><small>Install / Service</small><b>${S.cash(w.installCharge)} / ${S.cash(w.serviceCharge)}</b></div>` : ''}
                ${w.claims?.length ? `<div class="cell"><small>Service Logs</small><b>${w.claims.length}</b></div>` : ''}
              </div>
              <div class="hint">${w.customerName ? S.esc(w.customerName) : 'In Stock'}${w.customerPhone ? ' (' + S.esc(w.customerPhone) + ')' : ''}${w.invoiceNo ? ' · Bill: ' + S.esc(w.invoiceNo) : ''}</div>
              ${(w.claims || []).slice(0, 2).map(cl => `<div class="hint">• ${cl.date}: ${S.esc(cl.issue)} (${S.esc(cl.status)})</div>`).join('')}
              <div class="actions" style="margin-top:4px">
                <button type="button" class="secondary btn-xs" data-war-service="${w.id}">＋ Log Service</button>
                <button type="button" class="danger-soft btn-xs" data-war-del="${w.id}">Delete</button>
              </div>
            </article>
          `;
        }).join('')
      : '<div class="empty">No warranty or serial records match.</div>';

    listEl.querySelectorAll('[data-war-service]').forEach(btn => {
      btn.onclick = async () => {
        const issue = await S.askPrompt('Log Service / Repair', 'Describe issue or service performed');
        if (!issue) return;
        const chargeStr = await S.askPrompt('Service Charge (₹)', 'Enter service fee (0 if under free warranty)', '0');
        addServiceClaim(btn.dataset.warService, { issue, repairStatus: 'in_service', serviceCharge: S.num(chargeStr, 0) });
        S.toast('Service log added');
      };
    });
    listEl.querySelectorAll('[data-war-del]').forEach(btn => {
      btn.onclick = async () => {
        if (!await S.askConfirm('Delete Warranty', 'Remove this warranty/serial record?', 'Delete')) return;
        S.state.warranties = S.state.warranties.filter(x => x.id !== btn.dataset.warDel);
        S.persistAll(true);
      };
    });
  }

  /* ---------- SUPPLIERS & PURCHASE ORDERS RENDERER ---------- */
  function renderSuppliers() {
    if (typeof document === 'undefined') return;
    const map = new Map();
    S.state.suppliers.forEach(s => map.set(s.name.toLowerCase(), { ...s }));
    S.state.items.forEach(x => {
      if (x.supplier && !map.has(x.supplier.trim().toLowerCase())) {
        map.set(x.supplier.trim().toLowerCase(), { id: '', name: x.supplier.trim(), phone: '', outstanding: 0 });
      }
    });
    const q = (document.getElementById('supplierSearch')?.value || '').trim().toLowerCase();
    const list = [...map.values()].filter(s => !q || [s.name, s.business, s.contact, s.phone, s.gstin].join(' ').toLowerCase().includes(q));

    const totalPayable = [...map.values()].reduce((sum, s) => sum + Math.max(0, S.num(s.outstanding, 0)), 0);
    const totalPurchaseSpend = S.state.purchases.reduce((sum, p) => sum + S.num(p.total, 0), 0);
    if (document.getElementById('supTotalCount')) document.getElementById('supTotalCount').textContent = String(map.size);
    if (document.getElementById('supTotalPayable')) document.getElementById('supTotalPayable').textContent = S.cash(totalPayable);
    if (document.getElementById('supTotalSpend')) document.getElementById('supTotalSpend').textContent = S.cash(totalPurchaseSpend);

    const el = document.getElementById('supplierList');
    if (el) {
      el.innerHTML = list.length
        ? list.map(s => {
            const invs = S.state.purchases.filter(p => (p.supplier || '').toLowerCase() === s.name.toLowerCase());
            const spend = invs.reduce((sum, p) => sum + S.num(p.total, 0), 0);
            const prods = S.state.items.filter(x => (x.supplier || '').toLowerCase() === s.name.toLowerCase()).length;
            return `
              <article class="entity-card">
                <div class="card-head">
                  <div>
                    <h3>${S.esc(s.name)}</h3>
                    ${s.business ? `<div class="hint">${S.esc(s.business)}</div>` : ''}
                  </div>
                  ${s.id ? `<button type="button" class="secondary btn-xs" data-sup-edit="${s.id}">Edit</button>` : ''}
                </div>
                <div class="entity-stats">
                  <div class="stat-mini"><small>Products</small><b>${prods}</b></div>
                  <div class="stat-mini"><small>Total Spend</small><b>${S.cash(spend)}</b></div>
                  <div class="stat-mini"><small>Payable</small><b style="${S.num(s.outstanding, 0) > 0 ? 'color:var(--red)' : ''}">${S.cash(s.outstanding || 0)}</b></div>
                </div>
                ${s.phone || s.gstin ? `<div class="hint">${s.phone ? 'Ph: ' + S.esc(s.phone) : ''}${s.gstin ? ' · GSTIN: ' + S.esc(s.gstin) : ''}</div>` : ''}
                <div class="actions" style="margin-top:4px">
                  ${s.id && S.num(s.outstanding, 0) > 0 ? `<button type="button" class="primary btn-xs" data-sup-pay="${s.id}">Pay Supplier</button>` : ''}
                  <button type="button" class="secondary btn-xs" data-sup-view="${S.esc(s.name)}">Products</button>
                  <button type="button" class="danger-soft btn-xs" data-sup-del="${S.esc(s.id || '')}" data-sup-del-name="${S.esc(s.name)}">Delete</button>
                </div>
              </article>
            `;
          }).join('')
        : '<div class="empty">No suppliers yet.</div>';

      el.querySelectorAll('[data-sup-view]').forEach(b => b.onclick = () => {
        document.getElementById('searchBox').value = b.dataset.supView;
        global.JoyApp?.navigate('inventory');
      });
      el.querySelectorAll('[data-sup-edit]').forEach(b => b.onclick = () => openSupplierModal(b.dataset.supEdit));
      el.querySelectorAll('[data-sup-del]').forEach(b => b.onclick = async () => {
        const sName = b.dataset.supDelName || 'this supplier';
        if (!await S.askConfirm('Delete Supplier', `Remove "${sName}"? Linked products will clear their supplier field.`, 'Delete')) return;
        deleteSupplier(b.dataset.supDel, sName);
        S.toast(`Supplier "${sName}" deleted`);
      });
      el.querySelectorAll('[data-sup-pay]').forEach(b => b.onclick = async () => {
        const sup = S.state.suppliers.find(x => x.id === b.dataset.supPay);
        const amtStr = await S.askPrompt('Supplier Payment (₹)', 'Enter amount paid', sup ? String(sup.outstanding || '') : '');
        if (!amtStr) return;
        const modeStr = await S.askPrompt('Payment Mode', 'Enter Cash, UPI, Card, or Bank', 'Bank');
        recordSupplierPayment(b.dataset.supPay, S.num(amtStr, 0), modeStr || 'Bank', 'Supplier settlement');
        S.toast('Supplier payment recorded');
      });
    }

    // Also render PO list on Purchases view
    const poEl = document.getElementById('purchaseOrdersList');
    if (poEl) {
      poEl.innerHTML = S.state.purchaseOrders.length
        ? S.state.purchaseOrders.slice(0, 15).map(po => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(po.poNo)} · ${S.esc(po.supplier)}</b>
                <div class="hint">${po.date} · ${(po.items || []).length} items · ${S.esc(po.status.toUpperCase())}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center">
                <b class="gold">${S.cash(po.total)}</b>
                ${po.status === 'pending' ? `<button type="button" class="primary btn-xs" data-po-grn="${po.id}">Receive GRN</button>` : ''}
              </div>
            </div>
          `).join('')
        : '<p class="hint">No pending purchase orders.</p>';
      poEl.querySelectorAll('[data-po-grn]').forEach(b => b.onclick = () => {
        const res = convertPoToGrn(b.dataset.poGrn);
        if (res.ok) S.toast(`Received GRN ${res.purchase.invoiceNo} into stock!`);
      });
    }
  }

  function openSupplierModal(id = '') {
    const form = document.getElementById('supplierForm');
    form.reset();
    document.getElementById('supplierEditId').value = id;
    const s = id ? S.state.suppliers.find(x => x.id === id) : null;
    document.getElementById('supplierFormTitle').textContent = s ? 'Edit Supplier' : 'Add Supplier';
    document.getElementById('deleteSupplierBtn')?.classList.toggle('hidden', !s);
    if (s) {
      document.getElementById('supName').value = s.name || '';
      document.getElementById('supBusiness').value = s.business || '';
      document.getElementById('supContact').value = s.contact || '';
      document.getElementById('supPhone').value = s.phone || '';
      document.getElementById('supEmail').value = s.email || '';
      if (document.getElementById('supGstin')) document.getElementById('supGstin').value = s.gstin || '';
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
    const reportRows = [];
    if (el) {
      el.innerHTML = cats.length
        ? cats.map(c => {
            const meta = S.getCategoryMeta(c);
            const matched = S.state.items.filter(x => (x.category || '').trim() === c);
            const units = matched.reduce((s, x) => s + S.num(x.quantity, 0), 0);
            const costVal = matched.reduce((s, x) => s + S.effectiveBuyCost(x) * S.num(x.quantity, 0), 0);
            const retailVal = matched.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
            const lowCnt = matched.filter(x => S.num(x.quantity, 0) > 0 && S.num(x.quantity, 0) <= S.minThreshold(x)).length;
            const outCnt = matched.filter(x => S.num(x.quantity, 0) === 0).length;
            reportRows.push({ name: c, gst: meta.defaultGstRate, hsn: meta.defaultHsn, products: matched.length, units: S.round3(units), costVal, retailVal, profit: retailVal - costVal, lowCnt, outCnt });
            return `
              <article class="entity-card">
                <div class="card-head">
                  <div>
                    <h3>${S.esc(c)}</h3>
                    <div class="hint">Default GST: ${meta.defaultGstRate}%${meta.defaultHsn ? ` · HSN ${S.esc(meta.defaultHsn)}` : ''}</div>
                  </div>
                  <div style="display:flex;gap:5px">
                    <button type="button" class="secondary btn-xs" data-edit-cat="${S.esc(c)}">Edit</button>
                    <button type="button" class="danger-soft btn-xs" data-del-cat="${S.esc(c)}">Remove</button>
                  </div>
                </div>
                <div class="prod-badges">
                  ${meta.subcategories.length ? meta.subcategories.map(sub => `<span class="badge">${S.esc(sub)} <button type="button" class="link-btn" data-del-sub="${S.esc(c)}|||${S.esc(sub)}" style="color:var(--red);padding:0 2px">✕</button></span>`).join('') : '<span class="hint">No subcategories</span>'}
                </div>
                <div class="entity-stats">
                  <div class="stat-mini"><small>Products</small><b>${matched.length}</b></div>
                  <div class="stat-mini"><small>Units</small><b>${S.round3(units)}</b></div>
                  <div class="stat-mini"><small>Retail Val</small><b>${S.cash(retailVal)}</b></div>
                </div>
                <div class="actions" style="margin-top:4px">
                  <button type="button" class="secondary btn-xs" data-add-sub="${S.esc(c)}">＋ Subcategory</button>
                  <button type="button" class="primary btn-xs" data-open-cat="${S.esc(c)}">View Products</button>
                </div>
              </article>
            `;
          }).join('')
        : '<div class="empty">No categories yet.</div>';

      el.querySelectorAll('[data-open-cat]').forEach(b => b.onclick = () => { document.getElementById('categoryFilter').value = b.dataset.openCat; global.JoyApp?.navigate('inventory'); });
      el.querySelectorAll('[data-add-sub]').forEach(b => b.onclick = async () => {
        const cat = b.dataset.addSub;
        const sub = await S.askPrompt(`Add Subcategory to ${cat}`, 'Enter subcategory name');
        if (!sub) return;
        S.state.settings.categoryMeta = S.state.settings.categoryMeta || {};
        const cur = S.state.settings.categoryMeta[cat] || { subcategories: [], defaultGstRate: 18, defaultHsn: '' };
        if (!cur.subcategories.includes(sub.trim())) cur.subcategories.push(sub.trim());
        S.state.settings.categoryMeta[cat] = cur;
        S.persistAll(true);
        S.toast('Subcategory added');
      });
      el.querySelectorAll('[data-del-sub]').forEach(b => b.onclick = () => {
        const [cat, sub] = b.dataset.delSub.split('|||');
        if (S.state.settings.categoryMeta?.[cat]) {
          S.state.settings.categoryMeta[cat].subcategories = (S.state.settings.categoryMeta[cat].subcategories || []).filter(s => s !== sub);
          S.persistAll(true);
        }
      });
      el.querySelectorAll('[data-edit-cat]').forEach(b => b.onclick = async () => {
        const cat = b.dataset.editCat;
        const meta = S.getCategoryMeta(cat);
        const gstStr = await S.askPrompt(`${cat} — Default GST %`, 'Enter default GST % (0, 3, 5, 12, 18, 28)', String(meta.defaultGstRate));
        if (gstStr === null) return;
        const hsnStr = await S.askPrompt(`${cat} — Default HSN/SAC`, 'Optional default HSN/SAC code', meta.defaultHsn || '');
        S.state.settings.categoryMeta = S.state.settings.categoryMeta || {};
        S.state.settings.categoryMeta[cat] = {
          subcategories: meta.subcategories,
          defaultGstRate: Math.max(0, S.num(gstStr, 18)),
          defaultHsn: C.sanitizeText(hsnStr || '', 16)
        };
        S.persistAll(true);
        S.toast('Category defaults updated');
      });
      el.querySelectorAll('[data-del-cat]').forEach(b => b.onclick = () => {
        const cat = b.dataset.delCat;
        S.state.settings.customCategories = (S.state.settings.customCategories || []).filter(x => x !== cat);
        if (S.state.settings.categoryMeta) delete S.state.settings.categoryMeta[cat];
        S.state.items.forEach(x => { if (x.category === cat) x.category = ''; });
        S.persistAll(true);
      });
    }

    const repBody = document.getElementById('categoryStockReportBody');
    if (repBody) {
      repBody.innerHTML = reportRows.length
        ? reportRows.map(r => `<tr><td><b>${S.esc(r.name)}</b></td><td class="num">${r.gst}%</td><td class="num">${r.products}</td><td class="num">${r.units}</td><td class="num">${S.cash(r.costVal)}</td><td class="num">${S.cash(r.retailVal)}</td><td class="num">${r.lowCnt}/${r.outCnt}</td></tr>`).join('')
        : '<tr><td colspan="7" class="table-empty">No category stock data.</td></tr>';
    }
  }

  function renderHsnDirectory() {
    if (typeof document === 'undefined') return;
    const q = (document.getElementById('hsnSearchInput')?.value || '').trim().toLowerCase();
    const list = (S.state.hsnCodes || []).filter(h => !q || [h.code, h.type, h.description].join(' ').toLowerCase().includes(q));
    const el = document.getElementById('hsnList');
    if (el) {
      el.innerHTML = list.length
        ? list.map(h => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(h.code)} <span class="badge gold">${S.esc(h.type || 'HSN')} · ${S.num(h.gstRate, 18)}% GST</span></b>
                <div class="hint">${S.esc(h.description)}</div>
              </div>
              <button type="button" class="danger-soft btn-xs" data-del-hsn="${S.esc(h.code)}">✕</button>
            </div>
          `).join('')
        : '<p class="hint">No HSN/SAC codes match.</p>';
      el.querySelectorAll('[data-del-hsn]').forEach(b => b.onclick = () => {
        S.state.hsnCodes = S.state.hsnCodes.filter(h => h.code !== b.dataset.delHsn);
        S.persistAll(true);
      });
    }
    const dl = document.getElementById('hsnDatalist');
    if (dl) {
      dl.innerHTML = (S.state.hsnCodes || []).map(h => `<option value="${S.esc(h.code)}">${S.esc(h.description)} (${h.gstRate}%)</option>`).join('');
    }
  }

  function wireCrmEvents() {
    if (typeof document === 'undefined') return;

    document.getElementById('addCreditCustomerBtn')?.addEventListener('click', () => {
      document.getElementById('creditCustomerForm').reset();
      document.getElementById('creditCustomerDialog').showModal();
    });
    document.getElementById('closeCreditCustomerDialog')?.addEventListener('click', () => document.getElementById('creditCustomerDialog').close());
    document.getElementById('cancelCreditCustomerBtn')?.addEventListener('click', () => document.getElementById('creditCustomerDialog').close());
    document.getElementById('creditCustomerForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const gstin = document.getElementById('ccGstin').value.trim().toUpperCase();
      const gCheck = C.validateGSTIN(gstin);
      if (!gCheck.valid) return S.toast(gCheck.error, true);

      S.state.credits.unshift({
        id: S.uid(),
        name: C.sanitizeText(document.getElementById('ccName').value, 80),
        phone: C.sanitizeText(document.getElementById('ccPhone').value, 24),
        group: document.getElementById('ccGroup')?.value || 'Retail',
        loyaltyPoints: 0,
        address: C.sanitizeText(document.getElementById('ccAddress').value, 240),
        gstin,
        creditLimit: S.num(document.getElementById('ccLimit').value, 0),
        openingBalance: S.num(document.getElementById('ccOpening').value, 0),
        notes: C.sanitizeText(document.getElementById('ccNotes').value, 200),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ledger: []
      });
      document.getElementById('creditCustomerDialog').close();
      S.persistAll(true);
      S.toast('Customer added to CRM');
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
      if (amt <= 0) return S.toast('Enter valid amount', true);
      recordCreditPayment({
        customerId: activeCreditCustomerId,
        amount: amt,
        mode: document.getElementById('creditPayMode').value,
        date: document.getElementById('creditPayDate').value || S.todayISO(),
        note: document.getElementById('creditPayNote').value,
        postToCashbook: document.getElementById('creditPostCashbook').checked
      });
      document.getElementById('creditPayNote').value = '';
      S.persistAll(true);
      openCreditDetail(activeCreditCustomerId);
      S.toast('Payment recorded');
    });
    document.getElementById('creditShareReminder')?.addEventListener('click', () => {
      if (activeCreditCustomerId) shareCustomerReminder(activeCreditCustomerId);
    });
    document.getElementById('creditDeleteBtn')?.addEventListener('click', async () => {
      const cust = S.state.credits.find(c => c.id === activeCreditCustomerId);
      if (!cust || !await S.askConfirm('Delete Customer', `Remove "${cust.name}"?`, 'Delete')) return;
      S.state.credits = S.state.credits.filter(c => c.id !== cust.id);
      document.getElementById('creditDetailDialog').close();
      S.persistAll(true);
    });

    // Warranties
    document.getElementById('warrantyForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const linked = S.state.items.find(x => x.id === document.getElementById('warItemSelect')?.value);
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
        installCharge: S.num(document.getElementById('warInstallCharge')?.value, 0),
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

    // Suppliers & Categories
    document.getElementById('toggleSupplierFormBtn')?.addEventListener('click', () => openSupplierModal(''));
    document.getElementById('closeSupplierDialog')?.addEventListener('click', () => document.getElementById('supplierDialog').close());
    document.getElementById('cancelSupplierBtn')?.addEventListener('click', () => document.getElementById('supplierDialog').close());
    document.getElementById('deleteSupplierBtn')?.addEventListener('click', async () => {
      const editId = document.getElementById('supplierEditId').value;
      const sup = S.state.suppliers.find(x => x.id === editId);
      const sName = sup?.name || document.getElementById('supName').value || 'Supplier';
      if (!editId && !sName) return;
      if (!await S.askConfirm('Delete Supplier', `Remove "${sName}"? Linked products will clear their supplier field.`, 'Delete')) return;
      deleteSupplier(editId, sName);
      document.getElementById('supplierDialog').close();
      S.toast(`Supplier "${sName}" deleted`);
    });
    document.getElementById('supplierSearch')?.addEventListener('input', renderSuppliers);
    document.getElementById('supplierForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = C.sanitizeText(document.getElementById('supName').value, 80);
      if (!name) return;
      const editId = document.getElementById('supplierEditId').value;
      const payload = {
        id: editId || S.uid(),
        name,
        business: C.sanitizeText(document.getElementById('supBusiness').value, 80),
        contact: C.sanitizeText(document.getElementById('supContact').value, 80),
        phone: C.sanitizeText(document.getElementById('supPhone').value, 24),
        email: C.sanitizeText(document.getElementById('supEmail').value, 80),
        gstin: C.sanitizeText(document.getElementById('supGstin')?.value || '', 15).toUpperCase(),
        outstanding: S.num(document.getElementById('supOutstanding').value, 0),
        address: C.sanitizeText(document.getElementById('supAddress').value, 240),
        notes: C.sanitizeText(document.getElementById('supNotes').value, 200)
      };
      if (payload.gstin && !C.validateGSTIN(payload.gstin).valid) return S.toast('Invalid supplier GSTIN', true);
      if (editId) S.state.suppliers = S.state.suppliers.map(s => s.id === editId ? payload : s);
      else S.state.suppliers.unshift(payload);
      document.getElementById('supplierDialog').close();
      S.persistAll(true);
      S.toast('Supplier saved');
    });

    document.getElementById('categoryForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = C.sanitizeText(document.getElementById('newCategoryName').value, 40);
      if (!name) return;
      const gstDef = S.num(document.getElementById('newCategoryGst')?.value, 18);
      const hsnDef = C.sanitizeText(document.getElementById('newCategoryHsn')?.value || '', 16);
      const subStr = C.sanitizeText(document.getElementById('newCategorySubs')?.value || '', 200);
      const subs = S.cleanStringArray(subStr, 40, 20);
      S.state.settings.customCategories = S.state.settings.customCategories || [];
      if (!S.state.settings.customCategories.includes(name)) S.state.settings.customCategories.push(name);
      S.state.settings.categoryMeta = S.state.settings.categoryMeta || {};
      const prev = S.state.settings.categoryMeta[name] || { subcategories: [] };
      S.state.settings.categoryMeta[name] = {
        subcategories: [...new Set([...(prev.subcategories || []), ...subs])],
        defaultGstRate: Math.max(0, gstDef),
        defaultHsn: hsnDef
      };
      document.getElementById('newCategoryName').value = '';
      if (document.getElementById('newCategorySubs')) document.getElementById('newCategorySubs').value = '';
      if (document.getElementById('newCategoryHsn')) document.getElementById('newCategoryHsn').value = '';
      S.persistAll(true);
      S.toast('Category saved');
    });

    document.getElementById('exportCategoryReportBtn')?.addEventListener('click', () => {
      const cats = S.getAllCategories();
      const rows = cats.map(c => {
        const meta = S.getCategoryMeta(c);
        const matched = S.state.items.filter(x => (x.category || '').trim() === c);
        const units = matched.reduce((s, x) => s + S.num(x.quantity, 0), 0);
        const costVal = matched.reduce((s, x) => s + S.effectiveBuyCost(x) * S.num(x.quantity, 0), 0);
        const retailVal = matched.reduce((s, x) => s + S.num(x.sellPrice, 0) * S.num(x.quantity, 0), 0);
        return [c, meta.defaultGstRate, meta.defaultHsn, matched.length, S.round3(units), costVal.toFixed(2), retailVal.toFixed(2)]
          .map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
      });
      global.JoyBackup?.exportFileUniversal(`joy-category-stock-${S.todayISO()}.csv`, 'text/csv', ['Category,DefaultGST,DefaultHSN,Products,Units,CostValue,RetailValue', ...rows].join('\n'));
    });

    document.getElementById('hsnForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const code = C.sanitizeText(document.getElementById('hsnCodeInput').value, 16);
      const desc = C.sanitizeText(document.getElementById('hsnDescInput').value, 120);
      if (!code || !desc) return S.toast('Enter HSN/SAC code and description', true);
      const type = document.getElementById('hsnTypeInput')?.value || 'HSN';
      const gstRate = Math.max(0, S.num(document.getElementById('hsnGstInput')?.value, 18));
      const idx = S.state.hsnCodes.findIndex(h => h.code.toLowerCase() === code.toLowerCase());
      const rec = { code, type, description: desc, gstRate };
      if (idx >= 0) S.state.hsnCodes[idx] = rec;
      else S.state.hsnCodes.unshift(rec);
      e.target.reset();
      S.persistAll(true);
      S.toast(`HSN/SAC ${code} saved`);
    });
    document.getElementById('hsnSearchInput')?.addEventListener('input', renderHsnDirectory);
  }

  function refreshCrmSelects() {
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
    getCustomerBalance,
    getCustomerLifetimeSpend,
    findOrCreateCreditCustomer,
    postCreditEntry,
    awardLoyaltyPoints,
    recordCreditPayment,
    createPurchaseOrder,
    convertPoToGrn,
    adjustSupplierPayable,
    deleteSupplier,
    recordSupplierPayment,
    getWarrantyStatus,
    addWarrantyRecord,
    addServiceClaim,
    renderCredits,
    openCreditDetail,
    renderWarranties,
    renderSuppliers,
    renderCategories,
    renderHsnDirectory,
    refreshCrmSelects,
    wireCrmEvents
  };

  global.JoyCrm = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
