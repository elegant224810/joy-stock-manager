/* ==========================================================================
   JOY STOCK MANAGER V5 — Transactional IndexedDB Store, Migration & Audit Engine
   ========================================================================== */
(function (global) {
  'use strict';

  const C = global.JoyCrypto || (typeof require !== 'undefined' ? require('./crypto.js') : null);

  const DB_NAME = 'joy_stock_v4_db';
  const DB_VERSION = 1;

  const STORES = {
    products: { keyPath: 'id', indexes: [['barcode', 'barcode', false], ['sku', 'sku', false], ['category', 'category', false], ['brand', 'brand', false], ['status', 'status', false]] },
    sales: { keyPath: 'id', indexes: [['invoiceNo', 'invoiceNo', true], ['date', 'date', false], ['customerId', 'customerId', false], ['status', 'status', false]] },
    saleItems: { keyPath: 'id', indexes: [['saleId', 'saleId', false], ['itemId', 'itemId', false], ['date', 'date', false]] },
    purchases: { keyPath: 'id', indexes: [['invoiceNo', 'invoiceNo', false], ['date', 'date', false], ['supplierId', 'supplierId', false]] },
    purchaseItems: { keyPath: 'id', indexes: [['purchaseId', 'purchaseId', false], ['itemId', 'itemId', false], ['date', 'date', false]] },
    suppliers: { keyPath: 'id', indexes: [['name', 'name', false]] },
    customers: { keyPath: 'id', indexes: [['name', 'name', false], ['phone', 'phone', false]] },
    expenses: { keyPath: 'id', indexes: [['date', 'date', false], ['type', 'type', false], ['category', 'category', false]] },
    payments: { keyPath: 'id', indexes: [['partyId', 'partyId', false], ['date', 'date', false], ['mode', 'mode', false]] },
    returns: { keyPath: 'id', indexes: [['saleId', 'saleId', false], ['date', 'date', false]] },
    stockMovements: { keyPath: 'id', indexes: [['itemId', 'itemId', false], ['date', 'date', false], ['type', 'type', false]] },
    notes: { keyPath: 'id', indexes: [['noteType', 'noteType', false], ['date', 'date', false], ['refNo', 'refNo', false]] },
    warranties: { keyPath: 'id', indexes: [['serialNumber', 'serialNumber', false], ['expiryDate', 'expiryDate', false], ['itemId', 'itemId', false]] },
    priceHistory: { keyPath: 'id', indexes: [['itemId', 'itemId', false], ['date', 'date', false]] },
    auditLogs: { keyPath: 'id', indexes: [['timestamp', 'timestamp', false], ['category', 'category', false]] },
    backups: { keyPath: 'id', indexes: [['createdAt', 'createdAt', false], ['tier', 'tier', false], ['checksum', 'checksum', false]] },
    syncLog: { keyPath: 'id', indexes: [['timestamp', 'timestamp', false], ['status', 'status', false]] },
    users: { keyPath: 'id', indexes: [['role', 'role', false]] },
    meta: { keyPath: 'key', indexes: [] }
  };

  const LEGACY_KEYS = {
    items: 'joy-stock-manager-v1',
    tx: 'joy-stock-transactions-v1',
    cats: 'joy-stock-categories-v1',
    sups: 'joy-stock-suppliers-v1',
    theme: 'joy-stock-theme',
    sales: 'joy-stock-sales-v3',
    returns: 'joy-stock-returns-v3',
    purchases: 'joy-stock-purchases-v3',
    cashbook: 'joy-stock-cashbook-v3',
    credits: 'joy-stock-credits-v3',
    warranties: 'joy-stock-warranties-v3',
    priceHistory: 'joy-stock-price-history-v3',
    movements: 'joy-stock-movements-v3',
    settings: 'joy-stock-settings-v3',
    backupMeta: 'joy-stock-backup-meta-v3',
    googleClientId: 'joyGoogleClientId'
  };

  const DEFAULT_SETTINGS = {
    shopName: 'JOY STOCK MANAGER',
    shopTagline: 'Royal Gold Edition',
    shopPhone: '',
    shopEmail: '',
    shopAddress: '',
    shopGstin: '',
    shopState: 'Maharashtra',
    shopStateCode: '27',
    shopUpiId: '',
    language: 'en', // 'en' | 'hi'
    theme: 'royal-dark',
    defaultLowStock: 5,
    scannerBeep: true,
    scannerContinuous: true,
    scannerAskQty: true,
    defaultBillingMode: 'gst',
    defaultGstInclusive: false,
    gstPrefix: 'GST-',
    nextGstSeq: 1,
    nonGstPrefix: 'BILL-',
    nextNonGstSeq: 1,
    invoiceTemplate: 'a4', // 'a4' | 'classic' | 'thermal'
    invoiceFooter: 'Thank you for your business! Warranty claims require original invoice & serial number.',
    deadStockDays: 30,
    autoBackupEnabled: true,
    autoBackupToDownloads: false,
    autoBackupToDrive: false,
    encryptBackups: true,
    retentionDaily: 30,
    retentionMonthly: 12,
    retentionYearly: 5,
    googleClientId: '',
    autoSyncEnabled: false,
    locations: ['Main Store'],
    customCategories: [],
    categoryMeta: {}, // { [catName]: { subcategories: [], defaultGstRate: 18, defaultHsn: '' } }
    backupSchedule: 'daily', // 'daily' | 'weekly' | 'on_change'
    rolePermissions: null,
    dashboardWidgets: {
      todayPulse: true,
      valuation: true,
      charts: true,
      bestDead: true,
      alertsMovements: true,
      recentTx: true
    },
    fyClosedUntil: '', // YYYY-MM-DD financial year lock date
    aiMode: 'offline', // 'offline' | 'gemini' | 'openai'
    aiModel: ''
  };

  const VALID_THEMES = [
    'royal-dark',
    'royal-light',
    'antigem-midnight',
    'antigem-emerald',
    'antigem-nebula',
    'antigem-light',
    'classic'
  ];

  const DEFAULT_USERS = [
    {
      id: 'user-owner',
      name: 'Owner',
      role: 'owner',
      active: true,
      permissions: {
        editPrices: true,
        adjustStock: true,
        approveRefund: true,
        viewProfit: true,
        manageBackups: true,
        manageUsers: true,
        cancelBills: true,
        exportData: true
      }
    }
  ];

  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  const DEFAULT_HSN_CODES = [
    { code: '8418', type: 'HSN', description: 'Refrigerators, Freezers & Cooling Equipment', gstRate: 18 },
    { code: '8415', type: 'HSN', description: 'Air Conditioning Machines', gstRate: 28 },
    { code: '8479', type: 'HSN', description: 'Air Coolers & Domestic Appliances', gstRate: 18 },
    { code: '8516', type: 'HSN', description: 'Water Heaters, Electric Irons & Kettles', gstRate: 18 },
    { code: '8450', type: 'HSN', description: 'Washing Machines', gstRate: 18 },
    { code: '8528', type: 'HSN', description: 'TVs, Monitors & Projectors', gstRate: 18 },
    { code: '8471', type: 'HSN', description: 'Computers, Printers & Peripherals', gstRate: 18 },
    { code: '8544', type: 'HSN', description: 'Insulated Wires, Cables & Connectors', gstRate: 18 },
    { code: '8504', type: 'HSN', description: 'Transformers, Inverters & Chargers', gstRate: 18 },
    { code: '8507', type: 'HSN', description: 'Electric Batteries & Accumulators', gstRate: 28 },
    { code: '9987', type: 'SAC', description: 'Installation, Maintenance & Repair Services', gstRate: 18 }
  ];

  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }
  function num(n, fallback = 0) { const v = Number(n); return Number.isFinite(v) ? v : fallback; }
  function esc(s) { return C ? C.esc(s) : String(s ?? ''); }

  function cash(n) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(num(n, 0));
  }

  function changePct(a, b) {
    const base = num(b, 0);
    return base !== 0 ? ((num(a, 0) - base) / base) * 100 : null;
  }

  function pctText(v) {
    return v === null || v === undefined ? 'Not set' : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}%`;
  }

  function todayISO(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDaysISO(dateStr, days) {
    const d = new Date((dateStr || todayISO()) + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return todayISO();
    d.setDate(d.getDate() + Number(days || 0));
    return todayISO(d);
  }

  function addMonthsISO(dateStr, months) {
    const d = new Date((dateStr || todayISO()) + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return todayISO();
    const day = d.getDate();
    d.setMonth(d.getMonth() + Number(months || 0));
    if (d.getDate() < day) d.setDate(0);
    return todayISO(d);
  }

  function daysBetween(fromISO, toISO = todayISO()) {
    const a = new Date((fromISO || todayISO()) + 'T00:00:00');
    const b = new Date((toISO || todayISO()) + 'T00:00:00');
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function genSKU(name) {
    const prefix = (name || 'ITM').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'ITM';
    return `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
  }

  function amountInWords(amount) {
    const totalPaise = Math.round(Math.abs(num(amount, 0)) * 100);
    const rupees = Math.floor(totalPaise / 100);
    const paise = totalPaise % 100;
    if (rupees === 0 && paise === 0) return 'Zero Rupees Only';
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    const two = n => n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
    const three = n => { const h = Math.floor(n / 100), r = n % 100; return (h ? ones[h] + ' Hundred' + (r ? ' ' : '') : '') + (r ? two(r) : ''); };
    const conv = n => {
      if (!n) return '';
      const cr = Math.floor(n / 10000000), lk = Math.floor((n % 10000000) / 100000), th = Math.floor((n % 100000) / 1000), rs = n % 1000;
      const p = [];
      if (cr) p.push(conv(cr) + ' Crore');
      if (lk) p.push(two(lk) + ' Lakh');
      if (th) p.push(two(th) + ' Thousand');
      if (rs) p.push(three(rs));
      return p.join(' ').trim();
    };
    let w = rupees ? `${conv(rupees)} Rupees` : '';
    if (paise) w += `${w ? ' and ' : ''}${two(paise)} Paise`;
    return (w || 'Zero Rupees') + ' Only';
  }

  /* ---------- UI DIALOG & TOAST HELPERS ---------- */
  let toastTimer = null;
  function toast(msg, isError = false) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', Boolean(isError));
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  let confirmResolver = null;
  function askConfirm(title, message, okLabel = 'Confirm') {
    if (typeof document === 'undefined') return Promise.resolve(true);
    const dlg = document.getElementById('confirmDialog');
    if (!dlg) return Promise.resolve(true);
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    document.getElementById('confirmOk').textContent = okLabel;
    dlg.showModal();
    return new Promise(resolve => { confirmResolver = resolve; });
  }

  let promptResolver = null;
  function askPrompt(title, label, initialValue = '', inputType = 'text') {
    if (typeof document === 'undefined') return Promise.resolve(null);
    const dlg = document.getElementById('promptDialog');
    if (!dlg) return Promise.resolve(null);
    document.getElementById('promptTitle').textContent = title;
    document.getElementById('promptLabel').firstChild.textContent = label + ' ';
    const input = document.getElementById('promptInput');
    input.type = inputType;
    input.value = initialValue;
    dlg.showModal();
    setTimeout(() => input.focus(), 40);
    return new Promise(resolve => { promptResolver = resolve; });
  }

  /* ---------- APPLICATION IN-MEMORY STATE (SYNCED WITH INDEXEDDB) ---------- */
  const state = {
    items: [],
    sales: [],
    saleItems: [],
    purchases: [],
    purchaseItems: [],
    purchaseOrders: [],
    suppliers: [],
    credits: [], // Customers + Udhar + Loyalty + Group
    cashbook: [], // Expenses + Cash In/Out + Recurring
    payments: [], // Unified payment ledger
    salesReturns: [],
    movements: [],
    notes: [], // Quotations, Credit Notes, Debit Notes
    warranties: [],
    priceHistory: [],
    auditLogs: [],
    syncLog: [],
    syncQueue: [],
    heldBills: [],
    stockTakes: [],
    reconciliations: [],
    hsnCodes: JSON.parse(JSON.stringify(DEFAULT_HSN_CODES)),
    users: JSON.parse(JSON.stringify(DEFAULT_USERS)),
    fyClosings: [],
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    security: {
      pinEnabled: false,
      pinSalt: '',
      pinHash: '',
      biometricEnabled: false,
      autoLockMinutes: 5,
      failedAttempts: 0,
      lockedUntil: 0,
      activeUserId: 'user-owner',
      recoveryKeyHash: ''
    },
    backupMeta: {
      lastAutoDate: '',
      lastBackupAt: '',
      lastChecksum: '',
      lastPreRestoreId: '',
      lastDriveSyncAt: '',
      lastFailure: '',
      driveHistory: []
    },
    migrationHistory: [],
    diagnosticsErrors: []
  };

  /* ---------- NORMALIZERS ---------- */
  function cleanStringArray(arr, maxItemLen = 64, maxCount = 20) {
    if (typeof arr === 'string') {
      arr = arr.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
    }
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
      const val = C ? C.sanitizeText(raw, maxItemLen) : String(raw || '').trim().slice(0, maxItemLen);
      if (!val) continue;
      const key = val.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(val);
      if (out.length >= maxCount) break;
    }
    return out;
  }

  function normalizeItem(raw) {
    const qty = Math.max(0, round3(num(raw.quantity, 0)));
    const locs = (raw.locations && typeof raw.locations === 'object') ? { ...raw.locations } : { 'Main Store': qty };
    const gstRate = raw.gstRate === '' || raw.gstRate === undefined ? 18 : Math.max(0, num(raw.gstRate, 18));
    const purchaseGstRate = raw.purchaseGstRate === '' || raw.purchaseGstRate === undefined ? gstRate : Math.max(0, num(raw.purchaseGstRate, gstRate));
    const status = raw.status === 'inactive' ? 'inactive' : raw.status === 'draft' ? 'draft' : 'active';
    const altBarcodes = cleanStringArray(raw.alternateBarcodes, 64, 15)
      .filter(b => b.toLowerCase() !== String(raw.barcode || '').trim().toLowerCase());
    const gallery = Array.isArray(raw.gallery)
      ? raw.gallery.map(u => C ? C.sanitizeImageUrl(u) : u).filter(Boolean).slice(0, 6)
      : [];
    const primaryImg = C ? C.sanitizeImageUrl(raw.image || '') : (raw.image || '');
    const mergedGallery = primaryImg && !gallery.includes(primaryImg) ? [primaryImg, ...gallery].slice(0, 6) : gallery;

    const batches = Array.isArray(raw.batches) ? raw.batches.map(b => ({
      id: b.id || uid(),
      batchNo: C ? C.sanitizeText(b.batchNo || '', 40) : String(b.batchNo || '').trim(),
      quantity: Math.max(0, round3(num(b.quantity, 0))),
      buyPrice: Math.max(0, round2(num(b.buyPrice, num(raw.buyPrice, 0)))),
      purchaseDate: b.purchaseDate ? String(b.purchaseDate).slice(0, 10) : '',
      expiryDate: b.expiryDate ? String(b.expiryDate).slice(0, 10) : '',
      location: C ? C.sanitizeText(b.location || 'Main Store', 40) : String(b.location || 'Main Store'),
      notes: C ? C.sanitizeText(b.notes || '', 150) : String(b.notes || '')
    })).filter(b => b.batchNo || b.quantity > 0 || b.expiryDate) : [];

    const variants = Array.isArray(raw.variants) ? raw.variants.map(v => ({
      id: v.id || uid(),
      name: C ? C.sanitizeText(v.name || '', 80) : String(v.name || ''),
      size: C ? C.sanitizeText(v.size || '', 30) : String(v.size || ''),
      color: C ? C.sanitizeText(v.color || '', 30) : String(v.color || ''),
      model: C ? C.sanitizeText(v.model || '', 40) : String(v.model || ''),
      sku: C ? C.sanitizeText(v.sku || '', 48) : String(v.sku || ''),
      barcode: C ? C.sanitizeText(v.barcode || '', 64) : String(v.barcode || ''),
      buyPrice: Math.max(0, round2(num(v.buyPrice, num(raw.buyPrice, 0)))),
      sellPrice: Math.max(0, round2(num(v.sellPrice, num(raw.sellPrice, 0)))),
      mrp: v.mrp === '' || v.mrp === undefined ? '' : Math.max(0, round2(num(v.mrp, 0))),
      quantity: Math.max(0, round3(num(v.quantity, 0)))
    })) : [];

    const serialNumbers = Array.isArray(raw.serialNumbers) ? raw.serialNumbers.map(s => {
      if (typeof s === 'string') return { id: uid(), serial: s.trim(), batchNo: '', status: 'in_stock', notes: '' };
      return {
        id: s.id || uid(),
        serial: C ? C.sanitizeText(s.serial || '', 64) : String(s.serial || '').trim(),
        batchNo: C ? C.sanitizeText(s.batchNo || '', 40) : String(s.batchNo || '').trim(),
        status: ['in_stock', 'sold', 'service'].includes(s.status) ? s.status : 'in_stock',
        notes: C ? C.sanitizeText(s.notes || '', 160) : String(s.notes || '').trim()
      };
    }).filter(s => s.serial) : [];

    return {
      id: raw.id || uid(),
      name: C ? C.sanitizeText(raw.name || 'Unnamed Product', 120) : String(raw.name || 'Unnamed Product').trim(),
      sku: C ? C.sanitizeText(raw.sku || genSKU(raw.name), 48) : String(raw.sku || genSKU(raw.name)).trim(),
      barcode: C ? C.sanitizeText(raw.barcode || '', 64) : String(raw.barcode || '').trim(),
      alternateBarcodes: altBarcodes,
      category: C ? C.sanitizeText(raw.category || '', 60) : String(raw.category || '').trim(),
      subcategory: C ? C.sanitizeText(raw.subcategory || '', 60) : String(raw.subcategory || '').trim(),
      brand: C ? C.sanitizeText(raw.brand || '', 60) : String(raw.brand || '').trim(),
      modelNumber: C ? C.sanitizeText(raw.modelNumber || '', 60) : String(raw.modelNumber || '').trim(),
      partNumber: C ? C.sanitizeText(raw.partNumber || '', 60) : String(raw.partNumber || '').trim(),
      productType: raw.productType === 'service' ? 'service' : 'goods',
      tags: cleanStringArray(raw.tags, 32, 15),
      supplierId: raw.supplierId || '',
      supplier: C ? C.sanitizeText(raw.supplier || '', 80) : String(raw.supplier || '').trim(),
      description: C ? C.sanitizeText(raw.description || '', 500) : String(raw.description || '').trim(),
      notes: C ? C.sanitizeText(raw.notes || '', 500) : String(raw.notes || '').trim(),
      hsn: C ? C.sanitizeText(raw.hsn || '', 16) : String(raw.hsn || '').trim(),
      gstRate,
      purchaseGstRate,
      gstInclusive: Boolean(raw.gstInclusive),
      itcEligible: raw.itcEligible !== undefined ? Boolean(raw.itcEligible) : true,
      mrp: raw.mrp === '' || raw.mrp === undefined ? '' : Math.max(0, round2(num(raw.mrp, 0))),
      buyPrice: Math.max(0, round2(num(raw.buyPrice, 0))),
      purchaseDiscount: Math.max(0, round2(num(raw.purchaseDiscount, 0))),
      purchaseDiscountType: raw.purchaseDiscountType === 'pct' ? 'pct' : 'flat',
      purchaseExtraExpense: Math.max(0, round2(num(raw.purchaseExtraExpense, 0))),
      sellPrice: Math.max(0, round2(num(raw.sellPrice, 0))),
      minSellPrice: raw.minSellPrice === '' || raw.minSellPrice === undefined ? '' : Math.max(0, round2(num(raw.minSellPrice, 0))),
      wholesalePrice: raw.wholesalePrice === '' || raw.wholesalePrice === undefined ? '' : Math.max(0, round2(num(raw.wholesalePrice, 0))),
      dealerPrice: raw.dealerPrice === '' || raw.dealerPrice === undefined ? '' : Math.max(0, round2(num(raw.dealerPrice, 0))),
      marketPrice: raw.marketPrice === '' || raw.marketPrice === undefined ? '' : Math.max(0, round2(num(raw.marketPrice, 0))),
      quantity: qty,
      minStock: raw.minStock === '' || raw.minStock === undefined ? state.settings.defaultLowStock : Math.max(0, round3(num(raw.minStock, 5))),
      maxStock: raw.maxStock === '' || raw.maxStock === undefined ? 0 : Math.max(0, round3(num(raw.maxStock, 0))),
      reorderPoint: raw.reorderPoint === '' || raw.reorderPoint === undefined ? Math.max(0, round3(num(raw.minStock, 5))) : Math.max(0, round3(num(raw.reorderPoint, 5))),
      unit: C ? C.sanitizeText(raw.unit || 'pcs', 20) || 'pcs' : String(raw.unit || 'pcs').trim() || 'pcs',
      batchNo: C ? C.sanitizeText(raw.batchNo || '', 40) : String(raw.batchNo || '').trim(),
      expiryDate: raw.expiryDate ? String(raw.expiryDate).slice(0, 10) : '',
      hasExpiry: Boolean(raw.hasExpiry || raw.expiryDate || batches.some(b => b.expiryDate)),
      batches,
      variants,
      serialNumbers,
      isBundle: Boolean(raw.isBundle),
      bundleItems: Array.isArray(raw.bundleItems) ? raw.bundleItems : [],
      trackWarranty: Boolean(raw.trackWarranty),
      warrantyMonths: Math.max(0, num(raw.warrantyMonths, 0)),
      warrantyNotes: C ? C.sanitizeText(raw.warrantyNotes || '', 240) : String(raw.warrantyNotes || '').trim(),
      // Strictly preserve stored purchaseDate; never replace missing/older dates with todayISO()
      purchaseDate: raw.purchaseDate ? String(raw.purchaseDate).slice(0, 10) : '',
      status,
      locations: locs,
      image: primaryImg || mergedGallery[0] || '',
      gallery: mergedGallery,
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString(),
      lastSoldAt: raw.lastSoldAt || '',
      priceHistory: Array.isArray(raw.priceHistory) ? raw.priceHistory : [],
      stockHistory: Array.isArray(raw.stockHistory) ? raw.stockHistory : []
    };
  }

  function effectiveBuyCost(item) {
    const base = Math.max(0, num(item?.buyPrice, 0));
    const discVal = Math.max(0, num(item?.purchaseDiscount, 0));
    const discAmt = item?.purchaseDiscountType === 'pct' ? round2(base * Math.min(100, discVal) / 100) : round2(Math.min(base, discVal));
    const extra = Math.max(0, num(item?.purchaseExtraExpense, 0));
    return round2(Math.max(0, base - discAmt + extra));
  }

  /* ---------- INDEXEDDB WRAPPER ---------- */
  let dbInstance = null;

  function openDatabase() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          for (const [name, cfg] of Object.entries(STORES)) {
            let store;
            if (!db.objectStoreNames.contains(name)) {
              store = db.createObjectStore(name, { keyPath: cfg.keyPath });
            } else {
              store = e.target.transaction.objectStore(name);
            }
            for (const [idxName, path, unique] of cfg.indexes) {
              if (!store.indexNames.contains(idxName)) {
                store.createIndex(idxName, path, { unique: Boolean(unique) });
              }
            }
          }
        };
        req.onsuccess = () => {
          dbInstance = req.result;
          dbInstance.onversionchange = () => { dbInstance.close(); dbInstance = null; };
          resolve(dbInstance);
        };
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txToPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async function idbGetAll(storeName) {
    const db = await openDatabase();
    if (!db) return [];
    const tx = db.transaction(storeName, 'readonly');
    return reqToPromise(tx.objectStore(storeName).getAll());
  }

  async function idbPutRecord(storeName, record) {
    const db = await openDatabase();
    if (!db) return true;
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    return txToPromise(tx);
  }

  async function idbGetRecord(storeName, key) {
    const db = await openDatabase();
    if (!db) return null;
    const tx = db.transaction(storeName, 'readonly');
    return reqToPromise(tx.objectStore(storeName).get(key));
  }

  async function idbDeleteRecord(storeName, key) {
    const db = await openDatabase();
    if (!db) return true;
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    return txToPromise(tx);
  }

  async function flushStateToIndexedDB(storeFilter = null) {
    const db = await openDatabase();
    if (!db) return true;

    const allStores = storeFilter || [
      'products', 'sales', 'saleItems', 'purchases', 'purchaseItems',
      'suppliers', 'customers', 'expenses', 'payments', 'returns',
      'stockMovements', 'notes', 'warranties', 'priceHistory', 'auditLogs',
      'syncLog', 'users', 'meta'
    ];
    const tx = db.transaction(allStores, 'readwrite');
    const writeStore = (name, rows) => {
      if (!allStores.includes(name)) return;
      const st = tx.objectStore(name);
      st.clear();
      for (const row of rows) st.put(row);
    };

    writeStore('products', state.items);
    writeStore('sales', state.sales);
    writeStore('saleItems', buildRelationalSaleItems());
    writeStore('purchases', state.purchases);
    writeStore('purchaseItems', buildRelationalPurchaseItems());
    writeStore('suppliers', state.suppliers);
    writeStore('customers', state.credits);
    writeStore('expenses', state.cashbook);
    writeStore('payments', state.payments);
    writeStore('returns', state.salesReturns);
    writeStore('stockMovements', state.movements.slice(0, 1500));
    writeStore('notes', state.notes);
    writeStore('warranties', state.warranties);
    writeStore('priceHistory', state.priceHistory.slice(0, 1000));
    writeStore('auditLogs', state.auditLogs.slice(0, 1000));
    writeStore('syncLog', state.syncLog.slice(0, 300));
    writeStore('users', state.users);

    if (allStores.includes('meta')) {
      const metaStore = tx.objectStore('meta');
      // Never store client secrets or OAuth access tokens in meta or localStorage!
      const cleanSettings = { ...state.settings };
      delete cleanSettings.googleClientSecret;
      delete cleanSettings.aiApiKey;

      metaStore.put({ key: 'schemaVersion', value: 5 });
      metaStore.put({ key: 'settings', value: cleanSettings });
      metaStore.put({ key: 'security', value: state.security });
      metaStore.put({ key: 'backupMeta', value: state.backupMeta });
      metaStore.put({ key: 'purchaseOrders', value: state.purchaseOrders });
      metaStore.put({ key: 'heldBills', value: state.heldBills });
      metaStore.put({ key: 'stockTakes', value: state.stockTakes });
      metaStore.put({ key: 'reconciliations', value: state.reconciliations });
      metaStore.put({ key: 'hsnCodes', value: state.hsnCodes });
      metaStore.put({ key: 'syncQueue', value: state.syncQueue });
      metaStore.put({ key: 'fyClosings', value: state.fyClosings });
      metaStore.put({ key: 'migrationHistory', value: state.migrationHistory });
    }

    return txToPromise(tx);
  }

  function buildRelationalSaleItems() {
    const out = [];
    for (const s of state.sales) {
      (s.items || []).forEach((line, idx) => {
        out.push({
          id: `${s.id}#${idx}`,
          saleId: s.id,
          invoiceNo: s.invoiceNo,
          date: s.date,
          itemId: line.itemId || '',
          name: line.name,
          qty: line.qty,
          returnedQty: line.returnedQty || 0,
          unitPrice: line.unitPrice,
          taxableAmount: line.taxableAmount,
          gstRate: line.gstRate,
          gstAmount: line.gstAmount,
          lineTotal: line.lineTotal
        });
      });
    }
    return out;
  }

  function buildRelationalPurchaseItems() {
    const out = [];
    for (const p of state.purchases) {
      (p.items || []).forEach((line, idx) => {
        out.push({
          id: `${p.id}#${idx}`,
          purchaseId: p.id,
          invoiceNo: p.invoiceNo,
          date: p.date,
          itemId: line.itemId || '',
          name: line.name,
          qty: line.qty,
          unitCost: line.unitCost,
          lineTotal: line.lineTotal
        });
      });
    }
    return out;
  }

  /* ---------- SAFE V2 / V3 LEGACY MIGRATION ---------- */
  function readLocalJson(key, fallback) {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  async function migrateFromLegacyStorageIfNeeded() {
    if (typeof localStorage === 'undefined') return { migrated: false };
    const legItems = readLocalJson(LEGACY_KEYS.items, []);
    const legSales = readLocalJson(LEGACY_KEYS.sales, []);
    const legTx = readLocalJson(LEGACY_KEYS.tx, []);
    const legCats = readLocalJson(LEGACY_KEYS.cats, []);
    const legSups = readLocalJson(LEGACY_KEYS.sups, []);
    const legPurchases = readLocalJson(LEGACY_KEYS.purchases, []);
    const legReturns = readLocalJson(LEGACY_KEYS.returns, []);
    const legCash = readLocalJson(LEGACY_KEYS.cashbook, []);
    const legCredits = readLocalJson(LEGACY_KEYS.credits, []);
    const legWar = readLocalJson(LEGACY_KEYS.warranties, []);
    const legPrices = readLocalJson(LEGACY_KEYS.priceHistory, []);
    const legMovements = readLocalJson(LEGACY_KEYS.movements, []);
    const legSettings = readLocalJson(LEGACY_KEYS.settings, {});
    const legBackupMeta = readLocalJson(LEGACY_KEYS.backupMeta, {});
    const legClientId = localStorage.getItem(LEGACY_KEYS.googleClientId) || '';
    const legTheme = localStorage.getItem(LEGACY_KEYS.theme) || '';

    const hasLegacy = legItems.length || legSales.length || legTx.length || legPurchases.length || legCash.length || legCredits.length || legWar.length;

    // Purge unsafe secrets immediately from localStorage if present from v3
    if (legSettings && 'googleClientSecret' in legSettings) {
      delete legSettings.googleClientSecret;
      try { localStorage.setItem(LEGACY_KEYS.settings, JSON.stringify(legSettings)); } catch {}
    }

    if (!hasLegacy) return { migrated: false };

    state.items = legItems.map(normalizeItem);
    state.suppliers = Array.isArray(legSups) ? legSups : [];
    state.sales = Array.isArray(legSales) ? legSales : [];
    state.salesReturns = Array.isArray(legReturns) ? legReturns : [];
    state.purchases = Array.isArray(legPurchases) ? legPurchases : [];
    state.cashbook = Array.isArray(legCash) ? legCash : [];
    state.credits = Array.isArray(legCredits) ? legCredits : [];
    state.warranties = Array.isArray(legWar) ? legWar : [];
    state.priceHistory = Array.isArray(legPrices) ? legPrices : [];
    state.movements = Array.isArray(legMovements) ? legMovements : [];

    // Migrate pure v2 transactions if v3 sales/purchases were empty
    if (state.sales.length === 0 && Array.isArray(legTx) && legTx.length > 0) {
      const lSales = legTx.filter(t => t.type === 'sale');
      lSales.forEach((t, idx) => {
        const total = round2(num(t.total, num(t.qty, 1) * num(t.unitPrice, 0)));
        const buyCost = round2(num(t.buyCost, 0));
        state.sales.push({
          id: t.id || uid(),
          invoiceNo: `LEGACY-${String(lSales.length - idx).padStart(4, '0')}`,
          billingMode: 'non-gst',
          gstInclusive: false,
          supplyType: 'intra',
          date: t.date || todayISO(),
          createdAt: t.createdAt || new Date().toISOString(),
          customerId: '',
          customerName: t.party || 'Walk-in Customer',
          customerPhone: '',
          customerAddress: '',
          customerGstin: '',
          customerState: state.settings.shopState,
          items: [{
            itemId: t.itemId || '',
            name: t.itemName || 'Product',
            sku: '',
            barcode: t.barcode || '',
            hsn: '',
            qty: num(t.qty, 1),
            returnedQty: 0,
            unitPrice: num(t.unitPrice, 0),
            buyPrice: num(t.qty, 1) ? round2(buyCost / num(t.qty, 1)) : 0,
            discountType: 'flat',
            discountValue: 0,
            discountAmount: 0,
            gstRate: 0,
            taxableAmount: total,
            cgst: 0,
            sgst: 0,
            igst: 0,
            gstAmount: 0,
            lineTotal: total,
            serialNumbers: [],
            warrantyMonths: 0
          }],
          subtotal: total,
          itemDiscountTotal: 0,
          billDiscountType: 'flat',
          billDiscountValue: 0,
          billDiscountAmount: 0,
          taxableTotal: total,
          cgstTotal: 0,
          sgstTotal: 0,
          igstTotal: 0,
          gstTotal: 0,
          roundOff: 0,
          grandTotal: total,
          totalCost: buyCost,
          paymentMode: 'cash',
          paidAmount: total,
          balanceDue: 0,
          notes: t.note || 'Migrated from v2',
          status: 'completed'
        });
      });
    }
    if (state.purchases.length === 0 && Array.isArray(legTx) && legTx.length > 0) {
      const lPurs = legTx.filter(t => t.type === 'purchase');
      lPurs.forEach((t, idx) => {
        const total = round2(num(t.total, num(t.qty, 1) * num(t.unitPrice, 0)));
        state.purchases.push({
          id: t.id || uid(),
          invoiceNo: `PINV-${String(lPurs.length - idx).padStart(4, '0')}`,
          supplier: t.party || 'Supplier',
          date: t.date || todayISO(),
          createdAt: t.createdAt || new Date().toISOString(),
          paymentStatus: 'paid',
          paidAmount: total,
          expenses: 0,
          items: [{ itemId: t.itemId || '', name: t.itemName || 'Product', qty: num(t.qty, 1), unitCost: num(t.unitPrice, 0), prevBuyPrice: num(t.unitPrice, 0), lineTotal: total }],
          subtotal: total,
          total,
          notes: t.note || 'Migrated from v2'
        });
      });
    }

    state.settings = Object.assign({}, DEFAULT_SETTINGS, legSettings || {});
    if (Array.isArray(legCats)) {
      state.settings.customCategories = [...new Set([...(state.settings.customCategories || []), ...legCats])];
    }
    if (legClientId && !state.settings.googleClientId) state.settings.googleClientId = legClientId;
    if (legTheme && VALID_THEMES.includes(legTheme)) state.settings.theme = legTheme;
    delete state.settings.googleClientSecret;

    state.backupMeta = Object.assign({}, state.backupMeta, legBackupMeta || {});
    state.migrationHistory.unshift({
      id: uid(),
      date: new Date().toISOString(),
      fromVersion: legSales.length ? 'v3-localStorage' : 'v2-localStorage',
      toVersion: 'v4-IndexedDB',
      counts: { items: state.items.length, sales: state.sales.length, purchases: state.purchases.length, credits: state.credits.length, warranties: state.warranties.length }
    });

    // Store a pre-upgrade safety backup directly in IndexedDB before clearing legacy core keys
    await idbPutRecord('backups', {
      id: 'pre-v4-migration-' + Date.now(),
      createdAt: new Date().toISOString(),
      dateKey: todayISO(),
      tier: 'pre-upgrade',
      kind: 'pre-upgrade',
      encrypted: false,
      verified: true,
      checksum: C ? await C.computeCanonicalSha256({ items: state.items, sales: state.sales, purchases: state.purchases }) : '',
      itemCount: state.items.length,
      salesCount: state.sales.length,
      sizeBytes: 0,
      payload: {
        app: 'JOY STOCK MANAGER',
        version: 4,
        createdAt: new Date().toISOString(),
        data: { items: state.items, sales: state.sales, purchases: state.purchases, suppliers: state.suppliers, credits: state.credits, cashbook: state.cashbook, warranties: state.warranties, settings: state.settings }
      }
    });

    await flushStateToIndexedDB();

    // Remove raw business tables from localStorage (migrated to transactional IndexedDB), leaving only lightweight UI theme key
    [
      LEGACY_KEYS.items, LEGACY_KEYS.tx, LEGACY_KEYS.cats, LEGACY_KEYS.sups,
      LEGACY_KEYS.sales, LEGACY_KEYS.returns, LEGACY_KEYS.purchases, LEGACY_KEYS.cashbook,
      LEGACY_KEYS.credits, LEGACY_KEYS.warranties, LEGACY_KEYS.priceHistory, LEGACY_KEYS.movements,
      LEGACY_KEYS.settings, LEGACY_KEYS.backupMeta, LEGACY_KEYS.googleClientId, 'joy-stock-migrated-v3'
    ].forEach(k => { try { localStorage.removeItem(k); } catch {} });

    return { migrated: true, counts: state.migrationHistory[0].counts };
  }

  async function initDatabase() {
    const db = await openDatabase();
    if (!db) return { ok: true, mode: 'memory' };

    const metaRows = await idbGetAll('meta');
    const metaMap = new Map(metaRows.map(r => [r.key, r.value]));
    const schemaVer = metaMap.get('schemaVersion');

    if (!schemaVer) {
      const mig = await migrateFromLegacyStorageIfNeeded();
      if (!mig.migrated) {
        if (typeof localStorage !== 'undefined') {
          const theme = localStorage.getItem(LEGACY_KEYS.theme);
          if (theme && VALID_THEMES.includes(theme)) state.settings.theme = theme;
        }
        await flushStateToIndexedDB();
      }
      return { ok: true, migrated: mig.migrated, mode: 'indexeddb' };
    }

    // Load all tables cleanly from IndexedDB
    const [
      products, sales, purchases, suppliers, customers,
      expenses, payments, returns, stockMovements, notes,
      warranties, priceHistory, auditLogs, syncLog, users
    ] = await Promise.all([
      idbGetAll('products'), idbGetAll('sales'), idbGetAll('purchases'), idbGetAll('suppliers'), idbGetAll('customers'),
      idbGetAll('expenses'), idbGetAll('payments'), idbGetAll('returns'), idbGetAll('stockMovements'), idbGetAll('notes'),
      idbGetAll('warranties'), idbGetAll('priceHistory'), idbGetAll('auditLogs'), idbGetAll('syncLog'), idbGetAll('users')
    ]);

    state.items = products.map(normalizeItem);
    state.sales = sales.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    state.purchases = purchases.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    state.suppliers = suppliers;
    state.credits = customers;
    state.cashbook = expenses.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    state.payments = payments;
    state.salesReturns = returns.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    state.movements = stockMovements.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    state.notes = notes;
    state.warranties = warranties;
    state.priceHistory = priceHistory.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    state.auditLogs = auditLogs.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    state.syncLog = syncLog;
    state.users = users.length ? users : JSON.parse(JSON.stringify(DEFAULT_USERS));

    state.settings = Object.assign({}, DEFAULT_SETTINGS, metaMap.get('settings') || {});
    state.security = Object.assign({}, state.security, metaMap.get('security') || {});
    state.backupMeta = Object.assign({}, state.backupMeta, metaMap.get('backupMeta') || {});
    state.purchaseOrders = Array.isArray(metaMap.get('purchaseOrders')) ? metaMap.get('purchaseOrders') : [];
    state.heldBills = Array.isArray(metaMap.get('heldBills')) ? metaMap.get('heldBills') : [];
    state.stockTakes = Array.isArray(metaMap.get('stockTakes')) ? metaMap.get('stockTakes') : [];
    state.reconciliations = Array.isArray(metaMap.get('reconciliations')) ? metaMap.get('reconciliations') : [];
    state.hsnCodes = Array.isArray(metaMap.get('hsnCodes')) && metaMap.get('hsnCodes').length ? metaMap.get('hsnCodes') : JSON.parse(JSON.stringify(DEFAULT_HSN_CODES));
    state.syncQueue = Array.isArray(metaMap.get('syncQueue')) ? metaMap.get('syncQueue') : [];
    state.fyClosings = Array.isArray(metaMap.get('fyClosings')) ? metaMap.get('fyClosings') : [];
    state.migrationHistory = Array.isArray(metaMap.get('migrationHistory')) ? metaMap.get('migrationHistory') : [];

    return { ok: true, mode: 'indexeddb' };
  }

  /* ---------- PERSISTENCE & AUDIT HELPERS ---------- */
  let renderCallback = null;
  let persistChain = Promise.resolve();

  function setRenderCallback(fn) {
    renderCallback = fn;
  }

  function logAudit({ category = 'system', action, detail = '', targetId = '', severity = 'info' }) {
    const activeUser = getActiveUser();
    state.auditLogs.unshift({
      id: uid(),
      timestamp: new Date().toISOString(),
      actorId: activeUser.id,
      actorName: activeUser.name,
      actorRole: activeUser.role,
      category,
      action,
      detail,
      targetId,
      severity
    });
    if (state.auditLogs.length > 1000) state.auditLogs.length = 1000;
  }

  function getActiveUser() {
    const found = state.users.find(u => u.id === state.security.activeUserId && u.active !== false);
    return found || state.users[0] || DEFAULT_USERS[0];
  }

  function hasPermission(permKey) {
    const u = getActiveUser();
    if (!u) return true;
    if (u.role === 'owner') return true;
    return Boolean(u.permissions && u.permissions[permKey]);
  }

  function persistAll(shouldRender = true, stores = null) {
    persistChain = persistChain
      .then(() => flushStateToIndexedDB(stores))
      .catch(err => {
        console.error('Database commit failed:', err);
        state.diagnosticsErrors.unshift({ timestamp: new Date().toISOString(), message: 'DB Write Error: ' + err.message });
        toast('Database save failed: ' + err.message, true);
      });
    if (shouldRender && typeof renderCallback === 'function') {
      renderCallback();
    }
    return persistChain;
  }

  /* ---------- DOMAIN LOOKUPS & LOGGERS ---------- */
  function minThreshold(item) {
    return item.minStock === '' || item.minStock === undefined ? num(state.settings.defaultLowStock, 5) : num(item.minStock, 5);
  }

  function getAllCategories() {
    const set = new Set((state.settings.customCategories || []).filter(Boolean));
    Object.keys(state.settings.categoryMeta || {}).forEach(c => { if (c) set.add(c); });
    state.items.forEach(x => { if (x.category) set.add(x.category.trim()); });
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function getCategoryMeta(cat) {
    const key = String(cat || '').trim();
    const meta = (state.settings.categoryMeta && state.settings.categoryMeta[key]) || {};
    const itemSubs = state.items.filter(x => (x.category || '').trim() === key && x.subcategory).map(x => x.subcategory.trim());
    const subs = [...new Set([...(meta.subcategories || []), ...itemSubs])].sort((a, b) => a.localeCompare(b));
    return {
      subcategories: subs,
      defaultGstRate: meta.defaultGstRate !== undefined && meta.defaultGstRate !== '' ? num(meta.defaultGstRate, 18) : 18,
      defaultHsn: meta.defaultHsn || ''
    };
  }

  function getAllTags() {
    const set = new Set();
    state.items.forEach(x => (x.tags || []).forEach(t => { if (t) set.add(t.trim()); }));
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function getAllBrands() {
    const set = new Set();
    state.items.forEach(x => { if (x.brand) set.add(x.brand.trim()); });
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function getAllSupplierNames() {
    const set = new Set(state.suppliers.map(s => s.name).filter(Boolean));
    state.items.forEach(x => { if (x.supplier) set.add(x.supplier.trim()); });
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function getAllUnits() {
    const set = new Set(['pcs', 'box', 'set', 'kg', 'ltr', 'mtr', 'pair']);
    state.items.forEach(x => { if (x.unit) set.add(x.unit.trim()); });
    return [...set];
  }

  function getItemAllBarcodes(item) {
    if (!item) return [];
    const list = [];
    if (item.barcode) list.push(String(item.barcode).trim());
    (item.alternateBarcodes || []).forEach(b => { if (b) list.push(String(b).trim()); });
    (item.variants || []).forEach(v => { if (v.barcode) list.push(String(v.barcode).trim()); });
    return [...new Set(list.filter(Boolean))];
  }

  function findByBarcodeOrSku(code) {
    const clean = String(code || '').trim().toLowerCase();
    if (!clean) return null;
    return (
      state.items.find(x => getItemAllBarcodes(x).some(b => b.toLowerCase() === clean)) ||
      state.items.find(x => String(x.sku || '').trim().toLowerCase() === clean) ||
      state.items.find(x => (x.variants || []).some(v => String(v.sku || '').trim().toLowerCase() === clean)) ||
      null
    );
  }

  function findDuplicateItems({ id = '', name = '', sku = '', barcode = '', alternateBarcodes = [] } = {}) {
    const cName = String(name || '').trim().toLowerCase();
    const cSku = String(sku || '').trim().toLowerCase();
    const checkCodes = new Set([barcode, ...(alternateBarcodes || [])].map(s => String(s || '').trim().toLowerCase()).filter(Boolean));
    const skuMatches = [];
    const barcodeMatches = [];
    const nameMatches = [];

    for (const x of state.items) {
      if (id && x.id === id) continue;
      if (cSku && String(x.sku || '').trim().toLowerCase() === cSku) skuMatches.push(x);
      const itemCodes = getItemAllBarcodes(x).map(b => b.toLowerCase());
      for (const code of checkCodes) {
        if (itemCodes.includes(code)) { barcodeMatches.push({ item: x, code }); break; }
      }
      const xName = String(x.name || '').trim().toLowerCase();
      if (cName.length >= 4 && xName && (xName === cName || xName.includes(cName) || cName.includes(xName))) {
        nameMatches.push(x);
      }
    }
    return { skuMatches, barcodeMatches, nameMatches };
  }

  function recordStockMovement({ item, type, delta, before, after, location = 'Main Store', fromLocation = '', toLocation = '', reason = '', note = '' }) {
    const entry = {
      id: uid(),
      date: todayISO(),
      createdAt: new Date().toISOString(),
      itemId: item.id,
      itemName: item.name,
      type,
      before: num(before, 0),
      delta: num(delta, 0),
      after: num(after, 0),
      location,
      fromLocation,
      toLocation,
      reason: reason || type,
      note: note || '',
      actor: getActiveUser().name
    };
    state.movements.unshift(entry);
    item.stockHistory = item.stockHistory || [];
    item.stockHistory.unshift({
      date: entry.createdAt,
      type,
      delta: entry.delta,
      before: entry.before,
      after: entry.after,
      location,
      note: reason || note || type
    });
    return entry;
  }

  function recordPriceChange({ item, supplier = '', source = 'Product Edit', prevBuy, newBuy, prevSell, newSell }) {
    if (round2(prevBuy) === round2(newBuy) && round2(prevSell) === round2(newSell)) return null;
    const prevMarginPct = num(prevSell) > 0 ? round2(((num(prevSell) - num(prevBuy)) / num(prevSell)) * 100) : 0;
    const newMarginPct = num(newSell) > 0 ? round2(((num(newSell) - num(newBuy)) / num(newSell)) * 100) : 0;
    const rec = {
      id: uid(),
      date: new Date().toISOString(),
      itemId: item.id,
      itemName: item.name,
      supplier: supplier || item.supplier || '',
      source,
      prevBuyPrice: round2(prevBuy),
      newBuyPrice: round2(newBuy),
      prevSellPrice: round2(prevSell),
      newSellPrice: round2(newSell),
      prevMarginPct,
      newMarginPct
    };
    state.priceHistory.unshift(rec);
    item.priceHistory = item.priceHistory || [];
    item.priceHistory.unshift({
      date: rec.date,
      buyPrice: rec.newBuyPrice,
      sellPrice: rec.newSellPrice,
      marginPct: rec.newMarginPct,
      supplier: rec.supplier,
      source
    });
    return rec;
  }

  function isDateInClosedFY(dateStr) {
    if (!state.settings.fyClosedUntil) return false;
    return String(dateStr || '') <= String(state.settings.fyClosedUntil);
  }

  function wireDialogConfirmPrompt() {
    if (typeof document === 'undefined') return;
    document.getElementById('confirmCancel')?.addEventListener('click', () => {
      document.getElementById('confirmDialog').close();
      if (confirmResolver) confirmResolver(false);
      confirmResolver = null;
    });
    document.getElementById('confirmOk')?.addEventListener('click', () => {
      document.getElementById('confirmDialog').close();
      if (confirmResolver) confirmResolver(true);
      confirmResolver = null;
    });
    document.getElementById('promptCancel')?.addEventListener('click', () => {
      document.getElementById('promptDialog').close();
      if (promptResolver) promptResolver(null);
      promptResolver = null;
    });
    const pOk = document.getElementById('promptOk');
    const pInp = document.getElementById('promptInput');
    pOk?.addEventListener('click', () => {
      const val = pInp.value.trim();
      document.getElementById('promptDialog').close();
      if (promptResolver) promptResolver(val || null);
      promptResolver = null;
    });
    pInp?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); pOk?.click(); }
    });
  }

  wireDialogConfirmPrompt();

  const api = {
    DB_NAME,
    STORES,
    DEFAULT_SETTINGS,
    DEFAULT_HSN_CODES,
    VALID_THEMES,
    DEFAULT_USERS,
    state,
    uid,
    round2,
    round3,
    num,
    esc,
    cash,
    changePct,
    pctText,
    todayISO,
    addDaysISO,
    addMonthsISO,
    daysBetween,
    formatDateTime,
    genSKU,
    amountInWords,
    toast,
    askConfirm,
    askPrompt,
    cleanStringArray,
    normalizeItem,
    effectiveBuyCost,
    openDatabase,
    idbGetAll,
    idbPutRecord,
    idbGetRecord,
    idbDeleteRecord,
    initDatabase,
    flushStateToIndexedDB,
    persistAll,
    setRenderCallback,
    logAudit,
    getActiveUser,
    hasPermission,
    minThreshold,
    getAllCategories,
    getCategoryMeta,
    getAllTags,
    getAllBrands,
    getAllSupplierNames,
    getAllUnits,
    getItemAllBarcodes,
    findByBarcodeOrSku,
    findDuplicateItems,
    recordStockMovement,
    recordPriceChange,
    isDateInClosedFY
  };

  global.JoyState = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
