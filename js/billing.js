/* ==========================================================================
   JOY STOCK MANAGER V5 — POS, GST/Non-GST, Variants, Split 4-Way, QR & Returns
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');
  const CRM = global.JoyCrm || (typeof require !== 'undefined' ? require('./crm.js') : null);
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  let posCart = [];
  let posBillingMode = S.state.settings.defaultBillingMode || 'gst';
  let posGstInclusive = Boolean(S.state.settings.defaultGstInclusive);
  let posSupplyType = 'intra';
  let posRoundOff = true;
  let activeInvoiceSaleId = null;
  let invoicePaperFormat = S.state.settings.invoiceTemplate || 'a4';
  let activeReturnSaleId = null;

  /* ---------- PURE CALCULATION ENGINE ---------- */
  function calculateBillTotals({
    cartLines = [],
    billingMode = 'gst',
    gstInclusive = false,
    supplyType = 'intra',
    billDiscountType = 'flat',
    billDiscountValue = 0,
    serviceCharge = 0,
    enableRoundOff = true
  }) {
    const isGst = billingMode === 'gst';

    const preLines = cartLines.map(raw => {
      const qty = Math.max(0, S.round3(S.num(raw.qty, 0)));
      const unitPrice = Math.max(0, S.num(raw.unitPrice, 0));
      const buyPrice = Math.max(0, S.num(raw.buyPrice, 0));
      const gstRate = isGst ? Math.max(0, S.num(raw.gstRate, 0)) : 0;
      const gross = S.round2(qty * unitPrice);
      const discType = raw.discountType === 'pct' ? 'pct' : 'flat';
      const discVal = Math.max(0, S.num(raw.discountValue, 0));
      const lineDiscAmt = discType === 'pct'
        ? S.round2(gross * Math.min(100, discVal) / 100)
        : S.round2(Math.min(gross, discVal));
      const postLineNet = S.round2(Math.max(0, gross - lineDiscAmt));
      return {
        ...raw, qty, unitPrice, buyPrice, gstRate, gross,
        discountType: discType, discountValue: discVal, discountAmount: lineDiscAmt, postLineNet
      };
    });

    const subtotalAfterLineDisc = S.round2(preLines.reduce((s, l) => s + l.postLineNet, 0));
    const itemDiscountTotal = S.round2(preLines.reduce((s, l) => s + l.discountAmount, 0));
    const rawSubtotal = S.round2(preLines.reduce((s, l) => s + l.gross, 0));

    const bDiscVal = Math.max(0, S.num(billDiscountValue, 0));
    const billDiscountAmount = billDiscountType === 'pct'
      ? S.round2(subtotalAfterLineDisc * Math.min(100, bDiscVal) / 100)
      : S.round2(Math.min(subtotalAfterLineDisc, bDiscVal));

    let allocatedDisc = 0;
    const positiveIndices = preLines.map((l, idx) => l.postLineNet > 0 ? idx : -1).filter(i => i >= 0);
    const lastPositiveIdx = positiveIndices.length ? positiveIndices[positiveIndices.length - 1] : -1;

    const computedLines = preLines.map((l, idx) => {
      let billDiscShare = 0;
      if (billDiscountAmount > 0 && subtotalAfterLineDisc > 0 && l.postLineNet > 0) {
        if (idx === lastPositiveIdx) billDiscShare = S.round2(billDiscountAmount - allocatedDisc);
        else {
          billDiscShare = S.round2((l.postLineNet / subtotalAfterLineDisc) * billDiscountAmount);
          allocatedDisc = S.round2(allocatedDisc + billDiscShare);
        }
      }
      const postBillNet = S.round2(Math.max(0, l.postLineNet - billDiscShare));

      let taxableAmount = postBillNet, gstAmount = 0, cgst = 0, sgst = 0, igst = 0, lineTotal = postBillNet;
      if (isGst && l.gstRate > 0) {
        if (gstInclusive) {
          lineTotal = postBillNet;
          taxableAmount = S.round2(lineTotal / (1 + l.gstRate / 100));
          gstAmount = S.round2(lineTotal - taxableAmount);
          if (supplyType === 'inter') igst = gstAmount;
          else { cgst = S.round2(gstAmount / 2); sgst = S.round2(gstAmount - cgst); }
        } else {
          taxableAmount = postBillNet;
          if (supplyType === 'inter') {
            gstAmount = S.round2((taxableAmount * l.gstRate) / 100);
            igst = gstAmount;
          } else {
            cgst = S.round2((taxableAmount * (l.gstRate / 2)) / 100);
            sgst = cgst;
            gstAmount = S.round2(cgst + sgst);
          }
          lineTotal = S.round2(taxableAmount + gstAmount);
        }
      }

      return {
        itemId: l.itemId || '',
        name: l.name || 'Item',
        sku: l.sku || '',
        barcode: l.barcode || '',
        hsn: l.hsn || '',
        qty: l.qty,
        returnedQty: 0,
        unitPrice: l.unitPrice,
        buyPrice: l.buyPrice,
        discountType: l.discountType,
        discountValue: l.discountValue,
        discountAmount: S.round2(l.discountAmount + billDiscShare),
        gstRate: l.gstRate,
        taxableAmount, cgst, sgst, igst, gstAmount, lineTotal,
        serialNumbers: Array.isArray(l.serialNumbers) ? l.serialNumbers : [],
        warrantyMonths: S.num(l.warrantyMonths, 0)
      };
    });

    const extraService = S.round2(Math.max(0, S.num(serviceCharge, 0)));
    const taxableTotal = S.round2(computedLines.reduce((s, l) => s + l.taxableAmount, 0) + extraService);
    const cgstTotal = S.round2(computedLines.reduce((s, l) => s + l.cgst, 0));
    const sgstTotal = S.round2(computedLines.reduce((s, l) => s + l.sgst, 0));
    const igstTotal = S.round2(computedLines.reduce((s, l) => s + l.igst, 0));
    const gstTotal = S.round2(computedLines.reduce((s, l) => s + l.gstAmount, 0));
    const rawGrandTotal = S.round2(taxableTotal + gstTotal);
    const grandTotal = enableRoundOff ? Math.round(rawGrandTotal) : rawGrandTotal;
    const roundOff = S.round2(grandTotal - rawGrandTotal);
    const totalCost = S.round2(computedLines.reduce((s, l) => s + l.buyPrice * l.qty, 0));

    const hsnMap = new Map();
    if (isGst) {
      computedLines.forEach(l => {
        const key = `${l.hsn || '—'}|${l.gstRate}`;
        const cur = hsnMap.get(key) || { hsn: l.hsn || '—', gstRate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0 };
        cur.taxable = S.round2(cur.taxable + l.taxableAmount);
        cur.cgst = S.round2(cur.cgst + l.cgst);
        cur.sgst = S.round2(cur.sgst + l.sgst);
        cur.igst = S.round2(cur.igst + l.igst);
        cur.totalTax = S.round2(cur.totalTax + l.gstAmount);
        hsnMap.set(key, cur);
      });
    }

    return {
      billingMode,
      gstInclusive: isGst ? gstInclusive : false,
      supplyType: isGst ? supplyType : 'intra',
      items: computedLines,
      subtotal: rawSubtotal,
      itemDiscountTotal,
      billDiscountType,
      billDiscountValue: bDiscVal,
      billDiscountAmount,
      serviceCharge: extraService,
      taxableTotal,
      cgstTotal, sgstTotal, igstTotal, gstTotal,
      roundOff, grandTotal, totalCost,
      hsnSummary: [...hsnMap.values()]
    };
  }

  /* ---------- CART, VARIANTS, HOLD & RESUME BILL ---------- */
  function addProductToCart(itemOrId, qty = 1, serialInput = '', variantId = '') {
    const item = typeof itemOrId === 'string' ? S.state.items.find(x => x.id === itemOrId) : itemOrId;
    if (!item) return false;
    const addQty = Math.max(0.001, S.round3(S.num(qty, 1)));
    const isService = item.productType === 'service';
    const variant = variantId && Array.isArray(item.variants) ? item.variants.find(v => v.id === variantId) : null;
    const avail = isService ? 999999 : S.num(variant ? variant.quantity : item.quantity, 0);
    const displayName = variant ? `${item.name} (${[variant.size, variant.color, variant.model, variant.name].filter(Boolean).join(' / ')})` : item.name;

    if (!isService && avail <= 0) {
      S.toast(`${displayName} is out of stock`, true);
      return false;
    }
    const existing = posCart.find(c => c.itemId === item.id && (c.variantId || '') === (variantId || ''));
    if (existing) {
      if (!isService && existing.qty + addQty > avail) {
        S.toast(`Only ${avail} in stock for ${displayName}`, true);
        return false;
      }
      existing.qty = S.round3(existing.qty + addQty);
      if (serialInput) {
        const snList = serialInput.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
        existing.serialNumbers = [...new Set([...(existing.serialNumbers || []), ...snList])];
      }
    } else {
      if (!isService && addQty > avail) {
        S.toast(`Only ${avail} in stock for ${displayName}`, true);
        return false;
      }
      posCart.push({
        cartId: S.uid(),
        itemId: item.id,
        variantId: variant?.id || '',
        name: displayName,
        sku: variant?.sku || item.sku || '',
        barcode: variant?.barcode || item.barcode || '',
        hsn: item.hsn || '',
        unit: item.unit || 'pcs',
        productType: item.productType || 'goods',
        maxQty: avail,
        qty: addQty,
        unitPrice: S.num(variant?.sellPrice ?? item.sellPrice, 0),
        buyPrice: S.num(variant?.buyPrice ?? S.effectiveBuyCost(item), 0),
        discountType: 'flat',
        discountValue: 0,
        gstRate: item.gstRate === undefined ? 18 : S.num(item.gstRate, 18),
        trackWarranty: Boolean(item.trackWarranty),
        warrantyMonths: S.num(item.warrantyMonths, item.trackWarranty ? 12 : 0),
        serialNumbers: serialInput ? serialInput.split(/[,;\n]/).map(s => s.trim()).filter(Boolean) : [],
        showExtra: Boolean(item.trackWarranty || serialInput)
      });
    }
    renderPosCart();
    return true;
  }

  function holdCurrentBill(label = '') {
    if (!posCart.length) return S.toast('Cart is empty', true);
    S.state.heldBills.unshift({
      id: S.uid(),
      heldAt: new Date().toISOString(),
      label: C.sanitizeText(label || document.getElementById('posCustName')?.value || `Held Bill #${S.state.heldBills.length + 1}`, 60),
      billingMode: posBillingMode,
      gstInclusive: posGstInclusive,
      supplyType: posSupplyType,
      cart: JSON.parse(JSON.stringify(posCart))
    });
    posCart = [];
    S.persistAll(true);
    S.toast('Bill held! You can resume it anytime.');
  }

  function resumeHeldBill(heldId) {
    const h = S.state.heldBills.find(x => x.id === heldId);
    if (!h) return;
    posCart = JSON.parse(JSON.stringify(h.cart || []));
    posBillingMode = h.billingMode || 'gst';
    posGstInclusive = Boolean(h.gstInclusive);
    posSupplyType = h.supplyType || 'intra';
    S.state.heldBills = S.state.heldBills.filter(x => x.id !== heldId);
    S.persistAll(true);
    S.toast(`Resumed: ${h.label}`);
  }

  function nextInvoiceNumber(mode) {
    if (mode === 'quotation') {
      const count = S.state.notes.filter(n => n.noteType === 'quotation').length + 1;
      return `QT-${String(count).padStart(4, '0')}`;
    }
    if (mode === 'gst') {
      let seq = Math.max(1, S.num(S.state.settings.nextGstSeq, 1));
      const pfx = S.state.settings.gstPrefix || 'GST-';
      while (S.state.sales.some(s => s.invoiceNo === `${pfx}${String(seq).padStart(4, '0')}`)) seq++;
      return `${pfx}${String(seq).padStart(4, '0')}`;
    }
    let seq = Math.max(1, S.num(S.state.settings.nextNonGstSeq, 1));
    const pfx = S.state.settings.nonGstPrefix || 'BILL-';
    while (S.state.sales.some(s => s.invoiceNo === `${pfx}${String(seq).padStart(4, '0')}`)) seq++;
    return `${pfx}${String(seq).padStart(4, '0')}`;
  }

  /* ---------- COMMIT TRANSACTIONAL SALE ---------- */
  function commitSaleRecord({
    cartLines,
    billingMode = 'gst',
    gstInclusive = false,
    supplyType = 'intra',
    enableRoundOff = true,
    billDiscountType = 'flat',
    billDiscountValue = 0,
    serviceCharge = 0,
    date = S.todayISO(),
    customerName = 'Walk-in Customer',
    customerPhone = '',
    customerAddress = '',
    customerGstin = '',
    customerState = S.state.settings.shopState,
    paymentMode = 'cash',
    paidAmount = null,
    splitPayments = null, // { cash, upi, bank }
    redeemPoints = 0,
    notes = '',
    asQuotation = false
  }) {
    if (!cartLines || !cartLines.length) return { ok: false, error: 'Add at least one product to the bill.' };
    if (S.isDateInClosedFY(date)) return { ok: false, error: `Date ${date} is inside a closed financial year.` };

    const gCheck = C.validateGSTIN(customerGstin);
    if (!gCheck.valid) return { ok: false, error: gCheck.error };

    // Validate stock unless quotation
    if (!asQuotation) {
      const qtyById = new Map();
      for (const line of cartLines) {
        if (line.qty <= 0) return { ok: false, error: `Invalid qty for ${line.name}` };
        if (line.itemId) qtyById.set(line.itemId, (qtyById.get(line.itemId) || 0) + S.num(line.qty, 0));
      }
      for (const [itemId, need] of qtyById.entries()) {
        const it = S.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, error: 'Product missing from catalog.' };
        if (it.productType !== 'service' && need > S.num(it.quantity, 0)) {
          return { ok: false, error: `Insufficient stock for ${it.name} (Available ${it.quantity}, Need ${need})` };
        }
      }
    }

    const calc = calculateBillTotals({
      cartLines, billingMode, gstInclusive, supplyType, billDiscountType, billDiscountValue, serviceCharge, enableRoundOff
    });

    if (asQuotation) {
      const qtNo = nextInvoiceNumber('quotation');
      const qt = {
        id: S.uid(),
        noteType: 'quotation',
        refNo: qtNo,
        date,
        partyName: C.sanitizeText(customerName || 'Walk-in', 80),
        customerPhone: C.sanitizeText(customerPhone, 24),
        amount: calc.grandTotal,
        calcSnapshot: calc,
        cartSnapshot: JSON.parse(JSON.stringify(cartLines)),
        reason: C.sanitizeText(notes || 'Sales Quotation', 200),
        createdAt: new Date().toISOString()
      };
      S.state.notes.unshift(qt);
      S.logAudit({ category: 'sales', action: 'QUOTATION_CREATED', detail: `${qtNo} (${S.cash(qt.amount)})`, targetId: qt.id });
      S.persistAll(true);
      return { ok: true, quotation: qt };
    }

    const grandTotal = calc.grandTotal;
    let finalPaid = grandTotal;
    let split = null;
    if (paymentMode === 'credit') {
      finalPaid = 0;
    } else if (paymentMode === 'split' && splitPayments) {
      const cAmt = Math.max(0, S.round2(S.num(splitPayments.cash, 0)));
      const uAmt = Math.max(0, S.round2(S.num(splitPayments.upi, 0)));
      const cardAmt = Math.max(0, S.round2(S.num(splitPayments.card, 0)));
      const bAmt = Math.max(0, S.round2(S.num(splitPayments.bank, 0)));
      finalPaid = Math.min(grandTotal, S.round2(cAmt + uAmt + cardAmt + bAmt));
      split = { cash: cAmt, upi: uAmt, card: cardAmt, bank: bAmt };
    } else if (paymentMode === 'partial') {
      finalPaid = Math.min(grandTotal, Math.max(0, S.round2(S.num(paidAmount, 0))));
    }
    const balanceDue = S.round2(Math.max(0, grandTotal - finalPaid));

    const invoiceNo = nextInvoiceNumber(billingMode);
    if (S.state.sales.some(s => s.invoiceNo === invoiceNo)) {
      return { ok: false, error: `Duplicate invoice number ${invoiceNo} blocked` };
    }
    if (billingMode === 'gst') S.state.settings.nextGstSeq = S.num(S.state.settings.nextGstSeq, 1) + 1;
    else S.state.settings.nextNonGstSeq = S.num(S.state.settings.nextNonGstSeq, 1) + 1;

    let customerId = '';
    if (CRM && (balanceDue > 0 || customerPhone || (customerName && customerName !== 'Walk-in Customer'))) {
      const cust = CRM.findOrCreateCreditCustomer({
        name: customerName || 'Customer',
        phone: customerPhone,
        address: customerAddress,
        gstin: customerGstin
      });
      customerId = cust.id;
    }

    const saleId = S.uid();
    const sale = {
      id: saleId,
      invoiceNo,
      billingMode: calc.billingMode,
      gstInclusive: calc.gstInclusive,
      supplyType: calc.supplyType,
      date,
      createdAt: new Date().toISOString(),
      createdBy: S.getActiveUser().name,
      customerId,
      customerName: C.sanitizeText(customerName || 'Walk-in Customer', 80),
      customerPhone: C.sanitizeText(customerPhone || '', 24),
      customerAddress: C.sanitizeText(customerAddress || '', 240),
      customerGstin: C.sanitizeText(customerGstin || '', 15).toUpperCase(),
      customerState: C.sanitizeText(customerState || S.state.settings.shopState || '', 60),
      items: calc.items,
      subtotal: calc.subtotal,
      itemDiscountTotal: calc.itemDiscountTotal,
      billDiscountType: calc.billDiscountType,
      billDiscountValue: calc.billDiscountValue,
      billDiscountAmount: calc.billDiscountAmount,
      serviceCharge: calc.serviceCharge,
      taxableTotal: calc.taxableTotal,
      cgstTotal: calc.cgstTotal,
      sgstTotal: calc.sgstTotal,
      igstTotal: calc.igstTotal,
      gstTotal: calc.gstTotal,
      roundOff: calc.roundOff,
      grandTotal,
      totalCost: calc.totalCost,
      paymentMode,
      paidAmount: finalPaid,
      splitPayments: split,
      balanceDue,
      notes: C.sanitizeText(notes || '', 250),
      status: 'completed',
      cancelReason: '',
      cancelledAt: ''
    };

    // Deduct stock & update warranties
    calc.items.forEach((line, idx) => {
      const origCart = cartLines[idx] || {};
      const item = S.state.items.find(x => x.id === line.itemId);
      if (item && item.productType !== 'service') {
        const before = S.num(item.quantity, 0);
        item.quantity = Math.max(0, S.round3(before - line.qty));
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = Math.max(0, S.round3(S.num(item.locations['Main Store'], before) - line.qty));
        if (origCart.variantId && Array.isArray(item.variants)) {
          const v = item.variants.find(vr => vr.id === origCart.variantId);
          if (v) v.quantity = Math.max(0, S.round3(S.num(v.quantity, 0) - line.qty));
        }
        item.lastSoldAt = date;
        item.updatedAt = new Date().toISOString();
        S.recordStockMovement({ item, type: 'sale', delta: -line.qty, before, after: item.quantity, reason: `Bill ${invoiceNo}`, note: sale.customerName });
      }
      if (CRM && ((line.serialNumbers && line.serialNumbers.length) || line.warrantyMonths > 0)) {
        const sns = line.serialNumbers?.length ? line.serialNumbers : [`AUTO-${invoiceNo}`];
        sns.forEach(sn => {
          CRM.addWarrantyRecord({
            itemId: line.itemId, itemName: line.name, brand: item?.brand || '', model: item?.sku || '',
            serialNumber: sn, purchaseDate: date, warrantyMonths: line.warrantyMonths || item?.warrantyMonths || 12,
            customerName: sale.customerName, customerPhone: sale.customerPhone, invoiceNo, saleId,
            installCharge: calc.serviceCharge, status: 'active'
          });
        });
      }
    });

    if (balanceDue > 0 && CRM) {
      CRM.postCreditEntry({
        customerId, customerName: sale.customerName, customerPhone: sale.customerPhone,
        customerAddress: sale.customerAddress, customerGstin: sale.customerGstin,
        type: 'debit', amount: balanceDue, mode: paymentMode === 'partial' || paymentMode === 'split' ? 'Partial Credit' : 'Credit Bill',
        refNo: invoiceNo, saleId, date, note: `Bill ${invoiceNo}`
      });
    }
    if (customerId && CRM) CRM.awardLoyaltyPoints(customerId, grandTotal, redeemPoints);

    S.state.sales.unshift(sale);
    S.logAudit({ category: 'sales', action: 'BILL_COMPLETED', detail: `${invoiceNo} · ${sale.customerName} · ${S.cash(grandTotal)}`, targetId: saleId });
    global.JoySync?.queueSyncMutation('sale', saleId);
    S.persistAll(true);
    return { ok: true, sale };
  }

  function cancelSale(saleId, reason = 'Customer cancelled', refundCashMode = 'cash') {
    if (!S.hasPermission('cancelBills')) return { ok: false, error: 'Permission denied: Owner/Manager required to cancel bills.' };
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return { ok: false, error: 'Bill not found' };
    if (sale.status === 'cancelled') return { ok: false, error: 'Bill already cancelled' };
    if (S.isDateInClosedFY(sale.date)) return { ok: false, error: 'Cannot cancel bill in a closed financial year.' };

    const today = S.todayISO();
    let unreturnedPaidShare = 0;

    (sale.items || []).forEach(line => {
      const remQty = Math.max(0, S.num(line.qty, 0) - S.num(line.returnedQty, 0));
      if (remQty <= 0) return;
      const item = S.state.items.find(x => x.id === line.itemId);
      if (item) {
        const before = S.num(item.quantity, 0);
        item.quantity = before + remQty;
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], before) + remQty;
        S.recordStockMovement({ item, type: 'returned', delta: remQty, before, after: item.quantity, reason: `Cancelled ${sale.invoiceNo}`, note: reason });
      }
      unreturnedPaidShare += S.round2((line.lineTotal / Math.max(1, line.qty)) * remQty);
    });

    if (sale.balanceDue > 0 && sale.customerId && CRM) {
      CRM.postCreditEntry({
        customerId: sale.customerId, customerName: sale.customerName, customerPhone: sale.customerPhone,
        type: 'return_credit', amount: sale.balanceDue, mode: 'Cancelled Bill', refNo: sale.invoiceNo, saleId: sale.id, date: today,
        note: `Cancelled ${sale.invoiceNo}: ${reason}`
      });
    }

    if (sale.paidAmount > 0 && refundCashMode !== 'none') {
      const alreadyRet = S.state.salesReturns.filter(r => r.saleId === sale.id && r.refundMode !== 'credit_adjust').reduce((s, r) => s + S.num(r.totalRefund, 0), 0);
      const netRefund = S.round2(Math.max(0, Math.min(unreturnedPaidShare, sale.paidAmount - alreadyRet)));
      if (netRefund > 0) {
        S.state.cashbook.unshift({
          id: S.uid(), date: today, createdAt: new Date().toISOString(), type: 'cash_out',
          category: 'Customer Refund', amount: netRefund, mode: refundCashMode === 'upi' ? 'UPI' : 'Cash',
          party: sale.customerName, note: `Refund cancelled ${sale.invoiceNo}: ${reason}`, linkedId: sale.id, approved: true
        });
      }
    }

    sale.status = 'cancelled';
    sale.cancelReason = C.sanitizeText(reason, 200);
    sale.cancelledAt = new Date().toISOString();
    sale.cancelledBy = S.getActiveUser().name;
    S.logAudit({ category: 'sales', action: 'BILL_CANCELLED', detail: `${sale.invoiceNo}: ${reason}`, targetId: sale.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, sale };
  }

  function processSalesReturn({ saleId, returnQuantities, refundMode = 'cash', reason = 'Sales return', date = S.todayISO() }) {
    if (!S.hasPermission('approveRefund')) return { ok: false, error: 'Permission denied: Owner/Manager approval required for refunds/returns.' };
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return { ok: false, error: 'Bill not found' };
    if (sale.status === 'cancelled') return { ok: false, error: 'Bill is cancelled' };
    if (S.isDateInClosedFY(date)) return { ok: false, error: 'Date is inside closed financial year.' };

    const returnItems = [];
    let totalRefund = 0;

    for (let idx = 0; idx < (sale.items || []).length; idx++) {
      const line = sale.items[idx];
      const reqQty = Math.max(0, S.num(returnQuantities[idx], 0));
      if (reqQty <= 0) continue;
      const avail = Math.max(0, S.num(line.qty, 0) - S.num(line.returnedQty, 0));
      if (reqQty > avail) return { ok: false, error: `Cannot return ${reqQty} of ${line.name} (only ${avail} left)` };

      const perUnit = S.num(line.lineTotal, 0) / Math.max(1, S.num(line.qty, 1));
      const perGst = S.num(line.gstAmount, 0) / Math.max(1, S.num(line.qty, 1));
      const lineRefund = S.round2(perUnit * reqQty);
      const gstRefund = S.round2(perGst * reqQty);
      line.returnedQty = S.num(line.returnedQty, 0) + reqQty;

      const item = S.state.items.find(x => x.id === line.itemId);
      if (item) {
        const before = S.num(item.quantity, 0);
        item.quantity = before + reqQty;
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], before) + reqQty;
        S.recordStockMovement({ item, type: 'returned', delta: reqQty, before, after: item.quantity, reason: `Return (${sale.invoiceNo})`, note: reason });
      }
      returnItems.push({ itemId: line.itemId, name: line.name, qty: reqQty, buyPrice: S.num(line.buyPrice, item?.buyPrice || 0), refundPerUnit: S.round2(perUnit), gstRefund, lineRefund });
      totalRefund = S.round2(totalRefund + lineRefund);
    }

    if (!returnItems.length) return { ok: false, error: 'Select at least 1 quantity to return.' };
    sale.status = sale.items.every(l => S.num(l.returnedQty, 0) >= S.num(l.qty, 0)) ? 'returned' : 'partial_return';

    const returnNo = `RET-${String(S.state.salesReturns.length + 1).padStart(4, '0')}`;
    const retRecord = { id: S.uid(), saleId: sale.id, invoiceNo: sale.invoiceNo, returnNo, date, createdAt: new Date().toISOString(), customerName: sale.customerName, customerId: sale.customerId || '', items: returnItems, totalRefund, refundMode, reason: C.sanitizeText(reason, 200) };
    S.state.salesReturns.unshift(retRecord);

    if (refundMode === 'credit_adjust' && CRM) {
      CRM.postCreditEntry({ customerId: sale.customerId, customerName: sale.customerName, customerPhone: sale.customerPhone, type: 'return_credit', amount: totalRefund, mode: 'Sales Return', refNo: returnNo, saleId: sale.id, date, note: `Return ${returnNo}` });
      sale.balanceDue = S.round2(Math.max(0, S.num(sale.balanceDue, 0) - totalRefund));
    } else if (refundMode === 'cash' || refundMode === 'upi') {
      S.state.cashbook.unshift({ id: S.uid(), date, createdAt: new Date().toISOString(), type: 'cash_out', category: 'Sales Return Refund', amount: totalRefund, mode: refundMode === 'upi' ? 'UPI' : 'Cash', party: sale.customerName, note: `Return ${returnNo} (${sale.invoiceNo})`, linkedId: retRecord.id, approved: true });
    }

    S.logAudit({ category: 'sales', action: 'SALES_RETURN', detail: `${returnNo} against ${sale.invoiceNo}: ${S.cash(totalRefund)}`, targetId: retRecord.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true, retRecord };
  }

  function deleteSaleRecord(saleId) {
    if (!S.hasPermission('cancelBills')) return { ok: false, error: 'Permission denied: Owner/Manager required to delete bills.' };
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return { ok: false, error: 'Bill not found' };
    if (S.isDateInClosedFY(sale.date)) return { ok: false, error: 'Cannot delete bill in a closed financial year.' };

    if (sale.status !== 'cancelled') {
      (sale.items || []).forEach(line => {
        const remQty = Math.max(0, S.round3(S.num(line.qty, 0) - S.num(line.returnedQty, 0)));
        if (remQty <= 0) return;
        const item = S.state.items.find(x => x.id === line.itemId);
        if (item && item.productType !== 'service') {
          const before = S.num(item.quantity, 0);
          item.quantity = S.round3(before + remQty);
          item.locations = item.locations || { 'Main Store': before };
          item.locations['Main Store'] = S.round3(S.num(item.locations['Main Store'], before) + remQty);
          S.recordStockMovement({ item, type: 'returned', delta: remQty, before, after: item.quantity, reason: `Deleted ${sale.invoiceNo}` });
        }
      });
    }

    if (sale.customerId) {
      const cust = S.state.credits.find(c => c.id === sale.customerId);
      if (cust && Array.isArray(cust.ledger)) {
        cust.ledger = cust.ledger.filter(l => l.saleId !== sale.id);
      }
    }
    S.state.warranties = S.state.warranties.filter(w => w.saleId !== sale.id);
    S.state.cashbook = S.state.cashbook.filter(cb => cb.linkedId !== sale.id);
    S.state.sales = S.state.sales.filter(s => s.id !== sale.id);

    S.logAudit({ category: 'sales', action: 'BILL_DELETED', detail: `${sale.invoiceNo} (${S.cash(sale.grandTotal)})`, targetId: sale.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true };
  }

  function deleteSalesReturnRecord(returnId) {
    if (!S.hasPermission('approveRefund')) return { ok: false, error: 'Permission denied: Owner/Manager approval required.' };
    const ret = S.state.salesReturns.find(r => r.id === returnId);
    if (!ret) return { ok: false, error: 'Return record not found' };
    if (S.isDateInClosedFY(ret.date)) return { ok: false, error: 'Cannot delete return in a closed financial year.' };

    const sale = S.state.sales.find(s => s.id === ret.saleId);
    (ret.items || []).forEach(ri => {
      const qty = S.num(ri.qty, 0);
      if (qty <= 0) return;
      const item = S.state.items.find(x => x.id === ri.itemId);
      if (item && item.productType !== 'service') {
        const before = S.num(item.quantity, 0);
        item.quantity = Math.max(0, S.round3(before - qty));
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = Math.max(0, S.round3(S.num(item.locations['Main Store'], before) - qty));
        S.recordStockMovement({ item, type: 'out', delta: -qty, before, after: item.quantity, reason: `Deleted Return ${ret.returnNo}` });
      }
      if (sale && Array.isArray(sale.items)) {
        const line = sale.items.find(l => l.itemId === ri.itemId);
        if (line) line.returnedQty = Math.max(0, S.round3(S.num(line.returnedQty, 0) - qty));
      }
    });

    if (sale && sale.status !== 'cancelled') {
      const anyRet = (sale.items || []).some(l => S.num(l.returnedQty, 0) > 0);
      const allRet = (sale.items || []).every(l => S.num(l.returnedQty, 0) >= S.num(l.qty, 0));
      sale.status = allRet ? 'returned' : anyRet ? 'partial_return' : 'completed';
    }
    if (ret.refundMode === 'credit_adjust' && ret.customerId) {
      const cust = S.state.credits.find(c => c.id === ret.customerId);
      if (cust && Array.isArray(cust.ledger)) {
        cust.ledger = cust.ledger.filter(l => l.refNo !== ret.returnNo);
      }
      if (sale) sale.balanceDue = S.round2(S.num(sale.balanceDue, 0) + S.num(ret.totalRefund, 0));
    }
    S.state.cashbook = S.state.cashbook.filter(cb => cb.linkedId !== ret.id);
    S.state.salesReturns = S.state.salesReturns.filter(r => r.id !== ret.id);

    S.logAudit({ category: 'sales', action: 'SALES_RETURN_DELETED', detail: `${ret.returnNo} (${S.cash(ret.totalRefund)})`, targetId: ret.id, severity: 'warn' });
    S.persistAll(true);
    return { ok: true };
  }

  /* ---------- PRINTABLE INVOICES + OFFLINE QR CODE ---------- */
  function renderInvoiceMarkup(sale, format = 'a4') {
    const st = S.state.settings;
    const isGst = sale.billingMode === 'gst';
    const isInter = sale.supplyType === 'inter';
    const docTitle = isGst ? 'TAX INVOICE' : 'BILL OF SUPPLY / CASH MEMO';
    const qrPayload = st.shopUpiId
      ? `upi://pay?pa=${st.shopUpiId}&pn=${encodeURIComponent(st.shopName || 'Shop')}&am=${sale.grandTotal}&tn=${sale.invoiceNo}`
      : `JOY|${sale.invoiceNo}|${sale.date}|INR${sale.grandTotal}`;
    const qrSvg = C.buildQrSvg(qrPayload, format === 'thermal' ? 84 : 88);

    const hsnMap = new Map();
    if (isGst) {
      (sale.items || []).forEach(l => {
        const key = `${l.hsn || '—'}|${l.gstRate}`;
        const cur = hsnMap.get(key) || { hsn: l.hsn || '—', gstRate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0 };
        cur.taxable = S.round2(cur.taxable + S.num(l.taxableAmount, 0));
        cur.cgst = S.round2(cur.cgst + S.num(l.cgst, 0));
        cur.sgst = S.round2(cur.sgst + S.num(l.sgst, 0));
        cur.igst = S.round2(cur.igst + S.num(l.igst, 0));
        cur.totalTax = S.round2(cur.totalTax + S.num(l.gstAmount, 0));
        hsnMap.set(key, cur);
      });
    }
    const hsnRows = [...hsnMap.values()];

    if (format === 'thermal') {
      return `
        <div class="inv-sheet inv-thermal">
          ${sale.status === 'cancelled' ? '<div class="inv-watermark">CANCELLED</div>' : ''}
          <div class="inv-center">
            <strong style="font-size:15px">${S.esc(st.shopName || 'JOY STOCK MANAGER')}</strong>
            ${st.shopAddress ? `<div>${S.esc(st.shopAddress)}</div>` : ''}
            ${st.shopPhone ? `<div>Ph: ${S.esc(st.shopPhone)}</div>` : ''}
            ${isGst && st.shopGstin ? `<div>GSTIN: ${S.esc(st.shopGstin)}</div>` : ''}
            <hr class="inv-dash"><b>${docTitle}</b>
          </div>
          <div class="inv-meta-sm">
            <div>Bill: <b>${S.esc(sale.invoiceNo)}</b> · ${S.esc(sale.date)}</div>
            <div>Cust: ${S.esc(sale.customerName)}${sale.customerPhone ? ' (' + S.esc(sale.customerPhone) + ')' : ''}</div>
          </div>
          <hr class="inv-dash">
          <table class="inv-table-sm">
            <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amt</th></tr></thead>
            <tbody>
              ${(sale.items || []).map(l => `
                <tr>
                  <td>${S.esc(l.name)}${l.serialNumbers?.length ? `<div class="inv-sub">SN: ${S.esc(l.serialNumbers.join(', '))}</div>` : ''}</td>
                  <td class="num">${l.qty}</td><td class="num">${S.num(l.unitPrice).toFixed(2)}</td><td class="num">${S.num(l.lineTotal).toFixed(2)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          <hr class="inv-dash">
          <div class="inv-totals-sm">
            ${sale.serviceCharge > 0 ? `<div><span>Service / Install</span><span>${S.cash(sale.serviceCharge)}</span></div>` : ''}
            ${isGst ? `<div><span>Taxable</span><span>${S.cash(sale.taxableTotal)}</span></div><div><span>GST</span><span>${S.cash(sale.gstTotal)}</span></div>` : ''}
            <div class="inv-grand-sm"><span>TOTAL</span><span>${S.cash(sale.grandTotal)}</span></div>
            <div><span>Paid</span><span>${S.cash(sale.paidAmount)}</span></div>
            ${sale.balanceDue > 0 ? `<div><span>Due</span><span>${S.cash(sale.balanceDue)}</span></div>` : ''}
          </div>
          <div class="inv-center" style="margin-top:8px">${qrSvg}</div>
          <div class="inv-center" style="font-size:10px;margin-top:4px">${S.esc(st.invoiceFooter || 'Thank you!')}</div>
        </div>
      `;
    }

    const classicStyle = format === 'classic' ? 'border:2px solid #222;' : '';
    return `
      <div class="inv-sheet inv-a4" style="${classicStyle}">
        ${sale.status === 'cancelled' ? '<div class="inv-watermark">CANCELLED</div>' : ''}
        <div class="inv-a4-head">
          <div>
            <h2 style="margin:0;font-size:19px">${S.esc(st.shopName || 'JOY STOCK MANAGER')}</h2>
            ${st.shopAddress ? `<div class="inv-sub">${S.esc(st.shopAddress)}</div>` : ''}
            <div class="inv-sub">${st.shopPhone ? 'Ph: ' + S.esc(st.shopPhone) : ''}${st.shopEmail ? ' · ' + S.esc(st.shopEmail) : ''}</div>
            ${isGst && st.shopGstin ? `<div class="inv-sub"><b>GSTIN:</b> ${S.esc(st.shopGstin)} · State: ${S.esc(st.shopState || '')} (${S.esc(st.shopStateCode || '')})</div>` : ''}
          </div>
          <div class="inv-badge-box">
            <div class="inv-doc-type">${docTitle}</div>
            <div><b>No:</b> ${S.esc(sale.invoiceNo)}</div>
            <div><b>Date:</b> ${S.esc(sale.date)}</div>
            <div><b>Pay:</b> ${S.esc(sale.paymentMode.toUpperCase())}</div>
          </div>
        </div>

        <div class="inv-party-box">
          <div>
            <small>BILL TO</small>
            <div><b>${S.esc(sale.customerName)}</b></div>
            ${sale.customerPhone ? `<div>Ph: ${S.esc(sale.customerPhone)}</div>` : ''}
            ${sale.customerAddress ? `<div>${S.esc(sale.customerAddress)}</div>` : ''}
          </div>
          ${isGst ? `
            <div>
              <small>SUPPLY &amp; TAX</small>
              <div>Cust GSTIN: <b>${S.esc(sale.customerGstin || 'Unregistered')}</b></div>
              <div>Place of Supply: <b>${S.esc(sale.customerState || st.shopState || 'Local')}</b> (${isInter ? 'IGST' : 'CGST+SGST'})</div>
            </div>
          ` : ''}
        </div>

        <table class="inv-table-a4">
          <thead>
            <tr>
              <th>#</th><th>Item</th>${isGst ? '<th>HSN</th>' : ''}<th class="num">Qty</th><th class="num">Rate</th><th class="num">Disc</th>
              ${isGst ? `<th class="num">Taxable</th>${isInter ? '<th class="num">IGST</th>' : '<th class="num">CGST</th><th class="num">SGST</th>'}` : ''}
              <th class="num">Total</th>
            </tr>
          </thead>
          <tbody>
            ${(sale.items || []).map((l, i) => `
              <tr>
                <td>${i + 1}</td>
                <td><b>${S.esc(l.name)}</b>${l.serialNumbers?.length ? `<div class="inv-sub">SN: ${S.esc(l.serialNumbers.join(', '))}</div>` : ''}${l.warrantyMonths > 0 ? `<div class="inv-sub">Warranty: ${l.warrantyMonths}m</div>` : ''}</td>
                ${isGst ? `<td>${S.esc(l.hsn || '—')}</td>` : ''}
                <td class="num">${l.qty}</td><td class="num">${S.num(l.unitPrice).toFixed(2)}</td><td class="num">${S.num(l.discountAmount).toFixed(2)}</td>
                ${isGst ? `<td class="num">${S.num(l.taxableAmount).toFixed(2)}</td>${isInter ? `<td class="num">${S.num(l.igst).toFixed(2)}</td>` : `<td class="num">${S.num(l.cgst).toFixed(2)}</td><td class="num">${S.num(l.sgst).toFixed(2)}</td>`}` : ''}
                <td class="num"><b>${S.num(l.lineTotal).toFixed(2)}</b></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        ${isGst && hsnRows.length ? `
          <table class="inv-table-a4 inv-hsn-table">
            <thead><tr><th>HSN</th><th class="num">Taxable</th><th class="num">GST %</th>${isInter ? '<th class="num">IGST</th>' : '<th class="num">CGST</th><th class="num">SGST</th>'}<th class="num">Tax</th></tr></thead>
            <tbody>${hsnRows.map(h => `<tr><td>${S.esc(h.hsn)}</td><td class="num">${h.taxable.toFixed(2)}</td><td class="num">${h.gstRate}%</td>${isInter ? `<td class="num">${h.igst.toFixed(2)}</td>` : `<td class="num">${h.cgst.toFixed(2)}</td><td class="num">${h.sgst.toFixed(2)}</td>`}<td class="num">${h.totalTax.toFixed(2)}</td></tr>`).join('')}</tbody>
          </table>
        ` : ''}

        <div class="inv-a4-footer">
          <div style="display:flex;gap:12px;align-items:flex-start;flex:1;min-width:200px">
            <div>${qrSvg}</div>
            <div>
              <small>AMOUNT IN WORDS</small>
              <div><b>${S.esc(S.amountInWords(sale.grandTotal))}</b></div>
              ${sale.notes ? `<div class="inv-sub" style="margin-top:4px">${S.esc(sale.notes)}</div>` : ''}
              <div class="inv-sub" style="margin-top:4px">${S.esc(st.invoiceFooter || '')}</div>
            </div>
          </div>
          <div class="inv-summary-box">
            <div><span>Subtotal</span><b>${S.cash(sale.subtotal)}</b></div>
            ${sale.serviceCharge > 0 ? `<div><span>Install / Service</span><b>${S.cash(sale.serviceCharge)}</b></div>` : ''}
            ${(sale.itemDiscountTotal + sale.billDiscountAmount) > 0 ? `<div><span>Discount</span><b>-${S.cash(sale.itemDiscountTotal + sale.billDiscountAmount)}</b></div>` : ''}
            ${isGst ? `<div><span>Taxable</span><b>${S.cash(sale.taxableTotal)}</b></div>${isInter ? `<div><span>IGST</span><b>${S.cash(sale.igstTotal)}</b></div>` : `<div><span>CGST + SGST</span><b>${S.cash(sale.cgstTotal)} + ${S.cash(sale.sgstTotal)}</b></div>`}` : ''}
            ${sale.roundOff ? `<div><span>Round Off</span><b>${sale.roundOff > 0 ? '+' : ''}${sale.roundOff.toFixed(2)}</b></div>` : ''}
            <div class="inv-grand-row"><span>Grand Total</span><b>${S.cash(sale.grandTotal)}</b></div>
            <div><span>Paid</span><b>${S.cash(sale.paidAmount)}</b></div>
            ${sale.balanceDue > 0 ? `<div style="color:#be123c"><span>Balance Due</span><b>${S.cash(sale.balanceDue)}</b></div>` : ''}
          </div>
        </div>
        <div class="inv-sign-row"><span>Customer Signature</span><span>Authorized Signatory</span></div>
      </div>
    `;
  }

  /* ---------- UI RENDERING & BINDINGS ---------- */
  function syncPosControls() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-bill-mode]').forEach(b => b.classList.toggle('active', b.dataset.billMode === posBillingMode));
    document.getElementById('posGstOptions')?.classList.toggle('hidden', posBillingMode !== 'gst');
    document.getElementById('posCustGstinWrap')?.classList.toggle('hidden', posBillingMode !== 'gst');
    const badge = document.getElementById('posNextInvoiceBadge');
    if (badge) badge.textContent = `Next: ${nextInvoiceNumber(posBillingMode)}`;
    if (document.getElementById('posGstInclusive')) document.getElementById('posGstInclusive').checked = posGstInclusive;
    if (document.getElementById('posSupplyType')) document.getElementById('posSupplyType').value = posSupplyType;
    if (document.getElementById('posRoundOff')) document.getElementById('posRoundOff').checked = posRoundOff;
  }

  function renderPosCart() {
    if (typeof document === 'undefined') return;
    syncPosControls();

    const calc = calculateBillTotals({
      cartLines: posCart,
      billingMode: posBillingMode,
      gstInclusive: posGstInclusive,
      supplyType: posSupplyType,
      billDiscountType: document.getElementById('posBillDiscType')?.value || 'flat',
      billDiscountValue: S.num(document.getElementById('posBillDiscVal')?.value, 0),
      serviceCharge: S.num(document.getElementById('posServiceCharge')?.value, 0),
      enableRoundOff: posRoundOff
    });

    const isGst = posBillingMode === 'gst';
    const cartEl = document.getElementById('posCartList');
    if (cartEl) {
      cartEl.innerHTML = posCart.length
        ? posCart.map((line, idx) => {
            const comp = calc.items[idx] || {};
            const it = S.state.items.find(x => x.id === line.itemId);
            const stockLeft = it ? S.num(it.quantity, 0) : line.maxQty;
            return `
              <div class="pos-line">
                <div class="pos-line-head">
                  <div style="min-width:0">
                    <b>${S.esc(line.name)}</b>
                    <div class="hint">${line.sku ? S.esc(line.sku) + ' · ' : ''}Stock: ${stockLeft}${isGst && line.hsn ? ' · HSN ' + S.esc(line.hsn) : ''}</div>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px">
                    <b class="gold">${S.cash(comp.lineTotal)}</b>
                    <button type="button" class="danger-soft btn-xs" data-cart-rem="${idx}">✕</button>
                  </div>
                </div>
                <div class="pos-line-grid">
                  <div class="qty-ctrl">
                    <button type="button" data-cart-dec="${idx}">−</button>
                    <input class="pos-num" type="number" min="0.001" step="any" max="${line.productType === 'service' ? 999999 : Math.max(1, stockLeft)}" value="${line.qty}" data-cart-qty="${idx}">
                    <button type="button" data-cart-inc="${idx}">+</button>
                  </div>
                  <label style="margin:0">Rate (₹)<input type="number" min="0" step="0.01" value="${line.unitPrice}" data-cart-price="${idx}" ${S.hasPermission('editPrices') ? '' : 'readonly'}></label>
                  <label style="margin:0">Disc (<button type="button" class="link-btn" data-cart-dtype="${idx}" style="font-size:10px">${line.discountType === 'pct' ? '%' : '₹'}</button>)<input type="number" min="0" step="0.01" value="${line.discountValue}" data-cart-disc="${idx}"></label>
                  ${isGst ? `<label style="margin:0">GST %<select data-cart-gst="${idx}">${[0, 3, 5, 12, 18, 28].map(r => `<option value="${r}" ${Number(line.gstRate) === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>` : ''}
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
                  <button type="button" class="secondary btn-xs" data-cart-extra="${idx}">${line.serialNumbers?.length ? `Serials (${line.serialNumbers.length})` : '+ Serial / Warranty'}</button>
                  ${isGst ? `<span class="hint">Taxable: ${S.cash(comp.taxableAmount)} · GST: ${S.cash(comp.gstAmount)}</span>` : ''}
                </div>
                ${line.showExtra ? `
                  <div class="two" style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border)">
                    <label style="margin:0">Serial Number(s)<input type="text" placeholder="SN101, SN102" value="${S.esc((line.serialNumbers || []).join(', '))}" data-cart-sn="${idx}"></label>
                    <label style="margin:0">Warranty (Months)<input type="number" min="0" value="${line.warrantyMonths || 0}" data-cart-war="${idx}"></label>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')
        : '<div class="empty">Bill cart is empty. Search/add a product above or scan barcode.</div>';

      cartEl.querySelectorAll('[data-cart-rem]').forEach(b => b.onclick = () => { posCart.splice(+b.dataset.cartRem, 1); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-dec]').forEach(b => b.onclick = () => { const l = posCart[+b.dataset.cartDec]; if (l.qty > 1) l.qty--; else posCart.splice(+b.dataset.cartDec, 1); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-inc]').forEach(b => b.onclick = () => { const l = posCart[+b.dataset.cartInc]; const it = S.state.items.find(x => x.id === l.itemId); const maxQ = it ? S.num(it.quantity, 0) : l.maxQty; if (l.qty + 1 > maxQ) return S.toast(`Only ${maxQ} in stock`, true); l.qty++; renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-qty]').forEach(inp => inp.onchange = () => { const l = posCart[+inp.dataset.cartQty]; const it = S.state.items.find(x => x.id === l.itemId); l.qty = Math.max(1, Math.min(it ? S.num(it.quantity, 0) : l.maxQty, S.num(inp.value, 1))); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-price]').forEach(inp => inp.onchange = () => { posCart[+inp.dataset.cartPrice].unitPrice = Math.max(0, S.num(inp.value, 0)); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-disc]').forEach(inp => inp.onchange = () => { posCart[+inp.dataset.cartDisc].discountValue = Math.max(0, S.num(inp.value, 0)); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-dtype]').forEach(b => b.onclick = () => { const l = posCart[+b.dataset.cartDtype]; l.discountType = l.discountType === 'pct' ? 'flat' : 'pct'; renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-gst]').forEach(sel => sel.onchange = () => { posCart[+sel.dataset.cartGst].gstRate = S.num(sel.value, 0); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-extra]').forEach(b => b.onclick = () => { const l = posCart[+b.dataset.cartExtra]; l.showExtra = !l.showExtra; renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-sn]').forEach(inp => inp.onchange = () => { posCart[+inp.dataset.cartSn].serialNumbers = inp.value.split(/[,;\n]/).map(s => s.trim()).filter(Boolean); });
      cartEl.querySelectorAll('[data-cart-war]').forEach(inp => inp.onchange = () => { posCart[+inp.dataset.cartWar].warrantyMonths = Math.max(0, S.num(inp.value, 0)); });
    }

    const totBox = document.getElementById('posTotalsBox');
    if (totBox) {
      const totalDisc = S.round2(calc.itemDiscountTotal + calc.billDiscountAmount);
      totBox.innerHTML = `
        <div class="totals-row"><span>Subtotal (${posCart.reduce((s, l) => s + l.qty, 0)} units)</span><b>${S.cash(calc.subtotal)}</b></div>
        ${calc.serviceCharge > 0 ? `<div class="totals-row"><span>Install / Service Charge</span><b>${S.cash(calc.serviceCharge)}</b></div>` : ''}
        ${totalDisc > 0 ? `<div class="totals-row"><span>Discount</span><b class="down">-${S.cash(totalDisc)}</b></div>` : ''}
        ${isGst ? `<div class="totals-row"><span>Taxable</span><b>${S.cash(calc.taxableTotal)}</b></div><div class="totals-row"><span>${posSupplyType === 'inter' ? 'IGST' : 'CGST + SGST'}</span><b>${posSupplyType === 'inter' ? S.cash(calc.igstTotal) : `${S.cash(calc.cgstTotal)} + ${S.cash(calc.sgstTotal)}`}</b></div>` : ''}
        <div class="totals-row grand"><span>Grand Total</span><b>${S.cash(calc.grandTotal)}</b></div>
      `;
    }

    const payMode = document.getElementById('posPaymentMode')?.value || 'cash';
    document.getElementById('posPaidWrap')?.classList.toggle('hidden', payMode !== 'partial');
    document.getElementById('posSplitWrap')?.classList.toggle('hidden', payMode !== 'split');

    let paidPreview = calc.grandTotal;
    if (payMode === 'credit') paidPreview = 0;
    else if (payMode === 'partial') paidPreview = S.num(document.getElementById('posPaidAmount')?.value, 0);
    else if (payMode === 'split') {
      paidPreview = S.num(document.getElementById('posSplitCash')?.value, 0)
        + S.num(document.getElementById('posSplitUpi')?.value, 0)
        + S.num(document.getElementById('posSplitCard')?.value, 0)
        + S.num(document.getElementById('posSplitBank')?.value, 0);
    }
    const due = Math.max(0, S.round2(calc.grandTotal - paidPreview));
    const balEl = document.getElementById('posCreditBalancePreview');
    if (balEl) balEl.textContent = due > 0 ? `Credit Due (to Udhar Ledger): ${S.cash(due)}` : '';

    // Held bills strip
    const heldEl = document.getElementById('heldBillsList');
    if (heldEl) {
      heldEl.innerHTML = S.state.heldBills.length
        ? S.state.heldBills.map(h => `
            <span class="badge gold" style="padding:5px 8px">
              <button type="button" class="link-btn" data-resume-held="${h.id}">${S.esc(h.label)} (${(h.cart || []).length})</button>
              <button type="button" class="link-btn" data-del-held="${h.id}" style="color:var(--red)">✕</button>
            </span>
          `).join('')
        : '';
      heldEl.querySelectorAll('[data-resume-held]').forEach(b => b.onclick = () => resumeHeldBill(b.dataset.resumeHeld));
      heldEl.querySelectorAll('[data-del-held]').forEach(b => b.onclick = () => { S.state.heldBills = S.state.heldBills.filter(x => x.id !== b.dataset.delHeld); S.persistAll(true); });
    }
  }

  function renderSalesView() {
    if (typeof document === 'undefined') return;
    const sel = document.getElementById('posProductSelect');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = `<option value="">Select product to add…</option>` +
        S.state.items.filter(x => x.status !== 'inactive' && x.status !== 'draft').map(x => `<option value="${x.id}">${S.esc(x.name)} · ${S.cash(x.sellPrice)} (${x.productType === 'service' ? 'Service' : `Qty: ${x.quantity}`})</option>`).join('');
      if (S.state.items.some(x => x.id === prev)) sel.value = prev;
    }
    const varSel = document.getElementById('posVariantSelect');
    if (varSel && sel) {
      const item = S.state.items.find(x => x.id === sel.value);
      const vars = item?.variants || [];
      varSel.classList.toggle('hidden', vars.length === 0);
      if (vars.length) {
        varSel.innerHTML = `<option value="">Default (${S.cash(item.sellPrice)})</option>` +
          vars.map(v => `<option value="${v.id}">${S.esc([v.size, v.color, v.model, v.name].filter(Boolean).join(' / '))} · ${S.cash(v.sellPrice)} (Qty: ${v.quantity})</option>`).join('');
      } else {
        varSel.innerHTML = '';
      }
    }
    const dateEl = document.getElementById('posSaleDate');
    if (dateEl && !dateEl.value) dateEl.value = S.todayISO();

    const activeSales = S.state.sales.filter(s => s.status !== 'cancelled');
    const fin = global.JoyAccounting ? global.JoyAccounting.computePeriodFinancials('', '') : { netBilledAfterReturns: 0, grossProfit: 0 };
    if (document.getElementById('salesRevTotal')) document.getElementById('salesRevTotal').textContent = S.cash(fin.netBilledAfterReturns);
    if (document.getElementById('salesCountMeta')) document.getElementById('salesCountMeta').textContent = `${activeSales.length} active bills`;
    if (document.getElementById('salesProfitTotal')) {
      document.getElementById('salesProfitTotal').textContent = S.hasPermission('viewProfit') ? S.cash(fin.grossProfit) : 'Restricted';
    }

    renderPosCart();

    const q = (document.getElementById('salesSearch')?.value || '').trim().toLowerCase();
    const filterBill = document.getElementById('salesModeFilter')?.value || 'all';
    const filteredSales = S.state.sales.filter(s => {
      if (filterBill === 'gst' && s.billingMode !== 'gst') return false;
      if (filterBill === 'non-gst' && s.billingMode !== 'non-gst') return false;
      if (filterBill === 'cancelled' && s.status !== 'cancelled') return false;
      if (filterBill === 'returned' && s.status !== 'returned' && s.status !== 'partial_return') return false;
      if (q && ![s.invoiceNo, s.customerName, s.customerPhone, s.customerGstin, ...(s.items || []).map(i => i.name)].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });

    const histEl = document.getElementById('salesHistoryList');
    if (histEl) {
      histEl.innerHTML = filteredSales.length
        ? filteredSales.slice(0, 60).map(s => {
            const stBadge = s.status === 'cancelled' ? '<span class="badge out">Cancelled</span>' : s.status === 'returned' ? '<span class="badge low">Returned</span>' : s.balanceDue > 0 ? `<span class="badge low">Due ${S.cash(s.balanceDue)}</span>` : '<span class="badge ok">Paid</span>';
            return `
              <div class="tx-item" style="cursor:default">
                <div style="min-width:0;flex:1" data-inv-open="${s.id}">
                  <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
                    <b>${S.esc(s.invoiceNo)} · ${S.esc(s.customerName)}</b>
                    <span class="badge ${s.billingMode === 'gst' ? 'gold' : ''}">${s.billingMode === 'gst' ? 'GST' : 'Non-GST'}</span>
                    ${stBadge}
                  </div>
                  <div class="hint">${S.esc(s.date)} · ${(s.items || []).length} items · ${S.esc(s.paymentMode.toUpperCase())}</div>
                </div>
                <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
                  <b class="gold">${S.cash(s.grandTotal)}</b>
                  <div style="display:flex;gap:4px">
                    <button type="button" class="secondary btn-xs" data-inv-open="${s.id}">Invoice</button>
                    ${s.status !== 'cancelled' && s.status !== 'returned' ? `<button type="button" class="secondary btn-xs" data-ret-open="${s.id}">Return</button>` : ''}
                    ${s.status !== 'cancelled' ? `<button type="button" class="danger-soft btn-xs" data-sale-cancel="${s.id}">Cancel</button>` : ''}
                    <button type="button" class="danger-soft btn-xs" data-sale-del="${s.id}" title="Delete bill">✕</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')
        : '<p class="hint">No sales bills recorded yet.</p>';

      histEl.querySelectorAll('[data-inv-open]').forEach(el => el.onclick = () => openInvoiceModal(el.dataset.invOpen));
      histEl.querySelectorAll('[data-ret-open]').forEach(el => el.onclick = () => openReturnModal(el.dataset.retOpen));
      histEl.querySelectorAll('[data-sale-cancel]').forEach(el => el.onclick = async () => {
        const sale = S.state.sales.find(x => x.id === el.dataset.saleCancel);
        if (!sale) return;
        const reason = await S.askPrompt('Cancel ' + sale.invoiceNo, 'Reason for cancellation', 'Customer cancelled');
        if (reason === null) return;
        const res = cancelSale(sale.id, reason);
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`Cancelled ${sale.invoiceNo} & restored stock`);
      });
      histEl.querySelectorAll('[data-sale-del]').forEach(el => el.onclick = async () => {
        const sale = S.state.sales.find(x => x.id === el.dataset.saleDel);
        if (!sale) return;
        if (!await S.askConfirm('Delete Bill', `Delete "${sale.invoiceNo}"? Unreturned stock and open credit will be reversed.`, 'Delete')) return;
        const res = deleteSaleRecord(sale.id);
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`Deleted ${sale.invoiceNo}`);
      });
    }

    // Quotations list
    const qtEl = document.getElementById('quotationsList');
    if (qtEl) {
      const qts = S.state.notes.filter(n => n.noteType === 'quotation');
      qtEl.innerHTML = qts.length
        ? qts.slice(0, 15).map(qItem => `
            <div class="tx-item" style="cursor:default">
              <div><b>${S.esc(qItem.refNo)} · ${S.esc(qItem.partyName)}</b><div class="hint">${qItem.date} · ${(qItem.cartSnapshot || []).length} items</div></div>
              <div style="display:flex;gap:6px;align-items:center">
                <b class="gold">${S.cash(qItem.amount)}</b>
                <button type="button" class="primary btn-xs" data-qt-bill="${qItem.id}">Convert to Bill</button>
              </div>
            </div>
          `).join('')
        : '<p class="hint">No saved quotations.</p>';
      qtEl.querySelectorAll('[data-qt-bill]').forEach(b => b.onclick = () => {
        const qItem = S.state.notes.find(n => n.id === b.dataset.qtBill);
        if (!qItem?.cartSnapshot) return;
        posCart = JSON.parse(JSON.stringify(qItem.cartSnapshot));
        document.getElementById('posCustName').value = qItem.partyName || '';
        document.getElementById('posCustPhone').value = qItem.customerPhone || '';
        renderPosCart();
        S.toast(`Loaded ${qItem.refNo} into POS cart`);
      });
    }

    const retEl = document.getElementById('salesReturnsList');
    if (retEl) {
      retEl.innerHTML = S.state.salesReturns.length
        ? S.state.salesReturns.slice(0, 20).map(r => `<div class="tx-item" style="cursor:default"><div><b>${S.esc(r.returnNo)} · Against ${S.esc(r.invoiceNo)}</b><div class="hint">${r.date} · ${S.esc(r.customerName)} (${S.esc(r.refundMode)})</div></div><div style="display:flex;align-items:center;gap:6px"><b class="down">-${S.cash(r.totalRefund)}</b><button type="button" class="danger-soft btn-xs" data-ret-del="${r.id}" title="Delete return">✕</button></div></div>`).join('')
        : '<p class="hint">No sales returns recorded.</p>';
      retEl.querySelectorAll('[data-ret-del]').forEach(b => b.onclick = async () => {
        const r = S.state.salesReturns.find(x => x.id === b.dataset.retDel);
        if (!r || !await S.askConfirm('Delete Sales Return', `Delete "${r.returnNo}"? Returned stock & refund adjustments will be reversed.`, 'Delete')) return;
        const res = deleteSalesReturnRecord(r.id);
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`Deleted ${r.returnNo}`);
      });
    }
  }

  function openInvoiceModal(saleId) {
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return;
    activeInvoiceSaleId = sale.id;
    document.getElementById('invoiceDialogTitle').textContent = `${sale.billingMode === 'gst' ? 'GST Tax Invoice' : 'Bill'} · ${sale.invoiceNo}`;
    document.getElementById('invoicePrintArea').innerHTML = renderInvoiceMarkup(sale, invoicePaperFormat);
    document.querySelectorAll('[data-inv-fmt]').forEach(b => b.classList.toggle('active', b.dataset.invFmt === invoicePaperFormat));
    document.getElementById('invoiceDialog').showModal();
  }

  function openReturnModal(saleId) {
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return;
    activeReturnSaleId = sale.id;
    document.getElementById('returnDialogTitle').textContent = `Return · ${sale.invoiceNo}`;
    document.getElementById('returnDate').value = S.todayISO();
    document.getElementById('returnReason').value = '';
    document.getElementById('returnItemsBody').innerHTML = (sale.items || []).map((l, idx) => {
      const rem = Math.max(0, S.num(l.qty, 0) - S.num(l.returnedQty, 0));
      return `<div class="tx-item" style="cursor:default"><div><b>${S.esc(l.name)}</b><div class="hint">Sold: ${l.qty} · Returnable: ${rem}</div></div><input type="number" min="0" max="${rem}" value="0" data-ret-idx="${idx}" style="width:82px" ${rem === 0 ? 'disabled' : ''}></div>`;
    }).join('');
    document.getElementById('returnDialog').showModal();
  }

  function shareActiveInvoiceWhatsApp() {
    const sale = S.state.sales.find(s => s.id === activeInvoiceSaleId);
    if (!sale) return;
    const shop = S.state.settings.shopName || 'JOY STOCK MANAGER';
    const lines = (sale.items || []).map(l => `• ${l.name} × ${l.qty} = ${S.cash(l.lineTotal)}`).join('\n');
    const msg = `*${shop}*\nInvoice: *${sale.invoiceNo}* (${sale.date})\nCustomer: ${sale.customerName}\n\n${lines}\n\n*Grand Total: ${S.cash(sale.grandTotal)}*\nPaid: ${S.cash(sale.paidAmount)}${sale.balanceDue > 0 ? `\nBalance Due: ${S.cash(sale.balanceDue)}` : ''}`;
    if (window.JoyAndroid?.openExternalShareText) {
      window.JoyAndroid.openExternalShareText(msg);
      return;
    }
    const digits = String(sale.customerPhone || '').replace(/\D/g, '');
    const waUrl = digits.length >= 10
      ? `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank', 'noopener');
  }

  function wireBillingEvents() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-bill-mode]').forEach(btn => { btn.onclick = () => { posBillingMode = btn.dataset.billMode; renderPosCart(); }; });
    document.getElementById('posGstInclusive')?.addEventListener('change', e => { posGstInclusive = e.target.checked; renderPosCart(); });
    document.getElementById('posSupplyType')?.addEventListener('change', e => { posSupplyType = e.target.value; renderPosCart(); });
    document.getElementById('posRoundOff')?.addEventListener('change', e => { posRoundOff = e.target.checked; renderPosCart(); });
    ['posBillDiscType', 'posBillDiscVal', 'posServiceCharge', 'posPaymentMode', 'posPaidAmount', 'posSplitCash', 'posSplitUpi', 'posSplitCard', 'posSplitBank'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', renderPosCart);
    });

    document.getElementById('posProductSelect')?.addEventListener('change', () => {
      const sel = document.getElementById('posProductSelect');
      const varSel = document.getElementById('posVariantSelect');
      if (!varSel || !sel) return;
      const item = S.state.items.find(x => x.id === sel.value);
      const vars = item?.variants || [];
      varSel.classList.toggle('hidden', vars.length === 0);
      if (vars.length) {
        varSel.innerHTML = `<option value="">Default (${S.cash(item.sellPrice)})</option>` +
          vars.map(v => `<option value="${v.id}">${S.esc([v.size, v.color, v.model, v.name].filter(Boolean).join(' / '))} · ${S.cash(v.sellPrice)} (Qty: ${v.quantity})</option>`).join('');
      }
    });

    document.getElementById('posAddSelectedBtn')?.addEventListener('click', () => {
      const id = document.getElementById('posProductSelect').value;
      if (!id) return S.toast('Choose a product', true);
      const varId = document.getElementById('posVariantSelect')?.value || '';
      if (addProductToCart(id, S.num(document.getElementById('posQuickQty').value, 1), '', varId)) {
        document.getElementById('posQuickQty').value = 1;
      }
    });
    document.getElementById('posQuickBarcodeForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const inp = document.getElementById('posQuickBarcode');
      const found = S.findByBarcodeOrSku(inp.value.trim());
      if (!found) return S.toast('Barcode/SKU not found', true);
      if (addProductToCart(found, S.num(document.getElementById('posQuickQty').value, 1))) { inp.value = ''; document.getElementById('posQuickQty').value = 1; }
    });
    document.getElementById('posClearCartBtn')?.addEventListener('click', () => { posCart = []; renderPosCart(); });
    document.getElementById('posHoldBillBtn')?.addEventListener('click', () => holdCurrentBill());
    document.getElementById('posSaveQuotationBtn')?.addEventListener('click', () => {
      const res = commitSaleRecord({
        cartLines: posCart, billingMode: posBillingMode, gstInclusive: posGstInclusive, supplyType: posSupplyType,
        billDiscountType: document.getElementById('posBillDiscType').value, billDiscountValue: S.num(document.getElementById('posBillDiscVal').value, 0),
        serviceCharge: S.num(document.getElementById('posServiceCharge')?.value, 0),
        date: document.getElementById('posSaleDate').value || S.todayISO(),
        customerName: document.getElementById('posCustName').value || 'Walk-in', customerPhone: document.getElementById('posCustPhone').value,
        asQuotation: true
      });
      if (!res.ok) return S.toast(res.error, true);
      S.toast(`Quotation ${res.quotation.refNo} saved`);
    });

    document.getElementById('posCheckoutForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const res = commitSaleRecord({
        cartLines: posCart,
        billingMode: posBillingMode,
        gstInclusive: posGstInclusive,
        supplyType: posSupplyType,
        enableRoundOff: posRoundOff,
        billDiscountType: document.getElementById('posBillDiscType').value,
        billDiscountValue: S.num(document.getElementById('posBillDiscVal').value, 0),
        serviceCharge: S.num(document.getElementById('posServiceCharge')?.value, 0),
        date: document.getElementById('posSaleDate').value || S.todayISO(),
        customerName: document.getElementById('posCustName').value.trim() || 'Walk-in Customer',
        customerPhone: document.getElementById('posCustPhone').value.trim(),
        customerAddress: document.getElementById('posCustAddress').value.trim(),
        customerGstin: document.getElementById('posCustGstin').value.trim(),
        customerState: document.getElementById('posCustState').value.trim() || S.state.settings.shopState,
        paymentMode: document.getElementById('posPaymentMode').value,
        paidAmount: S.num(document.getElementById('posPaidAmount').value, 0),
        splitPayments: {
          cash: S.num(document.getElementById('posSplitCash')?.value, 0),
          upi: S.num(document.getElementById('posSplitUpi')?.value, 0),
          card: S.num(document.getElementById('posSplitCard')?.value, 0),
          bank: S.num(document.getElementById('posSplitBank')?.value, 0)
        },
        notes: document.getElementById('posSaleNotes').value.trim()
      });
      if (!res.ok) return S.toast(res.error, true);
      posCart = [];
      ['posBillDiscVal', 'posServiceCharge', 'posSplitCash', 'posSplitUpi', 'posSplitCard', 'posSplitBank'].forEach(id => { if (document.getElementById(id)) document.getElementById(id).value = 0; });
      ['posCustName', 'posCustPhone', 'posCustAddress', 'posCustGstin', 'posSaleNotes'].forEach(id => { if (document.getElementById(id)) document.getElementById(id).value = ''; });
      document.getElementById('posPaymentMode').value = 'cash';
      renderSalesView();
      S.toast(`Bill ${res.sale.invoiceNo} completed!`);
      openInvoiceModal(res.sale.id);
    });

    ['salesSearch', 'salesModeFilter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el[id === 'salesSearch' ? 'oninput' : 'onchange'] = renderSalesView;
    });
    document.getElementById('saleScanBtn')?.addEventListener('click', () => {
      global.JoyScanner?.setScanMode('cart');
      global.JoyApp?.navigate('scanner');
      global.JoyScanner?.startCam();
    });

    document.getElementById('closeInvoiceDialog')?.addEventListener('click', () => document.getElementById('invoiceDialog').close());
    document.querySelectorAll('[data-inv-fmt]').forEach(b => b.onclick = () => {
      invoicePaperFormat = b.dataset.invFmt;
      if (activeInvoiceSaleId) openInvoiceModal(activeInvoiceSaleId);
    });
    document.getElementById('printInvoiceBtn')?.addEventListener('click', () => {
      const sale = S.state.sales.find(s => s.id === activeInvoiceSaleId);
      if (!sale) return;
      document.body.classList.add('printing-invoice');
      const cleanup = () => document.body.classList.remove('printing-invoice');
      if (window.JoyAndroid?.printCurrentPage) {
        window.JoyAndroid.printCurrentPage(sale.invoiceNo);
        setTimeout(cleanup, 1200);
      } else {
        window.addEventListener('afterprint', cleanup, { once: true });
        window.print();
        setTimeout(cleanup, 1500);
      }
    });
    document.getElementById('shareInvoiceWaBtn')?.addEventListener('click', shareActiveInvoiceWhatsApp);
    document.getElementById('shareInvoiceBtn')?.addEventListener('click', () => {
      const sale = S.state.sales.find(s => s.id === activeInvoiceSaleId);
      if (!sale || !B) return;
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${S.esc(sale.invoiceNo)}</title></head><body>${renderInvoiceMarkup(sale, invoicePaperFormat)}</body></html>`;
      B.exportFileUniversal(`${sale.invoiceNo}.html`, 'text/html', html);
    });

    document.getElementById('closeReturnDialog')?.addEventListener('click', () => document.getElementById('returnDialog').close());
    document.getElementById('cancelReturnBtn')?.addEventListener('click', () => document.getElementById('returnDialog').close());
    document.getElementById('returnForm')?.addEventListener('submit', e => {
      e.preventDefault();
      if (!activeReturnSaleId) return;
      const qtys = {};
      document.querySelectorAll('#returnItemsBody [data-ret-idx]').forEach(inp => { qtys[inp.dataset.retIdx] = S.num(inp.value, 0); });
      const res = processSalesReturn({
        saleId: activeReturnSaleId, returnQuantities: qtys,
        refundMode: document.getElementById('returnRefundMode').value,
        reason: document.getElementById('returnReason').value,
        date: document.getElementById('returnDate').value || S.todayISO()
      });
      if (!res.ok) return S.toast(res.error, true);
      document.getElementById('returnDialog').close();
      S.toast(`Return ${res.retRecord.returnNo} saved`);
    });
  }

  const api = {
    calculateBillTotals,
    addProductToCart,
    getPosCart: () => posCart,
    clearPosCart: () => { posCart = []; renderPosCart(); },
    holdCurrentBill,
    resumeHeldBill,
    nextInvoiceNumber,
    commitSaleRecord,
    cancelSale,
    processSalesReturn,
    deleteSaleRecord,
    deleteSalesReturnRecord,
    renderInvoiceMarkup,
    renderPosCart,
    renderSalesView,
    openInvoiceModal,
    wireBillingEvents
  };

  global.JoyBilling = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
