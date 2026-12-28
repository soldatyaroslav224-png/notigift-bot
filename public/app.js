const API_BASE = '';
const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor('#0b0b0d');
  tg.setBackgroundColor('#0b0b0d');
}

const state = {
  market: 'all',
  sort: 'newest',
  query: '',
  chances: {},
  rates: { gram_to_usd: 0.72, gram_to_stars: 48.3 },
  card: { number: true, stars: true, usdt: true, collectionFloor: true },
  catalog: { collections: [], models: [], backdrops: [], patterns: [] },
  collectionFloors: {},
  catalogLoaded: false,
  catalogRequest: null,
  activePicker: null,
  filterSelections: { collections: [], models: [], backdrops: [], patterns: [] },
  filterMarkets: ['telegram', 'mrkt', 'portals', 'fragment'],
};
const labels = { telegram: 'Telegram', mrkt: 'MRKT', portals: 'Portals', fragment: 'Fragment' };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const fmt = (value, digits = 2) => Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits: digits });
const roundedRarity = (value) => Number(Number(value || 0).toFixed(2));
const missingImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="18" fill="#22252b"/><path d="M25 86l23-26 16 17 12-13 20 22H25z" fill="#5b6470"/><circle cx="43" cy="39" r="9" fill="#5b6470"/></svg>')}`;
window.bindImageFallback = (root) => root.querySelectorAll('img').forEach((image) => {
  image.addEventListener('error', () => { image.src = missingImage; }, { once: true });
});

async function apiFetch(path, opts = {}) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${API_BASE}${cleanPath}`;
  const headers = {
    ...opts.headers,
    'X-Telegram-Init-Data': tg?.initData || '',
  };
  if (opts.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, { ...opts, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message} (${url}; status unavailable)`);
  }
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    if (!response.ok) throw new Error(`HTTP ${response.status} (${url}; HTTP ${response.status})`);
    throw new Error(`Сервер вернул некорректный JSON (${url}; HTTP ${response.status})`);
  }
  if (!response.ok) throw new Error(`${data?.error || `HTTP ${response.status}`} (${url}; HTTP ${response.status})`);
  return data;
}

function showError(element, error) {
  element.textContent = error instanceof Error ? error.message : String(error);
}
function switchTab(name) {
  document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${name}`));
  document.querySelectorAll('.nav-btn').forEach((button) => button.classList.toggle('active', button.dataset.tab === name));
  if (name === 'filters') loadFilters();
  if (name === 'analytics') loadAnalytics('24h');
  if (name === 'chat') window.loadChat?.();
  if (name === 'profile') loadProfile();
}
document.querySelectorAll('.nav-btn').forEach((button) => button.addEventListener('click', () => switchTab(button.dataset.tab)));
const selectedTab = new URLSearchParams(location.search).get('tab');
if (['feed', 'filters', 'analytics', 'chat', 'profile'].includes(selectedTab)) switchTab(selectedTab);

async function loadFeed() {
  const query = new URLSearchParams({ market: state.market || 'all', sort: state.sort, q: state.query });
  const list = document.getElementById('feedList');
  list.classList.add('loading');
  try {
    const data = await apiFetch(`/api/feed?${query}`);
    if (data.rates) state.rates = data.rates;
    renderMarketStatuses(data.markets || []);
    renderFeed(data.items || []);
  } catch (error) {
    list.textContent = `Не удалось загрузить ленту: ${error.message}`;
  } finally { list.classList.remove('loading'); }
}
function renderMarketStatuses(markets) {
  const status = document.getElementById('marketStatuses');
  status.textContent = markets.length
    ? markets.map((market) => {
      const name = labels[market.market] || market.market;
      const ok = market.ok === true || Number(market.ok) === 1;
      const needsKey = /not configured|не настроен/i.test(market.last_error || '');
      const icon = ok ? '🟢' : needsKey ? '⚪️' : '🔴';
      return `${icon} ${name}${needsKey ? ' · нужен ключ' : !ok ? ' · ошибка' : ''}`;
    }).join(' · ')
    : 'Статусы маркетов пока недоступны';
}
function renderFeed(items) {
  const list = document.getElementById('feedList');
  if (!items.length) {
    list.innerHTML = '<div class="card subtext">По текущему фильтру лотов пока нет.</div>';
    return;
  }
  list.innerHTML = items.map((item) => {
    const base = Number(item.model_floor) || Number(item.collection_floor) || 0;
    const scope = Number(item.model_floor) > 0 ? 'модели' : 'коллекции';
    const diff = base > 0
      ? ((item.price_gram - base) / base) * 100
      : null;
    const pct = diff === null ? '' : item.price_gram >= base * 2 ? `в ${fmt(item.price_gram / base, 2)} раза дороже` : `${Math.round(Math.abs(diff))}% ${diff <= -1 ? 'ниже' : diff >= 1 ? 'выше' : 'на'} флора`;
    const barClass = diff === null ? '' : diff <= -1 ? 'good' : diff >= 35 ? 'high' : diff >= 1 ? 'warn' : '';
    const secondary = [];
    if (state.card.usdt) secondary.push(`$${fmt(item.price_gram * state.rates.gram_to_usd)}`);
    if (state.card.stars) secondary.push(`${Math.round(item.price_gram * state.rates.gram_to_stars).toLocaleString('ru-RU')} ⭐️`);
    const image = item.collection
      ? `<img src="${escapeHtml(giftPhoto(item))}" alt="" loading="lazy">`
      : '🎁';
    const verdict = item.verdict;
    const verdictTitle = verdict?.kind === 'okup'
      ? `ОКУП +${fmt(verdict.profitPct, 0)}%`
      : verdict?.kind === 'fair' ? 'Не окуп' : 'Не проверен';
    const verdictClass = verdict?.kind === 'okup' ? 'good' : 'neutral';
    const listedAt = Number(item.listed_at) || 0;
    const ageMinutes = Math.max(0, Math.floor((Date.now() / 1000 - listedAt) / 60));
    const age = ageMinutes < 1 ? 'только что' : `${ageMinutes} мин назад`;
    const floor = base > 0
      ? `<div class="floor-bar ${barClass}"><span>Флор ${scope} ${fmt(base)}${state.card.collectionFloor && item.model_floor && item.collection_floor ? ` · коллекция ${fmt(item.collection_floor)}` : ''}</span><b>${escapeHtml(pct)}</b></div>`
      : '';
    const fairPriceLine = Number(item.fair_price) > 0
      ? `<div class="floor-bar"><span>${item.backdrop_price_kind ? `Цена с учётом фона ${escapeHtml(item.backdrop)}` : 'Справедливая цена модели'} ${fmt(item.fair_price)}</span><b>${item.backdrop_price_kind === 'exact' ? 'точные лоты' : item.backdrop_price_kind === 'estimated' ? 'оценка' : 'по нижним лотам'}</b></div>`
      : '';
    const buyUrl = /^https:\/\//i.test(item.buy_url || '') ? item.buy_url : '#';
    return `<article class="gift-card">
      <div class="gift-top"><div class="gift-thumb">${image}</div><div class="gift-meta">
        <div class="gift-title-row"><span class="gift-name">${escapeHtml(item.collection)} ${state.card.number ? `<span class="gift-num">#${escapeHtml(item.gift_number)}</span>` : ''}</span><span class="market-tag">${escapeHtml(labels[item.market] || item.market)}</span></div>
        <div class="card-view-count" aria-label="Просмотры"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>${Number(item.views_count) || 0}</div>
        <div class="listing-age">${age}</div>
        <div class="gift-traits">${escapeHtml(item.model)} · ${escapeHtml(item.backdrop)} · ${escapeHtml(item.pattern)}</div>
        <div class="gift-price-row"><div><div class="price-main">${localStorage.getItem('unit') === 'stars' ? `${Math.round(item.price_gram * state.rates.gram_to_stars).toLocaleString('ru-RU')} <span class="price-unit">⭐️</span>` : `${fmt(item.price_gram)} <span class="price-unit">GRAM</span>`}</div><div class="price-sub">${secondary.join(' · ')}</div></div><a class="buy-btn" href="${escapeHtml(buyUrl)}" target="_blank" rel="noopener noreferrer">Купить</a></div>
      </div></div>${floor}${fairPriceLine}${verdict?.kind === 'okup' ? `<div class="verdict-strip good"><b>${verdictTitle}</b><span>${escapeHtml(verdict.text)}</span></div>` : ''}</article>`;
  }).join('');
  window.bindImageFallback(list);
}
document.getElementById('feedList').addEventListener('click', (event) => {
  const link = event.target.closest('a.buy-btn');
  if (link && tg && link.href.startsWith('https://t.me/')) {
    event.preventDefault();
    tg.openTelegramLink(link.href);
  }
});
document.querySelectorAll('#feedMarkets .pill').forEach((pill) => pill.addEventListener('click', () => {
  document.querySelectorAll('#feedMarkets .pill').forEach((item) => item.classList.remove('active'));
  pill.classList.add('active');
  state.market = pill.dataset.market;
  window.resetFeedPagination?.();
  loadFeed();
}));
document.getElementById('feedSearch').addEventListener('input', (event) => {
  state.query = event.target.value;
  window.resetFeedPagination?.();
  loadFeed();
});
const sorts = [['newest', 'Сначала новые'], ['discount', 'Самые выгодные'], ['price_asc', 'Сначала дешевле'], ['price_desc', 'Сначала дороже']];
let sortIndex = 0;
document.getElementById('btnSort').addEventListener('click', () => {
  sortIndex = (sortIndex + 1) % sorts.length;
  [state.sort, document.getElementById('sortLabel').textContent] = sorts[sortIndex];
  window.resetFeedPagination?.();
  loadFeed();
});
document.getElementById('btnSync').addEventListener('click', async () => {
  const message = document.getElementById('feedMessage');
  message.textContent = 'Обновление маркетов…';
  try {
    const result = await apiFetch('/api/sync', { method: 'POST' });
    message.textContent = result.markets.map((market) => `${labels[market.market]}: ${market.ok ? market.found : market.error}`).join(' · ');
    await loadFeed();
  } catch (error) { showError(message, error); }
});

const pickerFields = {
  collections: { title: 'Коллекции', preview: 'fCollectionsPreview' },
  models: { title: 'Модели', preview: 'fModelsPreview' },
  backdrops: { title: 'Фоны', preview: 'fBackdropsPreview' },
  patterns: { title: 'Узоры', preview: 'fPatternsPreview' },
};
function mergeCatalog(data) {
  const unique = (values) => [...new Map(
    values.filter((value) => typeof value === 'string' && value.trim())
      .map((value) => [value.trim().toLocaleLowerCase('en'), value.trim()]),
  ).values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  state.catalog = {
    collections: unique(Array.isArray(data.collections) ? data.collections : []),
    models: unique(Array.isArray(data.models) ? data.models : []),
    backdrops: unique(Array.isArray(data.backdrops) ? data.backdrops : []),
    patterns: unique(Array.isArray(data.patterns) ? data.patterns : []),
  };
  state.collectionFloors = data.collection_floors || {};
  state.catalogLoaded = true;
}
function loadCatalog() {
  if (state.catalogLoaded) return Promise.resolve(state.catalog);
  if (!state.catalogRequest) {
    state.catalogRequest = apiFetch('/api/catalog')
      .then((data) => { mergeCatalog(data); })
      .catch((error) => { console.warn('Catalog unavailable; using built-in collections:', error); })
      .finally(() => { state.catalogRequest = null; });
  }
  return state.catalogRequest.then(() => state.catalog);
}
function updateFilterPreview(field) {
  const selected = state.filterSelections[field];
  const target = document.getElementById(pickerFields[field].preview);
  target.innerHTML = selected.length ? selected.slice(0, 6).map((name) => {
    const meta = VMETA[field]?.[name];
    const picture = field === 'collections' ? collectionImg(name)
      : meta?.bg ? `<i style="background:radial-gradient(circle,${meta.bg[0]},${meta.bg[1]})"></i>`
        : meta?.img ? `<img class="${field}" src="${escapeHtml(meta.img)}" alt="">` : '';
    return `<span class="chosen">${picture}${escapeHtml(name)}</span>`;
  }).join('') + (selected.length > 6 ? ` +${selected.length - 6}` : '') : 'Любая';
}
function renderPickerOptions() {
  const field = state.activePicker;
  if (!field || !state.catalog) return;
  const options = document.getElementById('filterPickerOptions');
  const query = document.getElementById('filterPickerSearch').value.trim().toLocaleLowerCase();
  const values = (state.catalog[field] || []).filter((value) => value.toLocaleLowerCase().includes(query));
  options.replaceChildren();
  if (!values.length) {
    const empty = document.createElement('div');
    empty.className = 'picker-empty';
    empty.textContent = 'Ничего не найдено';
    options.append(empty);
    return;
  }
  for (const value of values) {
    const button = document.createElement('button');
    const selected = state.filterSelections[field].includes(value);
    button.type = 'button';
    button.className = `picker-option${selected ? ' selected' : ''}`;
    const collectionFloor = field === 'collections' && state.collectionFloors[value]
      ? ` · флор ${fmt(state.collectionFloors[value])} GRAM`
      : '';
    button.textContent = `${selected ? '☑' : '□'}  ${value}${state.chances[value] ? ` · ${roundedRarity(state.chances[value])}%` : ''}${collectionFloor}`;
    button.addEventListener('click', () => {
      const current = state.filterSelections[field];
      state.filterSelections[field] = selected
        ? current.filter((item) => item !== value)
        : [...current, value];
      updateFilterPreview(field);
      renderPickerOptions();
    });
    options.append(button);
  }
}
async function openFilterPicker(field) {
  if (!pickerFields[field]) return;
  state.activePicker = field;
  document.getElementById('filterPickerTitle').textContent = pickerFields[field].title;
  document.getElementById('filterPickerSearch').value = '';
  document.getElementById('modalFilterPicker').classList.remove('hidden');
  const options = document.getElementById('filterPickerOptions');
  renderPickerOptions();
  options.scrollTop = 0;
  loadCatalog().then(async () => {
    const chosen = state.filterSelections.collections || [];
    if (field !== 'collections' && chosen.length) {
      const lists = await Promise.all(chosen.slice(0, 5).map((c) => apiFetch(`/api/catalog?collection=${encodeURIComponent(c)}`).catch(() => ({}))));
      const found = lists.flatMap((data) => data[field] || []);
      found.forEach((x) => { state.chances[x.name] = x.chance; });
      if (found.length) state.catalog[field] = [...new Set(found.map((x) => x.name))];
      if (found.length) state.catalogLoaded = false;
    }
    renderPickerOptions();
  });
}
document.querySelectorAll('[data-picker-field]').forEach((button) => {
  button.addEventListener('click', () => openFilterPicker(button.dataset.pickerField));
});
document.getElementById('filterPickerSearch').addEventListener('input', renderPickerOptions);
document.getElementById('btnPickerAny').addEventListener('click', () => {
  const field = state.activePicker;
  if (!field) return;
  state.filterSelections[field] = [];
  updateFilterPreview(field);
  renderPickerOptions();
});
document.querySelectorAll('[data-close="modalFilterPicker"]').forEach((button) => {
  button.addEventListener('click', () => { state.activePicker = null; });
});
document.getElementById('btnCreateFilter').addEventListener('click', async () => {
  const payload = {
    name: document.getElementById('fName').value,
    enabled: document.getElementById('fEnabled').checked,
    collections: state.filterSelections.collections,
    models: state.filterSelections.models,
    backdrops: state.filterSelections.backdrops,
    patterns: state.filterSelections.patterns,
    min_price: document.getElementById('fMinPrice').value,
    max_price: document.getElementById('fMaxPrice').value,
    numbers_expr: document.getElementById('fNumbers').value.trim(),
    rare_numbers_only: document.getElementById('fRareNumbers').checked,
    min_below_floor_pct: Number(document.getElementById('fPct').value) || Number(document.getElementById('fDeal').value),
    monochrome_mode: document.getElementById('fMonochrome').value,
    markets: state.filterMarkets,
  };
  try {
    await apiFetch('/api/filters', { method: 'POST', body: JSON.stringify(payload) });
    tg?.HapticFeedback?.notificationOccurred('success');
    state.filterSelections = { collections: [], models: [], backdrops: [], patterns: [] };
    for (const field of Object.keys(pickerFields)) updateFilterPreview(field);
    document.getElementById('fMinPrice').value = '';
    document.getElementById('fMaxPrice').value = '';
    document.getElementById('fNumbers').value = '';
    document.getElementById('fRareNumbers').checked = false;
    document.getElementById('fOkupOnly').checked = false;
    document.getElementById('fDeal').value = '0';
    document.getElementById('fMonochrome').value = 'any';
    state.filterMarkets = ['telegram', 'mrkt', 'portals', 'fragment'];
    document.querySelectorAll('[data-filter-market]').forEach((button) => button.classList.add('active'));
    await loadFilters();
  } catch (error) { alert(`Не удалось создать фильтр: ${error.message}`); }
});
async function loadFilters() {
  const box = document.getElementById('savedFilters');
  try {
    const { items = [] } = await apiFetch('/api/filters');
    const selectedList = (raw) => {
      try {
        const values = JSON.parse(raw || '[]');
        return Array.isArray(values) && values.length ? values.join(', ') : 'Любая';
      } catch { return 'Любая'; }
    };
    box.innerHTML = items.map((filter) => `<div class="card filter-row"><div><div class="filter-pics">${selectedList(filter.collections_json).split(', ').filter((n) => n && !/^люб/i.test(n) && n !== '—').slice(0, 4).map(collectionImg).join('')}</div><b>${escapeHtml(filter.name)}</b> ${filter.enabled ? '🟢' : '⚪️'}<div class="subtext">Коллекции: ${escapeHtml(selectedList(filter.collections_json))}<br>Модели: ${escapeHtml(selectedList(filter.models_json))}<br>Фоны: ${escapeHtml(selectedList(filter.backdrops_json))}<br>Узоры: ${escapeHtml(selectedList(filter.patterns_json))}<br>Цена: ${filter.min_price == null ? 'от любой' : `от ${fmt(filter.min_price)}`} — ${filter.max_price == null ? 'до любой' : `до ${fmt(filter.max_price)}`} GRAM<br>Режим: ${filter.min_below_floor_pct === -999 ? 'только окуп по продажам за 7 дней' : filter.min_below_floor_pct > 0 ? `ниже флора от ${fmt(filter.min_below_floor_pct)}%` : filter.min_below_floor_pct < 0 ? `наценка до ${fmt(-filter.min_below_floor_pct)}%` : 'все лоты'}</div></div><button class="button" data-toggle="${filter.id}" data-enabled="${filter.enabled ? '0' : '1'}">${filter.enabled ? 'Пауза' : 'Включить'}</button><button class="button" data-delete="${filter.id}" aria-label="Удалить">🗑</button></div>`).join('');
    box.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
      try { await apiFetch(`/api/filters/${button.dataset.delete}`, { method: 'DELETE' }); await loadFilters(); }
      catch (error) { alert(error.message); }
    }));
    box.querySelectorAll('[data-toggle]').forEach((button) => button.addEventListener('click', async () => {
      try { await apiFetch(`/api/filters/${button.dataset.toggle}`, { method: 'PATCH', body: JSON.stringify({ enabled: button.dataset.enabled === '1' }) }); await loadFilters(); }
      catch (error) { alert(error.message); }
    }));
  } catch (error) { box.textContent = `Не удалось загрузить фильтры: ${error.message}`; }
}

async function loadAnalytics(period) {
  try {
    const data = await apiFetch(`/api/analytics?period=${encodeURIComponent(period)}`);
    document.getElementById('kpiSales').textContent = Number(data.sales || 0).toLocaleString('ru-RU');
    document.getElementById('kpiVol').textContent = Number(data.volume_gram || 0).toLocaleString('ru-RU');
    document.getElementById('kpiAvg').textContent = fmt(data.avg_sale_gram, 1);
    document.getElementById('kpiNew').textContent = Number(data.new_listings || 0).toLocaleString('ru-RU');
    renderAnalyticsCharts(data);
  } catch (error) { document.getElementById('kpiSales').textContent = error.message; }
}
function renderAnalyticsCharts(data) {
  const colors = { mrkt: '#21c98b', portals: '#67a8ff', telegram: '#e5b64a', fragment: '#aa8af4' };
  const floorRoot = document.getElementById('floorChart');
  const count = Math.max(1, Number(data.bucket_count) || 1);
  const series = data.floor_series || {};
  const points = Object.values(series).flat();
  const min = points.length ? Math.min(...points.map((point) => point.value)) : 0;
  const max = Math.max(...points.map((point) => point.value), min + 1);
  const pathFor = (values) => values.map((point, index) => {
    const x = 8 + (point.bucket / Math.max(1, count - 1)) * 284;
    const y = 110 - ((point.value - min) / Math.max(1, max - min)) * 96;
    return `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  const lines = Object.entries(series).filter(([, values]) => values.length).map(([market, values]) =>
    `<path d="${pathFor(values.sort((a, b) => a.bucket - b.bucket))}" fill="none" stroke="${colors[market] || '#aaa'}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  const legend = Object.entries(series).filter(([, values]) => values.length)
    .map(([market]) => `<span><i style="background:${colors[market] || '#aaa'}"></i>${escapeHtml(labels[market] || market)}</span>`).join('');
  floorRoot.innerHTML = points.length
    ? `<svg viewBox="0 0 300 120" role="img" aria-label="Флоры по маркетам"><path class="chart-gridline" d="M8 14H292M8 62H292M8 110H292"/>${lines}</svg><div class="chart-legend">${legend}</div>`
    : '<small>Пока недостаточно данных о флорах</small>';
  const sales = (data.sales_series || []).map((point) => Number(point.count) || 0);
  const salesMax = Math.max(1, ...sales);
  document.getElementById('salesChart').innerHTML = `<svg viewBox="0 0 300 120" role="img" aria-label="Количество продаж">${sales.map((value, index) => {
    const width = Math.max(2, 280 / sales.length - 2);
    const x = 10 + index * (280 / sales.length);
    const height = value ? 92 * value / salesMax : 1;
    return `<rect x="${x.toFixed(1)}" y="${(108 - height).toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="2" fill="var(--accent)"/>`;
  }).join('')}</svg><small>${sales.reduce((total, value) => total + value, 0).toLocaleString('ru-RU')} продаж за период</small>`;
}
document.querySelectorAll('#analyticsPeriod .pill').forEach((pill) => pill.addEventListener('click', () => {
  document.querySelectorAll('#analyticsPeriod .pill').forEach((item) => item.classList.remove('active'));
  pill.classList.add('active');
  loadAnalytics(pill.dataset.period);
}));
document.getElementById('btnValuate').addEventListener('click', async () => {
  const output = document.getElementById('valuateResult');
  try {
    const data = await apiFetch(`/api/valuate?link=${encodeURIComponent(document.getElementById('valuateInput').value.trim())}`);
    if (data.error) { output.textContent = data.error; return; }
    const g = data.item;
    const row = (title, value, chance) => `<div class="row"><span>${title}</span><b>${escapeHtml(value)}${chance ? ` · ${roundedRarity(chance)}%` : ''}</b></div>`;
    const estimate = Number(data.estimate || 0);
    setTimeout(() => { if (data.factors?.length) output.insertAdjacentHTML('beforeend', `<div class="card">${data.factors.map((line) => escapeHtml(line)).join('<br>')}</div>`); }, 0);
    const conversion = estimate > 0
      ? `<div class="row"><span>≈ $${fmt(estimate * state.rates.gram_to_usd)}</span><b>${Math.round(estimate * state.rates.gram_to_stars).toLocaleString('ru-RU')} ⭐️</b></div>`
      : '';
    const marketRows = (data.market_prices || []).map((price) => `
      <tr><td>${escapeHtml(labels[price.market] || price.market)}</td><td>${price.model ? `${fmt(price.model)} GRAM` : '—'}</td><td>${price.collection ? `${fmt(price.collection)} GRAM` : '—'}</td></tr>`).join('');
    const verdict = data.verdict
      ? `<div class="verdict-strip ${data.verdict.kind === 'okup' ? 'good' : 'neutral'}"><b>${escapeHtml(data.verdict.kind === 'okup' ? `ОКУП +${fmt(data.verdict.profitPct, 0)}%` : 'Не окуп / не проверен')}</b><span>${escapeHtml(data.verdict.text)}</span></div>`
      : '<div class="verdict-strip neutral"><b>Окуп не проверен</b><span>Цена покупки подарка не указана.</span></div>';
    output.innerHTML = `<div class="card valuation"><img src="${escapeHtml(giftPhoto(g))}" alt="">
      <b>${escapeHtml(g.collection)} #${escapeHtml(g.gift_number)}</b>
      <strong>${estimate ? `${fmt(estimate)} GRAM` : 'Пока нет лотов этой модели'}</strong>${conversion}
      ${row('Модель', g.model, g.model_rarity)}${row('Фон', g.backdrop, g.backdrop_rarity)}${row('Узор', g.pattern, g.pattern_rarity)}
      <b>Цены по маркетам</b><table class="market-prices"><thead><tr><th>Маркет</th><th>Модель</th><th>Коллекция</th></tr></thead><tbody>${marketRows || '<tr><td colspan="3">Нет данных</td></tr>'}</tbody></table>
      ${verdict}</div>`;
    window.bindImageFallback(output);
  } catch (error) { output.textContent = error.message; }
});
async function loadProfile() {
  try {
    const data = await apiFetch('/api/profile');
    if (window.renderProfile) await window.renderProfile(data);
    else window.pendingProfileData = data;
  } catch (error) { document.getElementById('profileExpiry').textContent = error.message; }
}

document.getElementById('btnCardSettings').addEventListener('click', () => document.getElementById('modalCardView').classList.remove('hidden'));
document.getElementById('btnHelp').addEventListener('click', () => document.getElementById('modalHelp').classList.remove('hidden'));
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => document.getElementById(button.dataset.close).classList.add('hidden')));
document.getElementById('btnApplyCardView').addEventListener('click', () => {
  localStorage.setItem('unit', document.getElementById('optUnit').value);
  state.card.number = document.getElementById('optNum').checked;
  state.card.stars = document.getElementById('optStars').checked;
  state.card.usdt = document.getElementById('optUsdt').checked;
  state.card.collectionFloor = document.getElementById('optColFloor').checked;
  document.getElementById('modalCardView').classList.add('hidden');
  loadFeed();
});

document.querySelectorAll('[data-filter-market]').forEach((button) => button.addEventListener('click', () => {
  const market = button.dataset.filterMarket;
  state.filterMarkets = button.classList.contains('active')
    ? state.filterMarkets.filter((value) => value !== market)
    : [...state.filterMarkets, market];
  button.classList.toggle('active');
}));
document.getElementById('templateRare').addEventListener('click', () => {
  document.getElementById('fRareNumbers').checked = true;
  document.getElementById('fName').value = 'Редкие номера';
});
document.getElementById('templateBlack').addEventListener('click', () => {
  state.filterSelections.backdrops = ['Black', 'Onyx Black'];
  updateFilterPreview('backdrops');
  document.getElementById('fName').value = 'Чёрный фон';
});
document.getElementById('fOkupOnly').addEventListener('change', (event) => {
  document.getElementById('fDeal').disabled = event.target.checked;
});

document.getElementById('optUnit').value = localStorage.getItem('unit') || 'gram';

let feedRefreshTimer;
window.setFeedRefreshRate = (tier) => {
  clearInterval(feedRefreshTimer);
  const interval = Number(tier) >= 3 ? 10_000 / 3 : 10_000;
  document.getElementById('feedMessage').textContent = Number(tier) >= 3
    ? 'PRO · обновление ленты в 3 раза чаще'
    : 'Обновляется каждые 10 секунд';
  feedRefreshTimer = setInterval(() => {
    if (document.getElementById('tab-feed').classList.contains('active')) loadFeed();
  }, interval);
};
window.setFeedRefreshRate(1);
loadProfile();
loadFeed();
