/* ==========================================================================
   JOY STOCK MANAGER — State, Persistence, Migration & Core Utilities
   ========================================================================== */
(function (global) {
  'use strict';

  const KEYS = {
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
    migrated: 'joy-stock-migrated-v3'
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
    invoiceFooter: 'Thank you for your business! Warranty claims require original invoice & serial number.',
    deadStockDays: 30,
    autoBackupEnabled: true,
    autoBackupToDownloads: false,
    autoBackupToDrive: false,
    googleClientId: '',
    googleClientSecret: '',
    locations: ['Main Store']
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

  const hasStorage = typeof localStorage !== 'undefined';
  const hasDOM = typeof document !== 'undefined';

  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function num(n, fallback = 0) {
    const v = Number(n);
    return Number.isFinite(v) ? v : fallback;
  }

  function readJSON(key, fallback) {
    if (!hasStorage) return structuredCloneFallback(fallback);
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredCloneFallback(fallback);
      return JSON.parse(raw);
    } catch {
      return structuredCloneFallback(fallback);
    }
  }

  function structuredCloneFallback(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function safeSetJSON(key, val) {
    if (!hasStorage) return true;
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      console.error('Storage write failed for', key, e);
      return false;
    }
  }

  function cash(n) {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2
    }).format(num(n, 0));
  }

  function changePct(a, b) {
    const base = num(b, 0);
    return base !== 0 ? ((num(a, 0) - base) / base) * 100 : null;
  }

  function pctText(v) {
    return v === null || v === undefined ? 'Not set' : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}%`;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function todayISO(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function monthKey(dateStr) {
    return String(dateStr || todayISO()).slice(0, 7);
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
    return d.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function genSKU(name) {
    const prefix = (name || 'ITM').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'ITM';
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `${prefix}-${rand}`;
  }

  function amountInWords(amount) {
    const totalPaise = Math.round(Math.abs(num(amount, 0)) * 100);
    const rupees = Math.floor(totalPaise / 100);
    const paise = totalPaise % 100;
    if (rupees === 0 && paise === 0) return 'Zero Rupees Only';

    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
      'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    function twoDigits(n) {
      if (n < 20) return ones[n];
      return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
    }

    function threeDigits(n) {
      const h = Math.floor(n / 100);
      const rem = n % 100;
      return (h ? ones[h] + ' Hundred' + (rem ? ' ' : '') : '') + (rem ? twoDigits(rem) : '');
    }

    function convertInt(n) {
      if (n === 0) return '';
      const crore = Math.floor(n / 10000000);
      const lakh = Math.floor((n % 10000000) / 100000);
      const thousand = Math.floor((n % 100000) / 1000);
      const rest = n % 1000;
      const parts = [];
      if (crore) parts.push(convertInt(crore) + ' Crore');
      if (lakh) parts.push(twoDigits(lakh) + ' Lakh');
      if (thousand) parts.push(twoDigits(thousand) + ' Thousand');
      if (rest) parts.push(threeDigits(rest));
      return parts.join(' ').trim();
    }

    let words = rupees ? `${convertInt(rupees)} Rupees` : '';
    if (paise) words += `${words ? ' and ' : ''}${twoDigits(paise)} Paise`;
    return (words || 'Zero Rupees') + ' Only';
  }

  /* ---------- CANONICAL HASHING (DUPLICATE & CORRUPTION DETECTION) ---------- */
  function stableStringify(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
    const keys = Object.keys(obj).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
  }

  function fastHexHash(str) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  async function computeContentHash(dataObj) {
    const canonical = stableStringify(dataObj);
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      } catch {
        return 'fnv-' + fastHexHash(canonical);
      }
    }
    return 'fnv-' + fastHexHash(canonical);
  }

  /* ---------- UI HELPERS ---------- */
  let toastTimer = null;
  function toast(msg, isError = false) {
    if (!hasDOM) return;
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', Boolean(isError));
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  let confirmResolver = null;
  function askConfirm(title, message, okLabel = 'Confirm') {
    if (!hasDOM) return Promise.resolve(true);
    const dlg = document.getElementById('confirmDialog');
    if (!dlg) return Promise.resolve(true);
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    document.getElementById('confirmOk').textContent = okLabel;
    dlg.showModal();
    return new Promise(resolve => { confirmResolver = resolve; });
  }

  let promptResolver = null;
  function askPrompt(title, label, initialValue = '') {
    if (!hasDOM) return Promise.resolve(null);
    const dlg = document.getElementById('promptDialog');
    if (!dlg) return Promise.resolve(null);
    document.getElementById('promptTitle').textContent = title;
    document.getElementById('promptLabel').firstChild.textContent = label + ' ';
    const input = document.getElementById('promptInput');
    input.value = initialValue;
    dlg.showModal();
    setTimeout(() => input.focus(), 40);
    return new Promise(resolve => { promptResolver = resolve; });
  }

  /* ---------- APPLICATION STATE ---------- */
  const state = {
    items: readJSON(KEYS.items, []),
    transactions: readJSON(KEYS.tx, []),
    customCategories: readJSON(KEYS.cats, []),
    suppliers: readJSON(KEYS.sups, []),
    sales: readJSON(KEYS.sales, []),
    salesReturns: readJSON(KEYS.returns, []),
    purchases: readJSON(KEYS.purchases, []),
    cashbook: readJSON(KEYS.cashbook, []),
    credits: readJSON(KEYS.credits, []),
    warranties: readJSON(KEYS.warranties, []),
    priceHistory: readJSON(KEYS.priceHistory, []),
    movements: readJSON(KEYS.movements, []),
    settings: Object.assign({}, DEFAULT_SETTINGS, readJSON(KEYS.settings, {})),
    backupMeta: readJSON(KEYS.backupMeta, {
      lastAutoDate: '',
      lastBackupAt: '',
      lastChecksum: '',
      lastPreRestoreId: '',
      driveHistory: []
    })
  };

  // Preserve legacy client ID if saved under v2 key
  if (hasStorage && !state.settings.googleClientId) {
    const legacyId = localStorage.getItem('joyGoogleClientId');
    if (legacyId) state.settings.googleClientId = legacyId;
  }

  function normalizeItem(raw) {
    const qty = Math.max(0, num(raw.quantity, 0));
    const locs = (raw.locations && typeof raw.locations === 'object')
      ? { ...raw.locations }
      : { 'Main Store': qty };
    return {
      id: raw.id || uid(),
      name: String(raw.name || 'Unnamed Product').trim(),
      sku: String(raw.sku || genSKU(raw.name)).trim(),
      barcode: String(raw.barcode || '').trim(),
      category: String(raw.category || '').trim(),
      brand: String(raw.brand || '').trim(),
      supplier: String(raw.supplier || '').trim(),
      description: String(raw.description || '').trim(),
      hsn: String(raw.hsn || '').trim(),
      gstRate: raw.gstRate === '' || raw.gstRate === undefined ? 18 : Math.max(0, num(raw.gstRate, 18)),
      trackWarranty: Boolean(raw.trackWarranty),
      warrantyMonths: Math.max(0, num(raw.warrantyMonths, 0)),
      buyPrice: Math.max(0, num(raw.buyPrice, 0)),
      sellPrice: Math.max(0, num(raw.sellPrice, 0)),
      marketPrice: raw.marketPrice === '' || raw.marketPrice === undefined ? '' : Math.max(0, num(raw.marketPrice, 0)),
      quantity: qty,
      minStock: raw.minStock === '' || raw.minStock === undefined ? state.settings.defaultLowStock : Math.max(0, num(raw.minStock, 5)),
      unit: String(raw.unit || 'pcs').trim() || 'pcs',
      purchaseDate: raw.purchaseDate || todayISO(),
      status: raw.status === 'inactive' ? 'inactive' : 'active',
      locations: locs,
      image: raw.image || '',
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString(),
      lastSoldAt: raw.lastSoldAt || '',
      priceHistory: Array.isArray(raw.priceHistory) ? raw.priceHistory : [],
      stockHistory: Array.isArray(raw.stockHistory) ? raw.stockHistory : []
    };
  }

  function migrateV2IfNeeded() {
    state.items = (Array.isArray(state.items) ? state.items : []).map(normalizeItem);
    state.suppliers = Array.isArray(state.suppliers) ? state.suppliers : [];
    state.customCategories = Array.isArray(state.customCategories) ? state.customCategories : [];
    if (!Array.isArray(state.settings.locations) || !state.settings.locations.length) {
      state.settings.locations = ['Main Store'];
    } else if (!state.settings.locations.includes('Main Store')) {
      state.settings.locations.unshift('Main Store');
    }

    const alreadyMigrated = hasStorage && localStorage.getItem(KEYS.migrated) === '1';
    if (!alreadyMigrated && Array.isArray(state.transactions) && state.transactions.length > 0) {
      // Import legacy v2 sales & purchases into v3 stores if empty
      if (state.sales.length === 0) {
        const legacySales = state.transactions.filter(t => t.type === 'sale');
        legacySales.forEach((t, idx) => {
          const total = round2(num(t.total, num(t.qty, 1) * num(t.unitPrice, 0)));
          const buyCost = round2(num(t.buyCost, 0));
          const invNo = `LEGACY-${String(legacySales.length - idx).padStart(4, '0')}`;
          state.sales.push({
            id: t.id || uid(),
            invoiceNo: invNo,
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
            status: 'completed',
            cancelReason: '',
            cancelledAt: ''
          });
        });
      }

      if (state.purchases.length === 0) {
        const legacyPurchases = state.transactions.filter(t => t.type === 'purchase');
        legacyPurchases.forEach((t, idx) => {
          const total = round2(num(t.total, num(t.qty, 1) * num(t.unitPrice, 0)));
          state.purchases.push({
            id: t.id || uid(),
            invoiceNo: `PINV-${String(legacyPurchases.length - idx).padStart(4, '0')}`,
            supplier: t.party || 'Supplier',
            date: t.date || todayISO(),
            createdAt: t.createdAt || new Date().toISOString(),
            paymentStatus: 'paid',
            paidAmount: total,
            expenses: 0,
            items: [{
              itemId: t.itemId || '',
              name: t.itemName || 'Product',
              qty: num(t.qty, 1),
              unitCost: num(t.unitPrice, 0),
              prevBuyPrice: num(t.unitPrice, 0),
              sellPrice: 0,
              lineTotal: total
            }],
            subtotal: total,
            total,
            notes: t.note || 'Migrated from v2'
          });
        });
      }
      if (hasStorage) localStorage.setItem(KEYS.migrated, '1');
    }
  }

  let renderCallback = null;
  function setRenderCallback(fn) {
    renderCallback = fn;
  }

  function persistAll(shouldRender = true) {
    const ok1 = safeSetJSON(KEYS.items, state.items);
    safeSetJSON(KEYS.tx, state.transactions.slice(0, 300));
    safeSetJSON(KEYS.cats, state.customCategories);
    safeSetJSON(KEYS.sups, state.suppliers);
    safeSetJSON(KEYS.sales, state.sales);
    safeSetJSON(KEYS.returns, state.salesReturns);
    safeSetJSON(KEYS.purchases, state.purchases);
    safeSetJSON(KEYS.cashbook, state.cashbook);
    safeSetJSON(KEYS.credits, state.credits);
    safeSetJSON(KEYS.warranties, state.warranties);
    safeSetJSON(KEYS.priceHistory, state.priceHistory.slice(0, 500));
    safeSetJSON(KEYS.movements, state.movements.slice(0, 600));
    safeSetJSON(KEYS.settings, state.settings);
    safeSetJSON(KEYS.backupMeta, state.backupMeta);
    if (!ok1) {
      toast('Storage nearly full! Export a JSON backup and remove large images.', true);
    }
    if (shouldRender && typeof renderCallback === 'function') {
      renderCallback();
    }
  }

  /* ---------- COMMON LOOKUPS ---------- */
  function minThreshold(item) {
    return item.minStock === '' || item.minStock === undefined
      ? num(state.settings.defaultLowStock, 5)
      : num(item.minStock, 5);
  }

  function getAllCategories() {
    const set = new Set(state.customCategories.filter(Boolean));
    state.items.forEach(x => { if (x.category) set.add(x.category.trim()); });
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

  function findByBarcodeOrSku(code) {
    const clean = String(code || '').trim().toLowerCase();
    if (!clean) return null;
    return (
      state.items.find(x => String(x.barcode || '').trim().toLowerCase() === clean) ||
      state.items.find(x => String(x.sku || '').trim().toLowerCase() === clean) ||
      null
    );
  }

  function recordLegacyTx({ type, itemId, itemName, barcode, qty, unitPrice, buyCost, party, date, note }) {
    state.transactions.unshift({
      id: uid(),
      type,
      itemId: itemId || '',
      itemName: itemName || '',
      barcode: barcode || '',
      qty: num(qty, 0),
      unitPrice: num(unitPrice, 0),
      total: round2(num(qty, 0) * num(unitPrice, 0)),
      buyCost: round2(num(buyCost, 0)),
      party: party || '',
      date: date || todayISO(),
      note: note || '',
      createdAt: new Date().toISOString()
    });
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
      note: note || ''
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
    const buyChanged = round2(prevBuy) !== round2(newBuy);
    const sellChanged = round2(prevSell) !== round2(newSell);
    if (!buyChanged && !sellChanged) return null;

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
      marketPrice: item.marketPrice === '' ? '' : num(item.marketPrice),
      marginPct: rec.newMarginPct,
      supplier: rec.supplier,
      source
    });
    return rec;
  }

  /* ---------- INDEXEDDB BACKUP STORE ---------- */
  const DB_NAME = 'joy_stock_db';
  const DB_STORE = 'backups';

  function openBackupDB() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(DB_STORE)) {
            const store = db.createObjectStore(DB_STORE, { keyPath: 'id' });
            store.createIndex('createdAt', 'createdAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  async function idbPutBackup(record) {
    try {
      const db = await openBackupDB();
      if (!db) return false;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  async function idbListBackups() {
    try {
      const db = await openBackupDB();
      if (!db) return [];
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const req = tx.objectStore(DB_STORE).getAll();
        req.onsuccess = () => {
          const rows = (req.result || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
          resolve(rows);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async function idbGetBackup(id) {
    try {
      const db = await openBackupDB();
      if (!db) return null;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const req = tx.objectStore(DB_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function idbDeleteBackup(id) {
    try {
      const db = await openBackupDB();
      if (!db) return false;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  function wireDialogConfirmPrompt() {
    if (!hasDOM) return;
    const cancelBtn = document.getElementById('confirmCancel');
    const okBtn = document.getElementById('confirmOk');
    if (cancelBtn) {
      cancelBtn.onclick = () => {
        document.getElementById('confirmDialog').close();
        if (confirmResolver) confirmResolver(false);
        confirmResolver = null;
      };
    }
    if (okBtn) {
      okBtn.onclick = () => {
        document.getElementById('confirmDialog').close();
        if (confirmResolver) confirmResolver(true);
        confirmResolver = null;
      };
    }
    const pCancel = document.getElementById('promptCancel');
    const pOk = document.getElementById('promptOk');
    const pInput = document.getElementById('promptInput');
    if (pCancel) {
      pCancel.onclick = () => {
        document.getElementById('promptDialog').close();
        if (promptResolver) promptResolver(null);
        promptResolver = null;
      };
    }
    if (pOk) {
      pOk.onclick = () => {
        const val = pInput.value.trim();
        document.getElementById('promptDialog').close();
        if (promptResolver) promptResolver(val || null);
        promptResolver = null;
      };
    }
    if (pInput) {
      pInput.onkeydown = e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          pOk.click();
        }
      };
    }
  }

  migrateV2IfNeeded();
  wireDialogConfirmPrompt();

  const api = {
    KEYS,
    DEFAULT_SETTINGS,
    VALID_THEMES,
    state,
    uid,
    round2,
    num,
    readJSON,
    safeSetJSON,
    cash,
    changePct,
    pctText,
    esc,
    todayISO,
    monthKey,
    addDaysISO,
    addMonthsISO,
    daysBetween,
    formatDateTime,
    genSKU,
    amountInWords,
    stableStringify,
    computeContentHash,
    toast,
    askConfirm,
    askPrompt,
    normalizeItem,
    migrateV2IfNeeded,
    setRenderCallback,
    persistAll,
    minThreshold,
    getAllCategories,
    getAllBrands,
    getAllSupplierNames,
    getAllUnits,
    findByBarcodeOrSku,
    recordLegacyTx,
    recordStockMovement,
    recordPriceChange,
    idbPutBackup,
    idbListBackups,
    idbGetBackup,
    idbDeleteBackup
  };

  global.JoyState = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
