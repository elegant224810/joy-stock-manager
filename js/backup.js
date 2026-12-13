/* ==========================================================================
   JOY STOCK MANAGER — Backup, Validation, Auto-Snapshots & Google Drive
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./state.js');

  const LEGACY_DRIVE_FILE = 'joy-stock-manager-backup.json';
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

  let driveToken = null;
  let driveTokenExpiresAt = 0;
  let driveTokenClient = null;
  let driveFilesCache = [];
  let pendingPkce = null;

  function isAndroidBridge() {
    return typeof window !== 'undefined' && Boolean(window.JoyAndroid && typeof window.JoyAndroid.isAndroid === 'function');
  }

  function extractDataSnapshot() {
    return {
      items: S.state.items,
      transactions: S.state.transactions,
      categories: S.state.customCategories,
      suppliers: S.state.suppliers,
      sales: S.state.sales,
      salesReturns: S.state.salesReturns,
      purchases: S.state.purchases,
      cashbook: S.state.cashbook,
      credits: S.state.credits,
      warranties: S.state.warranties,
      priceHistory: S.state.priceHistory,
      movements: S.state.movements,
      settings: S.state.settings
    };
  }

  async function buildBackupPayload() {
    const data = extractDataSnapshot();
    const checksum = await S.computeContentHash(data);
    return {
      app: 'JOY STOCK MANAGER',
      version: 3,
      createdAt: new Date().toISOString(),
      checksum,
      meta: {
        shopName: S.state.settings.shopName || 'JOY STOCK MANAGER',
        itemCount: data.items.length,
        salesCount: data.sales.length,
        purchaseCount: data.purchases.length,
        cashbookCount: data.cashbook.length,
        creditCount: data.credits.length,
        warrantyCount: data.warranties.length
      },
      data
    };
  }

  function hasAnyLiveData() {
    const d = S.state;
    return Boolean(
      d.items.length ||
      d.sales.length ||
      d.purchases.length ||
      d.cashbook.length ||
      d.credits.length ||
      d.warranties.length
    );
  }

  async function getCurrentDataChecksum() {
    return S.computeContentHash(extractDataSnapshot());
  }

  async function validateBackupPayload(input) {
    const errors = [];
    const warnings = [];
    let parsed = null;

    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (!trimmed) return { valid: false, errors: ['Backup file is empty.'], warnings: [], payload: null };
      try {
        parsed = JSON.parse(trimmed);
      } catch (e) {
        return { valid: false, errors: ['Corrupted or invalid JSON: ' + e.message], warnings: [], payload: null };
      }
    } else if (input && typeof input === 'object') {
      parsed = input;
    } else {
      return { valid: false, errors: ['Unsupported backup input.'], warnings: [], payload: null };
    }

    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, errors: ['Backup root must be a JSON object.'], warnings: [], payload: null };
    }

    if (parsed.app !== 'JOY STOCK MANAGER') {
      errors.push('Not a JOY STOCK MANAGER backup file (missing app signature).');
    }

    const version = Number(parsed.version || 2);
    const data = (version >= 3 && parsed.data && typeof parsed.data === 'object') ? parsed.data : parsed;

    if (!Array.isArray(data.items)) {
      errors.push('Missing or corrupted products list ("items" array).');
    } else {
      let corruptCount = 0;
      data.items.forEach(item => {
        if (!item || typeof item !== 'object' || !String(item.name || '').trim()) corruptCount++;
        else if (Number.isNaN(Number(item.buyPrice)) || Number.isNaN(Number(item.sellPrice)) || Number.isNaN(Number(item.quantity))) corruptCount++;
      });
      if (corruptCount > 0) {
        if (corruptCount === data.items.length && data.items.length > 0) {
          errors.push(`All ${corruptCount} product records are corrupted.`);
        } else {
          warnings.push(`${corruptCount} product record(s) have incomplete numeric fields and will be sanitized.`);
        }
      }
    }

    const arrayKeys = ['transactions', 'categories', 'suppliers', 'sales', 'salesReturns', 'purchases', 'cashbook', 'credits', 'warranties', 'priceHistory', 'movements'];
    arrayKeys.forEach(k => {
      if (data[k] !== undefined && !Array.isArray(data[k])) {
        errors.push(`Corrupted "${k}" section (expected list).`);
      }
    });

    if (parsed.checksum && version >= 3 && parsed.data) {
      const actualHash = await S.computeContentHash(parsed.data);
      if (actualHash !== parsed.checksum) {
        errors.push('Checksum verification failed — backup file appears modified or truncated.');
      }
    } else if (version < 3) {
      warnings.push('Legacy v2 backup detected — will upgrade cleanly to v3 format on restore.');
    }

    if (errors.length > 0) {
      return { valid: false, errors, warnings, payload: null };
    }

    const normalizedData = {
      items: (data.items || []).filter(x => x && typeof x === 'object' && String(x.name || '').trim()).map(S.normalizeItem),
      transactions: Array.isArray(data.transactions) ? data.transactions : [],
      categories: Array.isArray(data.categories) ? data.categories : [],
      suppliers: Array.isArray(data.suppliers) ? data.suppliers : [],
      sales: Array.isArray(data.sales) ? data.sales : [],
      salesReturns: Array.isArray(data.salesReturns) ? data.salesReturns : [],
      purchases: Array.isArray(data.purchases) ? data.purchases : [],
      cashbook: Array.isArray(data.cashbook) ? data.cashbook : [],
      credits: Array.isArray(data.credits) ? data.credits : [],
      warranties: Array.isArray(data.warranties) ? data.warranties : [],
      priceHistory: Array.isArray(data.priceHistory) ? data.priceHistory : [],
      movements: Array.isArray(data.movements) ? data.movements : [],
      settings: data.settings && typeof data.settings === 'object' ? Object.assign({}, S.DEFAULT_SETTINGS, data.settings) : null
    };

    const incomingChecksum = parsed.checksum || await S.computeContentHash(normalizedData);
    const liveChecksum = await getCurrentDataChecksum();
    const isDuplicateOfLive = incomingChecksum === liveChecksum;

    if (isDuplicateOfLive) {
      warnings.push('This backup is identical to your current live data (duplicate snapshot).');
    }

    return {
      valid: true,
      errors: [],
      warnings,
      version,
      createdAt: parsed.createdAt || '',
      checksum: incomingChecksum,
      isDuplicateOfLive,
      summary: {
        items: normalizedData.items.length,
        sales: normalizedData.sales.length || normalizedData.transactions.filter(t => t.type === 'sale').length,
        purchases: normalizedData.purchases.length,
        cashbook: normalizedData.cashbook.length,
        credits: normalizedData.credits.length,
        warranties: normalizedData.warranties.length
      },
      data: normalizedData
    };
  }

  async function saveSnapshotToHistory(kind = 'manual', payloadOverride = null) {
    const payload = payloadOverride || await buildBackupPayload();
    const history = await S.idbListBackups();

    // Prevent exact duplicate history entries for auto backups
    if (kind === 'auto' && history.length > 0 && history[0].checksum === payload.checksum) {
      S.state.backupMeta.lastAutoDate = S.todayISO();
      S.state.backupMeta.lastChecksum = payload.checksum;
      S.persistAll(false);
      return { saved: false, duplicate: true, record: history[0] };
    }

    const rawJson = JSON.stringify(payload);
    const record = {
      id: S.uid(),
      createdAt: payload.createdAt,
      dateKey: payload.createdAt.slice(0, 10),
      kind,
      checksum: payload.checksum,
      itemCount: payload.meta.itemCount,
      salesCount: payload.meta.salesCount,
      sizeBytes: rawJson.length,
      payload
    };

    await S.idbPutBackup(record);

    // Trim history to latest 30 entries (keeping newest pre-restore safety snapshot)
    const updated = await S.idbListBackups();
    if (updated.length > 30) {
      const toDelete = updated.slice(30);
      for (const old of toDelete) {
        if (old.id !== S.state.backupMeta.lastPreRestoreId) {
          await S.idbDeleteBackup(old.id);
        }
      }
    }

    if (kind === 'auto') S.state.backupMeta.lastAutoDate = S.todayISO();
    if (kind === 'pre-restore') S.state.backupMeta.lastPreRestoreId = record.id;
    S.state.backupMeta.lastBackupAt = payload.createdAt;
    S.state.backupMeta.lastChecksum = payload.checksum;
    S.persistAll(false);

    return { saved: true, duplicate: false, record };
  }

  async function applyValidatedRestore(validationResult, { skipConfirm = false } = {}) {
    if (!validationResult || !validationResult.valid) {
      const msg = validationResult?.errors?.[0] || 'Invalid backup file';
      S.toast(msg, true);
      return false;
    }

    const sum = validationResult.summary;
    const warnLine = validationResult.warnings.length
      ? `\n\nNote: ${validationResult.warnings.join(' ')}`
      : '';

    if (!skipConfirm) {
      const ok = await S.askConfirm(
        'Restore Validated Backup',
        `Verified backup (${validationResult.createdAt ? S.formatDateTime(validationResult.createdAt) : 'v' + validationResult.version}):\n` +
        `${sum.items} products · ${sum.sales} bills · ${sum.cashbook} cashbook · ${sum.credits} credit customers · ${sum.warranties} warranties.` +
        `${warnLine}\n\nA safety snapshot of your current data will be saved automatically first.`,
        'Restore Now'
      );
      if (!ok) return false;
    }

    // Accidental loss protection: always take pre-restore snapshot when live data exists
    if (hasAnyLiveData()) {
      await saveSnapshotToHistory('pre-restore');
    }

    const d = validationResult.data;
    S.state.items = d.items;
    S.state.transactions = d.transactions;
    S.state.customCategories = d.categories;
    S.state.suppliers = d.suppliers;
    S.state.sales = d.sales;
    S.state.salesReturns = d.salesReturns;
    S.state.purchases = d.purchases;
    S.state.cashbook = d.cashbook;
    S.state.credits = d.credits;
    S.state.warranties = d.warranties;
    S.state.priceHistory = d.priceHistory;
    S.state.movements = d.movements;
    if (d.settings) {
      // Keep local device's Google credentials if restored file had empty ones
      const prevClientId = S.state.settings.googleClientId;
      const prevSecret = S.state.settings.googleClientSecret;
      S.state.settings = Object.assign({}, S.DEFAULT_SETTINGS, d.settings);
      if (!S.state.settings.googleClientId && prevClientId) S.state.settings.googleClientId = prevClientId;
      if (!S.state.settings.googleClientSecret && prevSecret) S.state.settings.googleClientSecret = prevSecret;
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(S.KEYS.migrated);
    }
    S.migrateV2IfNeeded();
    S.persistAll(true);
    renderBackupView();
    S.toast('Backup restored safely!');
    return true;
  }

  async function undoLastRestore() {
    const id = S.state.backupMeta.lastPreRestoreId;
    if (!id) return S.toast('No pre-restore safety snapshot found', true);
    const rec = await S.idbGetBackup(id);
    if (!rec || !rec.payload) return S.toast('Pre-restore snapshot no longer available', true);
    const validation = await validateBackupPayload(rec.payload);
    if (!validation.valid) return S.toast('Safety snapshot invalid', true);
    const ok = await S.askConfirm(
      'Undo Last Restore',
      `Revert back to your data from ${S.formatDateTime(rec.createdAt)}?`,
      'Revert Data'
    );
    if (!ok) return false;
    await applyValidatedRestore(validation, { skipConfirm: true });
    S.toast('Reverted to pre-restore snapshot');
    return true;
  }

  /* ---------- CROSS-PLATFORM FILE SAVE / PICK / SHARE ---------- */
  function triggerBrowserDownload(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function exportFileUniversal(filename, mimeType, content, { overwrite = false, silent = false } = {}) {
    if (isAndroidBridge()) {
      try {
        const raw = window.JoyAndroid.saveFileMode
          ? window.JoyAndroid.saveFileMode(filename, mimeType, content, Boolean(overwrite))
          : window.JoyAndroid.saveFile(filename, mimeType, content);
        const res = JSON.parse(raw || '{}');
        if (res.ok) {
          if (!silent) S.toast(`Saved to ${res.path}`);
          return { ok: true, path: res.path };
        }
        if (!silent) S.toast('Save failed: ' + (res.error || 'unknown'), true);
        return { ok: false, error: res.error };
      } catch (e) {
        if (!silent) S.toast('Android save error: ' + e.message, true);
        return { ok: false, error: e.message };
      }
    }
    triggerBrowserDownload(filename, mimeType, content);
    if (!silent) S.toast(`Downloaded ${filename}`);
    return { ok: true, path: filename };
  }

  function timestampSlug() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  async function downloadJsonBackup() {
    const payload = await buildBackupPayload();
    const jsonStr = JSON.stringify(payload, null, 2);
    const history = await S.idbListBackups();
    if (history.length > 0 && history[0].checksum === payload.checksum) {
      const proceed = await S.askConfirm(
        'Duplicate Backup Detected',
        `Your data has not changed since the last backup (${S.formatDateTime(history[0].createdAt)}). Download another copy anyway?`,
        'Download Copy'
      );
      if (!proceed) return;
    }
    await saveSnapshotToHistory('manual', payload);
    const filename = `joy-stock-backup-${timestampSlug()}.json`;
    exportFileUniversal(filename, 'application/json', jsonStr);
    renderBackupView();
  }

  async function saveBackupToPicker() {
    const payload = await buildBackupPayload();
    const jsonStr = JSON.stringify(payload, null, 2);
    await saveSnapshotToHistory('manual', payload);
    const filename = `joy-stock-backup-${timestampSlug()}.json`;
    if (isAndroidBridge() && window.JoyAndroid.saveFileWithPicker) {
      window.JoyAndroid.saveFileWithPicker(filename, 'application/json', jsonStr);
    } else {
      triggerBrowserDownload(filename, 'application/json', jsonStr);
      S.toast(`Downloaded ${filename}`);
    }
    renderBackupView();
  }

  async function shareJsonBackup() {
    const payload = await buildBackupPayload();
    const jsonStr = JSON.stringify(payload, null, 2);
    const filename = `joy-stock-backup-${timestampSlug()}.json`;
    await saveSnapshotToHistory('manual', payload);
    if (isAndroidBridge() && window.JoyAndroid.shareFile) {
      window.JoyAndroid.shareFile(filename, 'application/json', jsonStr);
    } else if (typeof navigator !== 'undefined' && navigator.share && typeof File !== 'undefined') {
      try {
        const file = new File([jsonStr], filename, { type: 'application/json' });
        await navigator.share({ title: 'JOY STOCK Backup', files: [file] });
      } catch {
        triggerBrowserDownload(filename, 'application/json', jsonStr);
      }
    } else {
      triggerBrowserDownload(filename, 'application/json', jsonStr);
      S.toast(`Downloaded ${filename}`);
    }
    renderBackupView();
  }

  async function runAutoBackupIfNeeded(force = false) {
    if (!S.state.settings.autoBackupEnabled && !force) return;
    if (!hasAnyLiveData()) return;
    const today = S.todayISO();
    if (!force && S.state.backupMeta.lastAutoDate === today) return;

    const payload = await buildBackupPayload();
    const res = await saveSnapshotToHistory('auto', payload);

    if (res.saved && S.state.settings.autoBackupToDownloads && isAndroidBridge()) {
      exportFileUniversal(
        `joy-stock-auto-${today}.json`,
        'application/json',
        JSON.stringify(payload, null, 2),
        { overwrite: true, silent: true }
      );
    }
    if (res.saved && S.state.settings.autoBackupToDrive && driveToken && Date.now() < driveTokenExpiresAt) {
      await uploadBackupToDrive(payload, { silent: true }).catch(() => {});
    }
    if (typeof document !== 'undefined') renderBackupView();
  }

  /* ---------- GOOGLE DRIVE API v3 (BACKUP & DIRECT RESTORE) ---------- */
  function setDriveStatus(msg, isError = false) {
    const el = typeof document !== 'undefined' ? document.getElementById('driveStatus') : null;
    if (el) {
      el.textContent = msg;
      el.style.color = isError ? 'var(--red)' : 'var(--muted)';
    }
  }

  function updateDriveButtons() {
    if (typeof document === 'undefined') return;
    const connected = Boolean(driveToken && Date.now() < driveTokenExpiresAt);
    const btnUp = document.getElementById('driveBackup');
    const btnSync = document.getElementById('driveRefreshBtn');
    const badge = document.getElementById('driveConnBadge');
    if (btnUp) btnUp.disabled = !connected;
    if (btnSync) btnSync.disabled = !connected;
    if (badge) {
      badge.textContent = connected ? 'Connected' : 'Disconnected';
      badge.className = 'badge ' + (connected ? 'ok' : '');
    }
  }

  async function driveFetch(url, opt = {}) {
    if (!driveToken) throw new Error('Not connected to Google Drive.');
    const r = await fetch(url, {
      ...opt,
      headers: { Authorization: 'Bearer ' + driveToken, ...(opt.headers || {}) }
    });
    if (r.status === 401) {
      driveToken = null;
      driveTokenExpiresAt = 0;
      updateDriveButtons();
      throw new Error('Google Drive session expired. Please reconnect.');
    }
    if (!r.ok) {
      const text = await r.text();
      throw new Error(text || `Drive HTTP ${r.status}`);
    }
    if (r.status === 204) return null;
    const ct = r.headers.get('content-type') || '';
    return ct.includes('application/json') ? r.json() : r.text();
  }

  function base64UrlEncode(buf) {
    const bytes = new Uint8Array(buf);
    let str = '';
    for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function createPkcePair() {
    const arr = new Uint8Array(32);
    crypto.getRandomValues(arr);
    const verifier = base64UrlEncode(arr);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = base64UrlEncode(digest);
    return { verifier, challenge };
  }

  async function connectGoogleDrive() {
    const clientId = (document.getElementById('googleClientId')?.value || S.state.settings.googleClientId || '').trim();
    const clientSecret = (document.getElementById('googleClientSecret')?.value || S.state.settings.googleClientSecret || '').trim();
    S.state.settings.googleClientId = clientId;
    S.state.settings.googleClientSecret = clientSecret;
    S.persistAll(false);

    if (!clientId) {
      setDriveStatus('Enter a Google OAuth Client ID first, or use "Save / Restore via Phone & Drive Picker" below (zero setup).', true);
      return;
    }

    if (isAndroidBridge() && window.JoyAndroid.startOAuthLoopback) {
      try {
        setDriveStatus('Opening browser for Google Sign-In…');
        const pkce = await createPkcePair();
        const oauthState = S.uid();
        pendingPkce = { verifier: pkce.verifier, clientId, clientSecret, state: oauthState };
        const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth' +
          `?client_id=${encodeURIComponent(clientId)}` +
          `&response_type=code` +
          `&scope=${encodeURIComponent(DRIVE_SCOPE)}` +
          `&code_challenge=${encodeURIComponent(pkce.challenge)}` +
          `&code_challenge_method=S256` +
          `&access_type=offline` +
          `&prompt=consent` +
          `&state=${encodeURIComponent(oauthState)}`;
        const started = JSON.parse(window.JoyAndroid.startOAuthLoopback(authUrl, oauthState) || '{}');
        if (!started.ok) throw new Error(started.error || 'Could not start OAuth loopback.');
      } catch (e) {
        setDriveStatus('Android OAuth failed: ' + e.message, true);
      }
      return;
    }

    if (!window.google?.accounts?.oauth2) {
      setDriveStatus('Google Sign-In library unavailable (offline or blocked). You can paste an access token or use Local Backup.', true);
      return;
    }

    driveTokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: async r => {
        if (r.error) {
          setDriveStatus('Authorization failed: ' + r.error, true);
          return;
        }
        driveToken = r.access_token;
        driveTokenExpiresAt = Date.now() + (Number(r.expires_in || 3500) * 1000);
        updateDriveButtons();
        setDriveStatus('Connected to Google Drive. Loading backup list…');
        await listDriveBackups();
      }
    });
    driveTokenClient.requestAccessToken({ prompt: 'consent' });
  }

  async function handleAndroidOAuthCallback(res) {
    if (!res || !res.ok || !res.code || !pendingPkce) {
      setDriveStatus('Google Drive sign-in cancelled or failed: ' + (res?.error || 'no code'), true);
      pendingPkce = null;
      return;
    }
    try {
      setDriveStatus('Exchanging authorization code…');
      const bodyParams = new URLSearchParams({
        code: res.code,
        client_id: pendingPkce.clientId,
        code_verifier: pendingPkce.verifier,
        redirect_uri: res.redirectUri,
        grant_type: 'authorization_code'
      });
      if (pendingPkce.clientSecret) {
        bodyParams.set('client_secret', pendingPkce.clientSecret);
      }
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: bodyParams.toString()
      });
      const tokData = await resp.json();
      if (!resp.ok || !tokData.access_token) {
        throw new Error(tokData.error_description || tokData.error || 'Token exchange failed');
      }
      driveToken = tokData.access_token;
      driveTokenExpiresAt = Date.now() + (Number(tokData.expires_in || 3500) * 1000);
      pendingPkce = null;
      updateDriveButtons();
      setDriveStatus('Connected to Google Drive! Loading backup list…');
      await listDriveBackups();
    } catch (e) {
      pendingPkce = null;
      setDriveStatus('Drive token error: ' + e.message, true);
    }
  }

  async function connectDriveWithManualToken(tokenInput) {
    const clean = String(tokenInput || '').trim();
    if (!clean) return S.toast('Paste a valid OAuth access token', true);
    driveToken = clean;
    driveTokenExpiresAt = Date.now() + 3600 * 1000;
    updateDriveButtons();
    setDriveStatus('Token applied. Checking Google Drive…');
    try {
      await listDriveBackups();
      S.toast('Google Drive connected');
    } catch (e) {
      driveToken = null;
      driveTokenExpiresAt = 0;
      updateDriveButtons();
      setDriveStatus('Token failed: ' + e.message, true);
    }
  }

  async function listDriveBackups() {
    if (!driveToken) return [];
    try {
      const q = encodeURIComponent(`(name contains 'joy-stock-' or name='${LEGACY_DRIVE_FILE}') and 'appDataFolder' in parents and trashed=false`);
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=appDataFolder&orderBy=modifiedTime desc&pageSize=20&fields=files(id,name,modifiedTime,size,description)`;
      const res = await driveFetch(url);
      driveFilesCache = res.files || [];
      S.state.backupMeta.driveHistory = driveFilesCache.map(f => ({
        id: f.id,
        name: f.name,
        modifiedTime: f.modifiedTime,
        size: Number(f.size || 0),
        description: f.description || ''
      }));
      S.persistAll(false);
      setDriveStatus(`Connected · ${driveFilesCache.length} backup(s) found on Google Drive.`);
      renderDriveList();
      return driveFilesCache;
    } catch (e) {
      setDriveStatus('Drive list failed: ' + e.message, true);
      return [];
    }
  }

  async function uploadBackupToDrive(payloadOverride = null, { silent = false } = {}) {
    if (!driveToken) {
      if (!silent) setDriveStatus('Connect Google Drive first.', true);
      return false;
    }
    try {
      const payload = payloadOverride || await buildBackupPayload();
      // Duplicate check against Drive latest backup description/checksum if present
      if (!silent && driveFilesCache.length > 0 && (driveFilesCache[0].description || '').includes(payload.checksum.slice(0, 12))) {
        const proceed = await S.askConfirm(
          'Duplicate Cloud Backup',
          `Latest Google Drive backup (${driveFilesCache[0].name}) has the exact same data checksum. Upload anyway?`,
          'Upload Anyway'
        );
        if (!proceed) return false;
      }

      if (!silent) setDriveStatus('Uploading timestamped backup to Google Drive…');
      const filename = `joy-stock-backup-${timestampSlug()}.json`;
      const meta = {
        name: filename,
        mimeType: 'application/json',
        parents: ['appDataFolder'],
        description: `${payload.meta.itemCount} items | ${payload.meta.salesCount} bills | hash:${payload.checksum.slice(0, 12)}`
      };
      const boundary = 'joy_stock_drive_' + Date.now();
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
        `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(payload)}\r\n--${boundary}--`;

      await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
        method: 'POST',
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
        body
      });

      await saveSnapshotToHistory('drive', payload);
      await listDriveBackups();
      if (!silent) S.toast('Backed up to Google Drive!');
      return true;
    } catch (e) {
      if (!silent) setDriveStatus('Drive backup failed: ' + e.message, true);
      return false;
    }
  }

  async function restoreFromDriveFile(fileId, fileName) {
    if (!driveToken) return S.toast('Connect Google Drive first', true);
    try {
      setDriveStatus(`Downloading ${fileName} from Google Drive…`);
      const text = await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
      const validation = await validateBackupPayload(text);
      if (!validation.valid) {
        setDriveStatus('Drive backup invalid: ' + validation.errors.join(' '), true);
        S.toast(validation.errors[0], true);
        return false;
      }
      const ok = await applyValidatedRestore(validation);
      setDriveStatus(ok ? `Restored directly from ${fileName}.` : 'Restore cancelled.');
      return ok;
    } catch (e) {
      setDriveStatus('Drive restore failed: ' + e.message, true);
      S.toast('Drive restore failed', true);
      return false;
    }
  }

  async function deleteDriveFile(fileId, fileName) {
    if (!driveToken) return;
    const ok = await S.askConfirm('Delete Cloud Backup', `Delete "${fileName}" from Google Drive?`, 'Delete');
    if (!ok) return;
    try {
      await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
      await listDriveBackups();
      S.toast('Cloud backup deleted');
    } catch (e) {
      S.toast('Delete failed: ' + e.message, true);
    }
  }

  /* ---------- RENDER BACKUP VIEW ---------- */
  function renderDriveList() {
    if (typeof document === 'undefined') return;
    const wrap = document.getElementById('driveBackupHistory');
    if (!wrap) return;
    const list = driveFilesCache.length ? driveFilesCache : (S.state.backupMeta.driveHistory || []);
    if (!list.length) {
      wrap.innerHTML = '<p class="hint">Connect Google Drive to list and restore cloud backups directly.</p>';
      return;
    }
    const connected = Boolean(driveToken && Date.now() < driveTokenExpiresAt);
    wrap.innerHTML = list.map(f => {
      const kb = f.size ? `${(Number(f.size) / 1024).toFixed(1)} KB` : 'JSON';
      return `
        <div class="tx-item" style="cursor:default">
          <div style="min-width:0">
            <b style="overflow:hidden;text-overflow:ellipsis">${S.esc(f.name)}</b>
            <div class="hint">${S.formatDateTime(f.modifiedTime)} · ${kb}${f.description ? ' · ' + S.esc(f.description) : ''}</div>
          </div>
          <div style="display:flex;gap:6px;flex:0 0 auto">
            <button type="button" class="primary btn-xs" data-drive-restore="${S.esc(f.id)}" data-drive-name="${S.esc(f.name)}" ${connected ? '' : 'disabled'}>Restore</button>
            <button type="button" class="danger-soft btn-xs" data-drive-del="${S.esc(f.id)}" data-drive-name="${S.esc(f.name)}" ${connected ? '' : 'disabled'}>✕</button>
          </div>
        </div>
      `;
    }).join('');

    wrap.querySelectorAll('[data-drive-restore]').forEach(btn => {
      btn.onclick = () => restoreFromDriveFile(btn.dataset.driveRestore, btn.dataset.driveName);
    });
    wrap.querySelectorAll('[data-drive-del]').forEach(btn => {
      btn.onclick = () => deleteDriveFile(btn.dataset.driveDel, btn.dataset.driveName);
    });
  }

  async function renderBackupView() {
    if (typeof document === 'undefined') return;
    const history = await S.idbListBackups();

    const badge = document.getElementById('backupStatusBadge');
    const last = history[0];
    if (badge) {
      if (!last) {
        badge.textContent = 'No backup yet';
        badge.className = 'badge out';
      } else {
        const hoursAgo = (Date.now() - new Date(last.createdAt).getTime()) / 3600000;
        badge.textContent = hoursAgo <= 24 ? 'Protected today' : `Last: ${last.dateKey}`;
        badge.className = 'badge ' + (hoursAgo <= 24 ? 'ok' : 'low');
      }
    }

    const undoBtn = document.getElementById('undoLastRestoreBtn');
    if (undoBtn) {
      undoBtn.classList.toggle('hidden', !S.state.backupMeta.lastPreRestoreId);
    }

    const statsEl = document.getElementById('backupStats');
    if (statsEl) {
      const totalApproxKb = (JSON.stringify(extractDataSnapshot()).length / 1024).toFixed(1);
      statsEl.innerHTML = `
        <div class="cell"><small>Products</small><b>${S.state.items.length}</b></div>
        <div class="cell"><small>Bills / Sales</small><b>${S.state.sales.length}</b></div>
        <div class="cell"><small>Purchases</small><b>${S.state.purchases.length}</b></div>
        <div class="cell"><small>Cashbook</small><b>${S.state.cashbook.length}</b></div>
        <div class="cell"><small>Credit Accounts</small><b>${S.state.credits.length}</b></div>
        <div class="cell"><small>Warranties</small><b>${S.state.warranties.length}</b></div>
        <div class="cell"><small>Live Data Size</small><b>${totalApproxKb} KB</b></div>
        <div class="cell"><small>Saved Snapshots</small><b>${history.length}</b></div>
      `;
    }

    const histEl = document.getElementById('backupHistoryList');
    if (histEl) {
      if (!history.length) {
        histEl.innerHTML = '<p class="hint">No local backup history yet. Click "Backup Now" or auto-backup will run daily.</p>';
      } else {
        const kindLabel = { auto: 'Auto Daily', manual: 'Manual', 'pre-restore': 'Safety Pre-Restore', drive: 'Drive Sync' };
        histEl.innerHTML = history.map(rec => `
          <div class="tx-item" style="cursor:default">
            <div style="min-width:0">
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <b>${S.formatDateTime(rec.createdAt)}</b>
                <span class="badge ${rec.kind === 'pre-restore' ? 'low' : 'gold'}">${kindLabel[rec.kind] || rec.kind}</span>
              </div>
              <div class="hint">${rec.itemCount} items · ${rec.salesCount} bills · ${(rec.sizeBytes / 1024).toFixed(1)} KB · <span class="mono">${String(rec.checksum || '').slice(0, 8)}</span></div>
            </div>
            <div style="display:flex;gap:5px;flex:0 0 auto">
              <button type="button" class="primary btn-xs" data-hist-restore="${rec.id}">Restore</button>
              <button type="button" class="secondary btn-xs" data-hist-dl="${rec.id}" title="Export JSON">↓</button>
              <button type="button" class="danger-soft btn-xs" data-hist-del="${rec.id}" title="Delete">✕</button>
            </div>
          </div>
        `).join('');

        histEl.querySelectorAll('[data-hist-restore]').forEach(btn => {
          btn.onclick = async () => {
            const rec = await S.idbGetBackup(btn.dataset.histRestore);
            if (!rec?.payload) return S.toast('Snapshot missing', true);
            const validation = await validateBackupPayload(rec.payload);
            await applyValidatedRestore(validation);
          };
        });
        histEl.querySelectorAll('[data-hist-dl]').forEach(btn => {
          btn.onclick = async () => {
            const rec = await S.idbGetBackup(btn.dataset.histDl);
            if (!rec?.payload) return;
            exportFileUniversal(`joy-stock-snapshot-${rec.dateKey}.json`, 'application/json', JSON.stringify(rec.payload, null, 2));
          };
        });
        histEl.querySelectorAll('[data-hist-del]').forEach(btn => {
          btn.onclick = async () => {
            await S.idbDeleteBackup(btn.dataset.histDel);
            if (S.state.backupMeta.lastPreRestoreId === btn.dataset.histDel) {
              S.state.backupMeta.lastPreRestoreId = '';
              S.persistAll(false);
            }
            renderBackupView();
            S.toast('Snapshot deleted');
          };
        });
      }
    }

    renderDriveList();
    updateDriveButtons();
  }

  function wireBackupEvents() {
    if (typeof document === 'undefined') return;

    const elClient = document.getElementById('googleClientId');
    const elSecret = document.getElementById('googleClientSecret');
    const elAuto = document.getElementById('autoBackupToggle');
    const elAutoDl = document.getElementById('autoBackupDownloadsToggle');
    const elAutoDrive = document.getElementById('autoBackupDriveToggle');

    if (elClient) {
      elClient.value = S.state.settings.googleClientId || '';
      elClient.onchange = () => { S.state.settings.googleClientId = elClient.value.trim(); S.persistAll(false); };
    }
    if (elSecret) {
      elSecret.value = S.state.settings.googleClientSecret || '';
      elSecret.onchange = () => { S.state.settings.googleClientSecret = elSecret.value.trim(); S.persistAll(false); };
    }
    if (elAuto) {
      elAuto.checked = Boolean(S.state.settings.autoBackupEnabled);
      elAuto.onchange = () => { S.state.settings.autoBackupEnabled = elAuto.checked; S.persistAll(false); };
    }
    if (elAutoDl) {
      elAutoDl.checked = Boolean(S.state.settings.autoBackupToDownloads);
      elAutoDl.onchange = () => { S.state.settings.autoBackupToDownloads = elAutoDl.checked; S.persistAll(false); };
    }
    if (elAutoDrive) {
      elAutoDrive.checked = Boolean(S.state.settings.autoBackupToDrive);
      elAutoDrive.onchange = () => { S.state.settings.autoBackupToDrive = elAutoDrive.checked; S.persistAll(false); };
    }

    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    bind('downloadBackup', downloadJsonBackup);
    bind('savePickerBackup', saveBackupToPicker);
    bind('shareBackupBtn', shareJsonBackup);
    bind('undoLastRestoreBtn', undoLastRestore);
    bind('runAutoBackupNowBtn', async () => {
      await runAutoBackupIfNeeded(true);
      renderBackupView();
      S.toast('Snapshot saved to Backup History');
    });
    bind('openPickerRestoreBtn', () => {
      if (isAndroidBridge() && window.JoyAndroid.openFileWithPicker) {
        window.JoyAndroid.openFileWithPicker();
      } else {
        document.getElementById('restoreFile')?.click();
      }
    });
    bind('connectDrive', connectGoogleDrive);
    bind('driveBackup', () => uploadBackupToDrive());
    bind('driveRefreshBtn', listDriveBackups);
    bind('driveTokenBtn', async () => {
      const tok = await S.askPrompt('Paste OAuth Access Token', 'Google Drive Bearer Token');
      if (tok) await connectDriveWithManualToken(tok);
    });

    const restoreInput = document.getElementById('restoreFile');
    if (restoreInput) {
      restoreInput.onchange = async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const text = await f.text();
          const validation = await validateBackupPayload(text);
          await applyValidatedRestore(validation);
        } catch (err) {
          S.toast('Could not read file: ' + err.message, true);
        }
        e.target.value = '';
      };
    }

    // Android native file picker callback
    window.onAndroidFilePicked = async res => {
      if (!res || !res.ok || !res.content) {
        S.toast('File read failed: ' + (res?.error || 'empty'), true);
        return;
      }
      const validation = await validateBackupPayload(res.content);
      await applyValidatedRestore(validation);
    };

    window.onAndroidSavePickerResult = res => {
      if (res && res.ok) S.toast('Saved backup via system picker!');
      else if (res && res.error && res.error !== 'Cancelled') S.toast('Save error: ' + res.error, true);
    };

    window.onAndroidOAuthCallback = handleAndroidOAuthCallback;

    if (isAndroidBridge()) {
      const hint = document.getElementById('androidStorageHint');
      if (hint) {
        hint.textContent = 'Android Native Storage Ready: backups save directly to Downloads/JOY-STOCK-MANAGER/ or via Google Drive / Files picker.';
      }
    }
  }

  const api = {
    buildBackupPayload,
    validateBackupPayload,
    saveSnapshotToHistory,
    applyValidatedRestore,
    undoLastRestore,
    exportFileUniversal,
    downloadJsonBackup,
    saveBackupToPicker,
    shareJsonBackup,
    runAutoBackupIfNeeded,
    connectGoogleDrive,
    uploadBackupToDrive,
    listDriveBackups,
    restoreFromDriveFile,
    renderBackupView,
    wireBackupEvents
  };

  global.JoyBackup = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
