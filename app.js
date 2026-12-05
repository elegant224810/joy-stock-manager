const $ = id => document.getElementById(id);
const KEYS = {
  items: 'joy-stock-manager-v1',
  tx: 'joy-stock-transactions-v1',
  cats: 'joy-stock-categories-v1',
  sups: 'joy-stock-suppliers-v1',
  theme: 'joy-stock-theme'
};
const DRIVE_FILE = 'joy-stock-manager-backup.json';

let items = readJSON(KEYS.items, []);
let transactions = readJSON(KEYS.tx, []);
let customCategories = readJSON(KEYS.cats, []);
let suppliers = readJSON(KEYS.sups, []);

let currentView = 'dashboard';
let detailItem = null;
let stream = null;
let timer = null;
let lastCode = '';
let scanMode = 'search'; // 'search' | 'sale' | 'form'
let activeFilter = 'all';
let currentImageData = '';
let tokenClient = null;
let token = null;
let confirmResolver = null;

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); }
  catch { return fallback; }
}

function saveAll() {
  localStorage.setItem(KEYS.items, JSON.stringify(items));
  localStorage.setItem(KEYS.tx, JSON.stringify(transactions));
  localStorage.setItem(KEYS.cats, JSON.stringify(customCategories));
  localStorage.setItem(KEYS.sups, JSON.stringify(suppliers));
  renderAll();
}

function cash(n) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2
  }).format(Number(n) || 0);
}

function changePct(a, b) {
  return b ? ((a - b) / b) * 100 : null;
}

function pctText(v) {
  return v === null ? 'Not set' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function genSKU(name) {
  const prefix = (name || 'ITM').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'ITM';
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${rand}`;
}

function minThreshold(item) {
  return item.minStock === '' || item.minStock === undefined ? 5 : Number(item.minStock);
}

function getAllCategories() {
  const set = new Set(customCategories.filter(Boolean));
  items.forEach(x => { if (x.category) set.add(x.category.trim()); });
  return [...set].sort((a, b) => a.localeCompare(b));
}

function getAllSupplierNames() {
  const set = new Set(suppliers.map(s => s.name).filter(Boolean));
  items.forEach(x => { if (x.supplier) set.add(x.supplier.trim()); });
  return [...set].sort((a, b) => a.localeCompare(b));
}

/* ---------- THEME ---------- */
function applyTheme(theme) {
  const valid = ['antigem-midnight', 'antigem-emerald', 'antigem-nebula', 'antigem-light', 'classic'];
  const next = valid.includes(theme) ? theme : 'antigem-midnight';
  document.documentElement.dataset.theme = next;
  $('themeSelect').value = next;
  localStorage.setItem(KEYS.theme, next);
}
applyTheme(localStorage.getItem(KEYS.theme) || 'antigem-midnight');
$('themeSelect').onchange = e => applyTheme(e.target.value);

/* ---------- CONFIRM DIALOG ---------- */
function askConfirm(title, message, okLabel = 'Confirm') {
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmOk').textContent = okLabel;
  $('confirmDialog').showModal();
  return new Promise(resolve => { confirmResolver = resolve; });
}
$('confirmCancel').onclick = () => {
  $('confirmDialog').close();
  if (confirmResolver) confirmResolver(false);
  confirmResolver = null;
};
$('confirmOk').onclick = () => {
  $('confirmDialog').close();
  if (confirmResolver) confirmResolver(true);
  confirmResolver = null;
};

/* ---------- NAVIGATION ---------- */
function navigate(viewId) {
  currentView = viewId;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${viewId}`));
  document.querySelectorAll('.bnav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === viewId));
  if ($('moreDialog').open) $('moreDialog').close();
  if (viewId !== 'scanner') stopCam();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.querySelectorAll('[data-nav]').forEach(el => {
  el.onclick = () => navigate(el.dataset.nav);
});

$('moreMenuBtn').onclick = () => $('moreDialog').showModal();
$('closeMoreBtn').onclick = () => $('moreDialog').close();

/* ---------- STOCK & TRANSACTIONS ---------- */
function recordTransaction({ type, item, qty, unitPrice, party, date, note }) {
  transactions.unshift({
    id: crypto.randomUUID(),
    type,
    itemId: item.id,
    itemName: item.name,
    barcode: item.barcode || '',
    qty: Number(qty),
    unitPrice: Number(unitPrice),
    total: Number(qty) * Number(unitPrice),
    buyCost: Number(item.buyPrice) * Number(qty),
    party: party || '',
    date: date || todayISO(),
    note: note || '',
    createdAt: new Date().toISOString()
  });
}

function adjustQty(id, delta, reason = 'Quick adjustment') {
  const item = items.find(x => x.id === id);
  if (!item) return;
  const next = Math.max(0, Number(item.quantity) + delta);
  if (next === Number(item.quantity)) return;
  item.quantity = next;
  item.stockHistory = item.stockHistory || [];
  item.stockHistory.unshift({
    date: new Date().toISOString(),
    delta,
    after: next,
    note: reason
  });
  saveAll();
  if (lastCode) renderScanLookup(lastCode);
  toast(`${item.name}: Qty ${next}`);
}

function findByBarcode(code) {
  const clean = String(code || '').trim().toLowerCase();
  if (!clean) return null;
  return items.find(x => String(x.barcode || '').trim().toLowerCase() === clean) || null;
}

/* ---------- DASHBOARD ---------- */
function renderDashboard() {
  const totalProducts = items.length;
  const totalQty = items.reduce((s, x) => s + Number(x.quantity), 0);
  const purchaseVal = items.reduce((s, x) => s + Number(x.buyPrice) * Number(x.quantity), 0);
  const sellingVal = items.reduce((s, x) => s + Number(x.sellPrice) * Number(x.quantity), 0);
  const profit = sellingVal - purchaseVal;
  const margin = sellingVal > 0 ? (profit / sellingVal) * 100 : 0;

  const lowItems = items.filter(x => Number(x.quantity) > 0 && Number(x.quantity) <= minThreshold(x));
  const outItems = items.filter(x => Number(x.quantity) === 0);

  $('kpiProducts').textContent = totalProducts;
  $('kpiCategoriesMeta').textContent = `${getAllCategories().length} categories`;
  $('kpiQty').textContent = totalQty;
  $('kpiLowMeta').textContent = `${lowItems.length} low · ${outItems.length} out`;
  $('kpiPurchase').textContent = cash(purchaseVal);
  $('kpiSelling').textContent = cash(sellingVal);
  $('kpiProfit').textContent = cash(profit);
  $('kpiMargin').textContent = `${margin.toFixed(1)}% margin`;

  // Stock Health Donut SVG
  const inCount = Math.max(0, totalProducts - lowItems.length - outItems.length);
  const totalForRing = Math.max(1, totalProducts);
  const r = 38;
  const circ = 2 * Math.PI * r;
  const segIn = (inCount / totalForRing) * circ;
  const segLow = (lowItems.length / totalForRing) * circ;
  const segOut = (outItems.length / totalForRing) * circ;

  $('dashAnalytics').innerHTML = `
    <div class="donut-row">
      <svg width="104" height="104" viewBox="0 0 100 100" aria-label="Stock health chart">
        <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--s2)" stroke-width="12"/>
        ${totalProducts ? `
          <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--green)" stroke-width="12"
            stroke-dasharray="${segIn} ${circ}" transform="rotate(-90 50 50)"/>
          <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--amber)" stroke-width="12"
            stroke-dasharray="${segLow} ${circ}" stroke-dashoffset="${-segIn}" transform="rotate(-90 50 50)"/>
          <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--red)" stroke-width="12"
            stroke-dasharray="${segOut} ${circ}" stroke-dashoffset="${-(segIn + segLow)}" transform="rotate(-90 50 50)"/>
        ` : ''}
        <text x="50" y="54" text-anchor="middle" fill="var(--t)" font-size="16" font-weight="800">${totalProducts}</text>
      </svg>
      <div class="donut-legend">
        <div class="legend-item"><span><i class="legend-dot" style="background:var(--green)"></i>Healthy stock</span><b>${inCount}</b></div>
        <div class="legend-item"><span><i class="legend-dot" style="background:var(--amber)"></i>Low stock</span><b>${lowItems.length}</b></div>
        <div class="legend-item"><span><i class="legend-dot" style="background:var(--red)"></i>Out of stock</span><b>${outItems.length}</b></div>
      </div>
    </div>
  `;

  // Alerts
  const alertItems = [...outItems, ...lowItems].slice(0, 5);
  $('dashAlerts').innerHTML = alertItems.length
    ? alertItems.map(x => {
        const isOut = Number(x.quantity) === 0;
        return `
          <div class="alert-item" data-detail-id="${x.id}">
            <div>
              <b>${esc(x.name)}</b>
              <div class="hint">${esc(x.sku || x.barcode || 'No SKU')}</div>
            </div>
            <span class="badge ${isOut ? 'out' : 'low'}">${isOut ? 'Out of stock' : `${x.quantity} left`}</span>
          </div>
        `;
      }).join('')
    : `<p class="hint">All products are well stocked.</p>`;

  $('dashAlerts').querySelectorAll('[data-detail-id]').forEach(el => {
    el.onclick = () => openDetail(el.dataset.detailId);
  });

  // Recent Transactions
  const recent = transactions.slice(0, 5);
  $('dashTxList').innerHTML = recent.length
    ? recent.map(t => `
        <div class="tx-item">
          <div>
            <b>${esc(t.itemName)}</b>
            <div class="hint">${t.type === 'sale' ? 'Sale' : 'Purchase'} · ${t.qty} units · ${esc(t.date)}</div>
          </div>
          <span class="badge ${t.type === 'sale' ? 'ok' : 'code'}">${t.type === 'sale' ? '+' : '-'}${cash(t.total)}</span>
        </div>
      `).join('')
    : `<p class="hint">No sales or purchases recorded yet.</p>`;
}

$('dashAddBtn').onclick = () => { resetForm(); navigate('add'); };
$('dashScanBtn').onclick = () => { setScanMode('search'); navigate('scanner'); startCam(); };
$('viewAlertsBtn').onclick = () => {
  activeFilter = 'low';
  syncFilterChips();
  navigate('products');
};

/* ---------- PRODUCTS ---------- */
function syncFilterChips() {
  document.querySelectorAll('#filterChips .chip').forEach(c => {
    c.classList.toggle('active', c.dataset.filter === activeFilter);
  });
}

function renderBarcodeMatchBanner(query) {
  const banner = $('barcodeMatchBanner');
  const q = query.trim();
  const looksLikeCode = q.length >= 4 && /^[0-9a-zA-Z\-_]+$/.test(q);
  const exact = findByBarcode(q);

  if (exact) {
    banner.className = 'match-banner';
    banner.innerHTML = `
      <div class="match-head">
        <div>
          <small>DIRECT BARCODE MATCH</small>
          <h3 style="margin:4px 0">${esc(exact.name)}</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <span class="badge code">${esc(exact.barcode)}</span>
            <span class="badge">Stock: ${exact.quantity}</span>
            <span class="badge">Sell: ${cash(exact.sellPrice)}</span>
          </div>
        </div>
        <div class="qty-ctrl">
          <button type="button" data-qact="dec" data-id="${exact.id}">−</button>
          <span>${exact.quantity}</span>
          <button type="button" data-qact="inc" data-id="${exact.id}">+</button>
        </div>
      </div>
      <div class="match-actions">
        <button type="button" class="primary btn-sm" data-bact="detail" data-id="${exact.id}">View Details</button>
        <button type="button" class="secondary btn-sm" data-bact="edit" data-id="${exact.id}">Edit</button>
      </div>
    `;
    banner.querySelectorAll('[data-qact]').forEach(btn => {
      btn.onclick = () => adjustQty(btn.dataset.id, btn.dataset.qact === 'inc' ? 1 : -1);
    });
    banner.querySelectorAll('[data-bact]').forEach(btn => {
      btn.onclick = () => btn.dataset.bact === 'detail' ? openDetail(btn.dataset.id) : startEditItem(btn.dataset.id);
    });
    return;
  }

  if (looksLikeCode && /\d/.test(q) && !items.some(x => [x.name, x.sku, x.barcode, x.supplier].join(' ').toLowerCase().includes(q.toLowerCase()))) {
    banner.className = 'match-banner not-found';
    banner.innerHTML = `
      <div>
        <small>BARCODE NOT FOUND</small>
        <p style="margin:4px 0">No product matches barcode <span class="badge code">${esc(q)}</span></p>
        <button type="button" class="primary btn-sm" id="bannerAddBarcode">＋ Add Product with Barcode</button>
      </div>
    `;
    $('bannerAddBarcode').onclick = () => startAddWithBarcode(q);
    return;
  }

  banner.className = 'match-banner hidden';
  banner.innerHTML = '';
}

function renderProducts() {
  const cats = getAllCategories();
  const prevCat = $('categoryFilter').value;
  $('categoryFilter').innerHTML = `<option value="">All categories</option>` +
    cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  if (cats.includes(prevCat)) $('categoryFilter').value = prevCat;

  const q = $('searchBox').value.trim().toLowerCase();
  $('clearSearchBtn').classList.toggle('hidden', !q);
  renderBarcodeMatchBanner($('searchBox').value);

  const catFilter = $('categoryFilter').value;
  let list = items.filter(x => {
    const text = [x.name, x.sku, x.barcode, x.supplier, x.category].join(' ').toLowerCase();
    if (q && !text.includes(q)) return false;
    if (catFilter && (x.category || '') !== catFilter) return false;
    const qty = Number(x.quantity);
    const min = minThreshold(x);
    if (activeFilter === 'in') return qty > min;
    if (activeFilter === 'low') return qty > 0 && qty <= min;
    if (activeFilter === 'out') return qty === 0;
    if (activeFilter === 'barcode') return Boolean(String(x.barcode || '').trim());
    return true;
  });

  const sort = $('sortSelect').value;
  if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === 'low-qty') list = [...list].sort((a, b) => Number(a.quantity) - Number(b.quantity));
  else if (sort === 'high-price') list = [...list].sort((a, b) => Number(b.sellPrice) - Number(a.sellPrice));

  $('emptyState').classList.toggle('hidden', list.length > 0);
  $('loadSampleBtn').classList.toggle('hidden', items.length > 0);

  $('productList').innerHTML = list.map(x => {
    const qty = Number(x.quantity);
    const min = minThreshold(x);
    const stockBadge = qty === 0
      ? '<span class="badge out">Out</span>'
      : qty <= min
        ? '<span class="badge low">Low</span>'
        : '';
    const thumb = x.image
      ? `<img src="${esc(x.image)}" alt="${esc(x.name)}">`
      : esc((x.name || '?').slice(0, 2).toUpperCase());

    return `
      <article class="product-card" data-id="${x.id}">
        <div class="prod-top">
          <div class="prod-thumb">${thumb}</div>
          <div class="prod-info">
            <h3>${esc(x.name)}</h3>
            <div class="prod-badges">
              ${x.sku ? `<span class="badge">${esc(x.sku)}</span>` : ''}
              ${x.barcode ? `<span class="badge code">${esc(x.barcode)}</span>` : ''}
              ${x.category ? `<span class="badge">${esc(x.category)}</span>` : ''}
              ${stockBadge}
            </div>
          </div>
        </div>
        <div class="prod-bottom">
          <div class="prod-prices">
            <div><span>Buy</span><b>${cash(x.buyPrice)}</b></div>
            <div><span>Sell</span><b>${cash(x.sellPrice)}</b></div>
          </div>
          <div class="qty-ctrl" data-no-open="1">
            <button type="button" data-qact="dec" data-id="${x.id}" aria-label="Decrease">−</button>
            <span>${qty}</span>
            <button type="button" data-qact="inc" data-id="${x.id}" aria-label="Increase">+</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  $('productList').querySelectorAll('.product-card').forEach(card => {
    card.onclick = e => {
      if (e.target.closest('[data-no-open]')) return;
      openDetail(card.dataset.id);
    };
  });
  $('productList').querySelectorAll('[data-qact]').forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      adjustQty(btn.dataset.id, btn.dataset.qact === 'inc' ? 1 : -1);
    };
  });
}

$('prodAddBtn').onclick = () => { resetForm(); navigate('add'); };
$('prodScanBtn').onclick = () => { setScanMode('search'); navigate('scanner'); startCam(); };
$('searchBox').oninput = renderProducts;
$('searchBox').onkeydown = e => {
  if (e.key === 'Enter') {
    const match = findByBarcode($('searchBox').value);
    if (match) { e.preventDefault(); openDetail(match.id); }
  }
};
$('clearSearchBtn').onclick = () => { $('searchBox').value = ''; renderProducts(); $('searchBox').focus(); };
$('categoryFilter').onchange = renderProducts;
$('sortSelect').onchange = renderProducts;
document.querySelectorAll('#filterChips .chip').forEach(chip => {
  chip.onclick = () => {
    activeFilter = chip.dataset.filter;
    syncFilterChips();
    renderProducts();
  };
});

$('loadSampleBtn').onclick = () => {
  const today = todayISO();
  const sample = [
    { id: crypto.randomUUID(), name: 'USB-C Fast Cable 1m', sku: 'USB-1042', barcode: '8901234567890', category: 'Cables', purchaseDate: today, supplier: 'Metro Wholesale', buyPrice: 95, sellPrice: 180, quantity: 14, minStock: 5, marketPrice: 120, priceHistory: [{ date: new Date().toISOString(), value: 120 }], stockHistory: [] },
    { id: crypto.randomUUID(), name: 'AA Alkaline Battery (4-Pack)', sku: 'BAT-2201', barcode: '8909876543210', category: 'Power', purchaseDate: today, supplier: 'City Distributors', buyPrice: 70, sellPrice: 110, quantity: 3, minStock: 5, marketPrice: 78, priceHistory: [{ date: new Date().toISOString(), value: 78 }], stockHistory: [] },
    { id: crypto.randomUUID(), name: 'Wireless Optical Mouse', sku: 'MOU-3094', barcode: '6920261234567', category: 'Accessories', purchaseDate: today, supplier: 'Tech Hub', buyPrice: 260, sellPrice: 450, quantity: 0, minStock: 4, marketPrice: 290, priceHistory: [], stockHistory: [] }
  ];
  items = sample;
  customCategories = ['Cables', 'Power', 'Accessories'];
  suppliers = [
    { id: crypto.randomUUID(), name: 'Metro Wholesale', phone: '+91 98200 11223', email: 'orders@metrowholesale.in', notes: 'Net 7 days' },
    { id: crypto.randomUUID(), name: 'City Distributors', phone: '+91 98111 44556', email: '', notes: 'Battery & power supplier' }
  ];
  saveAll();
  toast('Sample shop inventory loaded');
};

/* ---------- ADD / EDIT PRODUCT ---------- */
function updateDatalists() {
  $('categoryDatalist').innerHTML = getAllCategories().map(c => `<option value="${esc(c)}">`).join('');
  $('supplierDatalist').innerHTML = getAllSupplierNames().map(s => `<option value="${esc(s)}">`).join('');
}

function setImagePreview(src) {
  currentImageData = src || '';
  $('imagePreviewBox').innerHTML = src
    ? `<img src="${esc(src)}" alt="Preview">`
    : `<span>No Image</span>`;
}

$('imageUrl').oninput = e => setImagePreview(e.target.value.trim());
$('clearImageBtn').onclick = () => { $('imageUrl').value = ''; $('imageFile').value = ''; setImagePreview(''); };
$('imageFile').onchange = e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const max = 240;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      $('imageUrl').value = '';
      setImagePreview(dataUrl);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
};

function resetForm() {
  $('itemForm').reset();
  $('itemId').value = '';
  $('purchaseDate').value = todayISO();
  $('quantity').value = 1;
  $('minStock').value = 5;
  $('formTitle').textContent = 'Add New Product';
  setImagePreview('');
}

function startAddWithBarcode(code) {
  resetForm();
  $('barcode').value = code;
  navigate('add');
  $('name').focus();
}

function startEditItem(id) {
  const x = items.find(i => i.id === id);
  if (!x) return;
  $('itemId').value = x.id;
  ['name', 'sku', 'barcode', 'category', 'purchaseDate', 'supplier', 'buyPrice', 'sellPrice', 'quantity', 'marketPrice', 'minStock']
    .forEach(k => { if ($(k)) $(k).value = x[k] ?? (k === 'minStock' ? 5 : ''); });
  $('imageUrl').value = (x.image && !x.image.startsWith('data:')) ? x.image : '';
  setImagePreview(x.image || '');
  $('formTitle').textContent = 'Edit Product';
  navigate('add');
}

$('cancelEdit').onclick = () => { resetForm(); navigate('products'); };
$('scanForFormBtn').onclick = () => { setScanMode('form'); navigate('scanner'); startCam(); };

$('itemForm').onsubmit = e => {
  e.preventDefault();
  const id = $('itemId').value || crypto.randomUUID();
  const old = items.find(x => x.id === id);
  const name = $('name').value.trim();
  if (!name) return toast('Enter product name');

  const barcode = $('barcode').value.trim();
  const duplicate = items.find(y => barcode && y.barcode && y.barcode.trim().toLowerCase() === barcode.toLowerCase() && y.id !== id);
  if (duplicate) return toast('Barcode already belongs to ' + duplicate.name);

  const newQty = +$('quantity').value;
  const stockHistory = old?.stockHistory ? [...old.stockHistory] : [];
  if (old && Number(old.quantity) !== newQty) {
    stockHistory.unshift({
      date: new Date().toISOString(),
      delta: newQty - Number(old.quantity),
      after: newQty,
      note: 'Edited in product form'
    });
  } else if (!old) {
    stockHistory.unshift({
      date: new Date().toISOString(),
      delta: newQty,
      after: newQty,
      note: 'Initial stock'
    });
  }

  const priceHistory = old?.priceHistory ? [...old.priceHistory] : [];
  const marketVal = $('marketPrice').value === '' ? '' : +$('marketPrice').value;
  if (marketVal !== '' && (!old || String(old.marketPrice) !== String(marketVal))) {
    priceHistory.push({ date: new Date().toISOString(), value: marketVal });
  }

  const x = {
    id,
    name,
    sku: $('sku').value.trim() || old?.sku || genSKU(name),
    barcode,
    category: $('category').value.trim(),
    purchaseDate: $('purchaseDate').value,
    supplier: $('supplier').value.trim(),
    buyPrice: +$('buyPrice').value,
    sellPrice: +$('sellPrice').value,
    quantity: newQty,
    minStock: $('minStock').value === '' ? 5 : +$('minStock').value,
    marketPrice: marketVal,
    image: currentImageData || $('imageUrl').value.trim(),
    priceHistory,
    stockHistory
  };

  if (old) items = items.map(y => y.id === id ? x : y);
  else items.unshift(x);

  saveAll();
  resetForm();
  navigate('products');
  toast('Product saved');
};

/* ---------- PRODUCT DETAIL MODAL ---------- */
function cell(k, v) {
  return `<div class="cell"><small>${k}</small><b>${esc(v)}</b></div>`;
}

function openDetail(id) {
  detailItem = items.find(x => x.id === id);
  if (!detailItem) return;
  const x = detailItem;
  const marketDelta = x.marketPrice === '' || x.marketPrice === undefined ? null : changePct(x.marketPrice, x.buyPrice);
  const markup = changePct(x.sellPrice, x.buyPrice);
  const itemTxs = transactions.filter(t => t.itemId === x.id).slice(0, 6);
  const stockLogs = (x.stockHistory || []).slice(0, 6);

  $('detailName').textContent = x.name;
  $('detailBody').innerHTML = `
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:10px">
      <div class="prod-thumb">${x.image ? `<img src="${esc(x.image)}" alt="">` : esc(x.name.slice(0, 2).toUpperCase())}</div>
      <div>
        <div class="prod-badges">
          ${x.sku ? `<span class="badge">${esc(x.sku)}</span>` : ''}
          ${x.barcode ? `<span class="badge code">${esc(x.barcode)}</span>` : ''}
          ${x.category ? `<span class="badge">${esc(x.category)}</span>` : ''}
        </div>
        <div class="hint" style="margin-top:4px">Supplier: ${esc(x.supplier || 'Not specified')}</div>
      </div>
    </div>
    <div class="detailgrid">
      ${cell('Available Qty', x.quantity)}
      ${cell('Purchase Date', x.purchaseDate || '—')}
      ${cell('Buy Price', cash(x.buyPrice))}
      ${cell('Selling Price', cash(x.sellPrice))}
      ${cell('Gross Profit / Unit', cash(x.sellPrice - x.buyPrice))}
      ${cell('Selling Markup', pctText(markup))}
      ${cell('Market Value', x.marketPrice === '' || x.marketPrice === undefined ? 'Not set' : cash(x.marketPrice))}
      ${cell('Price Change vs Buy', pctText(marketDelta))}
    </div>
    <h3 style="margin-top:12px">Stock Changes</h3>
    ${stockLogs.length
      ? stockLogs.map(s => `<p class="hint" style="margin:4px 0">${new Date(s.date).toLocaleDateString()} · <b>${s.delta > 0 ? '+' : ''}${s.delta}</b> → Qty ${s.after} (${esc(s.note)})</p>`).join('')
      : '<p class="hint">No stock change log yet.</p>'}
    <h3 style="margin-top:12px">Purchase &amp; Sale History</h3>
    ${itemTxs.length
      ? itemTxs.map(t => `<p class="hint" style="margin:4px 0">${esc(t.date)} · <b>${t.type.toUpperCase()}</b> ${t.qty} @ ${cash(t.unitPrice)} (${cash(t.total)})</p>`).join('')
      : '<p class="hint">No recorded transactions for this item.</p>'}
  `;
  $('detailDialog').showModal();
}

$('closeDetail').onclick = () => $('detailDialog').close();
$('editDetail').onclick = () => { if (!detailItem) return; $('detailDialog').close(); startEditItem(detailItem.id); };
$('detailSellBtn').onclick = () => {
  if (!detailItem) return;
  $('detailDialog').close();
  navigate('sales');
  $('saleItemSelect').value = detailItem.id;
  syncSaleFormPrice();
};
$('detailPurchaseBtn').onclick = () => {
  if (!detailItem) return;
  $('detailDialog').close();
  navigate('purchases');
  $('purchaseItemSelect').value = detailItem.id;
  syncPurchaseFormCost();
};
$('deleteDetail').onclick = async () => {
  if (!detailItem) return;
  const ok = await askConfirm('Delete Product', `Remove "${detailItem.name}" from inventory?`, 'Delete');
  if (ok) {
    items = items.filter(x => x.id !== detailItem.id);
    saveAll();
    $('detailDialog').close();
    toast('Product deleted');
  }
};

/* ---------- SALES & PURCHASES ---------- */
function syncSaleFormPrice() {
  const item = items.find(x => x.id === $('saleItemSelect').value);
  if (item) $('salePrice').value = item.sellPrice;
  updateSalePreview();
}

function updateSalePreview() {
  const qty = Number($('saleQty').value) || 0;
  const price = Number($('salePrice').value) || 0;
  $('salePreview').textContent = `Total: ${cash(qty * price)}`;
}

function syncPurchaseFormCost() {
  const item = items.find(x => x.id === $('purchaseItemSelect').value);
  if (item) {
    $('purchaseCost').value = item.buyPrice;
    $('purchaseSupplier').value = item.supplier || '';
  }
  updatePurchasePreview();
}

function updatePurchasePreview() {
  const qty = Number($('purchaseQty').value) || 0;
  const cost = Number($('purchaseCost').value) || 0;
  $('purchasePreview').textContent = `Total: ${cash(qty * cost)}`;
}

function renderSalesAndPurchases() {
  const opts = items.map(x => `<option value="${x.id}">${esc(x.name)} (Qty: ${x.quantity})</option>`).join('');
  const prevSale = $('saleItemSelect').value;
  const prevPur = $('purchaseItemSelect').value;
  $('saleItemSelect').innerHTML = opts || '<option value="">No products available</option>';
  $('purchaseItemSelect').innerHTML = opts || '<option value="">No products available</option>';
  if (items.some(x => x.id === prevSale)) $('saleItemSelect').value = prevSale;
  if (items.some(x => x.id === prevPur)) $('purchaseItemSelect').value = prevPur;

  if (!$('saleDate').value) $('saleDate').value = todayISO();
  if (!$('purchaseTxDate').value) $('purchaseTxDate').value = todayISO();
  syncSaleFormPrice();
  syncPurchaseFormCost();

  const sales = transactions.filter(t => t.type === 'sale');
  const rev = sales.reduce((s, t) => s + Number(t.total), 0);
  const cost = sales.reduce((s, t) => s + Number(t.buyCost || 0), 0);
  $('salesRevTotal').textContent = cash(rev);
  $('salesCountMeta').textContent = `${sales.length} orders`;
  $('salesProfitTotal').textContent = cash(rev - cost);

  $('salesHistoryList').innerHTML = sales.length
    ? sales.map(t => `
        <div class="tx-item">
          <div>
            <b>${esc(t.itemName)}</b>
            <div class="hint">${t.qty} × ${cash(t.unitPrice)} · ${esc(t.party || 'Walk-in')} · ${esc(t.date)}</div>
          </div>
          <span class="badge ok">${cash(t.total)}</span>
        </div>
      `).join('')
    : '<p class="hint">No sales recorded yet.</p>';

  const purchases = transactions.filter(t => t.type === 'purchase');
  const spent = purchases.reduce((s, t) => s + Number(t.total), 0);
  $('purchasesTotalSpent').textContent = cash(spent);
  $('purchasesHistoryList').innerHTML = purchases.length
    ? purchases.map(t => `
        <div class="tx-item">
          <div>
            <b>${esc(t.itemName)}</b>
            <div class="hint">+${t.qty} × ${cash(t.unitPrice)} · ${esc(t.party || 'Supplier')} · ${esc(t.date)}</div>
          </div>
          <span class="badge code">${cash(t.total)}</span>
        </div>
      `).join('')
    : '<p class="hint">No purchases recorded yet.</p>';
}

$('saleItemSelect').onchange = syncSaleFormPrice;
$('saleQty').oninput = updateSalePreview;
$('salePrice').oninput = updateSalePreview;
$('saleScanBtn').onclick = () => { setScanMode('sale'); navigate('scanner'); startCam(); };

$('saleForm').onsubmit = e => {
  e.preventDefault();
  const item = items.find(x => x.id === $('saleItemSelect').value);
  if (!item) return toast('Add a product first');
  const qty = Number($('saleQty').value);
  if (qty <= 0) return toast('Enter valid quantity');
  if (qty > Number(item.quantity)) return toast(`Only ${item.quantity} in stock`);

  item.quantity = Number(item.quantity) - qty;
  item.stockHistory = item.stockHistory || [];
  item.stockHistory.unshift({ date: new Date().toISOString(), delta: -qty, after: item.quantity, note: 'Sale recorded' });
  recordTransaction({
    type: 'sale',
    item,
    qty,
    unitPrice: +$('salePrice').value,
    party: $('saleParty').value.trim(),
    date: $('saleDate').value
  });
  $('saleQty').value = 1;
  $('saleParty').value = '';
  saveAll();
  toast('Sale recorded');
};

$('purchaseItemSelect').onchange = syncPurchaseFormCost;
$('purchaseQty').oninput = updatePurchasePreview;
$('purchaseCost').oninput = updatePurchasePreview;

$('purchaseForm').onsubmit = e => {
  e.preventDefault();
  const item = items.find(x => x.id === $('purchaseItemSelect').value);
  if (!item) return toast('Add a product first');
  const qty = Number($('purchaseQty').value);
  const cost = +$('purchaseCost').value;
  const sup = $('purchaseSupplier').value.trim();

  item.quantity = Number(item.quantity) + qty;
  item.buyPrice = cost;
  if (sup) item.supplier = sup;
  item.stockHistory = item.stockHistory || [];
  item.stockHistory.unshift({ date: new Date().toISOString(), delta: qty, after: item.quantity, note: `Purchased from ${sup || 'supplier'}` });

  recordTransaction({
    type: 'purchase',
    item,
    qty,
    unitPrice: cost,
    party: sup,
    date: $('purchaseTxDate').value
  });
  $('purchaseQty').value = 1;
  saveAll();
  toast('Stock added');
};

/* ---------- CATEGORIES ---------- */
function renderCategories() {
  const cats = getAllCategories();
  $('categoryList').innerHTML = cats.length
    ? cats.map(c => {
        const matched = items.filter(x => (x.category || '').trim() === c);
        const units = matched.reduce((s, x) => s + Number(x.quantity), 0);
        const val = matched.reduce((s, x) => s + Number(x.sellPrice) * Number(x.quantity), 0);
        return `
          <article class="entity-card">
            <div class="card-head">
              <h3>${esc(c)}</h3>
              <button type="button" class="secondary btn-xs" data-del-cat="${esc(c)}">Remove</button>
            </div>
            <div class="hint">${matched.length} products · ${units} units · Value ${cash(val)}</div>
            <button type="button" class="primary btn-sm" data-open-cat="${esc(c)}">View Products</button>
          </article>
        `;
      }).join('')
    : '<div class="empty">No categories yet. Add one above or assign a category to a product.</div>';

  $('categoryList').querySelectorAll('[data-open-cat]').forEach(btn => {
    btn.onclick = () => {
      $('categoryFilter').value = btn.dataset.openCat;
      navigate('products');
      renderProducts();
    };
  });
  $('categoryList').querySelectorAll('[data-del-cat]').forEach(btn => {
    btn.onclick = () => {
      const cat = btn.dataset.delCat;
      customCategories = customCategories.filter(c => c !== cat);
      items.forEach(x => { if (x.category === cat) x.category = ''; });
      saveAll();
      toast('Category removed');
    };
  });
}

$('categoryForm').onsubmit = e => {
  e.preventDefault();
  const name = $('newCategoryName').value.trim();
  if (!name) return;
  if (!customCategories.includes(name)) customCategories.push(name);
  $('newCategoryName').value = '';
  saveAll();
  toast('Category added');
};

/* ---------- SUPPLIERS ---------- */
function renderSuppliers() {
  const map = new Map();
  suppliers.forEach(s => map.set(s.name.toLowerCase(), { ...s }));
  items.forEach(x => {
    if (x.supplier && !map.has(x.supplier.trim().toLowerCase())) {
      map.set(x.supplier.trim().toLowerCase(), { id: '', name: x.supplier.trim(), phone: '', email: '', notes: '' });
    }
  });
  const list = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));

  $('supplierList').innerHTML = list.length
    ? list.map(s => {
        const prods = items.filter(x => (x.supplier || '').trim().toLowerCase() === s.name.toLowerCase());
        const stockVal = prods.reduce((sum, x) => sum + Number(x.buyPrice) * Number(x.quantity), 0);
        return `
          <article class="entity-card">
            <div class="card-head">
              <h3>${esc(s.name)}</h3>
              ${s.id ? `<button type="button" class="secondary btn-xs" data-del-sup="${s.id}">Delete</button>` : ''}
            </div>
            <div class="hint">${prods.length} products · Stock cost ${cash(stockVal)}</div>
            ${s.phone ? `<div class="hint">Phone: ${esc(s.phone)}</div>` : ''}
            ${s.email ? `<div class="hint">Email: ${esc(s.email)}</div>` : ''}
            ${s.notes ? `<div class="hint">${esc(s.notes)}</div>` : ''}
            <button type="button" class="secondary btn-sm" data-filter-sup="${esc(s.name)}">View Products</button>
          </article>
        `;
      }).join('')
    : '<div class="empty">No suppliers yet. Add a supplier above.</div>';

  $('supplierList').querySelectorAll('[data-filter-sup]').forEach(btn => {
    btn.onclick = () => {
      $('searchBox').value = btn.dataset.filterSup;
      navigate('products');
      renderProducts();
    };
  });
  $('supplierList').querySelectorAll('[data-del-sup]').forEach(btn => {
    btn.onclick = () => {
      suppliers = suppliers.filter(s => s.id !== btn.dataset.delSup);
      saveAll();
      toast('Supplier removed');
    };
  });
}

$('toggleSupplierFormBtn').onclick = () => $('supplierFormCard').classList.toggle('hidden');
$('cancelSupplierBtn').onclick = () => { $('supplierForm').reset(); $('supplierFormCard').classList.add('hidden'); };
$('supplierForm').onsubmit = e => {
  e.preventDefault();
  const name = $('supName').value.trim();
  if (!name) return;
  suppliers.push({
    id: crypto.randomUUID(),
    name,
    phone: $('supPhone').value.trim(),
    email: $('supEmail').value.trim(),
    notes: $('supNotes').value.trim()
  });
  $('supplierForm').reset();
  $('supplierFormCard').classList.add('hidden');
  saveAll();
  toast('Supplier saved');
};

/* ---------- REPORTS & ANALYTICS ---------- */
function renderReports() {
  // Category Value Bars
  const catTotals = new Map();
  items.forEach(x => {
    const c = x.category || 'Uncategorized';
    catTotals.set(c, (catTotals.get(c) || 0) + Number(x.sellPrice) * Number(x.quantity));
  });
  const catRows = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const maxCat = Math.max(1, ...catRows.map(r => r[1]));

  $('reportCategoryChart').innerHTML = catRows.length
    ? catRows.map(([c, v]) => `
        <div class="bar-row">
          <div class="bar-meta"><span>${esc(c)}</span><b>${cash(v)}</b></div>
          <div class="bar-track"><div class="bar-fill" style="width:${(v / maxCat) * 100}%"></div></div>
        </div>
      `).join('')
    : '<p class="hint">Add products to see category value analytics.</p>';

  // Top Profit Potential Items
  const topProfit = [...items]
    .map(x => ({ name: x.name, profit: (Number(x.sellPrice) - Number(x.buyPrice)) * Number(x.quantity) }))
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 6);
  const maxProf = Math.max(1, ...topProfit.map(p => p.profit));

  $('reportProfitChart').innerHTML = topProfit.length
    ? topProfit.map(p => `
        <div class="bar-row">
          <div class="bar-meta"><span>${esc(p.name)}</span><b>${cash(p.profit)}</b></div>
          <div class="bar-track"><div class="bar-fill" style="background:var(--green);width:${Math.max(0, (p.profit / maxProf) * 100)}%"></div></div>
        </div>
      `).join('')
    : '<p class="hint">Add products to see profit analytics.</p>';
}

$('exportCsvBtn').onclick = () => {
  const headers = ['Name', 'SKU', 'Barcode', 'Category', 'Supplier', 'BuyPrice', 'SellPrice', 'Quantity', 'PurchaseDate'];
  const rows = items.map(x => [
    x.name, x.sku || '', x.barcode || '', x.category || '', x.supplier || '',
    x.buyPrice, x.sellPrice, x.quantity, x.purchaseDate
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const u = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = u;
  a.download = `joy-stock-report-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(u);
  toast('CSV report exported');
};

/* ---------- BARCODE SCANNER ---------- */
function setScanMode(mode) {
  scanMode = mode;
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
}
document.querySelectorAll('.mode-btn').forEach(b => { b.onclick = () => setScanMode(b.dataset.mode); });

function renderScanLookup(code) {
  const box = $('scanLookupResult');
  if (!code) { box.innerHTML = ''; return; }
  const found = findByBarcode(code);
  if (found) {
    box.innerHTML = `
      <div class="match-banner" style="margin:0">
        <div class="match-head">
          <div>
            <small>FOUND IN INVENTORY</small>
            <h3 style="margin:4px 0">${esc(found.name)}</h3>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <span class="badge">Stock: ${found.quantity}</span>
              <span class="badge">Sell: ${cash(found.sellPrice)}</span>
              <span class="badge">Buy: ${cash(found.buyPrice)}</span>
            </div>
          </div>
          <div class="qty-ctrl">
            <button type="button" data-sqact="dec" data-id="${found.id}">−</button>
            <span>${found.quantity}</span>
            <button type="button" data-sqact="inc" data-id="${found.id}">+</button>
          </div>
        </div>
        <div class="match-actions">
          <button type="button" class="primary btn-sm" id="scanOpenDetail">View Details</button>
          <button type="button" class="secondary btn-sm" id="scanQuickSellBtn">Sell 1 Unit</button>
        </div>
      </div>
    `;
    box.querySelectorAll('[data-sqact]').forEach(btn => {
      btn.onclick = () => adjustQty(btn.dataset.id, btn.dataset.sqact === 'inc' ? 1 : -1);
    });
    $('scanOpenDetail').onclick = () => openDetail(found.id);
    $('scanQuickSellBtn').onclick = () => quickSellOne(found.id);
  } else {
    box.innerHTML = `
      <div class="match-banner not-found" style="margin:0">
        <small>NOT IN INVENTORY</small>
        <p style="margin:4px 0">No product matches barcode <span class="badge code">${esc(code)}</span></p>
        <button type="button" class="primary btn-sm" id="scanAddMissing">＋ Add Product with Barcode</button>
      </div>
    `;
    $('scanAddMissing').onclick = () => startAddWithBarcode(code);
  }
}

function quickSellOne(id) {
  const item = items.find(x => x.id === id);
  if (!item) return;
  if (Number(item.quantity) <= 0) return toast('Out of stock');
  item.quantity = Number(item.quantity) - 1;
  item.stockHistory = item.stockHistory || [];
  item.stockHistory.unshift({ date: new Date().toISOString(), delta: -1, after: item.quantity, note: 'Barcode quick sell' });
  recordTransaction({ type: 'sale', item, qty: 1, unitPrice: item.sellPrice, party: 'Walk-in (Scan)', date: todayISO() });
  saveAll();
  renderScanLookup(lastCode);
  toast(`Sold 1 × ${item.name}`);
}

function handleBarcodeCaptured(code) {
  lastCode = String(code || '').trim();
  if (!lastCode) return;
  $('scanResult').textContent = lastCode;
  $('useBarcode').disabled = false;

  if (scanMode === 'form') {
    $('barcode').value = lastCode;
    navigate('add');
    $('barcode').focus();
    toast('Barcode filled in form');
    return;
  }

  if (scanMode === 'sale') {
    const found = findByBarcode(lastCode);
    if (found) quickSellOne(found.id);
    else toast('Barcode not found in inventory');
    renderScanLookup(lastCode);
    return;
  }

  renderScanLookup(lastCode);
  const found = findByBarcode(lastCode);
  toast(found ? `Found: ${found.name}` : 'Barcode not in inventory');
}

$('manualBarcodeForm').onsubmit = e => {
  e.preventDefault();
  const code = $('manualBarcodeInput').value.trim();
  if (!code) return toast('Enter a barcode first');
  handleBarcodeCaptured(code);
};

async function startCam() {
  if (!('BarcodeDetector' in window)) {
    $('scanMessage').textContent = 'Built-in detector unavailable here. Use manual lookup below.';
    return;
  }
  try {
    const detector = new BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code']
    });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    $('video').srcObject = stream;
    await $('video').play();
    $('scanMessage').textContent = 'Point at a barcode';
    $('startScan').disabled = true;
    $('stopScan').disabled = false;

    const scan = async () => {
      if (!stream) return;
      try {
        const codes = await detector.detect($('video'));
        if (codes.length) {
          $('scanMessage').textContent = 'Barcode detected';
          stopCam();
          handleBarcodeCaptured(codes[0].rawValue);
          return;
        }
      } catch {}
      if (stream) timer = setTimeout(scan, 250);
    };
    scan();
  } catch (e) {
    $('scanMessage').textContent = 'Camera unavailable: ' + e.message;
  }
}

function stopCam() {
  clearTimeout(timer);
  timer = null;
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  $('video').srcObject = null;
  $('startScan').disabled = false;
  $('stopScan').disabled = true;
}

$('startScan').onclick = startCam;
$('stopScan').onclick = stopCam;
$('useBarcode').onclick = () => startAddWithBarcode(lastCode);

/* ---------- BACKUP & GOOGLE DRIVE ---------- */
function buildBackupPayload() {
  return {
    app: 'JOY STOCK MANAGER',
    version: 2,
    createdAt: new Date().toISOString(),
    items,
    transactions,
    categories: customCategories,
    suppliers
  };
}

$('downloadBackup').onclick = () => {
  const u = URL.createObjectURL(new Blob([JSON.stringify(buildBackupPayload(), null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = u;
  a.download = `joy-stock-backup-${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(u);
  toast('Backup downloaded');
};

$('restoreFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'JOY STOCK MANAGER' || !Array.isArray(d.items)) throw new Error('Invalid');
    const ok = await askConfirm('Restore Backup', `Restore ${d.items.length} products? This replaces current data.`, 'Restore');
    if (ok) {
      items = d.items;
      if (Array.isArray(d.transactions)) transactions = d.transactions;
      if (Array.isArray(d.categories)) customCategories = d.categories;
      if (Array.isArray(d.suppliers)) suppliers = d.suppliers;
      saveAll();
      toast('Backup restored');
    }
  } catch {
    toast('Invalid backup file');
  }
  e.target.value = '';
};

$('googleClientId').value = localStorage.getItem('joyGoogleClientId') || '';
$('googleClientId').onchange = () => localStorage.setItem('joyGoogleClientId', $('googleClientId').value.trim());

function driveStatus(s) { $('driveStatus').textContent = s; }

$('connectDrive').onclick = () => {
  const id = $('googleClientId').value.trim();
  if (!id) return driveStatus('Enter your Google OAuth Client ID first.');
  if (!window.google?.accounts?.oauth2) return driveStatus('Google sign-in is loading. Try again shortly.');
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: id,
    scope: 'https://www.googleapis.com/auth/drive.appdata',
    callback: r => {
      if (r.error) return driveStatus('Authorization failed: ' + r.error);
      token = r.access_token;
      $('driveBackup').disabled = false;
      driveStatus('Connected. Choose Back up now.');
    }
  });
  tokenClient.requestAccessToken({ prompt: 'consent' });
};

async function driveFetch(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + token, ...opt.headers } });
  if (!r.ok) throw Error(await r.text());
  return r.status === 204 ? null : r.json();
}

$('driveBackup').onclick = async () => {
  if (!token) return driveStatus('Connect Google Drive first.');
  try {
    driveStatus('Checking Drive backup…');
    const q = encodeURIComponent(`name='${DRIVE_FILE}' and 'appDataFolder' in parents and trashed=false`);
    const found = await driveFetch('https://www.googleapis.com/drive/v3/files?q=' + q + '&spaces=appDataFolder&fields=files(id,name)');
    const existing = found.files?.[0];
    const meta = { name: DRIVE_FILE, mimeType: 'application/json', ...(existing ? {} : { parents: ['appDataFolder'] }) };
    const boundary = 'joy_stock_boundary';
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(buildBackupPayload())}\r\n--${boundary}--`;
    const url = existing
      ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
    await driveFetch(url, { method: existing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
    driveStatus('Backup saved to Google Drive app data.');
    toast('Google Drive backup complete');
  } catch (e) {
    console.error(e);
    driveStatus('Backup failed. Check OAuth setup and internet connection.');
  }
};

/* ---------- RENDER ALL & INIT ---------- */
function renderAll() {
  updateDatalists();
  renderDashboard();
  renderProducts();
  renderSalesAndPurchases();
  renderCategories();
  renderSuppliers();
  renderReports();
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

resetForm();
renderAll();
