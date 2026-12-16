
 // ==UserScript==
 // @name         Personal Filter for Shopee ID
 // @namespace    local.shopee.seller.filter
 // @version      2.1.0
 // @description  Mark or hide products, sellers and excessive advertised discounts.
 // @match        https://shopee.co.id/*
 // @match        https://www.shopee.co.id/*
 // @run-at       document-idle
 // @noframes
 // @grant        GM_getValue
 // @grant        GM_setValue
 // @grant        GM_addValueChangeListener
 // @grant        GM_addStyle
 // ==/UserScript==

(() => {
  'use strict';

  // ==========================================
  // CONFIGURATION
  // ==========================================

  const CONFIG = {
    opacity: 0.4,
    scanDelay: 100,
    sellerColor: '#b42318',
    productColor: '#b45309',
    discountColor: '#6d28d9'
  };

  const KEYS = {
    seller: 'sellerFilter.entries.v1',
    product: 'sellerFilter.products.v2',
    sellerMode: 'sellerFilter.mode.v1',
    productMode: 'sellerFilter.productMode.v2',
    discount: 'sellerFilter.discount.v1'
  };

  const CARD = '.shopee-search-item-result__item';
  const MODES = ['mark', 'hide', 'off'];

  function readEntries(key) {
    const value = GM_getValue(key, {});
    return value && typeof value === 'object' &&
      !Array.isArray(value) ? value : {};
  }

  function readMode(key) {
    const value = GM_getValue(key, 'mark');
    return MODES.includes(value) ? value : 'mark';
  }

  let sellers = readEntries(KEYS.seller);
  let products = readEntries(KEYS.product);
  let sellerMode = readMode(KEYS.sellerMode);
  let productMode = readMode(KEYS.productMode);

  function normalizeLimit(value, max) {
    if (value === null || value === undefined ||
        String(value).trim() === '') return null;

    const n = Number(value);

    return Number.isFinite(n) && n >= 0 && n <= max
      ? n : null;
  }

  function readDiscountSettings() {
    const saved = GM_getValue(KEYS.discount, null);

    if (!saved || typeof saved !== 'object') {
      return {
        mode: 'mark',
        percent: 15,
        rupiah: null
      };
    }

    return {
      mode: MODES.includes(saved.mode)
        ? saved.mode : 'mark',
      percent: normalizeLimit(saved.percent, 100),
      rupiah: normalizeLimit(
        saved.rupiah, Number.MAX_SAFE_INTEGER
      )
    };
  }

  let discountSettings = readDiscountSettings();
  let editing = null;
  let timer = null;
  let lastURL = location.href;

  // ==========================================
  // SHOPEE ID DETECTION
  // ==========================================

  function parseURL(raw) {
    try {
      const u = new URL(raw, location.href);

      if (!['shopee.co.id', 'www.shopee.co.id']
        .includes(u.hostname)) return null;

      const p = u.pathname;

      let match =
        p.match(/-i\.(\d+)\.(\d+)\/?$/) ||
        p.match(/^\/product\/(\d+)\/(\d+)\/?$/);

      if (match) {
        return {
          shop: match[1],
          item: match[2],
          key: `${match[1]}.${match[2]}`
        };
      }

      match = p.match(/^\/shop\/(\d+)\/?$/);

      if (match) {
        return {
          shop: match[1],
          item: null,
          key: null
        };
      }

      if (p === '/find_similar_products') {
        const shop = u.searchParams.get('shopid');
        const item = u.searchParams.get('itemid');

        if (/^\d+$/.test(shop || '') &&
            /^\d+$/.test(item || '')) {
          return {
            shop,
            item,
            key: `${shop}.${item}`
          };
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  function parseManualID(raw, type) {
    raw = raw.trim();

    if (type === 'seller' && /^\d+$/.test(raw)) {
      return raw;
    }

    if (type === 'product' && /^\d+\.\d+$/.test(raw)) {
      return raw;
    }

    const ids = parseURL(raw);

    return type === 'seller'
      ? ids?.shop || null
      : ids?.key || null;
  }

  function getCardIDs(card) {
    for (const a of card.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');

      if (href.includes('find_similar_products')) continue;

      const ids = parseURL(href);

      if (ids?.key) return ids;
    }

    for (const a of card.querySelectorAll(
      'a[href*="find_similar_products"]'
    )) {
      const ids = parseURL(a.getAttribute('href'));

      if (ids?.key) return ids;
    }

    return null;
  }

  function getProductName(card) {
    const group = card.querySelector(
      '[aria-label^="Product card:"]'
    );

    if (group) {
      return group.getAttribute('aria-label')
        .replace(/^Product card:\s*/, '');
    }

    return card.querySelector('img[alt]')?.alt || '';
  }

  // ==========================================
  // DISCOUNT DETECTION
  // ==========================================

  function parseRupiah(text) {
    // Accept Indonesian rupiah prices.
    // Reject price ranges and voucher text.

    const m = text.trim().match(
      /^Rp\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,00)?$/i
    );

    if (!m) return null;

    const n = Number(m[1].replace(/\./g, ''));

    return Number.isSafeInteger(n) ? n : null;
  }

  function getCardDiscount(card) {
    // Inspect crossed-out original prices.

    for (const oldNode of card.querySelectorAll('.line-through')) {
      const original = parseRupiah(oldNode.textContent);

      if (original === null || original <= 0) continue;

      const row = Array.from(oldNode.parentElement.children);

      const currentNode = row.find(n =>
        n !== oldNode &&
        n.classList.contains('text-shopee-primary') &&
        parseRupiah(n.textContent) !== null
      );

      if (!currentNode) continue;

      const current = parseRupiah(currentNode.textContent);

      if (current >= original) continue;

      const amount = original - current;

      // Use the advertised percentage when available.
      const badge = row.map(n =>
        n.textContent.trim().match(/^[-−]\s*(\d{1,3})\s*%$/)
      ).find(m => m && Number(m[1]) <= 100);

      const percent = badge
        ? Number(badge[1])
        : amount / original * 100;

      return {
        percent,
        amount,
        original,
        current
      };
    }

    return null;
  }

  function discountExceeds(d) {
    if (!d) return false;

    const { percent, rupiah } = discountSettings;

    return (
      (percent !== null && d.percent > percent) ||
      (rupiah !== null && d.amount > rupiah)
    );
  }

  const rupiahText = n => 'Rp' + n.toLocaleString('id-ID');

  // ==========================================
  // HELPER FUNCTIONS
  // ==========================================

  function el(tag, cls, text) {
    const node = document.createElement(tag);

    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;

    return node;
  }

  function setText(node, text) {
    if (node.textContent !== text) {
      node.textContent = text;
    }
  }

  function button(text, action, cls = '') {
    const b = el('button', cls, text);
    b.type = 'button';

    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      action(e);
    });

    return b;
  }

  function field(label, input) {
    const wrapper = el('label', 'sf-field');

    wrapper.append(el('span', '', label), input);

    return wrapper;
  }

  function getDatabase(type) {
    return type === 'seller' ? sellers : products;
  }

  function getEntry(type, id) {
    if (!id) return null;

    const db = getDatabase(type);

    return Object.prototype.hasOwnProperty.call(db, id)
      ? db[id] : null;
  }

  function reloadDatabases() {
    sellers = readEntries(KEYS.seller);
    products = readEntries(KEYS.product);
  }

  function commit(type) {
    GM_setValue(KEYS[type], getDatabase(type));
    refreshList();
    scan();
  }

  // ==========================================
  // CSS
  // ==========================================

  GM_addStyle(`
    .sf-card {
      position: relative !important;
    }

    .sf-marked-seller {
      outline: 2px solid ${CONFIG.sellerColor} !important;
      outline-offset: -2px;
      border-radius: 6px;
    }

    .sf-marked-product:not(.sf-marked-seller) {
      outline: 2px solid ${CONFIG.productColor} !important;
      outline-offset: -2px;
      border-radius: 6px;
    }

    .sf-marked-discount:not(.sf-marked-seller):not(.sf-marked-product) {
      outline: 2px solid ${CONFIG.discountColor} !important;
      outline-offset: -2px;
      border-radius: 6px;
    }

    .sf-marked-seller > :not(.sf-card-control),
    .sf-marked-product > :not(.sf-card-control),
    .sf-marked-discount > :not(.sf-card-control) {
      opacity: ${CONFIG.opacity} !important;
      transition: opacity 0.15s ease;
    }

    .sf-hidden {
      display: none !important;
    }

    .sf-card-control {
      position: absolute;
      top: 5px;
      left: 5px;
      right: 5px;
      z-index: 12;
      font: 12px/1.35 Arial, sans-serif;
      pointer-events: none;
      box-sizing: border-box;
    }

    .sf-card-buttons {
      display: flex;
      justify-content: flex-end;
      gap: 4px;
      flex-wrap: wrap;
    }

    .sf-card-control button,
    #sf-root button {
      cursor: pointer;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      padding: 5px 8px;
      background: #fff;
      color: #253044;
      font: inherit;
      pointer-events: auto;
    }

    .sf-card-control button {
      font-size: 11px;
      box-shadow: 0 1px 4px #0003;
    }

    .sf-card-control .sf-active-seller {
      background: ${CONFIG.sellerColor};
      color: white;
      border-color: ${CONFIG.sellerColor};
    }

    .sf-card-control .sf-active-product {
      background: ${CONFIG.productColor};
      color: white;
      border-color: ${CONFIG.productColor};
    }

    .sf-note {
      display: block;
      margin-top: 4px;
      padding: 5px 7px;
      border: 1px solid;
      border-radius: 5px;
      text-align: left;
      width: 100%;
      box-sizing: border-box;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      overflow: visible;
      pointer-events: auto;
    }

    .sf-seller-note {
      background: #fff1f0;
      color: #8f1d17;
      border-color: #f0b4ae;
    }

    .sf-product-note {
      background: #fff4e5;
      color: #92400e;
      border-color: #efc78e;
    }

    .sf-discount-note {
      background: #f3e8ff;
      color: #581c87;
      border-color: #c4b5fd;
    }

    .sf-note[hidden],
    #sf-root [hidden] {
      display: none !important;
    }

    #sf-root {
      position: fixed;
      bottom: 16px;
      right: 16px;
      width: min(380px, calc(100vw - 32px));
      z-index: 2147483646;
      background: #fff;
      color: #172033;
      border: 1px solid #d5dce5;
      border-radius: 9px;
      box-shadow: 0 4px 22px #0003;
      padding: 12px;
      font: 13px/1.4 Arial, sans-serif;
      text-align: left;
      box-sizing: border-box;
    }

    #sf-root * {
      box-sizing: border-box;
    }

    #sf-root.sf-collapsed {
      width: auto;
      min-width: 0;
      padding: 8px 10px;
    }

    #sf-root.sf-collapsed > :not(.sf-bar) {
      display: none !important;
    }

    #sf-root.sf-collapsed > .sf-bar > button:not(.sf-collapse-button) {
      display: none !important;
    }

    #sf-root .sf-collapse-button {
      min-width: 28px;
      padding: 4px 7px;
      font-size: 11px;
      text-align: center;
    }

    #sf-root.sf-collapsed .sf-heading {
      margin-right: 8px;
    }

    #sf-root .sf-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    #sf-root .sf-heading {
      font-weight: bold;
      flex: 1;
    }

    #sf-root .sf-mode-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-top: 6px;
    }

    #sf-root button:hover {
      background: #f0f3f7;
    }

    #sf-root select,
    #sf-root input,
    #sf-root textarea {
      font: inherit;
      color: #172033;
      border: 1px solid #b9c3d0;
      border-radius: 5px;
      padding: 6px;
      background: white;
    }

    #sf-root input,
    #sf-root textarea {
      display: block;
      width: 100%;
    }

    #sf-root textarea {
      resize: vertical;
      min-height: 64px;
    }

    #sf-root .sf-field {
      display: block;
      margin: 7px 0;
    }

    #sf-root .sf-field span {
      display: block;
      margin-bottom: 3px;
      font-weight: 600;
    }

    #sf-root .sf-discount-limits {
      display: flex;
      gap: 8px;
    }

    #sf-root .sf-discount-limits > label {
      flex: 1;
      min-width: 0;
    }

    #sf-root .sf-details {
      margin-top: 8px;
      border-top: 1px solid #e2e8f0;
      padding-top: 8px;
      max-height: 60vh;
      overflow: auto;
    }

    #sf-root .sf-status {
      color: #596577;
      font-size: 12px;
      margin-top: 6px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    #sf-root .sf-entry {
      border-top: 1px solid #e2e8f0;
      padding: 8px 0;
      overflow-wrap: anywhere;
    }

    #sf-root .sf-entry p {
      white-space: pre-wrap;
      margin: 4px 0;
    }

    #sf-root .sf-list-heading {
      font-weight: bold;
      margin: 12px 0 6px;
      padding-bottom: 4px;
      border-bottom: 2px solid #e2e8f0;
    }

    #sf-root .sf-danger {
      color: #b42318;
    }

    #sf-root a {
      color: #24599a;
      text-decoration: underline;
    }

    #sf-root .sf-current {
      margin-top: 8px;
    }
  `);

  // ==========================================
  // MAIN PANEL
  // ==========================================

  const root = el('aside');
  root.id = 'sf-root';

  const bar = el('div', 'sf-bar');

  const heading = el(
    'span', 'sf-heading', 'Personal Filter for Shopee ID'
  );

  const toggle = button('Manage', () => {
    details.hidden = !details.hidden;

    setText(toggle, details.hidden ? 'Manage' : 'Close');
  });

  // Collapsible panel

  const COLLAPSE_KEY = 'sellerFilter.collapsed.v2';

  let collapsed = GM_getValue(COLLAPSE_KEY, false);

  const collapseButton = button('▼', () => {
    setCollapsed(!collapsed);
  });

  collapseButton.classList.add('sf-collapse-button');

  function setCollapsed(value) {
    collapsed = Boolean(value);

    root.classList.toggle('sf-collapsed', collapsed);

    setText(collapseButton, collapsed ? '▲' : '▼');

    collapseButton.title = collapsed
      ? 'Expand panel'
      : 'Minimise panel';

    collapseButton.setAttribute(
      'aria-expanded', String(!collapsed)
    );

    GM_setValue(COLLAPSE_KEY, collapsed);
  }

  bar.append(heading, toggle, collapseButton);

  setCollapsed(collapsed);

  // Seller and product filter controls

  function createModeSelector(type) {
    const select = el('select');

    for (const m of MODES) {
      const option = el(
        'option', '', m[0].toUpperCase() + m.slice(1)
      );

      option.value = m;
      select.append(option);
    }

    select.value = type === 'seller'
      ? sellerMode : productMode;

    select.addEventListener('change', () => {
      if (type === 'seller') {
        sellerMode = select.value;
        GM_setValue(KEYS.sellerMode, sellerMode);
      } else {
        productMode = select.value;
        GM_setValue(KEYS.productMode, productMode);
      }

      scan();
    });

    return select;
  }

  const sellerSelect = createModeSelector('seller');
  const productSelect = createModeSelector('product');

  const sellerRow = el('div', 'sf-mode-row');

  sellerRow.append(
    el('span', '', 'Seller filter'),
    sellerSelect
  );

  const productRow = el('div', 'sf-mode-row');

  productRow.append(
    el('span', '', 'Product filter'),
    productSelect
  );

  // ==========================================
  // DISCOUNT FILTER CONTROLS
  // ==========================================

  const discountSelect = el('select');

  for (const m of MODES) {
    const option = el(
      'option', '', m[0].toUpperCase() + m.slice(1)
    );

    option.value = m;
    discountSelect.append(option);
  }

  const discountRow = el('div', 'sf-mode-row');

  discountRow.append(
    el('span', '', 'Discount filter'),
    discountSelect
  );

  const percentInput = el('input');

  percentInput.type = 'number';
  percentInput.min = '0';
  percentInput.max = '100';
  percentInput.step = 'any';
  percentInput.placeholder = 'No limit';

  const rupiahInput = el('input');

  rupiahInput.type = 'number';
  rupiahInput.min = '0';
  rupiahInput.max = String(Number.MAX_SAFE_INTEGER);
  rupiahInput.step = '1';
  rupiahInput.placeholder = 'No limit';

  const discountLimits = el('div', 'sf-discount-limits');

  discountLimits.append(
    field('Max discount (%)', percentInput),
    field('Max discount (Rp)', rupiahInput)
  );

  const discountHelp = el(
    'div',
    'sf-status',
    'Exceed either limit to flag. Leave a limit blank to ignore it.'
  );

  function syncDiscountInputs() {
    discountSelect.value = discountSettings.mode;
    percentInput.value = discountSettings.percent ?? '';
    rupiahInput.value = discountSettings.rupiah ?? '';
  }

  function saveDiscountSettings() {
    if (!percentInput.checkValidity()) {
      percentInput.reportValidity();
      return;
    }

    if (!rupiahInput.checkValidity()) {
      rupiahInput.reportValidity();
      return;
    }

    discountSettings = {
      mode: discountSelect.value,
      percent: normalizeLimit(percentInput.value, 100),
      rupiah: normalizeLimit(
        rupiahInput.value,
        Number.MAX_SAFE_INTEGER
      )
    };

    GM_setValue(KEYS.discount, discountSettings);

    scan();
  }

  discountSelect.addEventListener(
    'change', saveDiscountSettings
  );

  percentInput.addEventListener(
    'change', saveDiscountSettings
  );

  rupiahInput.addEventListener(
    'change', saveDiscountSettings
  );

  syncDiscountInputs();

  const status = el('div', 'sf-status');

  // ==========================================
  // CURRENT PRODUCT / SHOP CONTROLS
  // ==========================================

  const current = el('div', 'sf-current');

  const currentButtons = el('div', 'sf-bar');

  const currentSeller = button('Flag this seller', () => {
    const ids = parseURL(location.href);

    if (ids?.shop) {
      openEditor('seller', ids.shop);
    }
  });

  const currentProduct = button('Flag this product', () => {
    const ids = parseURL(location.href);

    if (ids?.key) {
      openEditor(
        'product',
        ids.key,
        document.querySelector('h1')?.textContent?.trim() || ''
      );
    }
  });

  const currentSellerNote = el(
    'div', 'sf-note sf-seller-note'
  );

  const currentProductNote = el(
    'div', 'sf-note sf-product-note'
  );

  currentButtons.append(currentSeller, currentProduct);

  current.append(
    currentButtons,
    currentSellerNote,
    currentProductNote
  );

  current.hidden = true;

  // ==========================================
  // MANAGEMENT PANEL
  // ==========================================

  const details = el('div', 'sf-details');

  details.hidden = true;

  const addBar = el('div', 'sf-bar');

  addBar.append(
    button('+ Add seller', () => openEditor('seller')),
    button('+ Add product', () => openEditor('product'))
  );

  const editor = el('div');

  editor.hidden = true;

  const editorTitle = el('strong');

  const idInput = el('input');

  const nameInput = el('input');
  nameInput.maxLength = 300;

  const noteInput = el('textarea');
  noteInput.rows = 4;
  noteInput.maxLength = 3000;

  const error = el('div', 'sf-danger');

  const editorBar = el('div', 'sf-bar');

  editorBar.append(
    button('Save flag', () => {
      if (!editing) return;

      const type = editing.type;
      const id = parseManualID(idInput.value, type);

      if (!id) {
        setText(
          error,
          type === 'seller'
            ? 'Enter a shop ID or valid Shopee URL.'
            : 'Enter a product URL or SHOP_ID.ITEM_ID.'
        );

        return;
      }

      reloadDatabases();

      if (editing.id !== id && getEntry(type, id)) {
        if (!confirm('Replace this existing flag?')) return;
      }

      getDatabase(type)[id] = {
        name: nameInput.value.trim(),
        note: noteInput.value.trim(),
        updated: new Date().toISOString()
      };

      editing = null;
      editor.hidden = true;

      commit(type);
    }),

    button('Cancel', () => {
      editing = null;
      editor.hidden = true;
    })
  );

  editor.append(
    editorTitle,
    field('ID / Shopee URL', idInput),
    field('Name (optional)', nameInput),
    field('Private reason / notes', noteInput),
    error,
    editorBar
  );

  function openEditor(type, id = null, name = '') {
    setCollapsed(false);

    editing = { type, id };

    const entry = id ? getEntry(type, id) : null;

    setText(
      editorTitle,
      `${entry ? 'Edit' : 'Flag'} ${type}`
    );

    idInput.value = id || '';
    idInput.readOnly = Boolean(id);

    idInput.placeholder = type === 'seller'
      ? 'Shop ID or Shopee URL'
      : 'Product URL or SHOP_ID.ITEM_ID';

    nameInput.value = entry?.name || name;

    nameInput.placeholder = type === 'seller'
      ? 'Seller name'
      : 'Product name';

    noteInput.value = entry?.note || '';

    noteInput.placeholder = type === 'seller'
      ? 'e.g. Sells bubble wrap separately'
      : 'e.g. Does not have my size';

    setText(error, '');

    details.hidden = false;
    editor.hidden = false;

    setText(toggle, 'Close');

    editor.scrollIntoView({
      block: 'nearest'
    });

    (id ? noteInput : idInput).focus();
  }

  // ==========================================
  // SAVED FLAGS LIST
  // ==========================================

  const searchInput = el('input');

  searchInput.placeholder = 'Search saved flags...';
  searchInput.style.marginTop = '10px';

  searchInput.addEventListener('input', refreshList);

  const list = el('div');

  function refreshList() {
    list.replaceChildren();

    const query = searchInput.value.trim().toLowerCase();

    for (const type of ['seller', 'product']) {
      const database = getDatabase(type);

      const ids = Object.keys(database)
        .filter(id => type === 'seller'
          ? /^\d+$/.test(id)
          : /^\d+\.\d+$/.test(id))
        .sort((a, b) =>
          (database[b].updated || '')
            .localeCompare(database[a].updated || '')
        );

      const title = el(
        'div',
        'sf-list-heading',
        type === 'seller'
          ? `Flagged sellers (${ids.length})`
          : `Flagged products (${ids.length})`
      );

      title.style.color = type === 'seller'
        ? CONFIG.sellerColor
        : CONFIG.productColor;

      list.append(title);

      const filtered = ids.filter(id => {
        const entry = database[id];

        return [
          id,
          entry.name || '',
          entry.note || ''
        ].join(' ').toLowerCase().includes(query);
      });

      if (!filtered.length) {
        list.append(
          el('p', 'sf-status', 'No matching flags.')
        );

        continue;
      }

      for (const id of filtered) {
        const entry = database[id];

        const item = el('div', 'sf-entry');

        const name = el(
          'strong',
          '',
          entry.name ||
            `${type === 'seller' ? 'Shop' : 'Product'} ${id}`
        );

        const link = el('a', '', `ID: ${id}`);

        link.href = type === 'seller'
          ? `https://shopee.co.id/shop/${id}`
          : `https://shopee.co.id/product/${id.replace('.', '/')}`;

        link.target = '_blank';
        link.rel = 'noopener noreferrer';

        const actions = el('div', 'sf-bar');

        actions.append(
          button('Edit', () => openEditor(type, id)),

          button('Remove', () => {
            if (!confirm(
              `Remove this ${type} flag?`
            )) return;

            reloadDatabases();

            delete getDatabase(type)[id];

            if (editing?.type === type &&
                editing?.id === id) {
              editing = null;
              editor.hidden = true;
            }

            commit(type);
          }, 'sf-danger')
        );

        item.append(
          name,
          el('br'),
          link,
          el('p', '', entry.note || 'No note'),
          actions
        );

        list.append(item);
      }
    }
  }

  // ==========================================
  // BACKUP AND RESTORE
  // ==========================================

  const backupBar = el('div', 'sf-bar');

  backupBar.style.marginTop = '10px';

  const fileInput = el('input');

  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  fileInput.hidden = true;

  backupBar.append(
    button('Export JSON', () => {
      reloadDatabases();

      const backup = {
        version: 2,
        sellers,
        products,
        sellerMode,
        productMode
      };

      const blob = new Blob(
        [JSON.stringify(backup, null, 2)],
        { type: 'application/json' }
      );

      const url = URL.createObjectURL(blob);

      const a = el('a');

      a.href = url;
      a.download = 'shopee-personal-filter-v2.json';

      document.body.append(a);

      a.click();
      a.remove();

      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }),

    button('Import JSON', () => fileInput.click()),

    fileInput
  );

  function validateEntries(data, type) {
    if (!data || typeof data !== 'object' ||
        Array.isArray(data)) {
      throw new Error(`Invalid ${type} database.`);
    }

    const validated = {};

    const pattern = type === 'seller'
      ? /^\d+$/
      : /^\d+\.\d+$/;

    for (const [id, entry] of Object.entries(data)) {
      if (!pattern.test(id) ||
          !entry ||
          typeof entry.name !== 'string' ||
          typeof entry.note !== 'string') {
        throw new Error(`Invalid ${type} entry: ${id}`);
      }

      validated[id] = {
        name: entry.name.slice(0, 300),
        note: entry.note.slice(0, 3000),
        updated: typeof entry.updated === 'string'
          ? entry.updated : ''
      };
    }

    return validated;
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];

    if (!file) return;

    try {
      if (file.size > 5_000_000) {
        throw new Error('Backup is too large.');
      }

      const data = JSON.parse(await file.text());

      if (![1, 2].includes(data.version)) {
        throw new Error('Unsupported backup version.');
      }

      const incomingSellers = validateEntries(
        data.sellers, 'seller'
      );

      const incomingProducts = data.version === 2
        ? validateEntries(data.products || {}, 'product')
        : {};

      if (!confirm(
        `Import ${Object.keys(incomingSellers).length} sellers and ` +
        `${Object.keys(incomingProducts).length} products?\n\n` +
        'Existing flags with matching IDs will be replaced.'
      )) return;

      reloadDatabases();

      sellers = {
        ...sellers,
        ...incomingSellers
      };

      products = {
        ...products,
        ...incomingProducts
      };

      GM_setValue(KEYS.seller, sellers);
      GM_setValue(KEYS.product, products);

      refreshList();
      scan();

      alert('Flags imported successfully.');

    } catch (e) {
      alert('Import failed: ' + e.message);

    } finally {
      fileInput.value = '';
    }
  });

  details.append(
    addBar,
    editor,
    searchInput,
    list,
    backupBar
  );

  root.append(
    bar,
    sellerRow,
    productRow,
    discountRow,
    discountLimits,
    discountHelp,
    status,
    current,
    details
  );

  document.body.append(root);

  // ==========================================
  // PRODUCT CARD CONTROLS
  // ==========================================

  function updateNote(node, entry, visible, label) {
    const text = entry
      ? [
          label,
          entry.name || '',
          entry.note || ''
        ].filter(Boolean).join('\n')
      : '';

    setText(node, text);

    node.hidden = !visible;
  }

  function addControl(card, ids, discount, markDiscount) {
    let ctl = card.querySelector(
      ':scope > .sf-card-control'
    );

    if (!ctl) {
      ctl = el('div', 'sf-card-control');

      const buttons = el('div', 'sf-card-buttons');

      const sellerButton = button('Flag seller', () => {
        openEditor('seller', ctl.dataset.shop);
      }, 'sf-seller-button');

      const productButton = button('Flag product', () => {
        openEditor(
          'product',
          ctl.dataset.product,
          getProductName(card)
        );
      }, 'sf-product-button');

      const sellerNote = el(
        'div', 'sf-note sf-seller-note'
      );

      const productNote = el(
        'div', 'sf-note sf-product-note'
      );

      const discountNote = el(
        'div', 'sf-note sf-discount-note'
      );

      discountNote.hidden = true;

      buttons.append(sellerButton, productButton);

      ctl.append(
        buttons,
        sellerNote,
        productNote,
        discountNote
      );

      ctl.addEventListener('click', e => {
        e.stopPropagation();
      });

      card.append(ctl);
    }

    ctl.dataset.shop = ids.shop;
    ctl.dataset.product = ids.key;

    const seller = getEntry('seller', ids.shop);
    const product = getEntry('product', ids.key);

    const sellerButton = ctl.querySelector(
      '.sf-seller-button'
    );

    const productButton = ctl.querySelector(
      '.sf-product-button'
    );

    setText(
      sellerButton,
      seller ? 'Edit seller' : 'Flag seller'
    );

    setText(
      productButton,
      product ? 'Edit product' : 'Flag product'
    );

    sellerButton.classList.toggle(
      'sf-active-seller',
      Boolean(seller && sellerMode !== 'off')
    );

    productButton.classList.toggle(
      'sf-active-product',
      Boolean(product && productMode !== 'off')
    );

    updateNote(
      ctl.querySelector('.sf-seller-note'),
      seller,
      Boolean(seller && sellerMode === 'mark'),
      'Seller flagged'
    );

    updateNote(
      ctl.querySelector('.sf-product-note'),
      product,
      Boolean(product && productMode === 'mark'),
      'Product flagged'
    );

    const discountNote = ctl.querySelector(
      '.sf-discount-note'
    );

    setText(
      discountNote,
      markDiscount && discount
        ? `Discount exceeds limit: ${Number(discount.percent.toFixed(2))}% (${rupiahText(discount.amount)})`
        : ''
    );

    discountNote.hidden = !markDiscount;
  }

  // ==========================================
  // APPLY FILTERS
  // ==========================================

  function scan() {
    if (!root.isConnected && document.body) {
      document.body.append(root);
    }

    let total = 0;
    let sellerMatches = 0;
    let productMatches = 0;
    let discountMatches = 0;
    let hidden = 0;
    let marked = 0;

    for (const card of document.querySelectorAll(CARD)) {
      const ids = getCardIDs(card);

      const seller = ids
        ? getEntry('seller', ids.shop)
        : null;

      const product = ids
        ? getEntry('product', ids.key)
        : null;

      const discount = ids && discountSettings.mode !== 'off'
        ? getCardDiscount(card)
        : null;

      const overLimit = discountExceeds(discount);

      const markDiscount =
        overLimit && discountSettings.mode === 'mark';

      const hideCard = Boolean(
        (seller && sellerMode === 'hide') ||
        (product && productMode === 'hide') ||
        (overLimit && discountSettings.mode === 'hide')
      );

      const markSeller = Boolean(
        seller && sellerMode === 'mark'
      );

      const markProduct = Boolean(
        product && productMode === 'mark'
      );

      card.classList.toggle(
        'sf-card', Boolean(ids)
      );

      card.classList.toggle(
        'sf-marked-seller', markSeller
      );

      card.classList.toggle(
        'sf-marked-product', markProduct
      );

      card.classList.toggle(
        'sf-marked-discount', markDiscount
      );

      card.classList.toggle(
        'sf-hidden', hideCard
      );

      if (!ids) {
        card.querySelector(
          ':scope > .sf-card-control'
        )?.remove();

        continue;
      }

      total++;

      if (seller) sellerMatches++;
      if (product) productMatches++;
      if (overLimit) discountMatches++;

      if (hideCard) {
        hidden++;
      } else if (
        markSeller || markProduct || markDiscount
      ) {
        marked++;
      }

      addControl(card, ids, discount, markDiscount);
    }

    setText(
      status,
      `${Object.keys(sellers).length} saved sellers · ` +
      `${Object.keys(products).length} saved products\n` +
      `${total} detected cards · ${marked} marked · ${hidden} hidden\n` +
      `${sellerMatches} seller matches · ${productMatches} product matches\n` +
      `${discountMatches} discount matches${discountSettings.mode === 'off' ? ' (off)' : ''}`
    );

    // Update controls on product and shop pages.

    const ids = parseURL(location.href);

    const seller = ids
      ? getEntry('seller', ids.shop)
      : null;

    const product = ids
      ? getEntry('product', ids.key)
      : null;

    current.hidden = !ids?.shop;
    currentProduct.hidden = !ids?.key;

    setText(
      currentSeller,
      seller ? 'Edit seller flag' : 'Flag this seller'
    );

    setText(
      currentProduct,
      product ? 'Edit product flag' : 'Flag this product'
    );

    updateNote(
      currentSellerNote,
      seller,
      Boolean(seller && sellerMode !== 'off'),
      'This seller is flagged'
    );

    updateNote(
      currentProductNote,
      product,
      Boolean(product && productMode !== 'off'),
      'This product is flagged'
    );
  }

  // ==========================================
  // DYNAMIC PAGE UPDATES
  // ==========================================

  function schedule() {
    if (timer !== null) return;

    timer = setTimeout(() => {
      timer = null;
      scan();
    }, CONFIG.scanDelay);
  }

  new MutationObserver(schedule).observe(
    document.documentElement,
    {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href']
    }
  );

  window.addEventListener('popstate', schedule);

  setInterval(() => {
    if (location.href !== lastURL) {
      lastURL = location.href;
      schedule();
    }
  }, 800);

  // ==========================================
  // CROSS-TAB SYNCHRONISATION
  // ==========================================

  GM_addValueChangeListener(
    KEYS.seller,
    (_key, _old, _value, remote) => {
      if (!remote) return;

      sellers = readEntries(KEYS.seller);

      refreshList();
      scan();
    }
  );

  GM_addValueChangeListener(
    KEYS.product,
    (_key, _old, _value, remote) => {
      if (!remote) return;

      products = readEntries(KEYS.product);

      refreshList();
      scan();
    }
  );

  GM_addValueChangeListener(
    KEYS.sellerMode,
    (_key, _old, value, remote) => {
      if (!remote || !MODES.includes(value)) return;

      sellerMode = value;
      sellerSelect.value = value;

      scan();
    }
  );

  GM_addValueChangeListener(
    KEYS.productMode,
    (_key, _old, value, remote) => {
      if (!remote || !MODES.includes(value)) return;

      productMode = value;
      productSelect.value = value;

      scan();
    }
  );

  GM_addValueChangeListener(
    KEYS.discount,
    (_key, _old, _value, remote) => {
      if (!remote) return;

      discountSettings = readDiscountSettings();

      syncDiscountInputs();
      scan();
    }
  );

  // ==========================================
  // INITIALISE
  // ==========================================

  refreshList();
  scan();

})();
