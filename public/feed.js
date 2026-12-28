// Лента: по 24 лота, детали и уникальные просмотры на пользователя.
(() => {
  const list = document.getElementById('feedList');
  const render = window.renderFeed;
  let items = [];
  let shown = 24;
  let previousIds = '';
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'view-toggle load-more';
  more.textContent = 'Загрузить дальше';
  list.after(more);
  const draw = () => {
    render(items.slice(0, shown));
    more.hidden = items.length <= shown;
  };
  window.renderFeed = (next) => {
    const ids = next.map((item) => item.id).join('|');
    if (ids !== previousIds) shown = 24;
    previousIds = ids;
    items = next;
    draw();
  };
  window.resetFeedPagination = () => { shown = 24; draw(); };
  more.onclick = () => { shown += 24; draw(); };

  const esc = (value) => escapeHtml(value);
  const units = (value) => `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} GRAM (TON) · $${fmt(value * state.rates.gram_to_usd)} · ${Math.round(value * state.rates.gram_to_stars).toLocaleString('ru-RU')} ★`;
  const row = (title, value, id = '') => `<div class="row"${id ? ` id="${id}"` : ''}><span>${esc(title)}</span><b>${esc(value)}</b></div>`;

  list.addEventListener('click', async (event) => {
    const card = event.target.closest('.gift-card');
    if (!card || event.target.closest('a,button')) return;
    const item = items[[...list.querySelectorAll('.gift-card')].indexOf(card)];
    if (!item) return;
    const slug = String(item.collection).replace(/[^a-zA-Z0-9]/g, '');
    const box = document.createElement('div');
    box.className = 'vpick';
    const openUrl = /^https:\/\//i.test(item.tg_url || '') ? item.tg_url : `https://t.me/nft/${slug}-${item.gift_number}`;
    const buyUrl = /^https:\/\//i.test(item.buy_url || '') ? item.buy_url : openUrl;
    const views = Number(item.views_count) || 0;
    const rarity = (name, chance) => `${name || '—'}${Number(chance) ? ` · ${Number(Number(chance).toFixed(2))}%` : ''}`;
    box.innerHTML = `<div class="vhead"><button type="button" class="vback" aria-label="Назад">‹</button><b>${esc(item.collection)} #${esc(item.gift_number)}</b><span></span></div>
      <div class="detail"><img class="detail-image" src="${esc(giftPhoto(item))}" alt="" loading="eager">
      <div class="card detail-card">
        ${row('Площадка', labels[item.market] || item.market)}
        ${row('Цена', units(item.price_gram))}
        ${row('Минимум модели', Number(item.model_floor) > 0 ? units(item.model_floor) : 'Нет данных')}
        ${row('Справедливая цена модели', Number(item.fair_price) > 0 ? units(item.fair_price) : 'Нет данных')}
        ${row('Модель', rarity(item.model, item.model_rarity))}
        ${row('Фон', rarity(item.backdrop, item.backdrop_rarity))}
        ${row('Узор', rarity(item.pattern, item.pattern_rarity))}
        ${row('Монохром', Number(item.is_monochrome) ? 'Да' : 'Нет')}
        ${row('Выпуск', item.release_period || 'Нет данных', 'detailRelease')}
        ${row('Тираж коллекции', item.collection_supply ? Number(item.collection_supply).toLocaleString('ru-RU') : 'Нет данных', 'detailSupply')}
        ${row('Просмотры', `◉ ${views}`)}
        <div class="demand" id="detailDemand">Спрос: загружаю статистику…</div>
      </div>
      <div class="card market loading-sheen"><b>Цены на маркетах</b><div>Загружаю данные…</div></div></div>
      <div class="detail-actions"><a class="vdone" target="_blank" rel="noopener noreferrer" href="${esc(buyUrl)}">Купить</a><a class="vdone secondary-link" target="_blank" rel="noopener noreferrer" href="${esc(openUrl)}">Открыть в Telegram</a></div>`;
    document.body.append(box);
    window.bindImageFallback(box);
    box.querySelector('.vback').onclick = () => box.remove();
    box.addEventListener('click', (click) => { if (click.target === box) box.remove(); });
    const out = box.querySelector('.market');
    const demand = box.querySelector('#detailDemand');
    if (item.id) {
      apiFetch(`/api/listings/${encodeURIComponent(item.id)}/view`, { method: 'POST' })
        .then((result) => {
          const target = box.querySelector('.detail-card .row:nth-of-type(9) b');
          if (target) target.textContent = `◉ ${Number(result.views_count) || views}`;
        }).catch((error) => console.warn('view count unavailable', error));
    }
    try {
      const data = await apiFetch(`/api/valuate?link=${encodeURIComponent(`https://t.me/nft/${slug}-${item.gift_number}`)}`);
      const release = data.item?.release_period;
      const supply = data.item?.collection_supply;
      if (release) box.querySelector('#detailRelease b').textContent = release;
      if (supply) box.querySelector('#detailSupply b').textContent = Number(supply).toLocaleString('ru-RU');
      const found = data.floors || {};
      const marketNames = ['telegram', 'mrkt', 'portals', 'fragment', 'tonnel'];
      const priceRows = marketNames.map((market) => row(labels[market] || market, found[market] > 0 ? units(found[market]) : 'Нет данных')).join('');
      const dbRows = (data.market_prices || []).map((price) => {
        const val = Number(price.model) || Number(price.collection) || 0;
        return val && found[price.market] == null
          ? row(labels[price.market] || price.market, units(val)) : '';
      }).join('');
      out.classList.remove('loading-sheen');
      const backdropNote = data.backdrop_estimated
        ? `<p>Цена с учётом фона ${esc(data.item?.backdrop || item.backdrop)} — оценка по истории</p>`
        : Number(data.backdrop_price) > 0 ? `<p>Цена с учётом фона ${esc(data.item?.backdrop || item.backdrop)} — ${units(data.backdrop_price)}</p>` : '';
      out.innerHTML = `<b>Цены на маркетах</b>${priceRows}${dbRows}${backdropNote}${(data.factors || []).map((line) => `<p>${esc(line)}</p>`).join('')}`;
      const count = Number(data.demand?.sales_7d) || 0;
      const label = count >= 10 ? 'Высокий' : count >= 3 ? 'Средний' : 'Низкий';
      demand.textContent = `Спрос: ${label} · ${count} продаж за 7 дней`;
    } catch (error) {
      out.classList.remove('loading-sheen');
      out.textContent = error.message;
      demand.textContent = 'Спрос: данные недоступны';
    }
  });
})();
