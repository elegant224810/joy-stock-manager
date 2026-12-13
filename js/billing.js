/* ==========================================================================
   JOY STOCK MANAGER — GST / Non-GST POS Billing, Invoices, Cancellations & Returns
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./state.js');
  const M = global.JoyModules || (typeof require !== 'undefined' ? require('./modules.js') : null);
  const B = global.JoyBackup || (typeof require !== 'undefined' ? require('./backup.js') : null);

  let posCart = [];
  let posBillingMode = S.state.settings.defaultBillingMode || 'gst'; // 'gst' | 'non-gst'
  let posGstInclusive = Boolean(S.state.settings.defaultGstInclusive);
  let posSupplyType = 'intra'; // 'intra' (CGST+SGST) | 'inter' (IGST)
  let posRoundOff = true;
  let activeInvoiceSaleId = null;
  let invoicePaperFormat = 'a4'; // 'a4' | 'thermal'
  let activeReturnSaleId = null;

  /* ---------- PURE CALCULATION ENGINE ---------- */
  function calculateBillTotals({
    cartLines = [],
    billingMode = 'gst',
    gstInclusive = false,
    supplyType = 'intra',
    billDiscountType = 'flat',
    billDiscountValue = 0,
    enableRoundOff = true
  }) {
    const isGst = billingMode === 'gst';

    // Step 1: Compute per-line gross & line-level discounts
    const preLines = cartLines.map(raw => {
      const qty = Math.max(0, S.num(raw.qty, 0));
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
        ...raw,
        qty,
        unitPrice,
        buyPrice,
        gstRate,
        gross,
        discountType: discType,
        discountValue: discVal,
        discountAmount: lineDiscAmt,
        postLineNet
      };
    });

    const subtotalAfterLineDisc = S.round2(preLines.reduce((s, l) => s + l.postLineNet, 0));
    const itemDiscountTotal = S.round2(preLines.reduce((s, l) => s + l.discountAmount, 0));
    const rawSubtotal = S.round2(preLines.reduce((s, l) => s + l.gross, 0));

    // Step 2: Bill-level discount distributed proportionally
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
        if (idx === lastPositiveIdx) {
          billDiscShare = S.round2(billDiscountAmount - allocatedDisc);
        } else {
          billDiscShare = S.round2((l.postLineNet / subtotalAfterLineDisc) * billDiscountAmount);
          allocatedDisc = S.round2(allocatedDisc + billDiscShare);
        }
      }
      const postBillNet = S.round2(Math.max(0, l.postLineNet - billDiscShare));

      let taxableAmount = postBillNet;
      let gstAmount = 0;
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      let lineTotal = postBillNet;

      if (isGst && l.gstRate > 0) {
        if (gstInclusive) {
          lineTotal = postBillNet;
          taxableAmount = S.round2(lineTotal / (1 + l.gstRate / 100));
          gstAmount = S.round2(lineTotal - taxableAmount);
          if (supplyType === 'inter') {
            igst = gstAmount;
          } else {
            cgst = S.round2(gstAmount / 2);
            sgst = S.round2(gstAmount - cgst);
          }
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
        taxableAmount,
        cgst,
        sgst,
        igst,
        gstAmount,
        lineTotal,
        serialNumbers: Array.isArray(l.serialNumbers) ? l.serialNumbers : [],
        warrantyMonths: S.num(l.warrantyMonths, 0)
      };
    });

    const taxableTotal = S.round2(computedLines.reduce((s, l) => s + l.taxableAmount, 0));
    const cgstTotal = S.round2(computedLines.reduce((s, l) => s + l.cgst, 0));
    const sgstTotal = S.round2(computedLines.reduce((s, l) => s + l.sgst, 0));
    const igstTotal = S.round2(computedLines.reduce((s, l) => s + l.igst, 0));
    const gstTotal = S.round2(computedLines.reduce((s, l) => s + l.gstAmount, 0));
    const rawGrandTotal = S.round2(taxableTotal + gstTotal);
    const grandTotal = enableRoundOff ? Math.round(rawGrandTotal) : rawGrandTotal;
    const roundOff = S.round2(grandTotal - rawGrandTotal);
    const totalCost = S.round2(computedLines.reduce((s, l) => s + l.buyPrice * l.qty, 0));

    // HSN Tax Summary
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
      taxableTotal,
      cgstTotal,
      sgstTotal,
      igstTotal,
      gstTotal,
      roundOff,
      grandTotal,
      totalCost,
      hsnSummary: [...hsnMap.values()]
    };
  }

  /* ---------- CART OPERATIONS ---------- */
  function addProductToCart(itemOrId, qty = 1, serialInput = '') {
    const item = typeof itemOrId === 'string'
      ? S.state.items.find(x => x.id === itemOrId)
      : itemOrId;
    if (!item) return false;

    const addQty = Math.max(1, S.num(qty, 1));
    const avail = S.num(item.quantity, 0);
    if (avail <= 0) {
      S.toast(`${item.name} is out of stock`, true);
      return false;
    }

    const existing = posCart.find(c => c.itemId === item.id);
    if (existing) {
      if (existing.qty + addQty > avail) {
        S.toast(`Only ${avail} ${item.unit || 'units'} of ${item.name} in stock`, true);
        return false;
      }
      existing.qty += addQty;
      if (serialInput) {
        const snList = serialInput.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
        existing.serialNumbers = [...new Set([...(existing.serialNumbers || []), ...snList])];
      }
    } else {
      if (addQty > avail) {
        S.toast(`Only ${avail} ${item.unit || 'units'} of ${item.name} in stock`, true);
        return false;
      }
      const snList = serialInput ? serialInput.split(/[,;\n]/).map(s => s.trim()).filter(Boolean) : [];
      posCart.push({
        cartId: S.uid(),
        itemId: item.id,
        name: item.name,
        sku: item.sku || '',
        barcode: item.barcode || '',
        hsn: item.hsn || '',
        maxQty: avail,
        qty: addQty,
        unitPrice: S.num(item.sellPrice, 0),
        buyPrice: S.num(item.buyPrice, 0),
        discountType: 'flat',
        discountValue: 0,
        gstRate: item.gstRate === undefined ? 18 : S.num(item.gstRate, 18),
        trackWarranty: Boolean(item.trackWarranty),
        warrantyMonths: S.num(item.warrantyMonths, item.trackWarranty ? 12 : 0),
        serialNumbers: snList,
        showExtra: Boolean(item.trackWarranty || snList.length)
      });
    }

    renderPosCart();
    return true;
  }

  function getPosCart() {
    return posCart;
  }

  function clearPosCart() {
    posCart = [];
    renderPosCart();
  }

  function nextInvoiceNumber(mode) {
    if (mode === 'gst') {
      const seq = Math.max(1, S.num(S.state.settings.nextGstSeq, 1));
      return `${S.state.settings.gstPrefix || 'GST-'}${String(seq).padStart(4, '0')}`;
    }
    const seq = Math.max(1, S.num(S.state.settings.nextNonGstSeq, 1));
    return `${S.state.settings.nonGstPrefix || 'BILL-'}${String(seq).padStart(4, '0')}`;
  }

  function commitSaleRecord({
    cartLines,
    billingMode = 'gst',
    gstInclusive = false,
    supplyType = 'intra',
    enableRoundOff = true,
    billDiscountType = 'flat',
    billDiscountValue = 0,
    date = S.todayISO(),
    customerName = 'Walk-in Customer',
    customerPhone = '',
    customerAddress = '',
    customerGstin = '',
    customerState = S.state.settings.shopState,
    paymentMode = 'cash',
    paidAmount = null,
    notes = ''
  }) {
    if (!cartLines || !cartLines.length) {
      return { ok: false, error: 'Add at least one product to the bill.' };
    }

    // Aggregate quantities per itemId and validate stock
    const qtyById = new Map();
    for (const line of cartLines) {
      if (line.qty <= 0) return { ok: false, error: `Invalid quantity for ${line.name}` };
      if (line.itemId) {
        qtyById.set(line.itemId, (qtyById.get(line.itemId) || 0) + S.num(line.qty, 0));
      }
    }
    for (const [itemId, needQty] of qtyById.entries()) {
      const item = S.state.items.find(x => x.id === itemId);
      if (!item) return { ok: false, error: 'One of the products in the cart no longer exists.' };
      if (needQty > S.num(item.quantity, 0)) {
        return { ok: false, error: `Insufficient stock for ${item.name} (Available: ${item.quantity}, Requested: ${needQty})` };
      }
    }

    const calc = calculateBillTotals({
      cartLines,
      billingMode,
      gstInclusive,
      supplyType,
      billDiscountType,
      billDiscountValue,
      enableRoundOff
    });

    const grandTotal = calc.grandTotal;
    let finalPaid = grandTotal;
    if (paymentMode === 'credit') finalPaid = 0;
    else if (paymentMode === 'partial') finalPaid = Math.min(grandTotal, Math.max(0, S.round2(S.num(paidAmount, 0))));
    const balanceDue = S.round2(Math.max(0, grandTotal - finalPaid));

    const invoiceNo = nextInvoiceNumber(billingMode);
    if (billingMode === 'gst') S.state.settings.nextGstSeq = S.num(S.state.settings.nextGstSeq, 1) + 1;
    else S.state.settings.nextNonGstSeq = S.num(S.state.settings.nextNonGstSeq, 1) + 1;

    let customerId = '';
    if (balanceDue > 0 && M) {
      const cust = M.findOrCreateCreditCustomer({
        name: customerName || 'Credit Customer',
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
      customerId,
      customerName: String(customerName || 'Walk-in Customer').trim(),
      customerPhone: String(customerPhone || '').trim(),
      customerAddress: String(customerAddress || '').trim(),
      customerGstin: String(customerGstin || '').trim().toUpperCase(),
      customerState: String(customerState || S.state.settings.shopState || '').trim(),
      items: calc.items,
      subtotal: calc.subtotal,
      itemDiscountTotal: calc.itemDiscountTotal,
      billDiscountType: calc.billDiscountType,
      billDiscountValue: calc.billDiscountValue,
      billDiscountAmount: calc.billDiscountAmount,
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
      balanceDue,
      notes: String(notes || '').trim(),
      status: 'completed',
      cancelReason: '',
      cancelledAt: ''
    };

    // Deduct stock, record movements, warranty serials & legacy tx
    calc.items.forEach(line => {
      const item = S.state.items.find(x => x.id === line.itemId);
      if (item) {
        const before = S.num(item.quantity, 0);
        item.quantity = Math.max(0, before - line.qty);
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = Math.max(0, S.num(item.locations['Main Store'], before) - line.qty);
        item.lastSoldAt = date;
        item.updatedAt = new Date().toISOString();

        S.recordStockMovement({
          item,
          type: 'sale',
          delta: -line.qty,
          before,
          after: item.quantity,
          location: 'Main Store',
          reason: `Bill ${invoiceNo}`,
          note: sale.customerName
        });

        S.recordLegacyTx({
          type: 'sale',
          itemId: item.id,
          itemName: item.name,
          barcode: item.barcode,
          qty: line.qty,
          unitPrice: line.unitPrice,
          buyCost: line.buyPrice * line.qty,
          party: sale.customerName,
          date,
          note: invoiceNo
        });
      }

      if (M && ((line.serialNumbers && line.serialNumbers.length) || line.warrantyMonths > 0)) {
        const serials = line.serialNumbers && line.serialNumbers.length ? line.serialNumbers : [''];
        serials.forEach(sn => {
          M.addWarrantyRecord({
            itemId: line.itemId,
            itemName: line.name,
            brand: item?.brand || '',
            model: item?.sku || '',
            serialNumber: sn || `AUTO-${invoiceNo}`,
            purchaseDate: date,
            warrantyMonths: line.warrantyMonths || item?.warrantyMonths || 12,
            customerName: sale.customerName,
            customerPhone: sale.customerPhone,
            invoiceNo,
            saleId,
            supplier: item?.supplier || '',
            notes: `Sold via ${invoiceNo}`,
            status: 'active'
          });
        });
      }
    });

    if (balanceDue > 0 && M) {
      M.postCreditEntry({
        customerId,
        customerName: sale.customerName,
        customerPhone: sale.customerPhone,
        customerAddress: sale.customerAddress,
        customerGstin: sale.customerGstin,
        type: 'debit',
        amount: balanceDue,
        mode: paymentMode === 'partial' ? 'Partial Credit' : 'Credit Bill',
        refNo: invoiceNo,
        saleId,
        date,
        note: `Bill ${invoiceNo} (Total ${S.cash(grandTotal)}, Paid ${S.cash(finalPaid)})`
      });
    }

    S.state.sales.unshift(sale);
    S.persistAll(true);
    return { ok: true, sale };
  }

  /* ---------- CANCELLATION & SALES RETURNS ---------- */
  function cancelSale(saleId, reason = 'Customer cancelled', refundCashMode = 'cash') {
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return { ok: false, error: 'Bill not found' };
    if (sale.status === 'cancelled') return { ok: false, error: 'Bill is already cancelled' };

    const today = S.todayISO();
    let unreturnedPaidShare = 0;

    // Restore unreturned items back to stock
    (sale.items || []).forEach(line => {
      const remQty = Math.max(0, S.num(line.qty, 0) - S.num(line.returnedQty, 0));
      if (remQty <= 0) return;
      const item = S.state.items.find(x => x.id === line.itemId);
      if (item) {
        const before = S.num(item.quantity, 0);
        item.quantity = before + remQty;
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], before) + remQty;
        S.recordStockMovement({
          item,
          type: 'returned',
          delta: remQty,
          before,
          after: item.quantity,
          location: 'Main Store',
          reason: `Cancelled ${sale.invoiceNo}`,
          note: reason
        });
      }
      unreturnedPaidShare += S.round2((line.lineTotal / Math.max(1, line.qty)) * remQty);
    });

    // Clear credit balance tied to this bill
    if (sale.balanceDue > 0 && sale.customerId && M) {
      M.postCreditEntry({
        customerId: sale.customerId,
        customerName: sale.customerName,
        customerPhone: sale.customerPhone,
        type: 'return_credit',
        amount: sale.balanceDue,
        mode: 'Cancelled Bill',
        refNo: sale.invoiceNo,
        saleId: sale.id,
        date: today,
        note: `Cancelled bill ${sale.invoiceNo}: ${reason}`
      });
    }

    // If customer paid cash/UPI and there was paid amount, log cashbook refund if cash was paid
    if (sale.paidAmount > 0 && refundCashMode !== 'none') {
      const alreadyReturnedCash = S.state.salesReturns
        .filter(r => r.saleId === sale.id && r.refundMode !== 'credit_adjust')
        .reduce((s, r) => s + S.num(r.totalRefund, 0), 0);
      const netRefund = S.round2(Math.max(0, Math.min(unreturnedPaidShare, sale.paidAmount - alreadyReturnedCash)));
      if (netRefund > 0) {
        S.state.cashbook.unshift({
          id: S.uid(),
          date: today,
          createdAt: new Date().toISOString(),
          type: 'cash_out',
          category: 'Customer Refund',
          amount: netRefund,
          mode: refundCashMode === 'upi' ? 'UPI' : 'Cash',
          party: sale.customerName,
          note: `Refund for cancelled ${sale.invoiceNo}: ${reason}`,
          linkedId: sale.id
        });
      }
    }

    sale.status = 'cancelled';
    sale.cancelReason = reason;
    sale.cancelledAt = new Date().toISOString();
    S.persistAll(true);
    return { ok: true, sale };
  }

  function processSalesReturn({ saleId, returnQuantities, refundMode = 'cash', reason = 'Sales return', date = S.todayISO() }) {
    const sale = S.state.sales.find(s => s.id === saleId);
    if (!sale) return { ok: false, error: 'Original bill not found' };
    if (sale.status === 'cancelled') return { ok: false, error: 'Cannot return items on a cancelled bill' };

    const returnItems = [];
    let totalRefund = 0;

    for (let idx = 0; idx < (sale.items || []).length; idx++) {
      const line = sale.items[idx];
      const reqQty = Math.max(0, S.num(returnQuantities[idx], 0));
      if (reqQty <= 0) continue;
      const availableToReturn = Math.max(0, S.num(line.qty, 0) - S.num(line.returnedQty, 0));
      if (reqQty > availableToReturn) {
        return { ok: false, error: `Cannot return ${reqQty} of ${line.name} (only ${availableToReturn} returnable)` };
      }

      const perUnitTotal = S.num(line.lineTotal, 0) / Math.max(1, S.num(line.qty, 1));
      const perUnitGst = S.num(line.gstAmount, 0) / Math.max(1, S.num(line.qty, 1));
      const lineRefund = S.round2(perUnitTotal * reqQty);
      const gstRefund = S.round2(perUnitGst * reqQty);

      line.returnedQty = S.num(line.returnedQty, 0) + reqQty;

      const item = S.state.items.find(x => x.id === line.itemId);
      if (item) {
        const before = S.num(item.quantity, 0);
        item.quantity = before + reqQty;
        item.locations = item.locations || { 'Main Store': before };
        item.locations['Main Store'] = S.num(item.locations['Main Store'], before) + reqQty;
        S.recordStockMovement({
          item,
          type: 'returned',
          delta: reqQty,
          before,
          after: item.quantity,
          location: 'Main Store',
          reason: `Sales Return (${sale.invoiceNo})`,
          note: reason
        });
      }

      returnItems.push({
        itemId: line.itemId,
        name: line.name,
        qty: reqQty,
        buyPrice: S.num(line.buyPrice, item?.buyPrice || 0),
        refundPerUnit: S.round2(perUnitTotal),
        gstRefund,
        lineRefund
      });
      totalRefund = S.round2(totalRefund + lineRefund);
    }

    if (!returnItems.length) {
      return { ok: false, error: 'Select at least 1 quantity to return.' };
    }

    const allReturned = sale.items.every(l => S.num(l.returnedQty, 0) >= S.num(l.qty, 0));
    sale.status = allReturned ? 'returned' : 'partial_return';

    const returnNo = `RET-${String(S.state.salesReturns.length + 1).padStart(4, '0')}`;
    const retRecord = {
      id: S.uid(),
      saleId: sale.id,
      invoiceNo: sale.invoiceNo,
      returnNo,
      date,
      createdAt: new Date().toISOString(),
      customerName: sale.customerName,
      customerId: sale.customerId || '',
      items: returnItems,
      totalRefund,
      refundMode,
      reason
    };
    S.state.salesReturns.unshift(retRecord);

    if (refundMode === 'credit_adjust' && M) {
      M.postCreditEntry({
        customerId: sale.customerId,
        customerName: sale.customerName,
        customerPhone: sale.customerPhone,
        type: 'return_credit',
        amount: totalRefund,
        mode: 'Sales Return',
        refNo: returnNo,
        saleId: sale.id,
        date,
        note: `Return ${returnNo} against ${sale.invoiceNo}`
      });
      sale.balanceDue = S.round2(Math.max(0, S.num(sale.balanceDue, 0) - totalRefund));
    } else if (refundMode === 'cash' || refundMode === 'upi') {
      S.state.cashbook.unshift({
        id: S.uid(),
        date,
        createdAt: new Date().toISOString(),
        type: 'cash_out',
        category: 'Sales Return Refund',
        amount: totalRefund,
        mode: refundMode === 'upi' ? 'UPI' : 'Cash',
        party: sale.customerName,
        note: `Return ${returnNo} (${sale.invoiceNo}): ${reason}`,
        linkedId: retRecord.id
      });
    }

    S.persistAll(true);
    return { ok: true, retRecord };
  }

  /* ---------- PRINTABLE GST & NON-GST INVOICE HTML ---------- */
  function renderInvoiceMarkup(sale, format = 'a4') {
    const st = S.state.settings;
    const isGst = sale.billingMode === 'gst';
    const isInter = sale.supplyType === 'inter';
    const isThermal = format === 'thermal';
    const docTitle = isGst ? 'TAX INVOICE' : 'BILL OF SUPPLY / CASH MEMO';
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

    if (isThermal) {
      return `
        <div class="inv-sheet inv-thermal">
          ${sale.status === 'cancelled' ? '<div class="inv-watermark">CANCELLED</div>' : ''}
          <div class="inv-center">
            <strong style="font-size:15px">${S.esc(st.shopName || 'JOY STOCK MANAGER')}</strong>
            ${st.shopAddress ? `<div>${S.esc(st.shopAddress)}</div>` : ''}
            ${st.shopPhone ? `<div>Ph: ${S.esc(st.shopPhone)}</div>` : ''}
            ${isGst && st.shopGstin ? `<div>GSTIN: ${S.esc(st.shopGstin)}</div>` : ''}
            <hr class="inv-dash">
            <b>${docTitle}</b>
          </div>
          <div class="inv-meta-sm">
            <div>Bill: <b>${S.esc(sale.invoiceNo)}</b></div>
            <div>Date: ${S.esc(sale.date)}</div>
            <div>Cust: ${S.esc(sale.customerName)}${sale.customerPhone ? ' (' + S.esc(sale.customerPhone) + ')' : ''}</div>
            ${isGst && sale.customerGstin ? `<div>Cust GSTIN: ${S.esc(sale.customerGstin)}</div>` : ''}
          </div>
          <hr class="inv-dash">
          <table class="inv-table-sm">
            <thead>
              <tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amt</th></tr>
            </thead>
            <tbody>
              ${(sale.items || []).map(l => `
                <tr>
                  <td>
                    ${S.esc(l.name)}
                    ${isGst ? `<div class="inv-sub">HSN ${S.esc(l.hsn || '—')} · GST ${l.gstRate}%</div>` : ''}
                    ${l.serialNumbers?.length ? `<div class="inv-sub">SN: ${S.esc(l.serialNumbers.join(', '))}</div>` : ''}
                  </td>
                  <td class="num">${l.qty}</td>
                  <td class="num">${S.num(l.unitPrice).toFixed(2)}</td>
                  <td class="num">${S.num(l.lineTotal).toFixed(2)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          <hr class="inv-dash">
          <div class="inv-totals-sm">
            ${sale.itemDiscountTotal + sale.billDiscountAmount > 0 ? `<div><span>Discount</span><span>-${S.cash(sale.itemDiscountTotal + sale.billDiscountAmount)}</span></div>` : ''}
            ${isGst ? `
              <div><span>Taxable Value</span><span>${S.cash(sale.taxableTotal)}</span></div>
              ${isInter
                ? `<div><span>IGST</span><span>${S.cash(sale.igstTotal)}</span></div>`
                : `<div><span>CGST</span><span>${S.cash(sale.cgstTotal)}</span></div><div><span>SGST</span><span>${S.cash(sale.sgstTotal)}</span></div>`}
            ` : ''}
            ${sale.roundOff ? `<div><span>Round Off</span><span>${sale.roundOff > 0 ? '+' : ''}${sale.roundOff.toFixed(2)}</span></div>` : ''}
            <div class="inv-grand-sm"><span>GRAND TOTAL</span><span>${S.cash(sale.grandTotal)}</span></div>
            <div><span>Paid (${S.esc(sale.paymentMode.toUpperCase())})</span><span>${S.cash(sale.paidAmount)}</span></div>
            ${sale.balanceDue > 0 ? `<div><span>Credit Balance</span><span>${S.cash(sale.balanceDue)}</span></div>` : ''}
          </div>
          <hr class="inv-dash">
          <div class="inv-center" style="font-size:10px">${S.esc(st.invoiceFooter || 'Thank you for visiting!')}</div>
        </div>
      `;
    }

    // A4 Tax Invoice / Bill of Supply
    return `
      <div class="inv-sheet inv-a4">
        ${sale.status === 'cancelled' ? '<div class="inv-watermark">CANCELLED</div>' : ''}
        <div class="inv-a4-head">
          <div>
            <h2 style="margin:0;font-size:19px">${S.esc(st.shopName || 'JOY STOCK MANAGER')}</h2>
            ${st.shopAddress ? `<div class="inv-sub">${S.esc(st.shopAddress)}</div>` : ''}
            <div class="inv-sub">
              ${st.shopPhone ? 'Phone: ' + S.esc(st.shopPhone) : ''}
              ${st.shopEmail ? ' · Email: ' + S.esc(st.shopEmail) : ''}
            </div>
            ${isGst && st.shopGstin ? `<div class="inv-sub"><b>GSTIN:</b> ${S.esc(st.shopGstin)} · State: ${S.esc(st.shopState || '')} (${S.esc(st.shopStateCode || '')})</div>` : ''}
          </div>
          <div class="inv-badge-box">
            <div class="inv-doc-type">${docTitle}</div>
            <div><b>No:</b> ${S.esc(sale.invoiceNo)}</div>
            <div><b>Date:</b> ${S.esc(sale.date)}</div>
            <div><b>Payment:</b> ${S.esc(sale.paymentMode.toUpperCase())}</div>
            ${sale.status !== 'completed' ? `<div style="color:#be123c;font-weight:700">${S.esc(sale.status.toUpperCase())}</div>` : ''}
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
              <small>TAX &amp; SUPPLY DETAILS</small>
              <div>Customer GSTIN: <b>${S.esc(sale.customerGstin || 'Unregistered / B2C')}</b></div>
              <div>Place of Supply: <b>${S.esc(sale.customerState || st.shopState || 'Local')}</b></div>
              <div>Tax Type: <b>${isInter ? 'IGST (Inter-State)' : 'CGST + SGST (Intra-State)'}</b></div>
            </div>
          ` : ''}
        </div>

        <table class="inv-table-a4">
          <thead>
            <tr>
              <th>#</th>
              <th>Item &amp; Description</th>
              ${isGst ? '<th>HSN</th>' : ''}
              <th class="num">Qty</th>
              <th class="num">Rate</th>
              <th class="num">Disc</th>
              ${isGst ? '<th class="num">Taxable</th>' : ''}
              ${isGst ? (isInter ? '<th class="num">IGST</th>' : '<th class="num">CGST</th><th class="num">SGST</th>') : ''}
              <th class="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${(sale.items || []).map((l, idx) => `
              <tr>
                <td>${idx + 1}</td>
                <td>
                  <b>${S.esc(l.name)}</b>
                  ${l.serialNumbers?.length ? `<div class="inv-sub">Serial: ${S.esc(l.serialNumbers.join(', '))}</div>` : ''}
                  ${l.warrantyMonths > 0 ? `<div class="inv-sub">Warranty: ${l.warrantyMonths} months</div>` : ''}
                </td>
                ${isGst ? `<td>${S.esc(l.hsn || '—')}</td>` : ''}
                <td class="num">${l.qty}</td>
                <td class="num">${S.num(l.unitPrice).toFixed(2)}</td>
                <td class="num">${S.num(l.discountAmount).toFixed(2)}</td>
                ${isGst ? `<td class="num">${S.num(l.taxableAmount).toFixed(2)}</td>` : ''}
                ${isGst ? (isInter
                  ? `<td class="num">${S.num(l.igst).toFixed(2)} <span class="inv-sub">(${l.gstRate}%)</span></td>`
                  : `<td class="num">${S.num(l.cgst).toFixed(2)} <span class="inv-sub">(${l.gstRate / 2}%)</span></td><td class="num">${S.num(l.sgst).toFixed(2)} <span class="inv-sub">(${l.gstRate / 2}%)</span></td>`) : ''}
                <td class="num"><b>${S.num(l.lineTotal).toFixed(2)}</b></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        ${isGst && hsnRows.length ? `
          <table class="inv-table-a4 inv-hsn-table">
            <thead>
              <tr>
                <th>HSN/SAC</th><th class="num">Taxable Value</th><th class="num">GST %</th>
                ${isInter ? '<th class="num">IGST</th>' : '<th class="num">CGST</th><th class="num">SGST</th>'}
                <th class="num">Total Tax</th>
              </tr>
            </thead>
            <tbody>
              ${hsnRows.map(h => `
                <tr>
                  <td>${S.esc(h.hsn)}</td>
                  <td class="num">${h.taxable.toFixed(2)}</td>
                  <td class="num">${h.gstRate}%</td>
                  ${isInter ? `<td class="num">${h.igst.toFixed(2)}</td>` : `<td class="num">${h.cgst.toFixed(2)}</td><td class="num">${h.sgst.toFixed(2)}</td>`}
                  <td class="num">${h.totalTax.toFixed(2)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : ''}

        <div class="inv-a4-footer">
          <div style="flex:1;min-width:180px">
            <small>AMOUNT IN WORDS</small>
            <div><b>${S.esc(S.amountInWords(sale.grandTotal))}</b></div>
            ${sale.notes ? `<div class="inv-sub" style="margin-top:6px">Note: ${S.esc(sale.notes)}</div>` : ''}
            <div class="inv-sub" style="margin-top:6px">${S.esc(st.invoiceFooter || '')}</div>
          </div>
          <div class="inv-summary-box">
            <div><span>Subtotal</span><b>${S.cash(sale.subtotal)}</b></div>
            ${(sale.itemDiscountTotal + sale.billDiscountAmount) > 0 ? `<div><span>Discount</span><b>-${S.cash(sale.itemDiscountTotal + sale.billDiscountAmount)}</b></div>` : ''}
            ${isGst ? `
              <div><span>Taxable Value</span><b>${S.cash(sale.taxableTotal)}</b></div>
              ${isInter ? `<div><span>IGST</span><b>${S.cash(sale.igstTotal)}</b></div>` : `<div><span>CGST</span><b>${S.cash(sale.cgstTotal)}</b></div><div><span>SGST</span><b>${S.cash(sale.sgstTotal)}</b></div>`}
            ` : ''}
            ${sale.roundOff ? `<div><span>Round Off</span><b>${sale.roundOff > 0 ? '+' : ''}${sale.roundOff.toFixed(2)}</b></div>` : ''}
            <div class="inv-grand-row"><span>Grand Total</span><b>${S.cash(sale.grandTotal)}</b></div>
            <div><span>Paid</span><b>${S.cash(sale.paidAmount)}</b></div>
            ${sale.balanceDue > 0 ? `<div style="color:#be123c"><span>Balance Due</span><b>${S.cash(sale.balanceDue)}</b></div>` : ''}
          </div>
        </div>
        <div class="inv-sign-row">
          <span>Customer Signature</span>
          <span>For ${S.esc(st.shopName || 'JOY STOCK MANAGER')} (Authorized Signatory)</span>
        </div>
      </div>
    `;
  }

  /* ---------- UI RENDERING ---------- */
  function syncPosBillingControls() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-bill-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.billMode === posBillingMode);
    });
    const gstOpts = document.getElementById('posGstOptions');
    if (gstOpts) gstOpts.classList.toggle('hidden', posBillingMode !== 'gst');
    const gstinWrap = document.getElementById('posCustGstinWrap');
    if (gstinWrap) gstinWrap.classList.toggle('hidden', posBillingMode !== 'gst');
    const badge = document.getElementById('posNextInvoiceBadge');
    if (badge) badge.textContent = `Next: ${nextInvoiceNumber(posBillingMode)}`;

    const inclEl = document.getElementById('posGstInclusive');
    if (inclEl) inclEl.checked = posGstInclusive;
    const supplyEl = document.getElementById('posSupplyType');
    if (supplyEl) supplyEl.value = posSupplyType;
    const roundEl = document.getElementById('posRoundOff');
    if (roundEl) roundEl.checked = posRoundOff;
  }

  function renderPosCart() {
    if (typeof document === 'undefined') return;
    syncPosBillingControls();

    const billDiscType = document.getElementById('posBillDiscType')?.value || 'flat';
    const billDiscVal = S.num(document.getElementById('posBillDiscVal')?.value, 0);

    const calc = calculateBillTotals({
      cartLines: posCart,
      billingMode: posBillingMode,
      gstInclusive: posGstInclusive,
      supplyType: posSupplyType,
      billDiscountType: billDiscType,
      billDiscountValue: billDiscVal,
      enableRoundOff: posRoundOff
    });

    const isGst = posBillingMode === 'gst';
    const cartEl = document.getElementById('posCartList');
    if (cartEl) {
      cartEl.innerHTML = posCart.length
        ? posCart.map((line, idx) => {
            const comp = calc.items[idx] || {};
            const itemObj = S.state.items.find(x => x.id === line.itemId);
            const stockLeft = itemObj ? S.num(itemObj.quantity, 0) : line.maxQty;
            return `
              <div class="pos-line" data-idx="${idx}">
                <div class="pos-line-head">
                  <div style="min-width:0">
                    <b>${S.esc(line.name)}</b>
                    <div class="hint">${line.sku ? S.esc(line.sku) + ' · ' : ''}Stock: ${stockLeft}${isGst && line.hsn ? ' · HSN ' + S.esc(line.hsn) : ''}</div>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px">
                    <b class="gold">${S.cash(comp.lineTotal)}</b>
                    <button type="button" class="danger-soft btn-xs" data-cart-rem="${idx}" title="Remove">✕</button>
                  </div>
                </div>
                <div class="pos-line-grid">
                  <div class="qty-ctrl">
                    <button type="button" data-cart-dec="${idx}">−</button>
                    <input class="pos-num" type="number" min="1" max="${Math.max(1, stockLeft)}" value="${line.qty}" data-cart-qty="${idx}" aria-label="Quantity">
                    <button type="button" data-cart-inc="${idx}">+</button>
                  </div>
                  <label style="margin:0">Rate (₹)
                    <input type="number" min="0" step="0.01" value="${line.unitPrice}" data-cart-price="${idx}">
                  </label>
                  <label style="margin:0">Disc (<button type="button" class="link-btn" data-cart-dtype="${idx}" style="font-size:10px">${line.discountType === 'pct' ? '%' : '₹'}</button>)
                    <input type="number" min="0" step="0.01" value="${line.discountValue}" data-cart-disc="${idx}">
                  </label>
                  ${isGst ? `
                    <label style="margin:0">GST %
                      <select data-cart-gst="${idx}">
                        ${[0, 3, 5, 12, 18, 28].map(r => `<option value="${r}" ${Number(line.gstRate) === r ? 'selected' : ''}>${r}%</option>`).join('')}
                      </select>
                    </label>
                  ` : ''}
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
                  <button type="button" class="secondary btn-xs" data-cart-extra="${idx}">
                    ${line.serialNumbers?.length ? `Serials (${line.serialNumbers.length})` : '+ Serial / Warranty'}
                  </button>
                  ${isGst ? `<span class="hint">Taxable: ${S.cash(comp.taxableAmount)} · GST: ${S.cash(comp.gstAmount)}</span>` : ''}
                </div>
                ${line.showExtra ? `
                  <div class="two" style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border)">
                    <label style="margin:0">Serial Number(s) (comma-separated)
                      <input type="text" placeholder="e.g. SN10293, SN10294" value="${S.esc((line.serialNumbers || []).join(', '))}" data-cart-sn="${idx}">
                    </label>
                    <label style="margin:0">Warranty (months)
                      <input type="number" min="0" step="1" value="${line.warrantyMonths || 0}" data-cart-war="${idx}">
                    </label>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')
        : '<div class="empty">Bill cart is empty. Search/select a product above or scan a barcode.</div>';

      // Bind line controls
      cartEl.querySelectorAll('[data-cart-rem]').forEach(b => b.onclick = () => { posCart.splice(+b.dataset.cartRem, 1); renderPosCart(); });
      cartEl.querySelectorAll('[data-cart-dec]').forEach(b => b.onclick = () => {
        const l = posCart[+b.dataset.cartDec];
        if (l.qty > 1) l.qty--;
        else posCart.splice(+b.dataset.cartDec, 1);
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-inc]').forEach(b => b.onclick = () => {
        const l = posCart[+b.dataset.cartInc];
        const it = S.state.items.find(x => x.id === l.itemId);
        const maxQ = it ? S.num(it.quantity, 0) : l.maxQty;
        if (l.qty + 1 > maxQ) return S.toast(`Only ${maxQ} in stock`, true);
        l.qty++;
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-qty]').forEach(inp => inp.onchange = () => {
        const l = posCart[+inp.dataset.cartQty];
        const it = S.state.items.find(x => x.id === l.itemId);
        const maxQ = it ? S.num(it.quantity, 0) : l.maxQty;
        l.qty = Math.max(1, Math.min(maxQ, S.num(inp.value, 1)));
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-price]').forEach(inp => inp.onchange = () => {
        posCart[+inp.dataset.cartPrice].unitPrice = Math.max(0, S.num(inp.value, 0));
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-disc]').forEach(inp => inp.onchange = () => {
        posCart[+inp.dataset.cartDisc].discountValue = Math.max(0, S.num(inp.value, 0));
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-dtype]').forEach(b => b.onclick = () => {
        const l = posCart[+b.dataset.cartDtype];
        l.discountType = l.discountType === 'pct' ? 'flat' : 'pct';
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-gst]').forEach(sel => sel.onchange = () => {
        posCart[+sel.dataset.cartGst].gstRate = S.num(sel.value, 0);
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-extra]').forEach(b => b.onclick = () => {
        const l = posCart[+b.dataset.cartExtra];
        l.showExtra = !l.showExtra;
        renderPosCart();
      });
      cartEl.querySelectorAll('[data-cart-sn]').forEach(inp => inp.onchange = () => {
        posCart[+inp.dataset.cartSn].serialNumbers = inp.value.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
      });
      cartEl.querySelectorAll('[data-cart-war]').forEach(inp => inp.onchange = () => {
        posCart[+inp.dataset.cartWar].warrantyMonths = Math.max(0, S.num(inp.value, 0));
      });
    }

    // Totals summary box
    const totBox = document.getElementById('posTotalsBox');
    if (totBox) {
      const totalDisc = S.round2(calc.itemDiscountTotal + calc.billDiscountAmount);
      totBox.innerHTML = `
        <div class="totals-row"><span>Subtotal (${posCart.reduce((s, l) => s + l.qty, 0)} units)</span><b>${S.cash(calc.subtotal)}</b></div>
        ${totalDisc > 0 ? `<div class="totals-row"><span>Total Discount</span><b class="down">-${S.cash(totalDisc)}</b></div>` : ''}
        ${isGst ? `
          <div class="totals-row"><span>Taxable Value</span><b>${S.cash(calc.taxableTotal)}</b></div>
          ${posSupplyType === 'inter'
            ? `<div class="totals-row"><span>IGST Total</span><b>${S.cash(calc.igstTotal)}</b></div>`
            : `<div class="totals-row"><span>CGST + SGST</span><b>${S.cash(calc.cgstTotal)} + ${S.cash(calc.sgstTotal)}</b></div>`
          }
        ` : ''}
        ${calc.roundOff ? `<div class="totals-row"><span>Round Off</span><b>${calc.roundOff > 0 ? '+' : ''}${calc.roundOff.toFixed(2)}</b></div>` : ''}
        <div class="totals-row grand"><span>Grand Total</span><b>${S.cash(calc.grandTotal)}</b></div>
      `;
    }

    // Sync paid amount / balance due preview
    const payMode = document.getElementById('posPaymentMode')?.value || 'cash';
    const paidInp = document.getElementById('posPaidAmount');
    const paidWrap = document.getElementById('posPaidWrap');
    const balEl = document.getElementById('posCreditBalancePreview');
    if (paidWrap && paidInp) {
      paidWrap.classList.toggle('hidden', payMode !== 'partial');
      if (payMode === 'credit') paidInp.value = 0;
      else if (payMode !== 'partial') paidInp.value = calc.grandTotal;
      const paidVal = payMode === 'credit' ? 0 : payMode === 'partial' ? S.num(paidInp.value, 0) : calc.grandTotal;
      const due = Math.max(0, S.round2(calc.grandTotal - paidVal));
      if (balEl) balEl.textContent = due > 0 ? `Credit Due (to Udhar Ledger): ${S.cash(due)}` : '';
    }
  }

  function renderSalesView() {
    if (typeof document === 'undefined') return;
    const sel = document.getElementById('posProductSelect');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = `<option value="">Select product to add…</option>` +
        S.state.items
          .filter(x => x.status !== 'inactive')
          .map(x => `<option value="${x.id}">${S.esc(x.name)} · ${S.cash(x.sellPrice)} (Qty: ${x.quantity})</option>`)
          .join('');
      if (S.state.items.some(x => x.id === prev)) sel.value = prev;
    }

    const dateEl = document.getElementById('posSaleDate');
    if (dateEl && !dateEl.value) dateEl.value = S.todayISO();

    const activeSales = S.state.sales.filter(s => s.status !== 'cancelled');
    const fin = M ? M.computePeriodFinancials('', '') : { netBilledAfterReturns: 0, grossProfit: 0, salesCount: activeSales.length };
    const revEl = document.getElementById('salesRevTotal');
    const cntEl = document.getElementById('salesCountMeta');
    const profEl = document.getElementById('salesProfitTotal');
    if (revEl) revEl.textContent = S.cash(fin.netBilledAfterReturns);
    if (cntEl) cntEl.textContent = `${activeSales.length} active bills (${S.state.salesReturns.length} returns)`;
    if (profEl) profEl.textContent = S.cash(fin.grossProfit);

    renderPosCart();

    const q = (document.getElementById('salesSearch')?.value || '').trim().toLowerCase();
    const filterBill = document.getElementById('salesModeFilter')?.value || 'all';
    const filteredSales = S.state.sales.filter(s => {
      if (filterBill === 'gst' && s.billingMode !== 'gst') return false;
      if (filterBill === 'non-gst' && s.billingMode !== 'non-gst') return false;
      if (filterBill === 'cancelled' && s.status !== 'cancelled') return false;
      if (filterBill === 'returned' && s.status !== 'returned' && s.status !== 'partial_return') return false;
      if (q) {
        const txt = [s.invoiceNo, s.customerName, s.customerPhone, s.customerGstin, ...(s.items || []).map(i => i.name)].join(' ').toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });

    const histEl = document.getElementById('salesHistoryList');
    if (histEl) {
      histEl.innerHTML = filteredSales.length
        ? filteredSales.slice(0, 60).map(s => {
            const modeBadge = s.billingMode === 'gst' ? '<span class="badge gold">GST</span>' : '<span class="badge">Non-GST</span>';
            const statusBadge = s.status === 'cancelled'
              ? '<span class="badge out">Cancelled</span>'
              : s.status === 'returned'
                ? '<span class="badge low">Returned</span>'
                : s.status === 'partial_return'
                  ? '<span class="badge low">Part Return</span>'
                  : s.balanceDue > 0
                    ? `<span class="badge low">Due ${S.cash(s.balanceDue)}</span>`
                    : '<span class="badge ok">Paid</span>';
            const itemsSummary = (s.items || []).map(i => `${i.name}×${i.qty}`).slice(0, 2).join(', ') + ((s.items || []).length > 2 ? ` +${s.items.length - 2}` : '');
            return `
              <div class="tx-item" style="cursor:default">
                <div style="min-width:0;flex:1" data-inv-open="${s.id}">
                  <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
                    <b>${S.esc(s.invoiceNo)} · ${S.esc(s.customerName)}</b>
                    ${modeBadge}
                    ${statusBadge}
                  </div>
                  <div class="hint">${S.esc(s.date)} · ${S.esc(itemsSummary)} · ${S.esc(s.paymentMode.toUpperCase())}</div>
                </div>
                <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:0 0 auto">
                  <b class="${s.status === 'cancelled' ? 'muted' : 'gold'}">${S.cash(s.grandTotal)}</b>
                  <div style="display:flex;gap:4px">
                    <button type="button" class="secondary btn-xs" data-inv-open="${s.id}">Invoice</button>
                    ${s.status !== 'cancelled' && s.status !== 'returned' ? `<button type="button" class="secondary btn-xs" data-ret-open="${s.id}">Return</button>` : ''}
                    ${s.status !== 'cancelled' ? `<button type="button" class="danger-soft btn-xs" data-sale-cancel="${s.id}">Cancel</button>` : ''}
                  </div>
                </div>
              </div>
            `;
          }).join('')
        : '<p class="hint">No sales bills recorded yet.</p>';

      histEl.querySelectorAll('[data-inv-open]').forEach(el => {
        el.onclick = () => openInvoiceModal(el.dataset.invOpen);
      });
      histEl.querySelectorAll('[data-ret-open]').forEach(el => {
        el.onclick = () => openReturnModal(el.dataset.retOpen);
      });
      histEl.querySelectorAll('[data-sale-cancel]').forEach(el => {
        el.onclick = async () => {
          const sale = S.state.sales.find(x => x.id === el.dataset.saleCancel);
          if (!sale) return;
          const reason = await S.askPrompt('Cancel Bill ' + sale.invoiceNo, 'Cancellation reason', 'Customer cancelled');
          if (reason === null) return;
          const res = cancelSale(sale.id, reason);
          if (!res.ok) return S.toast(res.error, true);
          S.toast(`Bill ${sale.invoiceNo} cancelled & stock restored`);
        };
      });
    }

    const retListEl = document.getElementById('salesReturnsList');
    if (retListEl) {
      retListEl.innerHTML = S.state.salesReturns.length
        ? S.state.salesReturns.slice(0, 20).map(r => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(r.returnNo)} · Against ${S.esc(r.invoiceNo)}</b>
                <div class="hint">${S.esc(r.date)} · ${S.esc(r.customerName)} · ${(r.items || []).map(i => `${i.name}×${i.qty}`).join(', ')} (${S.esc(r.refundMode)})</div>
              </div>
              <b class="down">-${S.cash(r.totalRefund)}</b>
            </div>
          `).join('')
        : '<p class="hint">No sales returns recorded.</p>';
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
    document.getElementById('returnDialogTitle').textContent = `Return Items · ${sale.invoiceNo}`;
    document.getElementById('returnDate').value = S.todayISO();
    document.getElementById('returnReason').value = '';
    const rowsEl = document.getElementById('returnItemsBody');
    rowsEl.innerHTML = (sale.items || []).map((l, idx) => {
      const rem = Math.max(0, S.num(l.qty, 0) - S.num(l.returnedQty, 0));
      return `
        <div class="tx-item" style="cursor:default">
          <div style="min-width:0">
            <b>${S.esc(l.name)}</b>
            <div class="hint">Sold: ${l.qty} · Already returned: ${l.returnedQty || 0} · Returnable: ${rem}</div>
          </div>
          <input type="number" min="0" max="${rem}" value="0" data-ret-idx="${idx}" style="width:82px" ${rem === 0 ? 'disabled' : ''}>
        </div>
      `;
    }).join('');
    document.getElementById('returnDialog').showModal();
  }

  function printActiveInvoice() {
    const sale = S.state.sales.find(s => s.id === activeInvoiceSaleId);
    if (!sale) return;
    document.body.classList.add('printing-invoice');
    const cleanup = () => document.body.classList.remove('printing-invoice');
    if (window.JoyAndroid && typeof window.JoyAndroid.printCurrentPage === 'function') {
      window.JoyAndroid.printCurrentPage(sale.invoiceNo || 'JOY-INVOICE');
      setTimeout(cleanup, 1200);
    } else {
      window.addEventListener('afterprint', cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1500);
    }
  }

  function exportActiveInvoiceHtml() {
    const sale = S.state.sales.find(s => s.id === activeInvoiceSaleId);
    if (!sale || !B) return;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${S.esc(sale.invoiceNo)}</title><style>body{font-family:sans-serif;padding:16px;color:#111}.inv-sheet{max-width:780px;margin:auto;border:1px solid #ccc;padding:16px}.inv-a4-head,.inv-party-box,.inv-a4-footer,.inv-sign-row{display:flex;justify-content:space-between;gap:14px;margin-bottom:12px}table{width:100%;border-collapse:collapse;margin:10px 0}th,td{border:1px solid #ccc;padding:6px;font-size:12px;text-align:left}.num{text-align:right}.inv-summary-box{min-width:220px}.inv-summary-box div{display:flex;justify-content:space-between;padding:2px 0}.inv-grand-row{border-top:2px solid #111;margin-top:4px;padding-top:4px;font-size:15px}</style></head><body>${renderInvoiceMarkup(sale, invoicePaperFormat)}</body></html>`;
    const fname = `${sale.invoiceNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.html`;
    if (window.JoyAndroid && window.JoyAndroid.shareFile) {
      window.JoyAndroid.shareFile(fname, 'text/html', html);
    } else {
      B.exportFileUniversal(fname, 'text/html', html);
    }
  }

  function wireBillingEvents() {
    if (typeof document === 'undefined') return;

    document.querySelectorAll('[data-bill-mode]').forEach(btn => {
      btn.onclick = () => {
        posBillingMode = btn.dataset.billMode;
        renderPosCart();
      };
    });

    document.getElementById('posGstInclusive')?.addEventListener('change', e => {
      posGstInclusive = e.target.checked;
      renderPosCart();
    });
    document.getElementById('posSupplyType')?.addEventListener('change', e => {
      posSupplyType = e.target.value;
      renderPosCart();
    });
    document.getElementById('posRoundOff')?.addEventListener('change', e => {
      posRoundOff = e.target.checked;
      renderPosCart();
    });
    document.getElementById('posBillDiscType')?.addEventListener('change', renderPosCart);
    document.getElementById('posBillDiscVal')?.addEventListener('input', renderPosCart);
    document.getElementById('posPaymentMode')?.addEventListener('change', renderPosCart);
    document.getElementById('posPaidAmount')?.addEventListener('input', renderPosCart);

    document.getElementById('posAddSelectedBtn')?.addEventListener('click', () => {
      const id = document.getElementById('posProductSelect').value;
      if (!id) return S.toast('Choose a product first', true);
      const qty = S.num(document.getElementById('posQuickQty').value, 1);
      if (addProductToCart(id, qty)) {
        document.getElementById('posQuickQty').value = 1;
      }
    });

    document.getElementById('posQuickBarcodeForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const inp = document.getElementById('posQuickBarcode');
      const code = inp.value.trim();
      if (!code) return;
      const found = S.findByBarcodeOrSku(code);
      if (!found) {
        S.toast(`No product matches "${code}"`, true);
        return;
      }
      const qty = S.num(document.getElementById('posQuickQty').value, 1);
      if (addProductToCart(found, qty)) {
        inp.value = '';
        document.getElementById('posQuickQty').value = 1;
        S.toast(`Added ${found.name} × ${qty}`);
      }
    });

    document.getElementById('posCustName')?.addEventListener('change', e => {
      const name = e.target.value.trim().toLowerCase();
      const cust = S.state.credits.find(c => c.name.trim().toLowerCase() === name);
      if (cust) {
        if (cust.phone && !document.getElementById('posCustPhone').value) document.getElementById('posCustPhone').value = cust.phone;
        if (cust.address && !document.getElementById('posCustAddress').value) document.getElementById('posCustAddress').value = cust.address;
        if (cust.gstin && !document.getElementById('posCustGstin').value) document.getElementById('posCustGstin').value = cust.gstin;
      }
    });

    document.getElementById('posCustState')?.addEventListener('change', e => {
      const cState = e.target.value.trim().toLowerCase();
      const sState = (S.state.settings.shopState || '').trim().toLowerCase();
      if (cState && sState && cState !== sState) {
        posSupplyType = 'inter';
      } else {
        posSupplyType = 'intra';
      }
      renderPosCart();
    });

    document.getElementById('posClearCartBtn')?.addEventListener('click', () => {
      clearPosCart();
      S.toast('Cart cleared');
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
        date: document.getElementById('posSaleDate').value || S.todayISO(),
        customerName: document.getElementById('posCustName').value.trim() || 'Walk-in Customer',
        customerPhone: document.getElementById('posCustPhone').value.trim(),
        customerAddress: document.getElementById('posCustAddress').value.trim(),
        customerGstin: document.getElementById('posCustGstin').value.trim(),
        customerState: document.getElementById('posCustState').value.trim() || S.state.settings.shopState,
        paymentMode: document.getElementById('posPaymentMode').value,
        paidAmount: S.num(document.getElementById('posPaidAmount').value, 0),
        notes: document.getElementById('posSaleNotes').value.trim()
      });

      if (!res.ok) return S.toast(res.error, true);

      posCart = [];
      document.getElementById('posBillDiscVal').value = 0;
      document.getElementById('posCustName').value = '';
      document.getElementById('posCustPhone').value = '';
      document.getElementById('posCustAddress').value = '';
      document.getElementById('posCustGstin').value = '';
      document.getElementById('posSaleNotes').value = '';
      document.getElementById('posPaymentMode').value = 'cash';
      renderSalesView();
      S.toast(`Bill ${res.sale.invoiceNo} completed (${S.cash(res.sale.grandTotal)})`);
      openInvoiceModal(res.sale.id);
    });

    ['salesSearch', 'salesModeFilter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el[id === 'salesSearch' ? 'oninput' : 'onchange'] = renderSalesView;
    });

    document.getElementById('saleScanBtn')?.addEventListener('click', () => {
      if (global.JoyScanner) global.JoyScanner.setScanMode('cart');
      if (global.JoyApp) global.JoyApp.navigate('scanner');
      if (global.JoyScanner) global.JoyScanner.startCam();
    });

    // Invoice dialog
    document.getElementById('closeInvoiceDialog')?.addEventListener('click', () => document.getElementById('invoiceDialog').close());
    document.querySelectorAll('[data-inv-fmt]').forEach(btn => {
      btn.onclick = () => {
        invoicePaperFormat = btn.dataset.invFmt;
        if (activeInvoiceSaleId) openInvoiceModal(activeInvoiceSaleId);
      };
    });
    document.getElementById('printInvoiceBtn')?.addEventListener('click', printActiveInvoice);
    document.getElementById('shareInvoiceBtn')?.addEventListener('click', exportActiveInvoiceHtml);

    // Return dialog
    document.getElementById('closeReturnDialog')?.addEventListener('click', () => document.getElementById('returnDialog').close());
    document.getElementById('cancelReturnBtn')?.addEventListener('click', () => document.getElementById('returnDialog').close());
    document.getElementById('returnForm')?.addEventListener('submit', e => {
      e.preventDefault();
      if (!activeReturnSaleId) return;
      const qtys = {};
      document.querySelectorAll('#returnItemsBody [data-ret-idx]').forEach(inp => {
        qtys[inp.dataset.retIdx] = S.num(inp.value, 0);
      });
      const res = processSalesReturn({
        saleId: activeReturnSaleId,
        returnQuantities: qtys,
        refundMode: document.getElementById('returnRefundMode').value,
        reason: document.getElementById('returnReason').value.trim() || 'Sales return',
        date: document.getElementById('returnDate').value || S.todayISO()
      });
      if (!res.ok) return S.toast(res.error, true);
      document.getElementById('returnDialog').close();
      S.toast(`Return ${res.retRecord.returnNo} saved (${S.cash(res.retRecord.totalRefund)})`);
    });
  }

  const api = {
    calculateBillTotals,
    addProductToCart,
    getPosCart,
    clearPosCart,
    nextInvoiceNumber,
    commitSaleRecord,
    cancelSale,
    processSalesReturn,
    renderInvoiceMarkup,
    renderPosCart,
    renderSalesView,
    openInvoiceModal,
    wireBillingEvents
  };

  global.JoyBilling = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
