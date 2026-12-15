/* ==========================================================================
   JOY STOCK MANAGER V5 — PIN Lock, PIN Recovery, Biometrics, RBAC & Audit Logs
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');
  const C = global.JoyCrypto || require('./crypto.js');

  const ROLE_PRESETS = {
    owner: { editPrices: true, adjustStock: true, approveRefund: true, viewProfit: true, manageBackups: true, manageUsers: true, cancelBills: true, exportData: true },
    manager: { editPrices: true, adjustStock: true, approveRefund: true, viewProfit: true, manageBackups: true, manageUsers: false, cancelBills: true, exportData: true },
    cashier: { editPrices: false, adjustStock: false, approveRefund: false, viewProfit: false, manageBackups: false, manageUsers: false, cancelBills: false, exportData: false },
    employee: { editPrices: false, adjustStock: false, approveRefund: false, viewProfit: false, manageBackups: false, manageUsers: false, cancelBills: false, exportData: false }
  };

  const PERM_LABELS = {
    editPrices: 'Edit Prices',
    adjustStock: 'Adjust Stock',
    approveRefund: 'Approve Refunds',
    viewProfit: 'View Profit',
    manageBackups: 'Manage Backups',
    manageUsers: 'Manage Users',
    cancelBills: 'Cancel Bills',
    exportData: 'Export Data'
  };

  function getEffectiveRolePresets(role) {
    const base = ROLE_PRESETS[role] || ROLE_PRESETS.cashier;
    const custom = S.state.settings?.rolePermissions?.[role];
    return custom ? { ...base, ...custom } : { ...base };
  }

  let appLocked = false;
  let lastActivityAt = Date.now();
  let lockTimerId = null;

  function isAndroidBridge() {
    return typeof window !== 'undefined' && Boolean(window.JoyAndroid && typeof window.JoyAndroid.isAndroid === 'function');
  }

  function setPinCode(pin) {
    const clean = String(pin || '').trim();
    if (!/^\d{4,8}$/.test(clean)) {
      return { ok: false, error: 'PIN must be 4 to 8 digits.' };
    }
    const salt = C.generateSaltHex(16);
    const hash = C.hashPinSync(clean, salt);
    S.state.security.pinEnabled = true;
    S.state.security.pinSalt = salt;
    S.state.security.pinHash = hash;
    S.state.security.failedAttempts = 0;
    S.state.security.lockedUntil = 0;
    let recoveryKey = '';
    if (!S.state.security.pinRecoveryHash) {
      recoveryKey = generateAndStorePinRecoveryKey(false);
    }
    S.logAudit({ category: 'security', action: 'PIN_ENABLED', detail: 'App PIN lock enabled/updated' });
    S.persistAll(true);
    return { ok: true, recoveryKey };
  }

  function generateAndStorePinRecoveryKey(shouldPersist = true) {
    const rawKey = C.generateRecoveryKey();
    const norm = rawKey.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const salt = C.generateSaltHex(12);
    S.state.security.pinRecoverySalt = salt;
    S.state.security.pinRecoveryHash = C.sha256HexSync(`${salt}:joy-pin-rec:${norm}`);
    if (shouldPersist) {
      S.logAudit({ category: 'security', action: 'PIN_RECOVERY_GENERATED', detail: 'PIN recovery key rotated' });
      S.persistAll(true);
    }
    return rawKey;
  }

  function recoverPinWithKey(recoveryKeyInput, newPin) {
    const sec = S.state.security;
    if (!sec.pinRecoveryHash || !sec.pinRecoverySalt) {
      return { ok: false, error: 'No PIN recovery key configured.' };
    }
    const norm = String(recoveryKeyInput || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (!norm || norm.length < 12) {
      return { ok: false, error: 'Enter the full 24-character recovery key.' };
    }
    const candidate = C.sha256HexSync(`${sec.pinRecoverySalt}:joy-pin-rec:${norm}`);
    if (candidate !== sec.pinRecoveryHash) {
      S.logAudit({ category: 'security', action: 'PIN_RECOVERY_FAILED', detail: 'Invalid PIN recovery key attempted', severity: 'warn' });
      S.persistAll(false, ['auditLogs']);
      return { ok: false, error: 'Invalid recovery key.' };
    }
    const cleanPin = String(newPin || '').trim();
    if (!/^\d{4,8}$/.test(cleanPin)) {
      return { ok: false, error: 'New PIN must be 4 to 8 digits.' };
    }
    const salt = C.generateSaltHex(16);
    sec.pinEnabled = true;
    sec.pinSalt = salt;
    sec.pinHash = C.hashPinSync(cleanPin, salt);
    sec.failedAttempts = 0;
    sec.lockedUntil = 0;
    appLocked = false;
    lastActivityAt = Date.now();
    S.logAudit({ category: 'security', action: 'PIN_RECOVERED', detail: 'App PIN reset via recovery key', severity: 'warn' });
    S.persistAll(true);
    updateLockOverlay();
    return { ok: true };
  }

  function disablePinCode() {
    S.state.security.pinEnabled = false;
    S.state.security.pinSalt = '';
    S.state.security.pinHash = '';
    S.state.security.biometricEnabled = false;
    S.state.security.failedAttempts = 0;
    S.state.security.lockedUntil = 0;
    appLocked = false;
    S.logAudit({ category: 'security', action: 'PIN_DISABLED', detail: 'App PIN lock disabled', severity: 'warn' });
    S.persistAll(true);
  }

  function verifyPinAttempt(pin) {
    const sec = S.state.security;
    if (!sec.pinEnabled || !sec.pinHash) return { ok: true };

    const now = Date.now();
    if (sec.lockedUntil && now < sec.lockedUntil) {
      const waitSec = Math.ceil((sec.lockedUntil - now) / 1000);
      return { ok: false, lockedOut: true, error: `Too many failed attempts. Wait ${waitSec}s.` };
    }

    const candidate = C.hashPinSync(String(pin || '').trim(), sec.pinSalt);
    if (candidate === sec.pinHash) {
      sec.failedAttempts = 0;
      sec.lockedUntil = 0;
      appLocked = false;
      lastActivityAt = Date.now();
      S.logAudit({ category: 'security', action: 'UNLOCK_SUCCESS', detail: 'Unlocked via PIN' });
      S.persistAll(false, ['meta', 'auditLogs']);
      updateLockOverlay();
      return { ok: true };
    }

    sec.failedAttempts = S.num(sec.failedAttempts, 0) + 1;
    let lockMsg = `Incorrect PIN (Attempt ${sec.failedAttempts}/5).`;
    if (sec.failedAttempts >= 5) {
      const lockoutSec = Math.min(300, 30 * Math.pow(2, sec.failedAttempts - 5));
      sec.lockedUntil = now + lockoutSec * 1000;
      lockMsg = `Too many failed attempts. Locked for ${lockoutSec}s.`;
      S.logAudit({ category: 'security', action: 'LOGIN_LOCKOUT', detail: `${sec.failedAttempts} failed PIN attempts`, severity: 'error' });
    } else {
      S.logAudit({ category: 'security', action: 'UNLOCK_FAILED', detail: `Failed PIN attempt #${sec.failedAttempts}`, severity: 'warn' });
    }
    S.persistAll(false, ['meta', 'auditLogs']);
    return { ok: false, lockedOut: sec.failedAttempts >= 5, error: lockMsg };
  }

  function lockAppNow(reason = 'Manual lock') {
    if (!S.state.security.pinEnabled && !S.state.security.biometricEnabled) return false;
    appLocked = true;
    S.logAudit({ category: 'security', action: 'APP_LOCKED', detail: reason });
    S.persistAll(false, ['auditLogs']);
    updateLockOverlay();
    return true;
  }

  function updateLockOverlay() {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('appLockOverlay');
    if (!overlay) return;
    overlay.classList.toggle('hidden', !appLocked);
    const bioBtn = document.getElementById('lockBiometricBtn');
    if (bioBtn) {
      const bioOk = S.state.security.biometricEnabled && isAndroidBridge() && window.JoyAndroid.isBiometricAvailable();
      bioBtn.classList.toggle('hidden', !bioOk);
    }
    const forgotBtn = document.getElementById('lockForgotPinBtn');
    if (forgotBtn) forgotBtn.classList.toggle('hidden', !S.state.security.pinRecoveryHash);
    document.getElementById('lockRecoveryBox')?.classList.add('hidden');
    if (appLocked) {
      const inp = document.getElementById('lockPinInput');
      if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 50); }
    }
  }

  function triggerBiometricUnlock() {
    if (!isAndroidBridge() || !window.JoyAndroid.authenticateBiometric) {
      return S.toast('Biometric sensor is only available inside the Android APK.', true);
    }
    window.JoyAndroid.authenticateBiometric('Unlock JOY STOCK MANAGER', 'Verify fingerprint or device lock');
  }

  /* ---------- RBAC: USERS & ROLE PERMISSIONS ---------- */
  function addOrUpdateUser({ id = '', name, role = 'cashier', pin = '', active = true, permissions = null }) {
    if (!S.hasPermission('manageUsers')) {
      return { ok: false, error: 'Only Owner can manage user accounts.' };
    }
    const cleanName = C.sanitizeText(name, 60);
    if (!cleanName) return { ok: false, error: 'Enter staff member name.' };
    const safeRole = ROLE_PRESETS[role] ? role : 'cashier';
    const basePerms = getEffectiveRolePresets(safeRole);
    const perms = permissions ? Object.assign({}, basePerms, permissions) : basePerms;

    const existing = id ? S.state.users.find(u => u.id === id) : null;
    const salt = pin ? C.generateSaltHex(12) : (existing?.pinSalt || '');
    const pinHash = pin ? C.hashPinSync(pin, salt) : (existing?.pinHash || '');

    const userObj = {
      id: existing ? existing.id : S.uid(),
      name: cleanName,
      role: safeRole,
      active: Boolean(active),
      pinSalt: salt,
      pinHash,
      permissions: perms,
      createdAt: existing?.createdAt || new Date().toISOString()
    };

    if (existing) S.state.users = S.state.users.map(u => u.id === existing.id ? userObj : u);
    else S.state.users.push(userObj);

    S.logAudit({ category: 'rbac', action: existing ? 'USER_UPDATED' : 'USER_CREATED', detail: `${userObj.name} (${userObj.role})`, targetId: userObj.id });
    S.persistAll(true);
    return { ok: true, user: userObj };
  }

  async function switchActiveUser(userId) {
    const target = S.state.users.find(u => u.id === userId && u.active !== false);
    if (!target) return false;
    if (target.pinHash) {
      const entered = await S.askPrompt(`Switch to ${target.name}`, 'Enter staff PIN', '', 'password');
      if (entered === null) return false;
      if (C.hashPinSync(entered, target.pinSalt) !== target.pinHash) {
        S.logAudit({ category: 'rbac', action: 'USER_SWITCH_FAILED', detail: `Wrong PIN for ${target.name}`, severity: 'warn' });
        S.persistAll(false, ['auditLogs']);
        S.toast('Incorrect staff PIN', true);
        return false;
      }
    }
    S.state.security.activeUserId = target.id;
    S.logAudit({ category: 'rbac', action: 'USER_SWITCHED', detail: `Active account: ${target.name} (${target.role})`, targetId: target.id });
    S.persistAll(true);
    S.toast(`Switched to ${target.name} (${target.role})`);
    return true;
  }

  function renderSecurityAndUsers() {
    if (typeof document === 'undefined') return;
    const sec = S.state.security;
    const active = S.getActiveUser();

    const badge = document.getElementById('activeUserBadge');
    if (badge) badge.textContent = `${active.name} (${active.role.toUpperCase()})`;

    const pinToggle = document.getElementById('settingsPinToggle');
    if (pinToggle) pinToggle.checked = Boolean(sec.pinEnabled);

    const bioToggle = document.getElementById('settingsBioToggle');
    if (bioToggle) {
      bioToggle.checked = Boolean(sec.biometricEnabled);
      bioToggle.disabled = !sec.pinEnabled && !(isAndroidBridge() && window.JoyAndroid.isBiometricAvailable());
    }

    const timeoutEl = document.getElementById('settingsAutoLockMins');
    if (timeoutEl) timeoutEl.value = sec.autoLockMinutes ?? 5;

    const lockBtn = document.getElementById('lockNowHeaderBtn');
    if (lockBtn) lockBtn.classList.toggle('hidden', !sec.pinEnabled && !sec.biometricEnabled);

    const userSwitchSel = document.getElementById('activeUserSelect');
    if (userSwitchSel) {
      userSwitchSel.innerHTML = S.state.users.filter(u => u.active !== false).map(u =>
        `<option value="${S.esc(u.id)}" ${u.id === active.id ? 'selected' : ''}>${S.esc(u.name)} (${u.role})</option>`
      ).join('');
    }

    const pinStatus = document.getElementById('settingsPinRecoveryStatus');
    if (pinStatus) {
      pinStatus.textContent = sec.pinRecoveryHash ? 'PIN recovery key configured' : 'No PIN recovery key generated yet';
    }

    const usersList = document.getElementById('rbacUsersList');
    if (usersList) {
      usersList.innerHTML = S.state.users.map(u => `
        <div class="tx-item" style="cursor:default">
          <div>
            <b>${S.esc(u.name)} ${u.id === active.id ? '<span class="badge ok">Active</span>' : ''}</b>
            <div class="hint">Role: ${S.esc(u.role.toUpperCase())} · ${u.permissions?.viewProfit ? 'Sees Profit' : 'Profit Hidden'} · ${u.permissions?.adjustStock ? 'Stock Edit' : 'No Stock Adj'}</div>
          </div>
          <div style="display:flex;gap:6px">
            ${u.id !== active.id ? `<button type="button" class="primary btn-xs" data-use-user="${S.esc(u.id)}">Switch</button>` : ''}
            ${u.role !== 'owner' && S.hasPermission('manageUsers') ? `<button type="button" class="danger-soft btn-xs" data-del-user="${S.esc(u.id)}">✕</button>` : ''}
          </div>
        </div>
      `).join('');
      usersList.querySelectorAll('[data-use-user]').forEach(b => b.onclick = () => switchActiveUser(b.dataset.useUser));
      usersList.querySelectorAll('[data-del-user]').forEach(b => b.onclick = () => {
        S.state.users = S.state.users.filter(u => u.id !== b.dataset.delUser);
        S.logAudit({ category: 'rbac', action: 'USER_DELETED', targetId: b.dataset.delUser, severity: 'warn' });
        S.persistAll(true);
      });
    }

    const permEl = document.getElementById('rbacPermissionsMatrix');
    if (permEl) {
      const canEdit = S.hasPermission('manageUsers');
      const editRoles = ['manager', 'cashier', 'employee'];
      permEl.innerHTML = editRoles.map(role => {
        const p = getEffectiveRolePresets(role);
        return `
          <div class="pos-line" style="margin-bottom:6px">
            <div class="card-head" style="margin-bottom:6px"><b style="text-transform:uppercase">${role}</b><span class="hint">Role permissions</span></div>
            <div class="pill-row">
              ${Object.entries(PERM_LABELS).map(([k, lbl]) => `
                <label style="margin:0;display:inline-flex;align-items:center;gap:4px;font-size:11px">
                  <input type="checkbox" data-role-perm="${role}:${k}" ${p[k] ? 'checked' : ''} ${canEdit ? '' : 'disabled'} style="width:auto;min-height:0">
                  <span>${lbl}</span>
                </label>
              `).join('')}
            </div>
          </div>
        `;
      }).join('');
      permEl.querySelectorAll('[data-role-perm]').forEach(chk => {
        chk.onchange = () => {
          if (!S.hasPermission('manageUsers')) return;
          const [role, key] = chk.dataset.rolePerm.split(':');
          S.state.settings.rolePermissions = S.state.settings.rolePermissions || {};
          S.state.settings.rolePermissions[role] = { ...getEffectiveRolePresets(role), [key]: chk.checked };
          S.state.users.forEach(u => {
            if (u.role === role) u.permissions = { ...u.permissions, [key]: chk.checked };
          });
          S.logAudit({ category: 'rbac', action: 'ROLE_PERMISSION_UPDATED', detail: `${role}.${key} = ${chk.checked}`, severity: 'warn' });
          S.persistAll(true);
        };
      });
    }

    const auditCat = document.getElementById('auditFilterCat')?.value || '';
    const auditQ = (document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    const auditEl = document.getElementById('securityAuditList');
    if (auditEl) {
      const filteredAudit = S.state.auditLogs.filter(a => {
        if (auditCat && a.category !== auditCat) return false;
        if (auditQ && ![a.action, a.actorName, a.detail, a.category].join(' ').toLowerCase().includes(auditQ)) return false;
        return true;
      });
      auditEl.innerHTML = filteredAudit.length
        ? filteredAudit.slice(0, 40).map(a => `
            <div class="tx-item" style="cursor:default">
              <div>
                <b>${S.esc(a.action)} · ${S.esc(a.actorName)}</b>
                <div class="hint">${S.formatDateTime(a.timestamp)} · ${S.esc(a.detail)}</div>
              </div>
              <span class="badge ${a.severity === 'error' ? 'out' : a.severity === 'warn' ? 'low' : 'gold'}">${S.esc(a.category)}</span>
            </div>
          `).join('')
        : '<p class="hint">No matching security events logged.</p>';
    }
  }

  function startInactivityWatcher() {
    if (typeof document === 'undefined') return;
    const bump = () => { lastActivityAt = Date.now(); };
    ['pointerdown', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, bump, { passive: true }));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const mins = S.num(S.state.security.autoLockMinutes, 5);
        if (mins > 0 && (S.state.security.pinEnabled || S.state.security.biometricEnabled)) {
          if (Date.now() - lastActivityAt > mins * 60000) {
            lockAppNow('Session timeout');
          }
        }
      }
    });
    clearInterval(lockTimerId);
    lockTimerId = setInterval(() => {
      const mins = S.num(S.state.security.autoLockMinutes, 5);
      if (!appLocked && mins > 0 && (S.state.security.pinEnabled || S.state.security.biometricEnabled)) {
        if (Date.now() - lastActivityAt > mins * 60000) {
          lockAppNow('Inactivity auto-lock');
        }
      }
    }, 15000);
  }

  function wireAuthEvents() {
    if (typeof document === 'undefined') return;

    if (S.state.security.pinEnabled || S.state.security.biometricEnabled) {
      appLocked = true;
      updateLockOverlay();
      if (S.state.security.biometricEnabled && isAndroidBridge() && window.JoyAndroid.isBiometricAvailable()) {
        setTimeout(triggerBiometricUnlock, 300);
      }
    }

    document.getElementById('lockForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const pin = document.getElementById('lockPinInput').value;
      const res = verifyPinAttempt(pin);
      const errEl = document.getElementById('lockErrorMsg');
      if (!res.ok) {
        if (errEl) errEl.textContent = res.error;
      } else if (errEl) {
        errEl.textContent = '';
      }
    });

    document.getElementById('lockBiometricBtn')?.addEventListener('click', triggerBiometricUnlock);
    document.getElementById('lockNowHeaderBtn')?.addEventListener('click', () => lockAppNow('Manual header lock'));
    document.getElementById('lockForgotPinBtn')?.addEventListener('click', () => {
      document.getElementById('lockRecoveryBox')?.classList.toggle('hidden');
    });
    document.getElementById('lockRecoverBtn')?.addEventListener('click', () => {
      const k = document.getElementById('lockRecoveryKeyInput')?.value || '';
      const np = document.getElementById('lockRecoveryNewPin')?.value || '';
      const res = recoverPinWithKey(k, np);
      const errEl = document.getElementById('lockErrorMsg');
      if (!res.ok) {
        if (errEl) errEl.textContent = res.error;
      } else {
        if (errEl) errEl.textContent = '';
        S.toast('PIN reset and app unlocked!');
      }
    });
    document.getElementById('genPinRecoveryBtn')?.addEventListener('click', async () => {
      const k = generateAndStorePinRecoveryKey(true);
      await S.askConfirm('PIN Recovery Key', `Save this recovery key securely. Use it if you forget your PIN:\n\n${k}`, 'Saved');
    });
    document.getElementById('auditFilterCat')?.addEventListener('change', renderSecurityAndUsers);
    document.getElementById('auditSearchInput')?.addEventListener('input', renderSecurityAndUsers);
    document.getElementById('exportAuditBtn')?.addEventListener('click', () => {
      if (!S.hasPermission('exportData')) return S.toast('Export restricted for this role', true);
      const rows = S.state.auditLogs.map(a => [a.timestamp, a.category, a.action, a.actorName, a.severity, a.detail].map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(','));
      global.JoyBackup?.exportFileUniversal(`joy-audit-log-${S.todayISO()}.csv`, 'text/csv', ['Timestamp,Category,Action,Actor,Severity,Detail', ...rows].join('\n'));
    });

    window.onAndroidBiometricResult = res => {
      if (res && res.ok) {
        appLocked = false;
        S.state.security.failedAttempts = 0;
        S.state.security.lockedUntil = 0;
        lastActivityAt = Date.now();
        S.logAudit({ category: 'security', action: 'BIOMETRIC_UNLOCK', detail: 'Unlocked via Android BiometricPrompt' });
        S.persistAll(false, ['meta', 'auditLogs']);
        updateLockOverlay();
      } else if (res?.error) {
        const errEl = document.getElementById('lockErrorMsg');
        if (errEl) errEl.textContent = res.error;
      }
    };

    document.getElementById('settingsPinToggle')?.addEventListener('change', async e => {
      if (e.target.checked) {
        const pin = await S.askPrompt('Set App Lock PIN', 'Enter 4–8 digit PIN', '', 'password');
        if (!pin) { e.target.checked = false; return; }
        const res = setPinCode(pin);
        if (!res.ok) { S.toast(res.error, true); e.target.checked = false; return; }
        S.toast('PIN lock enabled!');
        if (res.recoveryKey) {
          await S.askConfirm('Save PIN Recovery Key', `Store this recovery key in a safe place in case you forget your PIN:\n\n${res.recoveryKey}`, 'I Saved It');
        }
      } else {
        const cur = await S.askPrompt('Verify Current PIN', 'Enter current PIN to disable lock', '', 'password');
        if (cur === null) { e.target.checked = true; return; }
        const check = verifyPinAttempt(cur);
        if (!check.ok) { S.toast(check.error, true); e.target.checked = true; return; }
        disablePinCode();
        S.toast('PIN lock disabled');
      }
    });

    document.getElementById('settingsBioToggle')?.addEventListener('change', e => {
      if (e.target.checked && isAndroidBridge() && !window.JoyAndroid.isBiometricAvailable()) {
        e.target.checked = false;
        return S.toast('Biometric hardware not enrolled on this device', true);
      }
      S.state.security.biometricEnabled = e.target.checked;
      S.logAudit({ category: 'security', action: 'BIOMETRIC_TOGGLED', detail: e.target.checked ? 'Enabled' : 'Disabled' });
      S.persistAll(true);
    });

    document.getElementById('settingsAutoLockMins')?.addEventListener('change', e => {
      S.state.security.autoLockMinutes = Math.max(0, S.num(e.target.value, 5));
      S.persistAll(false);
    });

    document.getElementById('activeUserSelect')?.addEventListener('change', e => switchActiveUser(e.target.value));

    document.getElementById('addUserForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const res = addOrUpdateUser({
        name: document.getElementById('newUserName').value,
        role: document.getElementById('newUserRole').value,
        pin: document.getElementById('newUserPin').value
      });
      if (!res.ok) return S.toast(res.error, true);
      e.target.reset();
      S.toast(`User ${res.user.name} added`);
    });

    startInactivityWatcher();
  }

  const api = {
    ROLE_PRESETS,
    PERM_LABELS,
    getEffectiveRolePresets,
    setPinCode,
    generateAndStorePinRecoveryKey,
    recoverPinWithKey,
    disablePinCode,
    verifyPinAttempt,
    lockAppNow,
    addOrUpdateUser,
    switchActiveUser,
    renderSecurityAndUsers,
    wireAuthEvents
  };

  global.JoyAuth = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
