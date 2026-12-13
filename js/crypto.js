/* ==========================================================================
   JOY STOCK MANAGER V4 — Cryptographic Integrity, AES-256-GCM, Safe DOM & GSTIN
   ========================================================================== */
(function (global) {
  'use strict';

  const subtle = (typeof crypto !== 'undefined' && crypto.subtle)
    ? crypto.subtle
    : (typeof require !== 'undefined' ? require('node:crypto').webcrypto?.subtle : null);

  const getRandomBytes = len => {
    const arr = new Uint8Array(len);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else if (typeof require !== 'undefined') {
      const nodeCrypto = require('node:crypto');
      arr.set(nodeCrypto.randomBytes(len));
    }
    return arr;
  };

  /* ---------- PURE RFC 6234 SHA-256 (SYNCHRONOUS + VERIFIED) ---------- */
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str ?? ''));
    const s = unescape(encodeURIComponent(String(str ?? '')));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function sha256HexSync(input) {
    const bytes = input instanceof Uint8Array ? input : utf8Bytes(input);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    const rotr = (v, n) => (v >>> n) | (v << (32 - n));

    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('');
  }

  async function sha256Hex(input) {
    const bytes = input instanceof Uint8Array ? input : utf8Bytes(input);
    if (subtle) {
      try {
        const buf = await subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      } catch {}
    }
    return sha256HexSync(bytes);
  }

  function stableStringify(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
    const keys = Object.keys(obj).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
  }

  async function computeCanonicalSha256(obj) {
    return sha256Hex(stableStringify(obj));
  }

  /* ---------- AES-256-GCM + PBKDF2 AUTHENTICATED ENCRYPTION ---------- */
  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function deriveAesKey(passphrase, saltBytes, iterations = 150000) {
    if (!subtle) throw new Error('WebCrypto SubtleCrypto unavailable for AES-256-GCM');
    const baseKey = await subtle.importKey('raw', utf8Bytes(passphrase), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJsonAesGcm(obj, passphrase) {
    if (!passphrase || String(passphrase).length < 6) {
      throw new Error('Encryption passphrase/key must be at least 6 characters');
    }
    const salt = getRandomBytes(16);
    const iv = getRandomBytes(12);
    const iter = 150000;
    const key = await deriveAesKey(passphrase, salt, iter);
    const plainBytes = utf8Bytes(JSON.stringify(obj));
    const ctBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
    return {
      alg: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      iter,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf))
    };
  }

  async function decryptJsonAesGcm(envelope, passphrase) {
    if (!envelope || envelope.alg !== 'AES-256-GCM' || !envelope.ct || !envelope.iv || !envelope.salt) {
      throw new Error('Invalid AES-256-GCM encrypted envelope');
    }
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.ct);
    const iter = Number(envelope.iter || 150000);
    const key = await deriveAesKey(passphrase, salt, iter);
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    const text = new TextDecoder().decode(plainBuf);
    return JSON.parse(text);
  }

  /* ---------- PIN HASHING & RECOVERY KEY ---------- */
  function generateSaltHex(bytes = 16) {
    return Array.from(getRandomBytes(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function hashPinSync(pin, salt) {
    let cur = `${salt}:${String(pin || '')}`;
    for (let i = 0; i < 4000; i++) {
      cur = sha256HexSync(cur);
    }
    return cur;
  }

  function generateRecoveryKey() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const rnd = getRandomBytes(24);
    let out = '';
    for (let i = 0; i < 24; i++) {
      if (i > 0 && i % 4 === 0) out += '-';
      out += alphabet[rnd[i] % alphabet.length];
    }
    return out;
  }

  /* ---------- SAFE DOM, SANITIZATION & GSTIN VALIDATION ---------- */
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function sanitizeText(s, maxLen = 400) {
    return String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  }

  function sanitizeImageUrl(url) {
    const clean = sanitizeText(url, 400000);
    if (!clean) return '';
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(clean)) return clean;
    if (/^https:\/\/[^\s"'<>]+$/i.test(clean)) return clean;
    return '';
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else node.setAttribute(k, v === true ? '' : String(v));
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function validateGSTIN(gstin) {
    const clean = sanitizeText(gstin, 15).toUpperCase();
    if (!clean) return { valid: true, empty: true, stateCode: '' };
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(clean)) {
      return { valid: false, error: 'GSTIN must match 15-char format (e.g. 27ABCDE1234F1Z5).' };
    }
    const stateNum = Number(clean.slice(0, 2));
    if (!((stateNum >= 1 && stateNum <= 38) || stateNum === 97 || stateNum === 99)) {
      return { valid: false, error: 'Invalid GSTIN state code.' };
    }
    let factor = 1;
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      const codePoint = GSTIN_CHARS.indexOf(clean[i]);
      let prod = codePoint * factor;
      prod = Math.floor(prod / 36) + (prod % 36);
      sum += prod;
      factor = factor === 1 ? 2 : 1;
    }
    const checkCode = GSTIN_CHARS[(36 - (sum % 36)) % 36];
    if (checkCode !== clean[14]) {
      return { valid: false, error: `Invalid GSTIN checksum (expected ending ${checkCode}).` };
    }
    return { valid: true, empty: false, stateCode: clean.slice(0, 2), gstin: clean };
  }

  /* ---------- OFFLINE QR SVG CODE GENERATOR (VERSION 4 BYTE MODE, ECC-L) ---------- */
  // Compact standards-compliant QR Version 4 (33x33, up to 78 UTF-8 bytes) for Invoice / UPI QR codes
  const QR_GF_EXP = new Uint8Array(512);
  const QR_GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      QR_GF_EXP[i] = x;
      QR_GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
  })();

  function qrGfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
  }

  function qrRsEncode(data, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const factor = QR_GF_EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= qrGfMul(gen[j], factor);
      }
      gen = next;
    }
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) res[i + j] ^= qrGfMul(gen[j], coef);
      }
    }
    return res.slice(data.length);
  }

  function buildQrSvg(text, size = 104) {
    const raw = utf8Bytes(String(text || '').slice(0, 76));
    // Version 4-L: 33x33, 80 data codewords, 20 EC codewords
    const sizeMod = 33;
    const dataCap = 80;
    const ecCap = 20;

    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4); // Byte mode
    pushBits(raw.length, 8);
    for (const b of raw) pushBits(b, 8);
    for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const dataBytes = new Uint8Array(dataCap);
    for (let i = 0; i < dataCap; i++) {
      if (i * 8 < bits.length) {
        let v = 0;
        for (let b = 0; b < 8; b++) v = (v << 1) | (bits[i * 8 + b] || 0);
        dataBytes[i] = v;
      } else {
        dataBytes[i] = (i - Math.ceil(bits.length / 8)) % 2 === 0 ? 0xec : 0x11;
      }
    }
    const ecBytes = qrRsEncode(dataBytes, ecCap);
    const codewords = new Uint8Array(dataCap + ecCap);
    codewords.set(dataBytes);
    codewords.set(ecBytes, dataCap);

    const grid = Array.from({ length: sizeMod }, () => new Int8Array(sizeMod).fill(-1));
    const fixed = Array.from({ length: sizeMod }, () => new Uint8Array(sizeMod));

    const placeFinder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const rr = r0 + r, cc = c0 + c;
          if (rr < 0 || rr >= sizeMod || cc < 0 || cc >= sizeMod) continue;
          const dark = (r >= 0 && r <= 6 && c >= 0 && c <= 6) &&
            (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
          grid[rr][cc] = dark ? 1 : 0;
          fixed[rr][cc] = 1;
        }
      }
    };
    placeFinder(0, 0);
    placeFinder(0, sizeMod - 7);
    placeFinder(sizeMod - 7, 0);

    // Alignment pattern at (26, 26) for Version 4
    for (let r = -2; r <= 2; r++) {
      for (let c = -2; c <= 2; c++) {
        const dark = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
        grid[26 + r][26 + c] = dark ? 1 : 0;
        fixed[26 + r][26 + c] = 1;
      }
    }
    // Timing
    for (let i = 8; i < sizeMod - 8; i++) {
      grid[6][i] = i % 2 === 0 ? 1 : 0; fixed[6][i] = 1;
      grid[i][6] = i % 2 === 0 ? 1 : 0; fixed[i][6] = 1;
    }
    // Dark module + reserve format info
    grid[sizeMod - 8][8] = 1; fixed[sizeMod - 8][8] = 1;
    for (let i = 0; i < 9; i++) {
      if (i !== 6) { fixed[8][i] = 1; fixed[i][8] = 1; }
    }
    for (let i = 0; i < 8; i++) {
      fixed[8][sizeMod - 1 - i] = 1;
      fixed[sizeMod - 1 - i][8] = 1;
    }

    // Place data bits with mask 0 ((r + c) % 2 === 0)
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let col = sizeMod - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      const upward = ((sizeMod - 1 - col) / 2) % 2 === 0;
      for (let step = 0; step < sizeMod; step++) {
        const r = upward ? sizeMod - 1 - step : step;
        for (const c of [col, col - 1]) {
          if (fixed[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          if ((r + c) % 2 === 0) bit ^= 1;
          grid[r][c] = bit;
        }
      }
    }

    // Format info for ECC L (01) + Mask 0 (000) -> 0x77c4 (111011111000100)
    const fmt = 0b111011111000100;
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> (14 - i)) & 1;
      if (i < 6) grid[8][i] = bit;
      else if (i < 8) grid[8][i + 1] = bit;
      else grid[8][sizeMod - 15 + i] = bit;

      if (i < 7) grid[sizeMod - 1 - i][8] = bit;
      else if (i < 9) grid[15 - i][8] = bit;
      else grid[14 - i][8] = bit;
    }

    let rects = '';
    for (let r = 0; r < sizeMod; r++) {
      for (let c = 0; c < sizeMod; c++) {
        if (grid[r][c] === 1) rects += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
      }
    }
    const vb = sizeMod + 4;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#fff"/><g fill="#111">${rects}</g></svg>`;
  }

  const api = {
    sha256HexSync,
    sha256Hex,
    stableStringify,
    computeCanonicalSha256,
    encryptJsonAesGcm,
    decryptJsonAesGcm,
    generateSaltHex,
    hashPinSync,
    generateRecoveryKey,
    esc,
    sanitizeText,
    sanitizeImageUrl,
    el,
    validateGSTIN,
    buildQrSvg
  };

  global.JoyCrypto = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
