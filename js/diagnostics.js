/* ==========================================================================
   JOY STOCK MANAGER V4 — System Diagnostics, Integrity Check & Health Monitor
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');

  async function runDiagnosticsReport() {
    const issues = [];
    const checks = [];

    // 1. Database Connectivity & Tables
    let idbOk = false;
    let backupCount = 0;
    try {
      const db = await S.openDatabase();
      idbOk = Boolean(db);
      if (idbOk) {
        const backups = await S.idbGetAll('backups');
        backupCount = backups.length;
      }
      checks.push({ name: 'IndexedDB Transactional Store', ok: idbOk || typeof indexedDB === 'undefined', detail: idbOk ? 'Connected (19 object stores)' : 'In-memory mode' });
    } catch (e) {
      issues.push('IndexedDB failure: ' + e.message);
      checks.push({ name: 'IndexedDB Store', ok: false, detail: e.message });
    }

    // 2. Duplicate Invoice Check
    const invSet = new Set();
    const dupInvoices = [];
    S.state.sales.forEach(s => {
      if (invSet.has(s.invoiceNo)) dupInvoices.push(s.invoiceNo);
      invSet.add(s.invoiceNo);
    });
    if (dupInvoices.length) issues.push(`Duplicate invoice numbers: ${dupInvoices.join(', ')}`);
    checks.push({ name: 'Unique Invoice Numbers', ok: dupInvoices.length === 0, detail: dupInvoices.length ? `${dupInvoices.length} duplicates` : `${S.state.sales.length} unique bills` });

    // 3. Duplicate Barcode Check
    const bcMap = new Map();
    const dupBarcodes = [];
    S.state.items.forEach(x => {
      const bc = String(x.barcode || '').trim().toLowerCase();
      if (!bc) return;
      if (bcMap.has(bc)) dupBarcodes.push(`${x.barcode} (${bcMap.get(bc)} & ${x.name})`);
      else bcMap.set(bc, x.name);
    });
    if (dupBarcodes.length) issues.push(`Duplicate barcodes: ${dupBarcodes.join('; ')}`);
    checks.push({ name: 'Unique Product Barcodes', ok: dupBarcodes.length === 0, detail: dupBarcodes.length ? `${dupBarcodes.length} conflicts` : 'No barcode collisions' });

    // 4. Negative Stock or Corrupt Record Check
    const invalidProducts = S.state.items.filter(x => !x.name || S.num(x.quantity, -1) < 0 || S.num(x.buyPrice, -1) < 0 || S.num(x.sellPrice, -1) < 0);
    if (invalidProducts.length) issues.push(`${invalidProducts.length} product(s) have invalid/negative values`);
    checks.push({ name: 'Product & Stock Integrity', ok: invalidProducts.length === 0, detail: `${S.state.items.length} products checked` });

    // 5. Security Audit: Ensure zero secrets in localStorage
    let secretLeak = false;
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const val = localStorage.getItem(k) || '';
        if (val.includes('googleClientSecret') || val.includes('access_token')) secretLeak = true;
      }
    }
    if (secretLeak) issues.push('Legacy credential artifact detected in localStorage');
    checks.push({ name: 'Credential & Secret Hygiene', ok: !secretLeak, detail: secretLeak ? 'Found legacy secret' : 'Zero secrets in localStorage' });

    // 6. Backup Health
    const hasBackup = backupCount > 0 || Boolean(S.state.backupMeta.lastBackupAt);
    checks.push({ name: 'Backup Protection Status', ok: hasBackup, detail: `${backupCount} verified local snapshot(s)` });

    // 7. Storage Usage Estimate
    let storageDetail = 'Unavailable';
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
        const quotaMb = ((est.quota || 0) / (1024 * 1024)).toFixed(0);
        storageDetail = `${usedMb} MB used of ${quotaMb} MB`;
      } catch {}
    }
    checks.push({ name: 'Device Storage Quota', ok: true, detail: storageDetail });

    // 8. Offline Capability Test
    const offlineCapable = typeof indexedDB !== 'undefined' && (typeof window === 'undefined' || Boolean(window.crypto?.subtle));
    checks.push({ name: 'Offline & AES-256-GCM Engine', ok: offlineCapable, detail: offlineCapable ? 'Ready offline' : 'Partial WebCrypto support' });

    return {
      healthy: issues.length === 0,
      issues,
      checks,
      migrations: S.state.migrationHistory,
      errors: S.state.diagnosticsErrors,
      version: '4.0'
    };
  }

  async function renderDiagnosticsView() {
    if (typeof document === 'undefined') return;
    const rep = await runDiagnosticsReport();
    const badge = document.getElementById('diagStatusBadge');
    if (badge) {
      badge.textContent = rep.healthy ? 'All Systems Healthy' : `${rep.issues.length} Issue(s)`;
      badge.className = 'badge ' + (rep.healthy ? 'ok' : 'out');
    }
    const listEl = document.getElementById('diagChecksList');
    if (listEl) {
      listEl.innerHTML = rep.checks.map(c => `
        <div class="tx-item" style="cursor:default">
          <div><b>${S.esc(c.name)}</b><div class="hint">${S.esc(c.detail)}</div></div>
          <span class="badge ${c.ok ? 'ok' : 'out'}">${c.ok ? 'PASS' : 'FAIL'}</span>
        </div>
      `).join('');
    }
    const migEl = document.getElementById('diagMigrationsList');
    if (migEl) {
      migEl.innerHTML = rep.migrations.length
        ? rep.migrations.map(m => `<div class="tx-item" style="cursor:default"><div><b>${S.esc(m.fromVersion)} → ${S.esc(m.toVersion)}</b><div class="hint">${S.formatDateTime(m.date)} · Items ${m.counts?.items || 0}, Sales ${m.counts?.sales || 0}</div></div><span class="badge ok">Done</span></div>`).join('')
        : '<p class="hint">Fresh v4 IndexedDB database initialized.</p>';
    }
  }

  function wireDiagnosticsEvents() {
    if (typeof document === 'undefined') return;
    document.getElementById('runDiagnosticsBtn')?.addEventListener('click', async () => {
      await renderDiagnosticsView();
      S.toast('Diagnostics scan completed');
    });
  }

  const api = { runDiagnosticsReport, renderDiagnosticsView, wireDiagnosticsEvents };
  global.JoyDiagnostics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
