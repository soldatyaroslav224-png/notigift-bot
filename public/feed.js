// Лента: по 24 лота и подробности по нажатию на карточку.
(() => {
  const list = document.getElementById('feedList');
  const render = window.renderFeed;
  let items = [];
  let shown = 24;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'view-toggle load-more';
  more.textContent = 'Загрузить дальше';
  list.after(more);
  const draw = () => {
    render(items.slice(0, shown));
    more.hidden = items.length <= shown;
  };
  window.renderFeed = (next) => { items = next; draw(); };
  more.onclick = () => { shown += 24; draw(); };

  list.addEventListener('click', async (event) => {
    const card = event.target.closest('.gift-card');
    if (!card || event.target.closest('a,button')) return;
    const item = items[[...list.querySelectorAll('.gift-card')].indexOf(card)];
    if (!item) return;
    const slug = String(item.collection).replace(/[^a-zA-Z0-9]/g, '');
    const gram = (n) => `${Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} GRAM · ⭐️ ${Math.round(n * state.rates.gram_to_stars)}`;
    const row = (title, value) => value ? `<div class="row"><span>${title}</span><b>${escapeHtml(value)}</b></div>` : '';
    const box = document.createElement('div');
    box.className = 'vpick';
    box.innerHTML = `<div class="vhead"><button type="button" class="vback">‹</button><b>${escapeHtml(item.collection)} #${escapeHtml(item.gift_number)}</b><span></span></div>
      <div class="detail"><img src="${escapeHtml(giftPhoto(item))}" alt="">
      <div class="card">${row('Цена', gram(item.price_gram))}${row('Площадка', labels[item.market] || item.market)}
      ${row('Модель', `${item.model} ${item.model_rarity || ''}%`)}${row('Фон', `${item.backdrop} ${item.backdrop_rarity || ''}%`)}
      ${row('Узор', `${item.pattern} ${item.pattern_rarity || ''}%`)}${row('Монохром', Number(item.is_monochrome) ? 'да' : 'нет')}</div>
      <div class="card market">Ищу цены по площадкам…</div></div>
      <a class="vdone" target="_blank" rel="noopener" href="${escapeHtml(item.buy_url)}">Купить на ${escapeHtml(labels[item.market] || item.market)}</a>`;
    document.body.append(box);
    box.querySelector('.vback').onclick = () => box.remove();
    const out = box.querySelector('.market');
    try {
      const data = await apiFetch(`/api/valuate?link=${encodeURIComponent(`https://t.me/nft/${slug}-${item.gift_number}`)}`);
      out.innerHTML = Object.entries(data.floors || {}).map(([m, v]) => row(labels[m] || m, gram(v))).join('')
        + (data.factors || []).map((line) => `<p>${escapeHtml(line)}</p>`).join('');
    } catch (error) { out.textContent = error.message; }
  });
})();
