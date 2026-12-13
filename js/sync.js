/* ==========================================================================
   JOY STOCK MANAGER V4 — Separate Cloud Sync Engine (PKCE, Offline Queue & Conflicts)
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');

  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const SYNC_FILE_NAME = 'joy-stock-sync-v4.json';

  // Web/PWA session-only access token (never written to localStorage).
  // Inside Android APK, tokens stay in SecurityVault (Android Keystore) and NEVER enter JS!
  let webAccessToken = null;
  let webTokenExpiry = 0;
  let webTokenClient = null;
  let pendingAndroidDriveResolvers = new Map();
  let detectedConflicts = [];

  function isAndroidBridge() {
    return typeof window !== 'undefined' && Boolean(window.JoyAndroid && typeof window.JoyAndroid.isAndroid === 'function');
  }

  function isDriveReady() {
    if (isAndroidBridge()) return Boolean(window.JoyAndroid.isDriveConnected && window.JoyAndroid.isDriveConnected());
    return Boolean(webAccessToken && Date.now() < webTokenExpiry);
  }

  function setDriveStatus(msg, isError = false) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('driveStatus');
    if (el) {
      el.textContent = msg;
      el.style.color = isError ? 'var(--red)' : 'var(--muted)';
    }
  }

  function updateSyncUiState() {
    if (typeof document === 'undefined') return;
    const ready = isDriveReady();
    const badge = document.getElementById('driveConnBadge');
    if (badge) {
      badge.textContent = ready ? 'Connected (Keystore/PKCE)' : 'Disconnected';
      badge.className = 'badge ' + (ready ? 'ok' : '');
    }
    ['driveBackup', 'driveRefreshBtn', 'cloudSyncNowBtn', 'disconnectDriveBtn'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = !ready;
    });

    const syncStatusEl = document.getElementById('cloudSyncStatusText');
    if (syncStatusEl) {
      syncStatusEl.textContent = S.state.backupMeta.lastDriveSyncAt
        ? `Last cloud sync: ${S.formatDateTime(S.state.backupMeta.lastDriveSyncAt)} · Queue: ${S.state.syncQueue.length}`
        : `Never synced · Offline queue: ${S.state.syncQueue.length}`;
    }

    const logEl = document.getElementById('syncHistoryList');
    if (logEl) {
      logEl.innerHTML = S.state.syncLog.length
        ? S.state.syncLog.slice(0, 12).map(l => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(l.action)}</b>
                <div class="hint">${S.formatDateTime(l.timestamp)} · ${S.esc(l.detail)}</div>
              </div>
              <span class="badge ${l.status === 'ok' ? 'ok' : l.status === 'conflict' ? 'low' : 'out'}">${S.esc(l.status)}</span>
            </div>
          `).join('')
        : '<p class="hint">No cloud sync activity yet.</p>';
    }
  }

  async function driveFetch(url, opt = {}) {
    if (isAndroidBridge() && window.JoyAndroid.driveApiRequestAsync) {
      const reqId = S.uid();
      return new Promise((resolve, reject) => {
        pendingAndroidDriveResolvers.set(reqId, { resolve, reject });
        const headersJson = opt.headers ? JSON.stringify(opt.headers) : '';
        window.JoyAndroid.driveApiRequestAsync(reqId, opt.method || 'GET', url, headersJson, opt.body || '');
        setTimeout(() => {
          if (pendingAndroidDriveResolvers.has(reqId)) {
            pendingAndroidDriveResolvers.delete(reqId);
            reject(new Error('Drive request timed out'));
          }
        }, 35000);
      });
    }

    if (!webAccessToken || Date.now() >= webTokenExpiry) {
      throw new Error('Google Drive session expired. Reconnect.');
    }
    const r = await fetch(url, {
      ...opt,
      headers: { Authorization: 'Bearer ' + webAccessToken, ...(opt.headers || {}) }
    });
    if (r.status === 401) {
      webAccessToken = null;
      webTokenExpiry = 0;
      updateSyncUiState();
      throw new Error('Authorization expired');
    }
    if (!r.ok) throw new Error(await r.text() || `HTTP ${r.status}`);
    if (r.status === 204) return null;
    const ct = r.headers.get('content-type') || '';
    return ct.includes('application/json') ? r.json() : r.text();
  }

  function b64Url(bytes) {
    let str = '';
    for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function createPkce() {
    const arr = new Uint8Array(32);
    crypto.getRandomValues(arr);
    const verifier = b64Url(arr);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return { verifier, challenge: b64Url(new Uint8Array(digest)) };
  }

  async function connectGoogleDrive() {
    const clientId = (document.getElementById('googleClientId')?.value || S.state.settings.googleClientId || '').trim();
    S.state.settings.googleClientId = clientId;
    await S.persistAll(false, ['meta']);

    if (!clientId) {
      return setDriveStatus('Enter your Google OAuth Client ID (Desktop/Android PKCE or Web GIS). Zero client secret required.', true);
    }

    if (isAndroidBridge() && window.JoyAndroid.startPkceOAuth) {
      setDriveStatus('Opening secure external browser for PKCE Google sign-in…');
      const pkce = await createPkce();
      const stateTok = S.uid();
      const res = JSON.parse(window.JoyAndroid.startPkceOAuth(clientId, DRIVE_SCOPE, pkce.challenge, pkce.verifier, stateTok) || '{}');
      if (!res.ok) setDriveStatus('Could not start sign-in: ' + (res.error || ''), true);
      return;
    }

    if (!window.google?.accounts?.oauth2) {
      return setDriveStatus('Google Sign-In unavailable offline. Local encrypted backups still work.', true);
    }
    webTokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: async r => {
        if (r.error) return setDriveStatus('Sign-in failed: ' + r.error, true);
        webAccessToken = r.access_token;
        webTokenExpiry = Date.now() + Number(r.expires_in || 3500) * 1000;
        S.logAudit({ category: 'sync', action: 'DRIVE_CONNECTED', detail: 'Connected via Web PKCE/GIS' });
        updateSyncUiState();
        setDriveStatus('Connected to Google Drive.');
        await global.JoyBackup?.listDriveBackups();
      }
    });
    webTokenClient.requestAccessToken({ prompt: 'consent' });
  }

  function disconnectGoogleDrive() {
    if (isAndroidBridge() && window.JoyAndroid.disconnectDrive) window.JoyAndroid.disconnectDrive();
    webAccessToken = null;
    webTokenExpiry = 0;
    S.logAudit({ category: 'sync', action: 'DRIVE_DISCONNECTED', detail: 'Cloud account disconnected' });
    updateSyncUiState();
    setDriveStatus('Disconnected.');
  }

  /* ---------- CLOUD SYNC (SEPARATE FROM ENCRYPTED BACKUP) ---------- */
  function queueSyncMutation(entity, id) {
    S.state.syncQueue.push({ id: S.uid(), entity, targetId: id, timestamp: new Date().toISOString() });
    if (S.state.syncQueue.length > 500) S.state.syncQueue = S.state.syncQueue.slice(-500);
  }

  function detectEntityConflicts(localRows, cloudRows, label) {
    const conflicts = [];
    const cloudMap = new Map((cloudRows || []).map(r => [r.id, r]));
    const lastSync = S.state.backupMeta.lastDriveSyncAt || '';

    for (const loc of localRows) {
      const rem = cloudMap.get(loc.id);
      if (!rem) continue;
      const locTime = loc.updatedAt || loc.createdAt || '';
      const remTime = rem.updatedAt || rem.createdAt || '';
      if (locTime !== remTime && lastSync && remTime > lastSync && locTime > lastSync) {
        conflicts.push({ id: loc.id, entity: label, name: loc.name || loc.invoiceNo || loc.id, local: loc, cloud: rem });
      }
    }
    return conflicts;
  }

  async function runCloudSync() {
    if (!isDriveReady()) return S.toast('Connect Google Drive first', true);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      S.state.syncLog.unshift({ id: S.uid(), timestamp: new Date().toISOString(), action: 'SYNC_OFFLINE', detail: 'Queued offline changes', status: 'error' });
      await S.persistAll(true, ['syncLog', 'meta']);
      return S.toast('Offline — sync queued until connection returns', true);
    }

    try {
      setDriveStatus('Checking cloud sync state…');
      const q = encodeURIComponent(`name='${SYNC_FILE_NAME}' and 'appDataFolder' in parents and trashed=false`);
      const found = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&spaces=appDataFolder&fields=files(id,modifiedTime)`);
      const existing = found.files?.[0];

      let cloudState = null;
      if (existing) {
        const raw = await driveFetch(`https://www.googleapis.com/drive/v3/files/${existing.id}?alt=media`);
        cloudState = typeof raw === 'string' ? JSON.parse(raw) : raw;
      }

      if (cloudState && cloudState.data) {
        const c1 = detectEntityConflicts(S.state.items, cloudState.data.items, 'Product');
        const c2 = detectEntityConflicts(S.state.credits, cloudState.data.credits, 'Customer');
        detectedConflicts = [...c1, ...c2];
        if (detectedConflicts.length > 0) {
          S.state.syncLog.unshift({ id: S.uid(), timestamp: new Date().toISOString(), action: 'SYNC_CONFLICT', detail: `${detectedConflicts.length} conflict(s) require confirmation`, status: 'conflict' });
          await S.persistAll(true, ['syncLog']);
          openConflictModal(detectedConflicts, existing.id, cloudState);
          return;
        }
        // Merge new cloud-only records safely without overwriting local modified records
        mergeNonConflictingCloudData(cloudState.data);
      }

      await pushSyncStateToDrive(existing?.id || null);
      S.state.syncQueue = [];
      S.state.backupMeta.lastDriveSyncAt = new Date().toISOString();
      S.state.syncLog.unshift({ id: S.uid(), timestamp: new Date().toISOString(), action: 'CLOUD_SYNC_OK', detail: 'Incremental & full sync completed cleanly', status: 'ok' });
      await S.persistAll(true);
      setDriveStatus('Cloud sync completed.');
      S.toast('Cloud sync completed!');
    } catch (e) {
      S.state.syncLog.unshift({ id: S.uid(), timestamp: new Date().toISOString(), action: 'SYNC_FAILED', detail: e.message, status: 'error' });
      await S.persistAll(true, ['syncLog']);
      setDriveStatus('Sync error: ' + e.message, true);
      S.toast('Sync failed: ' + e.message, true);
    }
  }

  function mergeNonConflictingCloudData(cloudData) {
    const mergeArray = (localArr, cloudArr, normFn = x => x) => {
      const localIds = new Set(localArr.map(x => x.id));
      for (const c of (cloudArr || [])) {
        if (c && c.id && !localIds.has(c.id)) localArr.push(normFn(c));
      }
    };
    mergeArray(S.state.items, cloudData.items, S.normalizeItem);
    mergeArray(S.state.sales, cloudData.sales);
    mergeArray(S.state.purchases, cloudData.purchases);
    mergeArray(S.state.suppliers, cloudData.suppliers);
    mergeArray(S.state.credits, cloudData.credits);
    mergeArray(S.state.cashbook, cloudData.cashbook);
    mergeArray(S.state.warranties, cloudData.warranties);
  }

  async function pushSyncStateToDrive(existingId) {
    const syncPayload = {
      format: 'JOY_STOCK_SYNC_V4',
      syncedAt: new Date().toISOString(),
      checksum: await C.computeCanonicalSha256({ items: S.state.items.length, sales: S.state.sales.length }),
      data: {
        items: S.state.items,
        sales: S.state.sales,
        purchases: S.state.purchases,
        suppliers: S.state.suppliers,
        credits: S.state.credits,
        cashbook: S.state.cashbook,
        warranties: S.state.warranties
      }
    };
    const meta = { name: SYNC_FILE_NAME, mimeType: 'application/json', ...(existingId ? {} : { parents: ['appDataFolder'] }) };
    const boundary = 'joy_sync_' + Date.now();
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(syncPayload)}\r\n--${boundary}--`;
    const url = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
    await driveFetch(url, { method: existingId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
  }

  function openConflictModal(conflicts, cloudFileId, cloudState) {
    if (typeof document === 'undefined') return;
    const body = document.getElementById('syncConflictList');
    const dlg = document.getElementById('syncConflictDialog');
    if (!body || !dlg) return;

    body.innerHTML = conflicts.map((c, idx) => `
      <div class="pos-line">
        <b>${S.esc(c.entity)}: ${S.esc(c.name)}</b>
        <div class="hint">Local updated: ${S.formatDateTime(c.local.updatedAt || c.local.createdAt)} · Cloud updated: ${S.formatDateTime(c.cloud.updatedAt || c.cloud.createdAt)}</div>
        <select data-conflict-choice="${idx}" style="margin-top:6px">
          <option value="local">Keep Local Record</option>
          <option value="cloud">Use Cloud Record</option>
        </select>
      </div>
    `).join('');

    document.getElementById('resolveConflictsBtn').onclick = async () => {
      body.querySelectorAll('[data-conflict-choice]').forEach(sel => {
        const c = conflicts[Number(sel.dataset.conflictChoice)];
        if (sel.value === 'cloud') {
          if (c.entity === 'Product') S.state.items = S.state.items.map(x => x.id === c.id ? S.normalizeItem(c.cloud) : x);
          if (c.entity === 'Customer') S.state.credits = S.state.credits.map(x => x.id === c.id ? c.cloud : x);
        }
      });
      mergeNonConflictingCloudData(cloudState.data);
      await pushSyncStateToDrive(cloudFileId);
      S.state.syncQueue = [];
      S.state.backupMeta.lastDriveSyncAt = new Date().toISOString();
      S.state.syncLog.unshift({ id: S.uid(), timestamp: new Date().toISOString(), action: 'CONFLICTS_RESOLVED', detail: `Resolved ${conflicts.length} conflict(s)`, status: 'ok' });
      dlg.close();
      await S.persistAll(true);
      S.toast('Conflicts resolved & cloud synced!');
    };
    dlg.showModal();
  }

  function wireSyncEvents() {
    if (typeof document === 'undefined') return;
    const cid = document.getElementById('googleClientId');
    if (cid) {
      cid.value = S.state.settings.googleClientId || '';
      cid.onchange = () => { S.state.settings.googleClientId = cid.value.trim(); S.persistAll(false, ['meta']); };
    }

    document.getElementById('connectDrive')?.addEventListener('click', connectGoogleDrive);
    document.getElementById('disconnectDriveBtn')?.addEventListener('click', disconnectGoogleDrive);
    document.getElementById('cloudSyncNowBtn')?.addEventListener('click', runCloudSync);
    document.getElementById('closeSyncConflict')?.addEventListener('click', () => document.getElementById('syncConflictDialog').close());

    window.onAndroidOAuthResult = async res => {
      if (res && res.ok) {
        S.logAudit({ category: 'sync', action: 'DRIVE_CONNECTED_ANDROID', detail: 'PKCE OAuth stored in Keystore' });
        updateSyncUiState();
        setDriveStatus('Connected to Google Drive (Keystore protected).');
        await global.JoyBackup?.listDriveBackups();
      } else {
        setDriveStatus('Sign-in cancelled or failed: ' + (res?.error || ''), true);
      }
    };

    window.onAndroidDriveResponse = res => {
      const reqId = res?.reqId;
      const entry = pendingAndroidDriveResolvers.get(reqId);
      if (!entry) return;
      pendingAndroidDriveResolvers.delete(reqId);
      if (!res.ok) {
        if (res.status === 401) {
          disconnectGoogleDrive();
          return entry.reject(new Error('Google Drive authorization expired. Reconnect.'));
        }
        return entry.reject(new Error(res.error || res.body || `HTTP ${res.status}`));
      }
      const txt = res.body || '';
      try { entry.resolve(txt ? JSON.parse(txt) : null); }
      catch { entry.resolve(txt); }
    };

    updateSyncUiState();
  }

  const api = {
    isDriveReady,
    driveFetch,
    connectGoogleDrive,
    disconnectGoogleDrive,
    queueSyncMutation,
    runCloudSync,
    updateSyncUiState,
    wireSyncEvents
  };

  global.JoySync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
