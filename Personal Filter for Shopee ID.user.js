// ==UserScript==
// @name         Personal Filter for Shopee ID
// @namespace    local.shopee.seller.filter
// @version      2.2.0
// @description  Mark or hide products, sellers, keywords and excessive advertised discounts.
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
    discountColor: '#6d28d9',
    keywordColor: '#0369a1'
  };

  const KEYS = {
    seller: 'sellerFilter.entries.v1',
    product: 'sellerFilter.products.v2',
    sellerMode: 'sellerFilter.mode.v1',
    productMode: 'sellerFilter.productMode.v2',
    discount: 'sellerFilter.discount.v1',
    keyword: 'sellerFilter.keywords.v1',
    collapsed: 'sellerFilter.collapsed.v2'
  };

  const CARD = '.shopee-search-item-result__item';
  const MODES = ['mark', 'hide', 'off'];

  function readEntries(key) {
    const value = GM_getValue(key, {});

    return value &&
      typeof value === 'object' &&
      !Array.isArray(value)
      ? value : {};
  }

  function readMode(key) {
    const value = GM_getValue(key, 'mark');

    return MODES.includes(value)
      ? value : 'mark';
  }

  let sellers = readEntries(KEYS.seller);
  let products = readEntries(KEYS.product);

  let sellerMode = readMode(KEYS.sellerMode);
  let productMode = readMode(KEYS.productMode);

  function normalizeLimit(value, max) {
    if (
      value === null ||
      value === undefined ||
      String(value).trim() === ''
    ) return null;

    const n = Number(value);

    return Number.isFinite(n) &&
      n >= 0 &&
      n <= max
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

      percent: normalizeLimit(
        saved.percent, 100
      ),

      rupiah: normalizeLimit(
        saved.rupiah, Number.MAX_SAFE_INTEGER
      )
    };
  }

  function normalizeKeyword(value) {
    return String(value)
      .normalize('NFKC')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  function normalizeKeywords(values) {
    if (!Array.isArray(values)) return [];

    return [...new Set(
      values
        .filter(value => typeof value === 'string')
        .map(normalizeKeyword)
        .filter(Boolean)
    )];
  }

  function normalizeKeywordSettings(saved) {
    return {
      mode: MODES.includes(saved?.mode)
        ? saved.mode : 'mark',

      keywords: normalizeKeywords(saved?.keywords)
    };
  }

  function readKeywordSettings() {
    return normalizeKeywordSettings(
      GM_getValue(KEYS.keyword, {})
    );
  }

  let discountSettings = readDiscountSettings();
  let keywordSettings = readKeywordSettings();

  let editing = null;
  let timer = null;
  let lastURL = location.href;

  // ==========================================
  // SHOPEE ID DETECTION
  // ==========================================

  function parseURL(raw) {
    try {
      const u = new URL(raw, location.href);

      if (![
        'shopee.co.id',
        'www.shopee.co.id'
      ].includes(u.hostname)) return null;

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

        if (
          /^\d+$/.test(shop || '') &&
          /^\d+$/.test(item || '')
        ) {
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

    if (
      type === 'seller' &&
      /^\d+$/.test(raw)
    ) {
      return raw;
    }

    if (
      type === 'product' &&
      /^\d+\.\d+$/.test(raw)
    ) {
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

      if (href.includes('find_similar_products')) {
        continue;
      }

      const ids = parseURL(href);

      if (ids?.key) return ids;
    }

    for (const a of card.querySelectorAll(
      'a[href*="find_similar_products"]'
    )) {
      const ids = parseURL(
        a.getAttribute('href')
      );

      if (ids?.key) return ids;
    }

    return null;
  }

  function getProductName(card) {
    const group = card.querySelector(
      '[aria-label^="Product card:"]'
    );

    if (group) {
      return group
        .getAttribute('aria-label')
        .replace(/^Product card:\s*/, '');
    }

    return card.querySelector('img[alt]')?.alt || '';
  }

  // ==========================================
  // KEYWORD DETECTION
  // ==========================================

  function getKeywordMatches(card) {
    if (keywordSettings.mode === 'off') {
      return [];
    }

    if (!keywordSettings.keywords.length) {
      return [];
    }

    const name = normalizeKeyword(
      getProductName(card)
    );

    if (!name) return [];

    return keywordSettings.keywords.filter(
      keyword => name.includes(keyword)
    );
  }

  // ==========================================
  // DISCOUNT DETECTION
  // ==========================================

  function parseRupiah(text) {
    const m = text.trim().match(
      /^Rp\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,00)?$/i
    );

    if (!m) return null;

    const n = Number(
      m[1].replace(/\./g, '')
    );

    return Number.isSafeInteger(n)
      ? n : null;
  }

  function getCardDiscount(card) {
    for (const oldNode of card.querySelectorAll(
      '.line-through'
    )) {
      const original = parseRupiah(
        oldNode.textContent
      );

      if (original === null || original <= 0) {
        continue;
      }

      const row = Array.from(
        oldNode.parentElement.children
      );

      const currentNode = row.find(n =>
        n !== oldNode &&
        n.classList.contains('text-shopee-primary') &&
        parseRupiah(n.textContent) !== null
      );

      if (!currentNode) continue;

      const current = parseRupiah(
        currentNode.textContent
      );

      if (current >= original) continue;

      const amount = original - current;

      const badge = row.map(n =>
        n.textContent.trim().match(
          /^[-−]\s*(\d{1,3})\s*%$/
        )
      ).find(m =>
        m && Number(m[1]) <= 100
      );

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

  const rupiahText = n =>
    'Rp' + n.toLocaleString('id-ID');

  // ==========================================
  // HELPER FUNCTIONS
  // ==========================================

  function el(tag, cls, text) {
    const node = document.createElement(tag);

    if (cls) node.className = cls;

    if (text !== undefined) {
      node.textContent = text;
    }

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

    wrapper.append(
      el('span', '', label),
      input
    );

    return wrapper;
  }

  function getDatabase(type) {
    return type === 'seller'
      ? sellers : products;
  }

  function getEntry(type, id) {
    if (!id) return null;

    const db = getDatabase(type);

    return Object.prototype.hasOwnProperty.call(
      db, id
    ) ? db[id] : null;
  }

  function reloadDatabases() {
    sellers = readEntries(KEYS.seller);
    products = readEntries(KEYS.product);
  }

  function commit(type) {
    GM_setValue(
      KEYS[type],
      getDatabase(type)
    );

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

    .sf-marked-keyword:not(.sf-marked-seller):not(.sf-marked-product):not(.sf-marked-discount) {
      outline: 2px solid ${CONFIG.keywordColor} !important;
      outline-offset: -2px;
      border-radius: 6px;
    }

    .sf-marked-seller > :not(.sf-card-control),
    .sf-marked-product > :not(.sf-card-control),
    .sf-marked-discount > :not(.sf-card-control),
    .sf-marked-keyword > :not(.sf-card-control) {
      opacity: ${CONFIG.opacity} !important;
      transition: opacity 0.15s ease;
    }

    .sf-hidden {
      display: none !important;
    }

    /* Move flagged cards to the bottom */
    .shopee-search-item-result__items
    > .shopee-search-item-result__item:is(
      .sf-marked-seller,
      .sf-marked-product,
      .sf-marked-discount,
      .sf-marked-keyword
    ) {
      order: 9999 !important;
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

    .sf-keyword-note {
      background: #e0f2fe;
      color: #075985;
      border-color: #7dd3fc;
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
      max-height: calc(100vh - 32px);
      overflow-y: auto;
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

    #sf-root .sf-fold {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
    }

    #sf-root .sf-fold > summary {
      display: list-item;
      cursor: pointer;
      user-select: none;
      font-weight: bold;
      padding: 4px 0;
    }

    #sf-root .sf-fold > summary:hover {
      color: #24599a;
    }

    #sf-root .sf-keyword-input {
      min-height: 80px;
      margin-top: 6px;
    }

    #sf-root .sf-keyword-summary {
      color: ${CONFIG.keywordColor};
    }

    #sf-root .sf-saved-list {
      max-height: 40vh;
      overflow-y: auto;
    }
  `);

  // ==========================================
  // MAIN PANEL
  // ==========================================

  const root = el('aside');

  root.id = 'sf-root';

  const bar = el('div', 'sf-bar');

  const heading = el(
    'span',
    'sf-heading',
    'Personal Filter for Shopee ID'
  );

  const details = el('div', 'sf-details');

  details.hidden = true;

  const toggle = button('Manage', () => {
    details.hidden = !details.hidden;

    setText(
      toggle,
      details.hidden ? 'Manage' : 'Close'
    );
  });

  let collapsed = GM_getValue(
    KEYS.collapsed, false
  );

  const collapseButton = button('▼', () => {
    setCollapsed(!collapsed);
  }, 'sf-collapse-button');

  function setCollapsed(value) {
    collapsed = Boolean(value);

    root.classList.toggle(
      'sf-collapsed', collapsed
    );

    setText(
      collapseButton,
      collapsed ? '▲' : '▼'
    );

    collapseButton.title = collapsed
      ? 'Expand panel'
      : 'Minimise panel';

    collapseButton.setAttribute(
      'aria-expanded',
      String(!collapsed)
    );

    GM_setValue(
      KEYS.collapsed, collapsed
    );
  }

  bar.append(
    heading,
    toggle,
    collapseButton
  );

  setCollapsed(collapsed);

  // ==========================================
  // MODE SELECTORS
  // ==========================================

  function createModeSelector(value, onChange) {
    const select = el('select');

    for (const m of MODES) {
      const option = el(
        'option',
        '',
        m[0].toUpperCase() + m.slice(1)
      );

      option.value = m;

      select.append(option);
    }

    select.value = value;

    select.addEventListener('change', () => {
      onChange(select.value);
    });

    return select;
  }

  function createModeRow(label, select) {
    const row = el('div', 'sf-mode-row');

    row.append(
      el('span', '', label),
      select
    );

    return row;
  }

  const sellerSelect = createModeSelector(
    sellerMode,
    value => {
      sellerMode = value;

      GM_setValue(
        KEYS.sellerMode, sellerMode
      );

      scan();
    }
  );

  const productSelect = createModeSelector(
    productMode,
    value => {
      productMode = value;

      GM_setValue(
        KEYS.productMode, productMode
      );

      scan();
    }
  );

  const sellerRow = createModeRow(
    'Seller filter', sellerSelect
  );

  const productRow = createModeRow(
    'Product filter', productSelect
  );

  // ==========================================
  // DISCOUNT FILTER CONTROLS
  // ==========================================

  const discountSelect = createModeSelector(
    discountSettings.mode,
    saveDiscountSettings
  );

  const discountRow = createModeRow(
    'Discount filter', discountSelect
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

  const discountLimits = el(
    'div', 'sf-discount-limits'
  );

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

      percent: normalizeLimit(
        percentInput.value, 100
      ),

      rupiah: normalizeLimit(
        rupiahInput.value,
        Number.MAX_SAFE_INTEGER
      )
    };

    GM_setValue(
      KEYS.discount,
      discountSettings
    );

    scan();
  }

  percentInput.addEventListener(
    'change', saveDiscountSettings
  );

  rupiahInput.addEventListener(
    'change', saveDiscountSettings
  );

  syncDiscountInputs();

  // ==========================================
  // KEYWORD FILTER CONTROLS
  // ==========================================

  const keywordSelect = createModeSelector(
    keywordSettings.mode,
    value => {
      keywordSettings = {
        ...keywordSettings,
        mode: value
      };

      GM_setValue(
        KEYS.keyword,
        keywordSettings
      );

      scan();
    }
  );

  const keywordRow = createModeRow(
    'Keyword filter', keywordSelect
  );

  const keywordEditor = el(
    'details', 'sf-fold'
  );

  keywordEditor.open = false;

  const keywordSummary = el(
    'summary',
    'sf-keyword-summary',
    'Edit keywords'
  );

  const keywordInput = el(
    'textarea', 'sf-keyword-input'
  );

  keywordInput.rows = 4;

  keywordInput.placeholder =
    'casing\nstrap only\ntempered glass';

  const keywordHelp = el(
    'div',
    'sf-status',
    'One keyword or phrase per line. ' +
    'Matches any part of the product title, ' +
    'regardless of capitalisation.'
  );

  function syncKeywordInputs() {
    keywordSelect.value = keywordSettings.mode;

    keywordInput.value =
      keywordSettings.keywords.join('\n');

    setText(
      keywordSummary,
      `Edit keywords (${keywordSettings.keywords.length})`
    );
  }

  function saveKeywords() {
    keywordSettings = {
      mode: keywordSelect.value,

      keywords: normalizeKeywords(
        keywordInput.value.split(/\r?\n/)
      )
    };

    GM_setValue(
      KEYS.keyword,
      keywordSettings
    );

    syncKeywordInputs();
    scan();
  }

  const keywordButtons = el('div', 'sf-bar');

  keywordButtons.style.marginTop = '6px';

  keywordButtons.append(
    button('Save keywords', saveKeywords),

    button('Clear keywords', () => {
      if (!confirm(
        'Remove all saved keywords?'
      )) return;

      keywordInput.value = '';

      saveKeywords();
    }, 'sf-danger')
  );

  keywordEditor.append(
    keywordSummary,
    keywordInput,
    keywordHelp,
    keywordButtons
  );

  syncKeywordInputs();

  const status = el('div', 'sf-status');

  // ==========================================
  // CURRENT PRODUCT / SHOP CONTROLS
  // ==========================================

  const current = el('div', 'sf-current');

  const currentButtons = el(
    'div', 'sf-bar'
  );

  const currentSeller = button(
    'Flag this seller',
    () => {
      const ids = parseURL(location.href);

      if (ids?.shop) {
        openEditor('seller', ids.shop);
      }
    }
  );

  const currentProduct = button(
    'Flag this product',
    () => {
      const ids = parseURL(location.href);

      if (ids?.key) {
        openEditor(
          'product',
          ids.key,
          document.querySelector('h1')
            ?.textContent?.trim() || ''
        );
      }
    }
  );

  const currentSellerNote = el(
    'div', 'sf-note sf-seller-note'
  );

  const currentProductNote = el(
    'div', 'sf-note sf-product-note'
  );

  currentButtons.append(
    currentSeller,
    currentProduct
  );

  current.append(
    currentButtons,
    currentSellerNote,
    currentProductNote
  );

  current.hidden = true;

  // ==========================================
  // MANAGEMENT PANEL
  // ==========================================

  const addBar = el('div', 'sf-bar');

  addBar.append(
    button('+ Add seller', () => {
      openEditor('seller');
    }),

    button('+ Add product', () => {
      openEditor('product');
    })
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

      const id = parseManualID(
        idInput.value, type
      );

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

      if (
        editing.id !== id &&
        getEntry(type, id)
      ) {
        if (!confirm(
          'Replace this existing flag?'
        )) return;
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

    const entry = id
      ? getEntry(type, id)
      : null;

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
  // COLLAPSIBLE SAVED FLAGS LIST
  // ==========================================

  const savedFlags = el(
    'details', 'sf-fold'
  );

  // Collapsed by default on every page load.

  savedFlags.open = false;

  const savedFlagsSummary = el(
    'summary', '', 'Saved flags'
  );

  const searchInput = el('input');

  searchInput.placeholder =
    'Search saved flags...';

  searchInput.style.marginTop = '6px';

  searchInput.addEventListener(
    'input', refreshList
  );

  const list = el('div', 'sf-saved-list');

  savedFlags.append(
    savedFlagsSummary,
    searchInput,
    list
  );

  function refreshList() {
    list.replaceChildren();

    const sellerCount = Object.keys(sellers).length;
    const productCount = Object.keys(products).length;

    setText(
      savedFlagsSummary,
      `Saved flags (${sellerCount + productCount})`
    );

    const query = searchInput.value
      .trim()
      .toLowerCase();

    for (const type of ['seller', 'product']) {
      const database = getDatabase(type);

      const ids = Object.keys(database)
        .filter(id =>
          type === 'seller'
            ? /^\d+$/.test(id)
            : /^\d+\.\d+$/.test(id)
        )
        .sort((a, b) =>
          (database[b].updated || '')
            .localeCompare(
              database[a].updated || ''
            )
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
        ]
          .join(' ')
          .toLowerCase()
          .includes(query);
      });

      if (!filtered.length) {
        list.append(
          el(
            'p',
            'sf-status',
            'No matching flags.'
          )
        );

        continue;
      }

      for (const id of filtered) {
        const entry = database[id];

        const item = el(
          'div', 'sf-entry'
        );

        const name = el(
          'strong',
          '',
          entry.name ||
            `${type === 'seller' ? 'Shop' : 'Product'} ${id}`
        );

        const link = el(
          'a', '', `ID: ${id}`
        );

        link.href = type === 'seller'
          ? `https://shopee.co.id/shop/${id}`
          : `https://shopee.co.id/product/${id.replace('.', '/')}`;

        link.target = '_blank';
        link.rel = 'noopener noreferrer';

        const actions = el(
          'div', 'sf-bar'
        );

        actions.append(
          button('Edit', () => {
            openEditor(type, id);
          }),

          button('Remove', () => {
            if (!confirm(
              `Remove this ${type} flag?`
            )) return;

            reloadDatabases();

            delete getDatabase(type)[id];

            if (
              editing?.type === type &&
              editing?.id === id
            ) {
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
        productMode,
        discountSettings: readDiscountSettings(),
        keywordSettings: readKeywordSettings()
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

      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    }),

    button('Import JSON', () => {
      fileInput.click();
    }),

    fileInput
  );

  function validateEntries(data, type) {
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data)
    ) {
      throw new Error(
        `Invalid ${type} database.`
      );
    }

    const validated = {};

    const pattern = type === 'seller'
      ? /^\d+$/
      : /^\d+\.\d+$/;

    for (const [id, entry] of Object.entries(data)) {
      if (
        !pattern.test(id) ||
        !entry ||
        typeof entry.name !== 'string' ||
        typeof entry.note !== 'string'
      ) {
        throw new Error(
          `Invalid ${type} entry: ${id}`
        );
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
        throw new Error(
          'Backup is too large.'
        );
      }

      const data = JSON.parse(
        await file.text()
      );

      if (![1, 2].includes(data.version)) {
        throw new Error(
          'Unsupported backup version.'
        );
      }

      const incomingSellers = validateEntries(
        data.sellers, 'seller'
      );

      const incomingProducts = data.version === 2
        ? validateEntries(
            data.products || {}, 'product'
          )
        : {};

      const hasKeywords = Array.isArray(
        data.keywordSettings?.keywords
      );

      const incomingKeywords = hasKeywords
        ? normalizeKeywords(
            data.keywordSettings.keywords
          )
        : [];

      if (!confirm(
        `Import ${Object.keys(incomingSellers).length} sellers, ` +
        `${Object.keys(incomingProducts).length} products` +
        `${hasKeywords ? ` and ${incomingKeywords.length} keywords` : ''}?\n\n` +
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

      if (hasKeywords) {
        const replace = confirm(
          'Replace existing keyword settings with those from the backup?\n\n' +
          'OK: Replace keywords and mode.\n' +
          'Cancel: Merge keywords and retain current mode.'
        );

        if (replace) {
          keywordSettings = normalizeKeywordSettings(
            data.keywordSettings
          );

        } else {
          keywordSettings = {
            ...keywordSettings,

            keywords: normalizeKeywords([
              ...keywordSettings.keywords,
              ...incomingKeywords
            ])
          };
        }

        GM_setValue(
          KEYS.keyword,
          keywordSettings
        );

        syncKeywordInputs();
      }

      if (confirm(
        'Also restore filter modes and discount settings, if available?'
      )) {
        if (MODES.includes(data.sellerMode)) {
          sellerMode = data.sellerMode;

          GM_setValue(
            KEYS.sellerMode, sellerMode
          );

          sellerSelect.value = sellerMode;
        }

        if (MODES.includes(data.productMode)) {
          productMode = data.productMode;

          GM_setValue(
            KEYS.productMode, productMode
          );

          productSelect.value = productMode;
        }

        if (
          data.discountSettings &&
          typeof data.discountSettings === 'object'
        ) {
          GM_setValue(
            KEYS.discount,
            data.discountSettings
          );

          discountSettings = readDiscountSettings();

          syncDiscountInputs();
        }
      }

      refreshList();
      scan();

      alert('Flags imported successfully.');

    } catch (e) {
      alert('Import failed: ' + e.message);

    } finally {
      fileInput.value = '';
    }
  });

  // ==========================================
  // ASSEMBLE CONTROL PANEL
  // ==========================================

  details.append(
    addBar,
    editor,
    savedFlags,
    backupBar
  );

  root.append(
    bar,
    sellerRow,
    productRow,
    discountRow,
    discountLimits,
    discountHelp,
    keywordRow,
    keywordEditor,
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

  function addControl(
    card,
    ids,
    discount,
    markDiscount,
    matchedKeywords,
    markKeyword
  ) {
    let ctl = card.querySelector(
      ':scope > .sf-card-control'
    );

    if (!ctl) {
      ctl = el('div', 'sf-card-control');

      const buttons = el(
        'div', 'sf-card-buttons'
      );

      const sellerButton = button(
        'Flag seller',
        () => {
          openEditor(
            'seller',
            ctl.dataset.shop
          );
        },
        'sf-seller-button'
      );

      const productButton = button(
        'Flag product',
        () => {
          openEditor(
            'product',
            ctl.dataset.product,
            getProductName(card)
          );
        },
        'sf-product-button'
      );

      const sellerNote = el(
        'div', 'sf-note sf-seller-note'
      );

      const productNote = el(
        'div', 'sf-note sf-product-note'
      );

      const discountNote = el(
        'div', 'sf-note sf-discount-note'
      );

      const keywordNote = el(
        'div', 'sf-note sf-keyword-note'
      );

      sellerNote.hidden = true;
      productNote.hidden = true;
      discountNote.hidden = true;
      keywordNote.hidden = true;

      buttons.append(
        sellerButton,
        productButton
      );

      ctl.append(
        buttons,
        sellerNote,
        productNote,
        discountNote,
        keywordNote
      );

      ctl.addEventListener('click', e => {
        e.stopPropagation();
      });

      card.append(ctl);
    }

    ctl.dataset.shop = ids.shop;
    ctl.dataset.product = ids.key;

    const seller = getEntry(
      'seller', ids.shop
    );

    const product = getEntry(
      'product', ids.key
    );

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
      Boolean(
        seller && sellerMode !== 'off'
      )
    );

    productButton.classList.toggle(
      'sf-active-product',
      Boolean(
        product && productMode !== 'off'
      )
    );

    updateNote(
      ctl.querySelector('.sf-seller-note'),
      seller,
      Boolean(
        seller && sellerMode === 'mark'
      ),
      'Seller flagged'
    );

    updateNote(
      ctl.querySelector('.sf-product-note'),
      product,
      Boolean(
        product && productMode === 'mark'
      ),
      'Product flagged'
    );

    // Discount note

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

    // Keyword note

    const keywordNote = ctl.querySelector(
      '.sf-keyword-note'
    );

    setText(
      keywordNote,
      markKeyword
        ? `Keyword matched: ${matchedKeywords.join(', ')}`
        : ''
    );

    keywordNote.hidden = !markKeyword;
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
    let keywordMatches = 0;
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

      const discount =
        ids && discountSettings.mode !== 'off'
          ? getCardDiscount(card)
          : null;

      const matchedKeywords = getKeywordMatches(card);

      const hasKeywordMatch =
        matchedKeywords.length > 0;

      const overLimit = discountExceeds(discount);

      // Mark conditions

      const markSeller = Boolean(
        seller && sellerMode === 'mark'
      );

      const markProduct = Boolean(
        product && productMode === 'mark'
      );

      const markDiscount =
        overLimit &&
        discountSettings.mode === 'mark';

      const markKeyword =
        hasKeywordMatch &&
        keywordSettings.mode === 'mark';

      // Any filter set to Hide takes priority.

      const hideCard = Boolean(
        (seller && sellerMode === 'hide') ||
        (product && productMode === 'hide') ||
        (overLimit && discountSettings.mode === 'hide') ||
        (hasKeywordMatch && keywordSettings.mode === 'hide')
      );

      card.classList.toggle(
        'sf-card',
        Boolean(ids) || markKeyword
      );

      card.classList.toggle(
        'sf-marked-seller',
        markSeller
      );

      card.classList.toggle(
        'sf-marked-product',
        markProduct
      );

      card.classList.toggle(
        'sf-marked-discount',
        markDiscount
      );

      card.classList.toggle(
        'sf-marked-keyword',
        markKeyword
      );

      card.classList.toggle(
        'sf-hidden',
        hideCard
      );

      total++;

      if (seller) sellerMatches++;
      if (product) productMatches++;
      if (overLimit) discountMatches++;
      if (hasKeywordMatch) keywordMatches++;

      if (hideCard) {
        hidden++;

      } else if (
        markSeller ||
        markProduct ||
        markDiscount ||
        markKeyword
      ) {
        marked++;
      }

      if (!ids) {
        let ctl = card.querySelector(
          ':scope > .sf-card-control'
        );

        if (markKeyword) {
          if (!ctl || !ctl.classList.contains('sf-keyword-only')) {
            ctl?.remove();

            ctl = el(
              'div',
              'sf-card-control sf-keyword-only'
            );

            ctl.append(
              el('div', 'sf-note sf-keyword-note')
            );

            card.append(ctl);
          }

          setText(
            ctl.querySelector('.sf-keyword-note'),
            `Keyword matched: ${matchedKeywords.join(', ')}`
          );

        } else {
          ctl?.remove();
        }

        continue;
      }

      // Replace a temporary keyword-only control
      // if the card now has a valid product ID.

      card.querySelector(
        ':scope > .sf-keyword-only'
      )?.remove();

      addControl(
        card,
        ids,
        discount,
        markDiscount,
        matchedKeywords,
        markKeyword
      );
    }

    setText(
      status,

      `${Object.keys(sellers).length} saved sellers · ` +
      `${Object.keys(products).length} saved products · ` +
      `${keywordSettings.keywords.length} saved keywords\n` +

      `${total} detected cards · ` +
      `${marked} marked · ${hidden} hidden\n` +

      `${sellerMatches} seller matches · ` +
      `${productMatches} product matches\n` +

      `${discountMatches} discount matches` +
      `${discountSettings.mode === 'off' ? ' (off)' : ''} · ` +

      `${keywordMatches} keyword matches` +
      `${keywordSettings.mode === 'off' ? ' (off)' : ''}`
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
      seller
        ? 'Edit seller flag'
        : 'Flag this seller'
    );

    setText(
      currentProduct,
      product
        ? 'Edit product flag'
        : 'Flag this product'
    );

    updateNote(
      currentSellerNote,
      seller,
      Boolean(
        seller && sellerMode !== 'off'
      ),
      'This seller is flagged'
    );

    updateNote(
      currentProductNote,
      product,
      Boolean(
        product && productMode !== 'off'
      ),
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

  const observer = new MutationObserver(records => {
    // Ignore changes made inside our own controls.

    const relevant = records.some(record => {
      const target = record.target.nodeType === 1
        ? record.target
        : record.target.parentElement;

      if (!target) return true;

      if (
        target.closest(
          '#sf-root, .sf-card-control'
        )
      ) {
        return false;
      }

      if (record.type === 'childList') {
        const changed = [
          ...record.addedNodes,
          ...record.removedNodes
        ];

        if (
          changed.length &&
          changed.every(node =>
            node.nodeType === 1 &&
            node.matches(
              '#sf-root, .sf-card-control'
            )
          )
        ) {
          return false;
        }
      }

      return true;
    });

    if (relevant) schedule();
  });

  observer.observe(
    document.documentElement,
    {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,

      attributeFilter: [
        'href',
        'aria-label',
        'alt'
      ]
    }
  );

  window.addEventListener(
    'popstate', schedule
  );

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
      if (!remote || !MODES.includes(value)) {
        return;
      }

      sellerMode = value;
      sellerSelect.value = value;

      scan();
    }
  );

  GM_addValueChangeListener(
    KEYS.productMode,
    (_key, _old, value, remote) => {
      if (!remote || !MODES.includes(value)) {
        return;
      }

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

  GM_addValueChangeListener(
    KEYS.keyword,
    (_key, _old, _value, remote) => {
      if (!remote) return;

      keywordSettings = readKeywordSettings();

      syncKeywordInputs();
      scan();
    }
  );

  // ==========================================
  // INITIALISE
  // ==========================================

  refreshList();
  scan();

})();
