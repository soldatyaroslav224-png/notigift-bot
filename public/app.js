const API_BASE = 'https://notigift-bot.xdezzzka.workers.dev'.replace(/\/+$/, '');
const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor('#0c0918');
  tg.setBackgroundColor('#0c0918');
}

const state = {
  market: 'all',
  sort: 'newest',
  query: '',
  rates: { gram_to_usd: 0.72, gram_to_stars: 48.3 },
  card: { number: true, stars: true, usdt: true, collectionFloor: true },
  markets: new Set(),
};
const labels = { telegram: 'Telegram', mrkt: 'MRKT', portals: 'Portals', fragment: 'Fragment' };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const fmt = (value, digits = 2) => Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits: digits });

async function apiFetch(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Telegram-Init-Data': tg?.initData || '',
    ...options.headers,
  };
  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    throw new Error('Сервер вернул некорректный JSON');
  }
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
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
  if (name === 'profile') loadProfile();
}
document.querySelectorAll('.nav-btn').forEach((button) => button.addEventListener('click', () => switchTab(button.dataset.tab)));
const selectedTab = new URLSearchParams(location.search).get('tab');
if (['feed', 'filters', 'analytics', 'profile'].includes(selectedTab)) switchTab(selectedTab);

async function loadFeed() {
  const query = new URLSearchParams({ market: state.market, sort: state.sort, q: state.query });
  const list = document.getElementById('feedList');
  try {
    const data = await apiFetch(`/api/feed?${query}`);
    if (data.rates) state.rates = data.rates;
    renderMarketStatuses(data.markets || []);
    renderFeed(data.items || []);
  } catch (error) {
    list.textContent = `Не удалось загрузить ленту: ${error.message}`;
  }
}
function renderMarketStatuses(markets) {
  const status = document.getElementById('marketStatuses');
  const names = { telegram: 'Telegram', mrkt: 'MRKT', portals: 'Portals', fragment: 'Fragment' };
  status.textContent = markets.length
    ? markets.map((market) => {
      const ok = market.ok === true || Number(market.ok) === 1;
      const needsKey = /not configured|не настроен/i.test(market.last_error || '');
      return `${ok ? '🟢' : '⚪️'} ${names[market.market] || market.market}${ok ? '' : needsKey ? ' · нужен ключ' : ' · ошибка'}`;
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
    const diff = Number(item.model_floor) > 0
      ? ((item.price_gram - item.model_floor) / item.model_floor) * 100
      : null;
    const pct = diff === null ? '' : `${Math.round(Math.abs(diff))}% ${diff <= -1 ? 'ниже' : diff >= 1 ? 'выше' : 'на'} флора`;
    const barClass = diff === null ? '' : diff <= -1 ? 'good' : diff >= 35 ? 'high' : diff >= 1 ? 'warn' : '';
    const secondary = [];
    if (state.card.usdt) secondary.push(`$${fmt(item.price_gram * state.rates.gram_to_usd)}`);
    if (state.card.stars) secondary.push(`${Math.round(item.price_gram * state.rates.gram_to_stars).toLocaleString('ru-RU')} ⭐️`);
    const image = typeof item.image_url === 'string' && item.image_url.startsWith('https://')
      ? `<img src="${escapeHtml(item.image_url)}" alt="">`
      : '🎁';
    const floor = Number(item.model_floor) > 0
      ? `<div class="floor-bar ${barClass}"><span>Флор модели ${fmt(item.model_floor)}${state.card.collectionFloor && item.collection_floor ? ` · коллекция ${fmt(item.collection_floor)}` : ''}</span><b>${escapeHtml(pct)}</b></div>`
      : '';
    const buyUrl = /^https:\/\//i.test(item.buy_url || '') ? item.buy_url : '#';
    return `<article class="gift-card">
      <div class="gift-top"><div class="gift-thumb">${image}</div><div class="gift-meta">
        <div class="gift-title-row"><span class="gift-name">${escapeHtml(item.collection)} ${state.card.number ? `<span class="gift-num">#${escapeHtml(item.gift_number)}</span>` : ''}</span><span class="market-tag">${escapeHtml(labels[item.market] || item.market)}</span></div>
        <div class="gift-traits">${escapeHtml(item.model)} · ${escapeHtml(item.backdrop)} · ${escapeHtml(item.pattern)}</div>
        <div class="gift-price-row"><div><div class="price-main">${fmt(item.price_gram)} <span class="price-unit">GRAM</span></div><div class="price-sub">${secondary.join(' · ')}</div></div><a class="buy-btn" href="${escapeHtml(buyUrl)}" target="_blank" rel="noopener noreferrer">Купить</a></div>
      </div></div>${floor}</article>`;
  }).join('');
}
document.querySelectorAll('#feedMarkets .pill').forEach((pill) => pill.addEventListener('click', () => {
  document.querySelectorAll('#feedMarkets .pill').forEach((item) => item.classList.remove('active'));
  pill.classList.add('active');
  state.market = pill.dataset.market;
  loadFeed();
}));
document.getElementById('feedSearch').addEventListener('input', (event) => {
  state.query = event.target.value;
  loadFeed();
});
const sorts = [['newest', 'Сначала новые'], ['discount', 'Самые выгодные'], ['price_asc', 'Сначала дешевле'], ['price_desc', 'Сначала дороже']];
let sortIndex = 0;
document.getElementById('btnSort').addEventListener('click', () => {
  sortIndex = (sortIndex + 1) % sorts.length;
  [state.sort, document.getElementById('sortLabel').textContent] = sorts[sortIndex];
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

function csv(value) { return String(value || '').split(',').map((part) => part.trim()).filter(Boolean); }
document.querySelectorAll('#fMarkets .pill').forEach((pill) => pill.addEventListener('click', () => {
  const market = pill.dataset.market;
  if (state.markets.has(market)) { state.markets.delete(market); pill.classList.remove('active'); }
  else { state.markets.add(market); pill.classList.add('active'); }
}));
document.getElementById('btnCreateFilter').addEventListener('click', async () => {
  const payload = {
    name: document.getElementById('fName').value,
    enabled: document.getElementById('fEnabled').checked,
    collections: csv(document.getElementById('fCollections').value),
    models: csv(document.getElementById('fModels').value),
    backdrops: csv(document.getElementById('fBackdrops').value),
    patterns: csv(document.getElementById('fPatterns').value),
    min_price: document.getElementById('fMinPrice').value,
    max_price: document.getElementById('fMaxPrice').value,
    numbers_expr: document.getElementById('fNumbers').value,
    rare_numbers_only: document.getElementById('fRare').checked,
    min_below_floor_pct: Number(document.getElementById('fBelowFloor').value),
    monochrome_mode: document.getElementById('fMono').value,
    markets: [...state.markets],
  };
  try {
    await apiFetch('/api/filters', { method: 'POST', body: JSON.stringify(payload) });
    tg?.HapticFeedback?.notificationOccurred('success');
    await loadFilters();
  } catch (error) { alert(`Не удалось создать фильтр: ${error.message}`); }
});
async function loadFilters() {
  const box = document.getElementById('savedFilters');
  try {
    const { items = [] } = await apiFetch('/api/filters');
    box.innerHTML = items.map((filter) => `<div class="card filter-row"><div><b>${escapeHtml(filter.name)}</b> ${filter.enabled ? '🟢' : '⚪️'}<div class="subtext">${filter.min_below_floor_pct > 0 ? `-${fmt(filter.min_below_floor_pct)}% от флора · ` : ''}Монохром: ${escapeHtml(filter.monochrome_mode)}</div></div><button class="button" data-toggle="${filter.id}" data-enabled="${filter.enabled ? '0' : '1'}">${filter.enabled ? 'Пауза' : 'Включить'}</button><button class="button" data-delete="${filter.id}" aria-label="Удалить">🗑</button></div>`).join('');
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
  } catch (error) { document.getElementById('kpiSales').textContent = error.message; }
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
    output.innerHTML = `<div class="card"><b>${escapeHtml(data.item.collection)} #${escapeHtml(data.item.gift_number)}</b> (${escapeHtml(data.item.model)})<div class="subtext">Цена: ${fmt(data.item.price_gram)} GRAM · Флор модели: ${fmt(data.item.model_floor)} GRAM</div></div>`;
  } catch (error) { output.textContent = error.message; }
});
async function loadProfile() {
  try {
    const data = await apiFetch('/api/profile');
    const name = data.user?.username || data.user?.first_name || 'notigiftbot';
    document.getElementById('profileName').textContent = name;
    document.getElementById('profileAvatar').textContent = name[0].toUpperCase();
    document.getElementById('statFound').textContent = data.stats?.found ?? 0;
    document.getElementById('statFilters').textContent = data.stats?.filters ?? 0;
    const finds = data.recent_finds || [];
    document.getElementById('recentFinds').innerHTML = finds.length
      ? finds.map((item) => `<div class="card">${escapeHtml(item.collection)} #${escapeHtml(item.gift_number)} — ${fmt(item.price_gram)} GRAM (${escapeHtml(labels[item.market] || item.market)})</div>`).join('')
      : 'Пока нет отправленных алертов.';
  } catch (error) { document.getElementById('recentFinds').textContent = error.message; }
}

document.getElementById('btnCardSettings').addEventListener('click', () => document.getElementById('modalCardView').classList.remove('hidden'));
document.getElementById('btnHelp').addEventListener('click', () => document.getElementById('modalHelp').classList.remove('hidden'));
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => document.getElementById(button.dataset.close).classList.add('hidden')));
document.getElementById('btnApplyCardView').addEventListener('click', () => {
  state.card.number = document.getElementById('optNum').checked;
  state.card.stars = document.getElementById('optStars').checked;
  state.card.usdt = document.getElementById('optUsdt').checked;
  state.card.collectionFloor = document.getElementById('optColFloor').checked;
  document.getElementById('modalCardView').classList.add('hidden');
  loadFeed();
});

loadFeed();
setInterval(() => {
  if (document.getElementById('tab-feed').classList.contains('active')) loadFeed();
}, 10_000);
