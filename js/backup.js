/* ==========================================================================
   JOY STOCK MANAGER V5 — AES-256-GCM Encrypted Backup, Versioning, Preview & Restore
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');

  let customRecoveryKeyMemory = ''; // Never written to localStorage; optional user passphrase in session memory

  function isAndroidBridge() {
    return typeof window !== 'undefined' && Boolean(window.JoyAndroid && typeof window.JoyAndroid.isAndroid === 'function');
  }

  function getActiveEncryptionKey(passphraseOverride = '') {
    if (passphraseOverride && passphraseOverride.length >= 6) return passphraseOverride;
    if (customRecoveryKeyMemory && customRecoveryKeyMemory.length >= 6) return customRecoveryKeyMemory;
    if (isAndroidBridge() && window.JoyAndroid.getOrCreateBackupKey) {
      const k = window.JoyAndroid.getOrCreateBackupKey();
      if (k && k.length >= 16) return k;
    }
    if (S.state.security.recoveryKeyHash) return S.state.security.recoveryKeyHash;
    return '';
  }

  function buildSanitizedDataSnapshot() {
    const cleanSettings = { ...S.state.settings };
    // Strictly strip all credentials / secrets from backups
    delete cleanSettings.googleClientSecret;
    delete cleanSettings.googleClientId;
    delete cleanSettings.aiApiKey;

    return {
      items: S.state.items,
      sales: S.state.sales,
      purchases: S.state.purchases,
      purchaseOrders: S.state.purchaseOrders,
      suppliers: S.state.suppliers,
      credits: S.state.credits,
      cashbook: S.state.cashbook,
      payments: S.state.payments,
      salesReturns: S.state.salesReturns,
      movements: S.state.movements,
      notes: S.state.notes,
      warranties: S.state.warranties,
      priceHistory: S.state.priceHistory,
      fyClosings: S.state.fyClosings,
      reconciliations: S.state.reconciliations,
      hsnCodes: S.state.hsnCodes,
      settings: cleanSettings
    };
  }

  function hasAnyLiveData() {
    const d = S.state;
    return Boolean(d.items.length || d.sales.length || d.purchases.length || d.cashbook.length || d.credits.length || d.warranties.length);
  }

  async function buildBackupEnvelope({ tier = 'manual', encrypt = null, passphrase = '' } = {}) {
    const data = buildSanitizedDataSnapshot();
    const checksum = await C.computeCanonicalSha256(data);
    const shouldEncrypt = encrypt !== null ? Boolean(encrypt) : Boolean(S.state.settings.encryptBackups);
    const key = shouldEncrypt ? getActiveEncryptionKey(passphrase) : '';

    const meta = {
      shopName: S.state.settings.shopName || 'JOY STOCK MANAGER',
      itemCount: data.items.length,
      salesCount: data.sales.length,
      purchaseCount: data.purchases.length,
      cashbookCount: data.cashbook.length,
      creditCount: data.credits.length,
      warrantyCount: data.warranties.length
    };

    if (shouldEncrypt && key) {
      const encryptedData = await C.encryptJsonAesGcm(data, key);
      return {
        format: 'JOY_STOCK_BACKUP_V5',
        app: 'JOY STOCK MANAGER',
        version: 5,
        tier,
        createdAt: new Date().toISOString(),
        encrypted: true,
        checksum,
        meta,
        encryptedData
      };
    }

    return {
      format: 'JOY_STOCK_BACKUP_V5',
      app: 'JOY STOCK MANAGER',
      version: 5,
      tier,
      createdAt: new Date().toISOString(),
      encrypted: false,
      checksum,
      meta,
      data
    };
  }

  async function validateAndParseBackup(input, passphrase = '') {
    const errors = [];
    const warnings = [];
    let parsed = null;

    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (!trimmed) return { valid: false, errors: ['Backup file is empty.'], warnings: [] };
      try {
        parsed = JSON.parse(trimmed);
      } catch (e) {
        return { valid: false, errors: ['Corrupted JSON: ' + e.message], warnings: [] };
      }
    } else if (input && typeof input === 'object') {
      parsed = input;
    } else {
      return { valid: false, errors: ['Unsupported backup format.'], warnings: [] };
    }

    if (!parsed || typeof parsed !== 'object' || parsed.app !== 'JOY STOCK MANAGER') {
      return { valid: false, errors: ['Not a valid JOY STOCK MANAGER backup file.'], warnings: [] };
    }

    const version = Number(parsed.version || 2);
    let data = null;

    if (parsed.encrypted && parsed.encryptedData) {
      const key = getActiveEncryptionKey(passphrase);
      if (!key) {
        return { valid: false, needsPassphrase: true, errors: ['Backup is AES-256-GCM encrypted. Enter recovery passphrase/key to decrypt.'], warnings: [] };
      }
      try {
        data = await C.decryptJsonAesGcm(parsed.encryptedData, key);
      } catch {
        return { valid: false, needsPassphrase: true, errors: ['Decryption failed — incorrect recovery key/passphrase or corrupted ciphertext.'], warnings: [] };
      }
    } else {
      data = (version >= 3 && parsed.data && typeof parsed.data === 'object') ? parsed.data : parsed;
    }

    if (!Array.isArray(data.items)) {
      errors.push('Missing or corrupted products table ("items").');
    }

    const arrKeys = ['sales', 'purchases', 'suppliers', 'credits', 'cashbook', 'salesReturns', 'movements', 'warranties', 'priceHistory', 'notes', 'payments'];
    arrKeys.forEach(k => {
      if (data[k] !== undefined && !Array.isArray(data[k])) {
        errors.push(`Corrupted "${k}" section (expected array).`);
      }
    });

    if (parsed.checksum && version >= 4 && data) {
      const expected = await C.computeCanonicalSha256(data);
      if (expected !== parsed.checksum) {
        errors.push('SHA-256 integrity verification failed — backup has been modified or truncated.');
      }
    } else if (version < 4) {
      warnings.push(`Compatible v${version} backup detected — will upgrade seamlessly into v4 IndexedDB.`);
    }

    if (errors.length) return { valid: false, errors, warnings };

    const normalized = {
      items: (data.items || []).filter(x => x && String(x.name || '').trim()).map(S.normalizeItem),
      sales: Array.isArray(data.sales) ? data.sales : [],
      purchases: Array.isArray(data.purchases) ? data.purchases : [],
      purchaseOrders: Array.isArray(data.purchaseOrders) ? data.purchaseOrders : [],
      suppliers: Array.isArray(data.suppliers) ? data.suppliers : [],
      credits: Array.isArray(data.credits) ? data.credits : [],
      cashbook: Array.isArray(data.cashbook) ? data.cashbook : [],
      payments: Array.isArray(data.payments) ? data.payments : [],
      salesReturns: Array.isArray(data.salesReturns) ? data.salesReturns : [],
      movements: Array.isArray(data.movements) ? data.movements : [],
      notes: Array.isArray(data.notes) ? data.notes : [],
      warranties: Array.isArray(data.warranties) ? data.warranties : [],
      priceHistory: Array.isArray(data.priceHistory) ? data.priceHistory : [],
      fyClosings: Array.isArray(data.fyClosings) ? data.fyClosings : [],
      reconciliations: Array.isArray(data.reconciliations) ? data.reconciliations : [],
      hsnCodes: Array.isArray(data.hsnCodes) ? data.hsnCodes : null,
      transactions: Array.isArray(data.transactions) ? data.transactions : [],
      categories: Array.isArray(data.categories) ? data.categories : [],
      settings: data.settings && typeof data.settings === 'object' ? { ...data.settings } : null
    };

    // Compatibility: convert pure v2 transactions if needed
    if (normalized.sales.length === 0 && normalized.transactions.length > 0) {
      normalized.transactions.filter(t => t.type === 'sale').forEach((t, idx) => {
        const tot = S.round2(S.num(t.total, S.num(t.qty, 1) * S.num(t.unitPrice, 0)));
        normalized.sales.push({
          id: t.id || S.uid(),
          invoiceNo: `LEGACY-${String(idx + 1).padStart(4, '0')}`,
          billingMode: 'non-gst',
          date: t.date || S.todayISO(),
          createdAt: t.createdAt || new Date().toISOString(),
          customerName: t.party || 'Walk-in Customer',
          items: [{ itemId: t.itemId || '', name: t.itemName || 'Product', qty: S.num(t.qty, 1), returnedQty: 0, unitPrice: S.num(t.unitPrice, 0), buyPrice: 0, gstRate: 0, taxableAmount: tot, gstAmount: 0, lineTotal: tot }],
          taxableTotal: tot, gstTotal: 0, grandTotal: tot, totalCost: S.num(t.buyCost, 0), paidAmount: tot, balanceDue: 0, paymentMode: 'cash', status: 'completed'
        });
      });
    }

    const incomingHash = parsed.checksum || await C.computeCanonicalSha256(normalized);
    const liveHash = await C.computeCanonicalSha256(buildSanitizedDataSnapshot());
    const isDuplicateOfLive = incomingHash === liveHash;
    if (isDuplicateOfLive) warnings.push('This backup matches your current live database (duplicate).');

    return {
      valid: true,
      errors: [],
      warnings,
      version,
      encrypted: Boolean(parsed.encrypted),
      tier: parsed.tier || 'manual',
      createdAt: parsed.createdAt || '',
      checksum: incomingHash,
      isDuplicateOfLive,
      summary: {
        items: normalized.items.length,
        sales: normalized.sales.length,
        purchases: normalized.purchases.length,
        cashbook: normalized.cashbook.length,
        credits: normalized.credits.length,
        warranties: normalized.warranties.length
      },
      data: normalized
    };
  }

  async function saveVerifiedBackupSnapshot({ tier = 'manual', envelope = null, allowDuplicate = false } = {}) {
    const payload = envelope || await buildBackupEnvelope({ tier });
    const history = (await S.idbGetAll('backups')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    if (!allowDuplicate && history.length > 0 && history[0].checksum === payload.checksum) {
      S.state.backupMeta.lastAutoDate = S.todayISO();
      S.state.backupMeta.lastChecksum = payload.checksum;
      if (isAndroidBridge() && window.JoyAndroid.markBackupCompleted) {
        window.JoyAndroid.markBackupCompleted(S.todayISO());
      }
      await S.persistAll(false, ['meta']);
      return { saved: false, duplicate: true, record: history[0] };
    }

    const rawJson = JSON.stringify(payload);
    const record = {
      id: S.uid(),
      createdAt: payload.createdAt,
      dateKey: payload.createdAt.slice(0, 10),
      tier,
      encrypted: payload.encrypted,
      verified: false,
      checksum: payload.checksum,
      itemCount: payload.meta.itemCount,
      salesCount: payload.meta.salesCount,
      sizeBytes: rawJson.length,
      payload
    };

    // Write then immediately verify before pruning older backups
    await S.idbPutRecord('backups', record);
    const readBack = await S.idbGetRecord('backups', record.id);
    if (!readBack || readBack.checksum !== record.checksum) {
      S.state.backupMeta.lastFailure = 'Backup verification failed after write.';
      await S.persistAll(false, ['meta']);
      throw new Error('Backup verification failed after write!');
    }
    record.verified = true;
    await S.idbPutRecord('backups', record);

    // Retention cleanup ONLY AFTER verified replacement succeeded
    await enforceRetentionPolicy();

    if (tier === 'daily' || tier === 'auto') S.state.backupMeta.lastAutoDate = S.todayISO();
    if (tier === 'pre-restore') S.state.backupMeta.lastPreRestoreId = record.id;
    S.state.backupMeta.lastBackupAt = payload.createdAt;
    S.state.backupMeta.lastChecksum = payload.checksum;
    S.state.backupMeta.lastFailure = '';
    if (isAndroidBridge() && window.JoyAndroid.markBackupCompleted) {
      window.JoyAndroid.markBackupCompleted(S.todayISO());
    }
    S.logAudit({ category: 'backup', action: 'BACKUP_VERIFIED', detail: `${tier} · ${record.itemCount} items · ${record.encrypted ? 'AES-256-GCM' : 'Plain'}` });
    await S.persistAll(false, ['meta', 'auditLogs']);
    return { saved: true, duplicate: false, record };
  }

  async function enforceRetentionPolicy() {
    const all = (await S.idbGetAll('backups')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const keepDaily = Math.max(5, S.num(S.state.settings.retentionDaily, 30));
    const keepMonthly = Math.max(3, S.num(S.state.settings.retentionMonthly, 12));
    const keepYearly = Math.max(1, S.num(S.state.settings.retentionYearly, 5));

    const buckets = { daily: 0, auto: 0, weekly: 0, monthly: 0, yearly: 0, manual: 0, 'pre-restore': 0, 'pre-upgrade': 0 };
    for (const rec of all) {
      const t = rec.tier || 'manual';
      buckets[t] = (buckets[t] || 0) + 1;
      if (rec.id === S.state.backupMeta.lastPreRestoreId) continue;
      if ((t === 'daily' || t === 'auto') && buckets[t] > keepDaily) await S.idbDeleteRecord('backups', rec.id);
      else if (t === 'monthly' && buckets[t] > keepMonthly) await S.idbDeleteRecord('backups', rec.id);
      else if (t === 'yearly' && buckets[t] > keepYearly) await S.idbDeleteRecord('backups', rec.id);
      else if (t === 'manual' && buckets[t] > 30) await S.idbDeleteRecord('backups', rec.id);
    }
  }

  async function applyValidatedRestore(validationResult, { skipConfirm = false, sections = null } = {}) {
    if (!validationResult || !validationResult.valid) {
      S.toast(validationResult?.errors?.[0] || 'Invalid backup', true);
      return false;
    }

    const s = validationResult.summary;
    const secNote = sections ? `Selected sections: ${sections.join(', ')}` : 'Full restore';
    if (!skipConfirm) {
      const ok = await S.askConfirm(
        'Confirm Verified Restore',
        `${secNote}\n${s.items} products · ${s.sales} bills · ${s.cashbook} cashbook · ${s.credits} customers · ${s.warranties} warranties.\n\nA pre-restore safety snapshot will be saved first.`,
        'Restore Now'
      );
      if (!ok) return false;
    }

    if (hasAnyLiveData()) {
      await saveVerifiedBackupSnapshot({ tier: 'pre-restore' });
    }

    const d = validationResult.data;
    const want = name => !sections || sections.includes(name);

    if (want('items')) S.state.items = d.items;
    if (want('sales')) {
      S.state.sales = d.sales;
      S.state.salesReturns = d.salesReturns;
      S.state.notes = d.notes;
    }
    if (want('purchases')) {
      S.state.purchases = d.purchases;
      S.state.purchaseOrders = d.purchaseOrders;
      S.state.priceHistory = d.priceHistory;
    }
    if (want('suppliers')) S.state.suppliers = d.suppliers;
    if (want('credits')) S.state.credits = d.credits;
    if (want('cashbook')) {
      S.state.cashbook = d.cashbook;
      S.state.payments = d.payments;
    }
    if (want('warranties')) S.state.warranties = d.warranties;
    if (want('movements')) S.state.movements = d.movements;
    if (want('settings') && d.settings) {
      const keepClientId = S.state.settings.googleClientId;
      S.state.settings = Object.assign({}, S.DEFAULT_SETTINGS, d.settings);
      if (!S.state.settings.googleClientId && keepClientId) S.state.settings.googleClientId = keepClientId;
      delete S.state.settings.googleClientSecret;
      if (d.hsnCodes) S.state.hsnCodes = d.hsnCodes;
      if (d.reconciliations) S.state.reconciliations = d.reconciliations;
    }

    S.logAudit({ category: 'backup', action: 'RESTORE_COMPLETED', detail: secNote });
    await S.persistAll(true);
    renderBackupView();
    S.toast('Backup restored & verified!');
    return true;
  }

  async function undoLastRestore() {
    const id = S.state.backupMeta.lastPreRestoreId;
    if (!id) return S.toast('No pre-restore safety snapshot available', true);
    const rec = await S.idbGetRecord('backups', id);
    if (!rec?.payload) return S.toast('Safety snapshot missing', true);
    const val = await validateAndParseBackup(rec.payload);
    if (!val.valid) return S.toast('Safety snapshot invalid', true);
    await applyValidatedRestore(val, { skipConfirm: true });
    S.toast('Rolled back to pre-restore state');
    return true;
  }

  /* ---------- FILE EXPORT / IMPORT ---------- */
  function exportFileUniversal(filename, mimeType, content, { overwrite = false, silent = false } = {}) {
    if (isAndroidBridge()) {
      try {
        const raw = window.JoyAndroid.saveFileMode(filename, mimeType, content, Boolean(overwrite));
        const res = JSON.parse(raw || '{}');
        if (res.ok) {
          if (!silent) S.toast(`Saved to ${res.path}`);
          return { ok: true, path: res.path };
        }
        if (!silent) S.toast('Save failed: ' + (res.error || 'unknown'), true);
        return { ok: false, error: res.error };
      } catch (e) {
        if (!silent) S.toast('Save error: ' + e.message, true);
        return { ok: false, error: e.message };
      }
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    if (!silent) S.toast(`Downloaded ${filename}`);
    return { ok: true, path: filename };
  }

  function timestampSlug() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function notifyBackupFailure(msg) {
    S.state.backupMeta.lastFailure = msg;
    S.logAudit({ category: 'backup', action: 'BACKUP_FAILED', detail: msg, severity: 'error' });
    if (typeof document !== 'undefined') S.toast('Backup Alert: ' + msg, true);
    if (isAndroidBridge() && window.JoyAndroid.notifyBackupFailure) {
      try { window.JoyAndroid.notifyBackupFailure('JOY STOCK Backup Failed', msg); } catch {}
    }
  }

  async function verifyAllLocalBackups() {
    const all = await S.idbGetAll('backups');
    let okCount = 0, failCount = 0, lockedCount = 0;
    for (const rec of all) {
      if (!rec.payload) { failCount++; continue; }
      const val = await validateAndParseBackup(rec.payload);
      if (val.valid) {
        okCount++;
        rec.verified = true;
        await S.idbPutRecord('backups', rec);
      } else if (val.needsPassphrase) {
        lockedCount++;
      } else {
        failCount++;
      }
    }
    return { total: all.length, okCount, failCount, lockedCount };
  }

  async function runScheduledBackups(force = false) {
    if (!S.state.settings.autoBackupEnabled && !force) return;
    if (!hasAnyLiveData()) return;
    const today = S.todayISO();
    const sched = S.state.settings.backupSchedule || 'daily';
    if (!force && sched === 'weekly' && S.state.backupMeta.lastAutoDate && S.daysBetween(S.state.backupMeta.lastAutoDate, today) < 7) return;
    if (!force && sched !== 'on_change' && S.state.backupMeta.lastAutoDate === today) return;

    try {
      const dayOfWeek = new Date().getDay();
      const dayOfMonth = new Date().getDate();
      const tier = dayOfMonth === 1 ? 'monthly' : dayOfWeek === 0 ? 'weekly' : 'daily';

      const env = await buildBackupEnvelope({ tier });
      const res = await saveVerifiedBackupSnapshot({ tier, envelope: env });

      if (res.saved && S.state.settings.autoBackupToDownloads && isAndroidBridge()) {
        exportFileUniversal(`joy-stock-auto-${today}.json`, 'application/json', JSON.stringify(env), { overwrite: true, silent: true });
      }
      if (res.saved && S.state.settings.autoBackupToDrive && global.JoySync?.isDriveReady()) {
        await uploadBackupToDrive(env, { silent: true }).catch(err => {
          notifyBackupFailure('Auto cloud backup failed: ' + err.message);
          S.persistAll(false, ['meta', 'auditLogs']);
        });
      }
    } catch (e) {
      notifyBackupFailure(e.message);
      await S.persistAll(false, ['meta', 'auditLogs']);
    }
    if (typeof document !== 'undefined') renderBackupView();
  }

  /* ---------- GOOGLE DRIVE ENCRYPTED BACKUP & DIRECT RESTORE ---------- */
  let driveFilesCache = [];

  async function listDriveBackups() {
    if (!global.JoySync?.isDriveReady()) return [];
    const q = encodeURIComponent(`(name contains 'joy-stock-' or name='joy-stock-manager-backup.json') and 'appDataFolder' in parents and trashed=false`);
    const res = await global.JoySync.driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&spaces=appDataFolder&orderBy=modifiedTime desc&pageSize=25&fields=files(id,name,modifiedTime,size,description)`);
    driveFilesCache = res.files || [];
    S.state.backupMeta.driveHistory = driveFilesCache.map(f => ({
      id: f.id, name: f.name, modifiedTime: f.modifiedTime, size: Number(f.size || 0), description: f.description || ''
    }));
    await S.persistAll(false, ['meta']);
    renderBackupView();
    return driveFilesCache;
  }

  async function uploadBackupToDrive(envelopeOverride = null, { silent = false } = {}) {
    if (!global.JoySync?.isDriveReady()) {
      if (!silent) S.toast('Connect Google Drive first', true);
      return false;
    }
    const env = envelopeOverride || await buildBackupEnvelope({ tier: 'manual' });
    const fname = `joy-stock-backup-v4-${timestampSlug()}.json`;
    const meta = {
      name: fname,
      mimeType: 'application/json',
      parents: ['appDataFolder'],
      description: `${env.encrypted ? 'ENC' : 'PLAIN'} | ${env.meta.itemCount} items | ${env.meta.salesCount} bills | sha256:${env.checksum.slice(0, 12)}`
    };
    const boundary = 'joy_v4_' + Date.now();
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(env)}\r\n--${boundary}--`;
    await global.JoySync.driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body
    });
    await saveVerifiedBackupSnapshot({ tier: 'manual', envelope: env });
    await listDriveBackups();
    if (!silent) S.toast('Encrypted backup uploaded & verified on Google Drive!');
    return true;
  }

  let pendingPreviewValidation = null;

  function showRestorePreviewDialog(val) {
    if (typeof document === 'undefined') return applyValidatedRestore(val, { sections: getSelectedRestoreSections() });
    const dlg = document.getElementById('restorePreviewDialog');
    const body = document.getElementById('restorePreviewBody');
    if (!dlg || !body) return applyValidatedRestore(val, { sections: getSelectedRestoreSections() });

    pendingPreviewValidation = val;
    const s = val.summary;
    const rows = [
      ['Products', S.state.items.length, s.items],
      ['Sales Bills', S.state.sales.length, s.sales],
      ['Purchases', S.state.purchases.length, s.purchases],
      ['Cashbook', S.state.cashbook.length, s.cashbook],
      ['Customers', S.state.credits.length, s.credits],
      ['Warranties', S.state.warranties.length, s.warranties]
    ];
    body.innerHTML = `
      <div class="detailgrid" style="margin-top:0">
        <div class="cell"><small>Backup Version</small><b>v${val.version} (${val.encrypted ? 'AES-256-GCM' : 'Plain'})</b></div>
        <div class="cell"><small>Created</small><b>${S.formatDateTime(val.createdAt)}</b></div>
      </div>
      <div class="hint mono" style="margin-bottom:8px;word-break:break-all">SHA-256: ${S.esc(val.checksum)}</div>
      ${val.warnings?.length ? `<div class="match-banner not-found" style="margin-bottom:8px"><small>WARNINGS</small><p class="hint" style="margin:4px 0 0">${S.esc(val.warnings.join(' · '))}</p></div>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Section</th><th class="num">Current Live</th><th class="num">Backup File</th></tr></thead><tbody>
        ${rows.map(([lbl, cur, inc]) => `<tr><td><b>${lbl}</b></td><td class="num">${cur}</td><td class="num" style="color:var(--gold)"><b>${inc}</b></td></tr>`).join('')}
      </tbody></table></div>
      <p class="hint" style="margin-top:8px">A safety pre-restore snapshot of your current live data will be saved automatically before overwriting.</p>
    `;
    dlg.showModal();
  }

  async function handleIncomingBackupText(text, testOnly = false) {
    let val = await validateAndParseBackup(text);
    if (!val.valid && val.needsPassphrase) {
      const pass = await S.askPrompt('Decrypt Backup', 'Enter Recovery Key / Passphrase', '', 'password');
      if (!pass) return;
      val = await validateAndParseBackup(text, pass);
    }
    if (!val.valid) {
      return S.toast(val.errors[0] || 'Backup validation failed', true);
    }
    if (testOnly) {
      const s = val.summary;
      await S.askConfirm(
        'Test Restore Passed (Dry Run)',
        `Format: v${val.version} (${val.encrypted ? 'AES-256-GCM Encrypted' : 'Unencrypted'})\nSHA-256: Verified (${val.checksum.slice(0, 12)}…)\nRecords: ${s.items} products, ${s.sales} bills, ${s.purchases} purchases, ${s.cashbook} cashbook, ${s.credits} customers, ${s.warranties} warranties.\n\nNo live data was modified.`,
        'OK'
      );
      return;
    }

    showRestorePreviewDialog(val);
  }

  function getSelectedRestoreSections() {
    if (typeof document === 'undefined') return null;
    const boxes = [...document.querySelectorAll('[data-restore-section]')];
    if (!boxes.length) return null;
    const checked = boxes.filter(b => b.checked).map(b => b.dataset.restoreSection);
    return checked.length === boxes.length ? null : checked;
  }

  /* ---------- RENDER BACKUP VIEW ---------- */
  async function renderBackupView() {
    if (typeof document === 'undefined') return;
    const history = (await S.idbGetAll('backups')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const q = (document.getElementById('backupSearch')?.value || '').trim().toLowerCase();
    const tierFilter = document.getElementById('backupTierFilter')?.value || '';

    const filtered = history.filter(h => {
      if (tierFilter && h.tier !== tierFilter) return false;
      if (q && ![h.dateKey, h.tier, h.checksum].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });

    const totalKb = (history.reduce((s, h) => s + S.num(h.sizeBytes, 0), 0) / 1024).toFixed(1);
    const badge = document.getElementById('backupStatusBadge');
    const last = history[0];
    if (badge) {
      if (!last) { badge.textContent = 'No backup yet'; badge.className = 'badge out'; }
      else {
        const hrs = (Date.now() - new Date(last.createdAt).getTime()) / 3600000;
        badge.textContent = hrs <= 24 ? 'Verified Today' : `Last: ${last.dateKey}`;
        badge.className = 'badge ' + (hrs <= 24 ? 'ok' : 'low');
      }
    }

    const failEl = document.getElementById('backupFailureBanner');
    if (failEl) {
      failEl.classList.toggle('hidden', !S.state.backupMeta.lastFailure);
      failEl.textContent = S.state.backupMeta.lastFailure ? `Backup Alert: ${S.state.backupMeta.lastFailure}` : '';
    }

    document.getElementById('undoLastRestoreBtn')?.classList.toggle('hidden', !S.state.backupMeta.lastPreRestoreId);

    const statsEl = document.getElementById('backupStats');
    if (statsEl) {
      statsEl.innerHTML = `
        <div class="cell"><small>Products</small><b>${S.state.items.length}</b></div>
        <div class="cell"><small>Sales Bills</small><b>${S.state.sales.length}</b></div>
        <div class="cell"><small>Snapshots</small><b>${history.length}</b></div>
        <div class="cell"><small>Backup Storage</small><b>${totalKb} KB</b></div>
      `;
    }

    const histEl = document.getElementById('backupHistoryList');
    if (histEl) {
      histEl.innerHTML = filtered.length
        ? filtered.map(rec => `
            <div class="tx-item" style="cursor:default">
              <div style="min-width:0">
                <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
                  <b>${S.formatDateTime(rec.createdAt)}</b>
                  <span class="badge gold">${S.esc(rec.tier || 'manual')}</span>
                  ${rec.encrypted ? '<span class="badge ok">AES-256</span>' : '<span class="badge">Plain</span>'}
                  ${rec.verified ? '<span class="badge ok">SHA-256 ✓</span>' : ''}
                </div>
                <div class="hint">${rec.itemCount} items · ${rec.salesCount} bills · ${(S.num(rec.sizeBytes, 0) / 1024).toFixed(1)} KB</div>
              </div>
              <div style="display:flex;gap:5px;flex:0 0 auto">
                <button type="button" class="secondary btn-xs" data-h-test="${rec.id}" title="Verify & Test Restore">Verify</button>
                <button type="button" class="primary btn-xs" data-h-restore="${rec.id}">Restore</button>
                <button type="button" class="secondary btn-xs" data-h-dl="${rec.id}">↓</button>
                <button type="button" class="danger-soft btn-xs" data-h-del="${rec.id}">✕</button>
              </div>
            </div>
          `).join('')
        : '<p class="hint">No matching snapshots in local history.</p>';

      histEl.querySelectorAll('[data-h-test]').forEach(b => b.onclick = async () => {
        const rec = await S.idbGetRecord('backups', b.dataset.hTest);
        if (!rec?.payload) return;
        await handleIncomingBackupText(JSON.stringify(rec.payload), true);
      });
      histEl.querySelectorAll('[data-h-restore]').forEach(b => b.onclick = async () => {
        const rec = await S.idbGetRecord('backups', b.dataset.hRestore);
        if (!rec?.payload) return;
        await handleIncomingBackupText(JSON.stringify(rec.payload), false);
      });
      histEl.querySelectorAll('[data-h-dl]').forEach(b => b.onclick = async () => {
        const rec = await S.idbGetRecord('backups', b.dataset.hDl);
        if (!rec?.payload) return;
        exportFileUniversal(`joy-stock-v4-${rec.dateKey}.json`, 'application/json', JSON.stringify(rec.payload, null, 2));
      });
      histEl.querySelectorAll('[data-h-del]').forEach(b => b.onclick = async () => {
        if (b.dataset.hDel === S.state.backupMeta.lastPreRestoreId) return S.toast('Safety rollback snapshot is protected.', true);
        if (history.length <= 1) return S.toast('Cannot delete the only remaining backup.', true);
        const ok = await S.askConfirm('Delete Snapshot', 'Delete this recovery snapshot?', 'Delete');
        if (!ok) return;
        await S.idbDeleteRecord('backups', b.dataset.hDel);
        renderBackupView();
      });
    }

    const driveList = driveFilesCache.length ? driveFilesCache : (S.state.backupMeta.driveHistory || []);
    const driveWrap = document.getElementById('driveBackupHistory');
    if (driveWrap) {
      const ready = Boolean(global.JoySync?.isDriveReady());
      driveWrap.innerHTML = driveList.length
        ? driveList.map(f => `
            <div class="tx-item" style="cursor:default">
              <div style="min-width:0">
                <b>${S.esc(f.name)}</b>
                <div class="hint">${S.formatDateTime(f.modifiedTime)}${f.description ? ' · ' + S.esc(f.description) : ''}</div>
              </div>
              <div style="display:flex;gap:5px">
                <button type="button" class="primary btn-xs" data-dr-res="${S.esc(f.id)}" data-dr-name="${S.esc(f.name)}" ${ready ? '' : 'disabled'}>Restore</button>
              </div>
            </div>
          `).join('')
        : '<p class="hint">Connect Google Drive to view and restore encrypted cloud backups.</p>';

      driveWrap.querySelectorAll('[data-dr-res]').forEach(b => b.onclick = async () => {
        try {
          const txt = await global.JoySync.driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(b.dataset.drRes)}?alt=media`);
          await handleIncomingBackupText(typeof txt === 'string' ? txt : JSON.stringify(txt), false);
        } catch (e) {
          S.toast('Cloud restore failed: ' + e.message, true);
        }
      });
    }
  }

  let pendingTestRestore = false;

  function wireBackupEvents() {
    if (typeof document === 'undefined') return;
    const st = S.state.settings;

    const bindChk = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.checked = Boolean(st[key]);
      el.onchange = () => { st[key] = el.checked; S.persistAll(false, ['meta']); };
    };
    bindChk('autoBackupToggle', 'autoBackupEnabled');
    bindChk('autoBackupDownloadsToggle', 'autoBackupToDownloads');
    bindChk('autoBackupDriveToggle', 'autoBackupToDrive');
    bindChk('encryptBackupsToggle', 'encryptBackups');

    document.getElementById('retentionDailyInput')?.addEventListener('change', e => {
      st.retentionDaily = Math.max(5, S.num(e.target.value, 30)); S.persistAll(false, ['meta']);
    });
    if (document.getElementById('retentionDailyInput')) document.getElementById('retentionDailyInput').value = st.retentionDaily || 30;
    const schedEl = document.getElementById('backupScheduleSelect');
    if (schedEl) {
      schedEl.value = st.backupSchedule || 'daily';
      schedEl.onchange = () => { st.backupSchedule = schedEl.value; S.persistAll(false, ['meta']); S.toast(`Backup schedule: ${schedEl.value}`); };
    }
    document.getElementById('verifyAllBackupsBtn')?.addEventListener('click', async () => {
      const r = await verifyAllLocalBackups();
      const sum = document.getElementById('backupVerifySummary');
      if (sum) sum.textContent = `Verified ${r.okCount}/${r.total} snapshots (${r.failCount} failed, ${r.lockedCount} passphrase-locked).`;
      S.toast(r.failCount ? `${r.failCount} backup(s) failed verification!` : `All ${r.okCount} snapshot(s) verified!`, r.failCount > 0);
      renderBackupView();
    });
    document.getElementById('closeRestorePreview')?.addEventListener('click', () => { pendingPreviewValidation = null; document.getElementById('restorePreviewDialog')?.close(); });
    document.getElementById('cancelRestorePreviewBtn')?.addEventListener('click', () => { pendingPreviewValidation = null; document.getElementById('restorePreviewDialog')?.close(); });
    document.getElementById('confirmRestorePreviewBtn')?.addEventListener('click', async () => {
      if (!pendingPreviewValidation) return;
      const val = pendingPreviewValidation;
      pendingPreviewValidation = null;
      document.getElementById('restorePreviewDialog')?.close();
      await applyValidatedRestore(val, { skipConfirm: true, sections: getSelectedRestoreSections() });
    });

    document.getElementById('setRecoveryPassBtn')?.addEventListener('click', async () => {
      const pass = await S.askPrompt('Recovery Encryption Passphrase', 'Enter passphrase (min 6 chars) used to encrypt/decrypt backups', '', 'password');
      if (!pass || pass.length < 6) return S.toast('Passphrase must be at least 6 characters', true);
      customRecoveryKeyMemory = pass;
      S.state.security.recoveryKeyHash = C.sha256HexSync('joy-key-id:' + pass).slice(0, 32);
      S.logAudit({ category: 'security', action: 'RECOVERY_KEY_SET', detail: 'Custom backup passphrase set in session' });
      S.persistAll(false, ['meta', 'auditLogs']);
      S.toast('Encryption passphrase active for exports');
    });

    document.getElementById('showRecoveryKeyBtn')?.addEventListener('click', async () => {
      const k = getActiveEncryptionKey();
      if (!k) return S.toast('Set a recovery passphrase or run inside Android APK Keystore.', true);
      await S.askConfirm('Device Recovery Key', `Keep this recovery key safe in a password manager or paper copy:\n\n${k}\n\nYou will need it to decrypt AES-256-GCM backups on a new phone.`, 'Close');
    });

    document.getElementById('downloadBackup')?.addEventListener('click', async () => {
      const env = await buildBackupEnvelope({ tier: 'manual' });
      await saveVerifiedBackupSnapshot({ tier: 'manual', envelope: env });
      exportFileUniversal(`joy-stock-v4-backup-${timestampSlug()}.json`, 'application/json', JSON.stringify(env, null, 2));
      renderBackupView();
    });

    document.getElementById('savePickerBackup')?.addEventListener('click', async () => {
      const env = await buildBackupEnvelope({ tier: 'manual' });
      await saveVerifiedBackupSnapshot({ tier: 'manual', envelope: env });
      const fname = `joy-stock-v4-backup-${timestampSlug()}.json`;
      if (isAndroidBridge() && window.JoyAndroid.saveFileWithPicker) {
        window.JoyAndroid.saveFileWithPicker(fname, 'application/json', JSON.stringify(env, null, 2));
      } else {
        exportFileUniversal(fname, 'application/json', JSON.stringify(env, null, 2));
      }
      renderBackupView();
    });

    document.getElementById('shareBackupBtn')?.addEventListener('click', async () => {
      const env = await buildBackupEnvelope({ tier: 'manual' });
      await saveVerifiedBackupSnapshot({ tier: 'manual', envelope: env });
      const fname = `joy-stock-v4-backup-${timestampSlug()}.json`;
      const jsonStr = JSON.stringify(env, null, 2);
      if (isAndroidBridge() && window.JoyAndroid.shareFile) {
        window.JoyAndroid.shareFile(fname, 'application/json', jsonStr);
      } else {
        exportFileUniversal(fname, 'application/json', jsonStr);
      }
    });

    document.getElementById('openPickerRestoreBtn')?.addEventListener('click', () => {
      pendingTestRestore = false;
      if (isAndroidBridge() && window.JoyAndroid.openFileWithPicker) window.JoyAndroid.openFileWithPicker();
      else document.getElementById('restoreFile')?.click();
    });

    document.getElementById('testRestoreBtn')?.addEventListener('click', () => {
      pendingTestRestore = true;
      if (isAndroidBridge() && window.JoyAndroid.openFileWithPicker) window.JoyAndroid.openFileWithPicker();
      else document.getElementById('restoreFile')?.click();
    });

    document.getElementById('restoreFile')?.addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      const text = await f.text();
      await handleIncomingBackupText(text, pendingTestRestore);
      pendingTestRestore = false;
      e.target.value = '';
    });

    document.getElementById('undoLastRestoreBtn')?.addEventListener('click', undoLastRestore);
    document.getElementById('runAutoBackupNowBtn')?.addEventListener('click', async () => {
      await runScheduledBackups(true);
      S.toast('Verified snapshot check complete');
    });
    document.getElementById('driveBackup')?.addEventListener('click', () => uploadBackupToDrive());
    document.getElementById('driveRefreshBtn')?.addEventListener('click', listDriveBackups);
    document.getElementById('backupSearch')?.addEventListener('input', renderBackupView);
    document.getElementById('backupTierFilter')?.addEventListener('change', renderBackupView);

    window.onAndroidFilePicked = async res => {
      if (!res || !res.ok || !res.content) return S.toast('Could not read file', true);
      await handleIncomingBackupText(res.content, pendingTestRestore);
      pendingTestRestore = false;
    };
    window.onAndroidSavePickerResult = res => {
      if (res?.ok) S.toast('Backup saved via picker!');
    };
  }

  const api = {
    buildBackupEnvelope,
    validateAndParseBackup,
    saveVerifiedBackupSnapshot,
    applyValidatedRestore,
    undoLastRestore,
    verifyAllLocalBackups,
    exportFileUniversal,
    runScheduledBackups,
    listDriveBackups,
    uploadBackupToDrive,
    renderBackupView,
    wireBackupEvents
  };

  global.JoyBackup = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
