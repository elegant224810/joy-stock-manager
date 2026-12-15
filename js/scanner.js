/* ==========================================================================
   JOY STOCK MANAGER — Enhanced Barcode Scanner, Offline Fallback & USB/BT HID
   ========================================================================== */
(function (global) {
  'use strict';

  const S = global.JoyState || require('./db.js');

  let stream = null;
  let scanTimer = null;
  let lastCode = '';
  let lastScanAt = 0;
  let scanMode = 'search'; // 'search' | 'cart' | 'sale' | 'restock' | 'form'
  let torchOn = false;
  let audioCtx = null;
  let selectedDeviceId = '';
  let pendingQtyItem = null;
  let pendingQtyVal = 1;

  // Offscreen canvas for fallback 1D decoding & photo scan
  let scanCanvas = null;
  let scanCtx = null;

  function beepSuccess() {
    if (!S.state.settings.scannerBeep || typeof window === 'undefined') return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1320, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.09);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.095);
    } catch {}
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try { navigator.vibrate(45); } catch {}
    }
  }

  /* ---------- COMPACT PURE-JS 1D FALLBACK DECODER (CODE-128 & EAN-13) ---------- */
  const CODE128_PATTERNS = [
    '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
    '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
    '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
    '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
    '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
    '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
    '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
    '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
    '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
    '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
    '114131','311141','411131','211412','211214','211232','2331112'
  ];

  function tryDecodeCode128Runs(runs) {
    // Expect runs starting with bar (dark), alternating bar/space
    if (runs.length < 20) return null;
    for (let start = 0; start < runs.length - 18; start++) {
      // Check start B (104: 211214) or start C (105: 211232)
      const u = (runs[start] + runs[start + 1] + runs[start + 2] + runs[start + 3] + runs[start + 4] + runs[start + 5]) / 11;
      if (u < 0.8) continue;
      const sig = [];
      for (let k = 0; k < 6; k++) sig.push(Math.max(1, Math.min(4, Math.round(runs[start + k] / u))));
      const pat = sig.join('');
      const startIdx = CODE128_PATTERNS.indexOf(pat);
      if (startIdx !== 103 && startIdx !== 104 && startIdx !== 105) continue;

      let codeSet = startIdx === 105 ? 'C' : startIdx === 104 ? 'B' : 'A';
      let checksum = startIdx;
      let pos = start + 6;
      const symbols = [];
      let weight = 1;
      let valid = true;

      while (pos + 6 <= runs.length) {
        const unit = (runs[pos] + runs[pos + 1] + runs[pos + 2] + runs[pos + 3] + runs[pos + 4] + runs[pos + 5]) / 11;
        if (unit < 0.7) { valid = false; break; }
        const s = [];
        for (let k = 0; k < 6; k++) s.push(Math.max(1, Math.min(4, Math.round(runs[pos + k] / unit))));
        const sym = CODE128_PATTERNS.indexOf(s.join(''));
        if (sym < 0) { valid = false; break; }
        if (sym === 106) break;
        symbols.push(sym);
        pos += 6;
      }

      if (!valid || symbols.length < 2) continue;
      const checkSym = symbols.pop();
      for (let i = 0; i < symbols.length; i++) {
        checksum += symbols[i] * (i + 1);
      }
      if ((checksum % 103) !== checkSym) continue;

      let out = '';
      for (const sym of symbols) {
        if (codeSet === 'C') {
          if (sym === 100) codeSet = 'B';
          else if (sym === 101) codeSet = 'A';
          else if (sym < 100) out += String(sym).padStart(2, '0');
        } else {
          if (sym === 99) codeSet = 'C';
          else if (sym === 100) codeSet = 'B';
          else if (sym === 101) codeSet = 'A';
          else if (sym < 96) out += String.fromCharCode(sym + 32);
        }
      }
      if (out.length >= 3) return out;
    }
    return null;
  }

  function decode1DFallback(canvas) {
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return null;
    const imgData = scanCtx.getImageData(0, 0, w, h).data;
    const scanYs = [0.5, 0.42, 0.58, 0.35, 0.65].map(r => Math.floor(h * r));

    for (const y of scanYs) {
      const rowOffset = y * w * 4;
      let minL = 255;
      let maxL = 0;
      const lum = new Uint8Array(w);
      for (let x = 0; x < w; x++) {
        const i = rowOffset + x * 4;
        const v = (imgData[i] * 3 + imgData[i + 1] * 6 + imgData[i + 2]) / 10;
        lum[x] = v;
        if (v < minL) minL = v;
        if (v > maxL) maxL = v;
      }
      if (maxL - minL < 45) continue;
      const thresh = (minL + maxL) / 2;

      const runs = [];
      let curDark = lum[0] < thresh;
      let runLen = 1;
      for (let x = 1; x < w; x++) {
        const d = lum[x] < thresh;
        if (d === curDark) runLen++;
        else {
          if (runs.length || curDark) runs.push(runLen);
          curDark = d;
          runLen = 1;
        }
      }
      if (runs.length >= 20) {
        const code128 = tryDecodeCode128Runs(runs);
        if (code128) return code128;
      }
    }
    return null;
  }

  /* ---------- SCANNER MODES & UI ---------- */
  function setScanMode(mode) {
    scanMode = mode;
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    if (lastCode) renderScanLookup(lastCode);
  }

  function renderScanCartBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('scanCartSummary');
    if (!bar || !global.JoyBilling) return;
    const cart = global.JoyBilling.getPosCart();
    if (!cart.length) {
      bar.classList.add('hidden');
      return;
    }
    const qty = cart.reduce((s, l) => s + l.qty, 0);
    const total = cart.reduce((s, l) => s + l.qty * l.unitPrice, 0);
    bar.classList.remove('hidden');
    document.getElementById('scanCartMeta').textContent = `${qty} item(s) in bill · Est. ${S.cash(total)}`;
  }

  function renderScanLookup(code) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('scanLookupResult');
    if (!box) return;
    if (!code) { box.innerHTML = ''; return; }
    const found = S.findByBarcodeOrSku(code);

    if (found) {
      const avail = S.num(found.quantity, 0);
      const qtyInit = pendingQtyItem?.id === found.id ? pendingQtyVal : 1;
      box.innerHTML = `
        <div class="match-banner" style="margin:0">
          <div class="match-head">
            <div>
              <small>FOUND IN INVENTORY</small>
              <h3 style="margin:4px 0">${S.esc(found.name)}</h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${found.barcode ? `<span class="badge code">${S.esc(found.barcode)}</span>` : ''}
                ${found.sku ? `<span class="badge">${S.esc(found.sku)}</span>` : ''}
                <span class="badge ${avail === 0 ? 'out' : avail <= S.minThreshold(found) ? 'low' : 'ok'}">Stock: ${avail}</span>
                <span class="badge gold">Sell: ${S.cash(found.sellPrice)}</span>
                <span class="badge">GST ${found.gstRate ?? 18}%</span>
              </div>
            </div>
            <div class="qty-ctrl">
              <button type="button" id="scanCheckoutQtyDec">−</button>
              <span id="scanCheckoutQtyVal">${qtyInit}</span>
              <button type="button" id="scanCheckoutQtyInc">+</button>
            </div>
          </div>
          <div class="chips" style="margin-top:8px">
            ${[1, 2, 5, 10].map(q => `<button type="button" class="chip ${qtyInit === q ? 'active' : ''}" data-qpreset="${q}">Qty ${q}</button>`).join('')}
          </div>
          <div class="match-actions">
            <button type="button" class="primary btn-sm" id="scanAddToBillBtn">＋ Add to Bill</button>
            <button type="button" class="secondary btn-sm" id="scanQuickSellBtn">Instant Cash Sell</button>
            <button type="button" class="secondary btn-sm" id="scanRestockBtn">＋ Restock</button>
            <button type="button" class="secondary btn-sm" id="scanOpenDetail">Details</button>
          </div>
        </div>
      `;

      pendingQtyItem = found;
      pendingQtyVal = Math.max(1, Math.min(Math.max(1, avail), qtyInit));

      const syncQ = next => {
        pendingQtyVal = Math.max(1, next);
        const span = document.getElementById('scanCheckoutQtyVal');
        if (span) span.textContent = pendingQtyVal;
      };

      document.getElementById('scanCheckoutQtyDec').onclick = () => syncQ(pendingQtyVal - 1);
      document.getElementById('scanCheckoutQtyInc').onclick = () => syncQ(pendingQtyVal + 1);
      box.querySelectorAll('[data-qpreset]').forEach(b => {
        b.onclick = () => {
          syncQ(Number(b.dataset.qpreset));
          box.querySelectorAll('[data-qpreset]').forEach(c => c.classList.toggle('active', c === b));
        };
      });

      document.getElementById('scanAddToBillBtn').onclick = () => {
        if (global.JoyBilling && global.JoyBilling.addProductToCart(found, pendingQtyVal)) {
          renderScanCartBar();
          S.toast(`Added ${pendingQtyVal} × ${found.name} to bill`);
        }
      };

      document.getElementById('scanQuickSellBtn').onclick = () => {
        if (!global.JoyBilling) return;
        const res = global.JoyBilling.commitSaleRecord({
          cartLines: [{
            itemId: found.id,
            name: found.name,
            sku: found.sku,
            barcode: found.barcode,
            hsn: found.hsn || '',
            qty: pendingQtyVal,
            unitPrice: S.num(found.sellPrice, 0),
            buyPrice: S.num(found.buyPrice, 0),
            discountType: 'flat',
            discountValue: 0,
            gstRate: found.gstRate ?? 18,
            serialNumbers: [],
            warrantyMonths: found.warrantyMonths || 0
          }],
          billingMode: S.state.settings.defaultBillingMode || 'gst',
          gstInclusive: Boolean(S.state.settings.defaultGstInclusive),
          paymentMode: 'cash'
        });
        if (!res.ok) return S.toast(res.error, true);
        S.toast(`Sold ${pendingQtyVal} × ${found.name} (${res.sale.invoiceNo})`);
        renderScanLookup(lastCode);
      };

      document.getElementById('scanRestockBtn').onclick = () => {
        if (global.JoyApp) global.JoyApp.adjustQty(found.id, pendingQtyVal, 'Barcode restock');
        renderScanLookup(lastCode);
      };

      document.getElementById('scanOpenDetail').onclick = () => {
        if (global.JoyApp) global.JoyApp.openDetail(found.id);
      };
    } else {
      box.innerHTML = `
        <div class="match-banner not-found" style="margin:0">
          <small>NOT IN INVENTORY</small>
          <p style="margin:4px 0">No product matches barcode <span class="badge code">${S.esc(code)}</span></p>
          <button type="button" class="primary btn-sm" id="scanAddMissing">＋ Add Product with Barcode</button>
        </div>
      `;
      document.getElementById('scanAddMissing').onclick = () => {
        if (global.JoyApp) global.JoyApp.startAddWithBarcode(code);
      };
    }
    renderScanCartBar();
  }

  function handleBarcodeCaptured(code, source = 'camera') {
    const clean = String(code || '').trim();
    if (!clean) return;

    const now = Date.now();
    if (clean === lastCode && now - lastScanAt < 1800 && source === 'camera') {
      return; // Cooldown prevents accidental double scan of same item
    }

    lastCode = clean;
    lastScanAt = now;
    beepSuccess();

    const frame = document.querySelector('.scanner .frame');
    if (frame) {
      frame.classList.add('flash');
      setTimeout(() => frame.classList.remove('flash'), 260);
    }

    const resEl = document.getElementById('scanResult');
    if (resEl) resEl.textContent = clean;
    const useBtn = document.getElementById('useBarcode');
    if (useBtn) useBtn.disabled = false;

    if (scanMode === 'form' || scanMode === 'alt-form') {
      stopCam();
      if (scanMode === 'alt-form') {
        global.JoyApp?.addAlternateBarcodeFromScan?.(clean);
      } else {
        const bcInput = document.getElementById('barcode');
        if (bcInput) {
          bcInput.value = clean;
          bcInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (global.JoyApp) global.JoyApp.navigate('add');
        bcInput?.focus();
        S.toast('Barcode filled & validated in product form');
      }
      return;
    }

    const found = S.findByBarcodeOrSku(clean);

    if (scanMode === 'cart') {
      if (found) {
        if (S.state.settings.scannerAskQty) {
          if (!S.state.settings.scannerContinuous) stopCam();
          pendingQtyItem = found;
          pendingQtyVal = 1;
          renderScanLookup(clean);
          S.toast(`Select quantity for ${found.name}`);
        } else if (global.JoyBilling && global.JoyBilling.addProductToCart(found, 1)) {
          renderScanCartBar();
          renderScanLookup(clean);
          S.toast(`+1 ${found.name} added to bill`);
        }
      } else {
        renderScanLookup(clean);
        S.toast('Barcode not found in inventory', true);
      }
      return;
    }

    if (scanMode === 'sale') {
      if (found) {
        if (S.state.settings.scannerAskQty) {
          pendingQtyItem = found;
          pendingQtyVal = 1;
          renderScanLookup(clean);
          S.toast(`Select qty & confirm sale for ${found.name}`);
        } else if (global.JoyBilling) {
          const res = global.JoyBilling.commitSaleRecord({
            cartLines: [{
              itemId: found.id,
              name: found.name,
              sku: found.sku,
              barcode: found.barcode,
              hsn: found.hsn || '',
              qty: 1,
              unitPrice: S.num(found.sellPrice, 0),
              buyPrice: S.num(found.buyPrice, 0),
              discountType: 'flat',
              discountValue: 0,
              gstRate: found.gstRate ?? 18,
              serialNumbers: [],
              warrantyMonths: found.warrantyMonths || 0
            }],
            billingMode: S.state.settings.defaultBillingMode || 'gst',
            gstInclusive: Boolean(S.state.settings.defaultGstInclusive),
            paymentMode: 'cash'
          });
          if (res.ok) S.toast(`Sold 1 × ${found.name}`);
          else S.toast(res.error, true);
          renderScanLookup(clean);
        }
      } else {
        renderScanLookup(clean);
        S.toast('Barcode not found', true);
      }
      if (!S.state.settings.scannerContinuous) stopCam();
      return;
    }

    if (scanMode === 'restock') {
      if (found && global.JoyApp) {
        global.JoyApp.adjustQty(found.id, 1, 'Scanner restock');
      } else {
        S.toast('Barcode not found in inventory', true);
      }
      renderScanLookup(clean);
      if (!S.state.settings.scannerContinuous) stopCam();
      return;
    }

    // Default 'search' / lookup mode
    renderScanLookup(clean);
    S.toast(found ? `Found: ${found.name}` : 'Barcode not in inventory', !found);
    if (!S.state.settings.scannerContinuous) stopCam();
  }

  async function populateCameraList() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter(d => d.kind === 'videoinput');
      const sel = document.getElementById('cameraSelect');
      if (!sel) return;
      if (cams.length <= 1) {
        sel.classList.add('hidden');
        return;
      }
      sel.classList.remove('hidden');
      sel.innerHTML = cams.map((c, idx) =>
        `<option value="${S.esc(c.deviceId)}" ${c.deviceId === selectedDeviceId ? 'selected' : ''}>${S.esc(c.label || 'Camera ' + (idx + 1))}</option>`
      ).join('');
    } catch {}
  }

  async function startCam() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = document.getElementById('scanMessage');
      if (msg) msg.textContent = 'Camera API unavailable. Use USB/BT scanner or photo scan below.';
      return;
    }

    stopCam();
    const msgEl = document.getElementById('scanMessage');
    if (msgEl) msgEl.textContent = 'Starting camera…';

    let detector = null;
    if ('BarcodeDetector' in window) {
      try {
        const supported = typeof window.BarcodeDetector.getSupportedFormats === 'function'
          ? await window.BarcodeDetector.getSupportedFormats()
          : ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
        const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'].filter(f => supported.includes(f));
        detector = new window.BarcodeDetector({ formats: want.length ? want : supported });
      } catch {
        detector = null;
      }
    }

    try {
      const videoConstraints = selectedDeviceId
        ? { deviceId: { exact: selectedDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      const video = document.getElementById('video');
      video.srcObject = stream;
      await video.play();
      populateCameraList();

      const track = stream.getVideoTracks()[0];
      if (track) {
        try {
          const caps = track.getCapabilities ? track.getCapabilities() : {};
          if (caps.focusMode && caps.focusMode.includes('continuous')) {
            await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
          }
          const torchBtn = document.getElementById('toggleTorchBtn');
          if (torchBtn) torchBtn.disabled = !caps.torch;
        } catch {}
      }

      if (msgEl) {
        msgEl.textContent = detector
          ? (S.state.settings.scannerContinuous ? 'Continuous scan active — point at barcode' : 'Point at a barcode')
          : '1D fallback scanner active — align barcode horizontally';
      }
      document.getElementById('startScan').disabled = true;
      document.getElementById('stopScan').disabled = false;

      if (!scanCanvas) {
        scanCanvas = document.createElement('canvas');
        scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      }

      const loop = async () => {
        if (!stream) return;
        const vid = document.getElementById('video');
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          try {
            if (detector) {
              const codes = await detector.detect(vid);
              if (codes.length && codes[0].rawValue) {
                handleBarcodeCaptured(codes[0].rawValue, 'camera');
                if (!stream) return;
              }
            } else {
              scanCanvas.width = Math.min(640, vid.videoWidth);
              scanCanvas.height = Math.round(scanCanvas.width * (vid.videoHeight / vid.videoWidth));
              scanCtx.drawImage(vid, 0, 0, scanCanvas.width, scanCanvas.height);
              const decoded = decode1DFallback(scanCanvas);
              if (decoded) {
                handleBarcodeCaptured(decoded, 'camera');
                if (!stream) return;
              }
            }
          } catch {}
        }
        if (stream) scanTimer = setTimeout(loop, 130);
      };
      loop();
    } catch (e) {
      if (msgEl) msgEl.textContent = 'Camera unavailable: ' + e.message;
      stopCam();
    }
  }

  function stopCam() {
    clearTimeout(scanTimer);
    scanTimer = null;
    torchOn = false;
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }
    if (typeof document !== 'undefined') {
      const v = document.getElementById('video');
      if (v) v.srcObject = null;
      const startB = document.getElementById('startScan');
      const stopB = document.getElementById('stopScan');
      const torchB = document.getElementById('toggleTorchBtn');
      const msgEl = document.getElementById('scanMessage');
      if (startB) startB.disabled = false;
      if (stopB) stopB.disabled = true;
      if (torchB) { torchB.disabled = true; torchB.classList.remove('active'); }
      if (msgEl && !msgEl.textContent.startsWith('Camera unavailable')) msgEl.textContent = 'Camera is off';
    }
  }

  async function toggleTorch() {
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      document.getElementById('toggleTorchBtn')?.classList.toggle('active', torchOn);
    } catch {
      torchOn = false;
      S.toast('Flashlight not supported on this lens', true);
    }
  }

  /* ---------- EXTERNAL USB / BLUETOOTH HID SCANNER LISTENER ---------- */
  let hidBuf = '';
  let hidLastKeyTime = 0;

  function initHidScannerListener() {
    if (typeof document === 'undefined') return;
    document.addEventListener('keydown', e => {
      const target = e.target;
      const tag = target?.tagName || '';
      const isTextInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
      const isBarcodeDedicatedInput = target && ['manualBarcodeInput', 'posQuickBarcode', 'searchBox'].includes(target.id);

      // Ignore regular typing inside normal form fields
      if (isTextInput && !isBarcodeDedicatedInput) return;

      const now = Date.now();
      if (now - hidLastKeyTime > 70) hidBuf = '';
      hidLastKeyTime = now;

      if (e.key === 'Enter') {
        if (!isTextInput && hidBuf.length >= 4) {
          e.preventDefault();
          const code = hidBuf.trim();
          hidBuf = '';
          const activeView = document.querySelector('.view.active')?.id || '';
          if (activeView === 'view-sales' && global.JoyBilling) {
            const found = S.findByBarcodeOrSku(code);
            if (found) {
              global.JoyBilling.addProductToCart(found, 1);
              beepSuccess();
              S.toast(`Scanned into bill: ${found.name}`);
            } else {
              S.toast(`Unknown barcode: ${code}`, true);
            }
          } else {
            handleBarcodeCaptured(code, 'hid');
          }
        } else {
          hidBuf = '';
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        hidBuf += e.key;
      }
    });
  }

  function wireScannerEvents() {
    if (typeof document === 'undefined') return;

    document.querySelectorAll('.mode-btn').forEach(b => {
      b.onclick = () => setScanMode(b.dataset.mode);
    });

    const contEl = document.getElementById('scanContinuousToggle');
    const askQtyEl = document.getElementById('scanAskQtyToggle');
    if (contEl) {
      contEl.checked = Boolean(S.state.settings.scannerContinuous);
      contEl.onchange = () => { S.state.settings.scannerContinuous = contEl.checked; S.persistAll(false); };
    }
    if (askQtyEl) {
      askQtyEl.checked = Boolean(S.state.settings.scannerAskQty);
      askQtyEl.onchange = () => { S.state.settings.scannerAskQty = askQtyEl.checked; S.persistAll(false); };
    }

    document.getElementById('startScan')?.addEventListener('click', startCam);
    document.getElementById('stopScan')?.addEventListener('click', stopCam);
    document.getElementById('toggleTorchBtn')?.addEventListener('click', toggleTorch);
    document.getElementById('cameraSelect')?.addEventListener('change', e => {
      selectedDeviceId = e.target.value;
      if (stream) startCam();
    });

    document.getElementById('manualBarcodeForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const inp = document.getElementById('manualBarcodeInput');
      const code = inp.value.trim();
      if (!code) return S.toast('Enter or scan a barcode first', true);
      handleBarcodeCaptured(code, 'manual');
      inp.value = '';
    });

    document.getElementById('useBarcode')?.addEventListener('click', () => {
      if (lastCode && global.JoyApp) global.JoyApp.startAddWithBarcode(lastCode);
    });

    document.getElementById('scanGoCheckoutBtn')?.addEventListener('click', () => {
      stopCam();
      if (global.JoyApp) global.JoyApp.navigate('sales');
    });

    document.getElementById('scanImageFile')?.addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const img = new Image();
        img.src = URL.createObjectURL(f);
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
        if ('BarcodeDetector' in window) {
          const det = new window.BarcodeDetector();
          const codes = await det.detect(img);
          if (codes.length && codes[0].rawValue) {
            handleBarcodeCaptured(codes[0].rawValue, 'photo');
            URL.revokeObjectURL(img.src);
            e.target.value = '';
            return;
          }
        }
        if (!scanCanvas) {
          scanCanvas = document.createElement('canvas');
          scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
        }
        scanCanvas.width = Math.min(900, img.width);
        scanCanvas.height = Math.round(scanCanvas.width * (img.height / img.width));
        scanCtx.drawImage(img, 0, 0, scanCanvas.width, scanCanvas.height);
        const decoded = decode1DFallback(scanCanvas);
        URL.revokeObjectURL(img.src);
        if (decoded) handleBarcodeCaptured(decoded, 'photo');
        else S.toast('Could not detect barcode in photo', true);
      } catch {
        S.toast('Failed to scan photo', true);
      }
      e.target.value = '';
    });

    initHidScannerListener();
  }

  const api = {
    setScanMode,
    startCam,
    stopCam,
    handleBarcodeCaptured,
    renderScanLookup,
    renderScanCartBar,
    wireScannerEvents,
    tryDecodeCode128Runs
  };

  global.JoyScanner = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
