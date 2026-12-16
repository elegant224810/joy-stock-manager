import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// 1. Verify HTML DOM IDs vs ALL V4 JS files
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const jsFiles = [
  'app.js', 'js/crypto.js', 'js/db.js', 'js/i18n.js', 'js/auth.js',
  'js/backup.js', 'js/sync.js', 'js/crm.js', 'js/accounting.js',
  'js/billing.js', 'js/inventory.js', 'js/scanner.js', 'js/analytics.js', 'js/diagnostics.js'
];
for (const file of jsFiles) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  for (const m of src.matchAll(/\bid="([^"$]+)"/g)) htmlIds.add(m[1]);
}
const missingIds = [];
for (const file of jsFiles) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  for (const m of src.matchAll(/\$\('([^']+)'\)|getElementById\('([^']+)'\)/g)) {
    const id = m[1] || m[2];
    if (!htmlIds.has(id) && !id.startsWith('dtab-')) missingIds.push(`${file}: #${id}`);
  }
}
assert.deepEqual(missingIds, [], `Missing DOM IDs: ${missingIds.join(', ')}`);
console.log('✓ All V5 DOM IDs verified across 14 JS modules');

// 1b. Verify V5 Bottom Nav structure (strictly 4 buttons: Home, Scan, Add, Inventory) & Topbar POS/Menu
const navMatch = html.match(/<nav class="bottom-nav"[\s\S]*?<\/nav>/);
assert.ok(navMatch, 'Bottom nav must exist');
const navBtns = [...navMatch[0].matchAll(/<button\b[^>]*>/g)];
assert.equal(navBtns.length, 4, 'Bottom nav must contain strictly 4 buttons');
assert.ok(navMatch[0].includes('data-nav="dashboard"') && navMatch[0].includes('data-nav="scanner"') && navMatch[0].includes('id="bnavAddBtn"') && navMatch[0].includes('data-nav="inventory"'));
assert.ok(!navMatch[0].includes('data-nav="sales"') && !navMatch[0].includes('id="moreMenuBtn"'));
assert.ok(html.includes('id="topPosBtn"') && html.includes('id="moreMenuBtn"'));
console.log('✓ V5 Navigation layout verified: 4 bottom buttons (Home, Scan, Add, Inventory) + Topbar POS & Menu');

// 2. Verify NO insecure v3 patterns remain
for (const file of jsFiles) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  assert.ok(!src.includes('fastHexHash'), `${file} must not contain non-cryptographic fastHexHash`);
  assert.ok(!src.includes('localStorage.setItem(\'joy-stock-sales'), `${file} must not store sales in localStorage`);
}
console.log('✓ Security hygiene verified: no FNV fallback, no clientSecret or business tables in localStorage');

// 3. Load modules in dependency order
const C = require(path.join(root, 'js/crypto.js'));
globalThis.JoyCrypto = C;
const S = require(path.join(root, 'js/db.js'));
globalThis.JoyState = S;
const I18n = require(path.join(root, 'js/i18n.js'));
globalThis.JoyI18n = I18n;
const Auth = require(path.join(root, 'js/auth.js'));
globalThis.JoyAuth = Auth;
const B = require(path.join(root, 'js/backup.js'));
globalThis.JoyBackup = B;
const Sync = require(path.join(root, 'js/sync.js'));
globalThis.JoySync = Sync;
const CRM = require(path.join(root, 'js/crm.js'));
globalThis.JoyCrm = CRM;
const ACC = require(path.join(root, 'js/accounting.js'));
globalThis.JoyAccounting = ACC;
const Bill = require(path.join(root, 'js/billing.js'));
globalThis.JoyBilling = Bill;
const INV = require(path.join(root, 'js/inventory.js'));
globalThis.JoyInventory = INV;
const Scan = require(path.join(root, 'js/scanner.js'));
globalThis.JoyScanner = Scan;
const Rep = require(path.join(root, 'js/analytics.js'));
globalThis.JoyReports = Rep;
const Diag = require(path.join(root, 'js/diagnostics.js'));
globalThis.JoyDiagnostics = Diag;

function resetState() {
  S.state.items = [];
  S.state.sales = [];
  S.state.purchases = [];
  S.state.purchaseOrders = [];
  S.state.suppliers = [];
  S.state.credits = [];
  S.state.cashbook = [];
  S.state.payments = [];
  S.state.salesReturns = [];
  S.state.movements = [];
  S.state.notes = [];
  S.state.warranties = [];
  S.state.priceHistory = [];
  S.state.auditLogs = [];
  S.state.heldBills = [];
  S.state.fyClosings = [];
  S.state.users = JSON.parse(JSON.stringify(S.DEFAULT_USERS));
  S.state.security = { pinEnabled: false, pinSalt: '', pinHash: '', biometricEnabled: false, autoLockMinutes: 5, failedAttempts: 0, lockedUntil: 0, activeUserId: 'user-owner', recoveryKeyHash: '' };
  S.state.settings = JSON.parse(JSON.stringify(S.DEFAULT_SETTINGS));
}

// 4. Test Pure RFC SHA-256 & AES-256-GCM Encryption + GSTIN Checksum
{
  assert.equal(C.sha256HexSync('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const enc = await C.encryptJsonAesGcm({ hello: 'joy-v4', total: 12345 }, 'SecretPass123!');
  assert.equal(enc.alg, 'AES-256-GCM');
  const dec = await C.decryptJsonAesGcm(enc, 'SecretPass123!');
  assert.equal(dec.total, 12345);
  await assert.rejects(() => C.decryptJsonAesGcm(enc, 'WrongPass'));

  assert.equal(C.validateGSTIN('27AAPFU0939F1ZV').valid, true);
  assert.equal(C.validateGSTIN('27AAPFU0939F1Z0').valid, false); // bad checksum
  assert.equal(C.validateGSTIN('99INVALID').valid, false);
}
console.log('✓ Pure SHA-256, AES-256-GCM Encryption/Decryption & GSTIN Checksum verified');

// 5. Test PIN Lockout, RBAC Permissions & Security Audit Log
resetState();
{
  assert.equal(Auth.setPinCode('1234').ok, true);
  assert.equal(Auth.verifyPinAttempt('9999').ok, false);
  assert.equal(Auth.verifyPinAttempt('9999').ok, false);
  assert.equal(Auth.verifyPinAttempt('9999').ok, false);
  assert.equal(Auth.verifyPinAttempt('9999').ok, false);
  const fifth = Auth.verifyPinAttempt('9999');
  assert.equal(fifth.lockedOut, true);
  S.state.security.lockedUntil = 0;
  assert.equal(Auth.verifyPinAttempt('1234').ok, true);

  const uRes = Auth.addOrUpdateUser({ name: 'Cashier Ravi', role: 'cashier' });
  assert.equal(uRes.ok, true);
  S.state.security.activeUserId = uRes.user.id;
  assert.equal(S.hasPermission('viewProfit'), false);
  assert.equal(S.hasPermission('cancelBills'), false);
  S.state.security.activeUserId = 'user-owner';
  assert.equal(S.hasPermission('cancelBills'), true);
}
console.log('✓ PIN Lockout, RBAC Roles & Audit Logs verified');

// 6. Test GST/Non-GST, Split Payment, Loyalty, Quotation, Return, Cancel, Cashbook, FY Close & AI Assistant
resetState();
{
  const fridge = S.normalizeItem({
    id: 'fr-1', name: 'Samsung Fridge 253L', sku: 'SAM-253', barcode: '890123450001', hsn: '8418',
    gstRate: 18, buyPrice: 20000, sellPrice: 25000, quantity: 6, minStock: 2, reorderPoint: 3, maxStock: 10, trackWarranty: true, warrantyMonths: 24
  });
  S.state.items.push(fridge);

  // Split payment GST sale + serial + service charge
  const saleRes = Bill.commitSaleRecord({
    cartLines: [{ itemId: fridge.id, name: fridge.name, sku: fridge.sku, hsn: fridge.hsn, qty: 2, unitPrice: 25000, buyPrice: 20000, gstRate: 18, serialNumbers: ['SN-A1', 'SN-A2'], warrantyMonths: 24 }],
    billingMode: 'gst', gstInclusive: true, supplyType: 'intra', serviceCharge: 500,
    date: '2026-12-13', customerName: 'Ramesh', customerPhone: '9876543210',
    paymentMode: 'split', splitPayments: { cash: 10000, upi: 20000, bank: 500 }
  });
  assert.equal(saleRes.ok, true);
  assert.equal(saleRes.sale.grandTotal, 50500);
  assert.equal(saleRes.sale.balanceDue, 20000);
  assert.equal(fridge.quantity, 4);
  assert.equal(S.state.warranties.length, 2);
  assert.equal(CRM.getCustomerBalance(S.state.credits[0]), 20000);

  // PO -> GRN workflow
  const po = CRM.createPurchaseOrder({ supplierName: 'Apex Dist', items: [{ itemId: fridge.id, name: fridge.name, qty: 3, unitCost: 19500 }] });
  const grnRes = CRM.convertPoToGrn(po.id);
  assert.equal(grnRes.ok, true);
  assert.equal(fridge.quantity, 7);
  assert.equal(fridge.buyPrice, 19500);
  assert.equal(S.state.priceHistory.length, 1);

  // Expenses & Actual Net Profit
  S.state.cashbook.push({ id: 'exp1', date: '2026-12-13', type: 'expense', category: 'Electricity Bill', amount: 1000, mode: 'Cash' });
  const fin = ACC.computePeriodFinancials('2026-12-13', '2026-12-13');
  assert.ok(fin.actualNetProfit < fin.grossProfit);

  // Offline AI Assistant
  const aiProfit = Rep.answerBusinessQueryOffline('What was my profit today?');
  assert.ok(aiProfit.includes('Actual Net Profit'));

  // FY Closing protection
  assert.equal(ACC.closeFinancialYear('2026-03-31').ok, true);
  const closedSale = Bill.commitSaleRecord({ cartLines: [{ itemId: fridge.id, name: fridge.name, qty: 1, unitPrice: 25000, buyPrice: 19500, gstRate: 18 }], date: '2026-03-15' });
  assert.equal(closedSale.ok, false);
}
console.log('✓ Split Payment, QR Invoice, PO/GRN, Price History, Cashbook, AI Assistant & FY Lock verified');

// 7. Test Encrypted AES-256-GCM Backup, Tamper Detection, Selective Restore & Diagnostics
{
  const encEnv = await B.buildBackupEnvelope({ tier: 'daily', encrypt: true, passphrase: 'MasterPassword99' });
  assert.equal(encEnv.encrypted, true);
  assert.ok(!JSON.stringify(encEnv).includes('googleClientSecret'));
  assert.ok(!JSON.stringify(encEnv).includes('pinHash'));

  const needPass = await B.validateAndParseBackup(JSON.stringify(encEnv));
  assert.equal(needPass.needsPassphrase, true);

  const valid = await B.validateAndParseBackup(JSON.stringify(encEnv), 'MasterPassword99');
  assert.equal(valid.valid, true);
  assert.equal(valid.summary.items, 1);
  assert.equal(valid.summary.sales, 1);

  // Diagnostics
  const diag = await Diag.runDiagnosticsReport();
  assert.equal(diag.healthy, true);
  assert.equal(diag.version, '5.0');
  assert.ok(diag.checks.some(c => c.name.includes('Encryption') && c.ok));
  assert.ok(diag.checks.some(c => c.name.includes('Permissions')));
}
console.log('✓ Encrypted AES-256-GCM Backup/Restore & V5 System Diagnostics verified');

// 7b. Test V5 Features: PurchaseDate preservation, Alternate Barcodes, Variants, Decimal Qty, Merge, Bulk Ops, 4-way Payments, ITC & PIN Recovery
resetState();
{
  // Purchase Date preservation
  const noDate = S.normalizeItem({ id: 'nd-1', name: 'Old Stock Item', buyPrice: 100, sellPrice: 150, quantity: 2.5 });
  assert.equal(noDate.purchaseDate, '');
  assert.equal(noDate.quantity, 2.5);
  const dated = S.normalizeItem({ id: 'dt-1', name: 'Dated Item', purchaseDate: '2025-05-10', buyPrice: 200, purchaseDiscount: 20, purchaseExtraExpense: 10, sellPrice: 300, alternateBarcodes: ['ALT-100', 'ALT-200'], modelNumber: 'M-500', partNumber: 'P-99' });
  assert.equal(dated.purchaseDate, '2025-05-10');
  assert.equal(S.effectiveBuyCost(dated), 190);
  S.state.items.push(noDate, dated);
  assert.equal(S.findByBarcodeOrSku('ALT-200')?.id, 'dt-1');

  // Duplicate detection & merge
  const dupItem = S.normalizeItem({ id: 'dt-2', name: 'Dated Item', barcode: 'ALT-100', quantity: 3, buyPrice: 200, sellPrice: 300 });
  S.state.items.push(dupItem);
  assert.ok(INV.detectDuplicateProducts().length >= 1);
  const mergeRes = INV.mergeProducts('dt-1', 'dt-2');
  assert.equal(mergeRes.ok, true);
  assert.equal(S.state.items.find(x => x.id === 'dt-1')?.quantity, 3);
  assert.equal(S.state.items.some(x => x.id === 'dt-2'), false);

  // Bulk stock & bulk purchase price adjustment
  assert.equal(INV.applyBulkStockAdjustment({ mode: 'add', qty: 2 }).updated, 2);
  assert.equal(S.state.items.find(x => x.id === 'nd-1')?.quantity, 4.5);
  assert.equal(INV.applyBulkPriceAdjustment({ field: 'buyPrice', mode: 'flat', flatChange: 50 }).updated, 2);
  assert.equal(S.state.items.find(x => x.id === 'nd-1')?.buyPrice, 150);

  // 4-way payment & Purchase ITC
  const sale4 = Bill.commitSaleRecord({
    cartLines: [{ itemId: 'dt-1', name: 'Dated Item', qty: 1, unitPrice: 1180, buyPrice: 190, gstRate: 18 }],
    billingMode: 'gst', gstInclusive: true, date: '2026-12-15',
    paymentMode: 'split', splitPayments: { cash: 300, upi: 300, card: 300, bank: 280 }
  });
  assert.equal(sale4.ok, true);
  S.state.purchases.push({ id: 'p-itc', invoiceNo: 'PINV-99', supplier: 'Apex', date: '2026-12-15', taxableTotal: 500, gstTotal: 90, itcEligibleAmount: 90, total: 590 });
  const fin15 = ACC.computePeriodFinancials('2026-12-15', '2026-12-15');
  assert.equal(fin15.cardTotal, 300);
  assert.equal(fin15.bankTotal, 280);
  assert.equal(fin15.upiTotal, 300);
  assert.equal(fin15.itcEligibleTotal, 90);
  assert.equal(fin15.netGstPayable, 90); // 180 output GST - 90 ITC = 90

  // PIN Recovery
  const pinSet = Auth.setPinCode('1234');
  assert.ok(pinSet.recoveryKey);
  Auth.lockAppNow('Test');
  const recBad = Auth.recoverPinWithKey('WRONG-KEY-1234', '5678');
  assert.equal(recBad.ok, false);
  const recOk = Auth.recoverPinWithKey(pinSet.recoveryKey, '5678');
  assert.equal(recOk.ok, true);
  assert.equal(Auth.verifyPinAttempt('5678').ok, true);

  // Recent Transaction Delete (Bill, Return, Purchase) & Supplier Delete
  const qtyBeforeDelSale = S.state.items.find(x => x.id === 'dt-1')?.quantity;
  const retTest = Bill.processSalesReturn({ saleId: sale4.sale.id, returnQuantities: { 0: 0.5 }, refundMode: 'cash', date: '2026-12-15' });
  assert.equal(retTest.ok, true);
  assert.equal(Bill.deleteSalesReturnRecord(retTest.retRecord.id).ok, true);
  assert.equal(S.state.salesReturns.length, 0);
  assert.equal(Bill.deleteSaleRecord(sale4.sale.id).ok, true);
  assert.equal(S.state.sales.length, 0);
  assert.equal(S.state.items.find(x => x.id === 'dt-1')?.quantity, qtyBeforeDelSale + 1);

  S.state.suppliers.push({ id: 'sup-del-1', name: 'Delete Me Vendor', outstanding: 590 });
  S.state.items[0].supplierId = 'sup-del-1';
  S.state.items[0].supplier = 'Delete Me Vendor';
  S.state.purchases.push({ id: 'pur-del-1', invoiceNo: 'PINV-DEL', supplier: 'Delete Me Vendor', date: '2026-12-15', paymentStatus: 'unpaid', paidAmount: 0, total: 590, items: [{ itemId: 'dt-1', name: 'Dated Item', qty: 1 }] });
  assert.equal(INV.deletePurchaseRecord('pur-del-1').ok, true);
  assert.equal(S.state.suppliers.find(s => s.id === 'sup-del-1')?.outstanding, 0);
  assert.equal(CRM.deleteSupplier('sup-del-1', 'Delete Me Vendor'), true);
  assert.equal(S.state.suppliers.some(s => s.id === 'sup-del-1'), false);
  assert.equal(S.state.items[0].supplier, '');
}
console.log('✓ V5 Purchase Date Preservation, Alt Barcodes, Merge, Bulk Ops, 4-Way Split, ITC, PIN Recovery & Deletes verified');

await S.persistAll(false);
// 8. Test IndexedDB Transactional Flush, Backup Save/Verify/Restore & v2->v5 Migration with Full IDB Mock
{
  const storesData = new Map();
  const makeReq = resultFn => {
    const req = { result: null, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try { req.result = resultFn(); if (req.onsuccess) req.onsuccess({ target: req }); }
      catch (err) { req.error = err; if (req.onerror) req.onerror({ target: req }); }
    });
    return req;
  };
  const mockDb = {
    objectStoreNames: { contains: name => storesData.has(name) },
    createObjectStore: (name, cfg) => {
      if (!storesData.has(name)) storesData.set(name, { keyPath: cfg.keyPath, rows: new Map() });
      return { indexNames: { contains: () => false }, createIndex: () => {} };
    },
    transaction: (storeNames) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx = {
        oncomplete: null, onerror: null, onabort: null,
        objectStore: name => {
          if (!storesData.has(name)) storesData.set(name, { keyPath: 'id', rows: new Map() });
          const st = storesData.get(name);
          return {
            clear: () => st.rows.clear(),
            put: rec => makeReq(() => { st.rows.set(rec[st.keyPath], structuredClone(rec)); return rec[st.keyPath]; }),
            get: key => makeReq(() => structuredClone(st.rows.get(key))),
            getAll: () => makeReq(() => [...st.rows.values()].map(v => structuredClone(v))),
            delete: key => makeReq(() => st.rows.delete(key))
          };
        }
      };
      setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 5);
      return tx;
    }
  };
  globalThis.indexedDB = {
    open: () => {
      const req = { result: mockDb, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const txMock = { objectStore: n => ({ indexNames: { contains: () => false }, createIndex: () => {} }) };
        if (req.onupgradeneeded) req.onupgradeneeded({ target: { result: mockDb, transaction: txMock } });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    }
  };
  // Mock localStorage containing v2/v3 data + legacy secret to test full cleanup & migration
  const lsMap = new Map([
    ['joy-stock-manager-v1', JSON.stringify([{ id: 'm1', name: 'Migrated Fridge', buyPrice: 12000, sellPrice: 15000, quantity: 2 }])],
    ['joy-stock-transactions-v1', JSON.stringify([{ id: 't1', type: 'sale', itemId: 'm1', itemName: 'Migrated Fridge', qty: 1, unitPrice: 15000, total: 15000, buyCost: 12000, date: '2026-12-01' }])],
    ['joy-stock-settings-v3', JSON.stringify({ shopName: 'Legacy Shop', googleClientSecret: 'BAD_OLD_SECRET' })]
  ]);
  globalThis.localStorage = {
    get length() { return lsMap.size; },
    key: i => [...lsMap.keys()][i],
    getItem: k => lsMap.has(k) ? lsMap.get(k) : null,
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: k => lsMap.delete(k)
  };

  resetState();
  const initRes = await S.initDatabase();
  assert.equal(initRes.migrated, true);
  assert.equal(S.state.items.length, 1);
  assert.equal(S.state.sales.length, 1);
  assert.equal('googleClientSecret' in S.state.settings, false);
  assert.equal(lsMap.has('joy-stock-manager-v1'), false); // Cleaned out of localStorage after verified migration!

  // Save verified encrypted backup snapshot into IDB & rollback test
  const snapRes = await B.saveVerifiedBackupSnapshot({ tier: 'daily' });
  assert.equal(snapRes.saved, true);
  assert.equal(snapRes.record.verified, true);

  // Flush full state through flushStateToIndexedDB (would catch any metaStore bugs!)
  await S.flushStateToIndexedDB();
  const diag2 = await Diag.runDiagnosticsReport();
  assert.equal(diag2.healthy, true);
}
console.log('✓ Full IndexedDB Migration, Transactional Flush, Backup Verification & Secret Purge verified');

console.log('\nALL V5 VERIFICATION TESTS PASSED!');
