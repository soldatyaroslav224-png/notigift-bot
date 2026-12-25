// Выбор с картинками. Данные и изображения: @GiftChanges (api.changes.tg).
const GIFT_CDN = 'https://api.changes.tg';
const VTITLES = { collections: 'Коллекции', models: 'Модели', backdrops: 'Фоны', patterns: 'Узоры' };
const VKIND = { models: 'models', backdrops: 'backdrops', patterns: 'symbols' };
const enc = encodeURIComponent;
const thumb = (name) => `${GIFT_CDN}/model/${enc(name)}/Original.png?size=128`;
const VMETA = { models: {}, backdrops: {}, patterns: {} };

// Фото конкретного подарка, если маркет не прислал картинку
const giftPhoto = (item) => /^https:/.test(item.image_url || '') ? item.image_url
  : `https://nft.fragment.com/gift/${String(item.collection).replace(/[^a-z0-9]/gi, '').toLowerCase()}-${item.gift_number}.medium.jpg`;
const collectionImg = (name) => `<img class="gimg" data-gift="${escapeHtml(name)}" src="${escapeHtml(thumb(name))}" alt="">`;

// Если обложка коллекции не загрузилась, берём картинку первой модели
document.addEventListener('error', async (event) => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.gift) return;
  const gift = img.dataset.gift;
  delete img.dataset.gift;
  const models = await apiFetch(`/api/gifts?kind=models&gift=${enc(gift)}`).catch(() => []);
  if (models[0]) img.src = `${GIFT_CDN}/model/${enc(gift)}/${enc(models[0].name)}.png?size=128`;
  else img.remove();
}, true);
const hexColor = (v, d) => typeof v === 'number' ? `#${v.toString(16).padStart(6, '0')}` : v || d;
const backdropColors = (b) => { const h = b.hex || b; return [hexColor(h.centerColor ?? h.center_color, '#555'), hexColor(h.edgeColor ?? h.edge_color, '#222')]; };

async function giftItems(field) {
  if (field === 'collections') {
    return (await apiFetch('/api/gifts')).map((x) => ({ name: x.name || x, img: thumb(x.name || x) }));
  }
  const chosen = state.filterSelections.collections || [];
  if (!chosen.length && field !== 'backdrops') return null;
  const gifts = chosen.length ? chosen.slice(0, 5) : ['Plush Pepe'];
  const lists = await Promise.all(gifts.map(async (gift) => (await apiFetch(`/api/gifts?kind=${VKIND[field]}&gift=${enc(gift)}`)).map((x) => ({
    name: x.name,
    chance: (x.rarityPermille || 0) / 10,
    img: field === 'models' ? `${GIFT_CDN}/model/${enc(gift)}/${enc(x.name)}.png?size=128`
      : field === 'patterns' ? `${GIFT_CDN}/symbol/${enc(gift)}/${enc(x.name)}.png` : '',
    bg: field === 'backdrops' ? backdropColors(x) : null,
  }))));
  return [...new Map(lists.flat().map((x) => [x.name, x])).values()];
}

async function openGrid(field) {
  const box = document.createElement('div');
  box.className = 'vpick';
  box.innerHTML = `<div class="vhead"><button type="button" class="vback">‹</button><b>${VTITLES[field]}</b><button type="button" class="vreset">Сброс</button></div>
    <input class="input" placeholder="Поиск по названию"><div class="vgrid">Загружаю…</div>
    <button type="button" class="vdone">Готово</button>`;
  document.body.append(box);
  const grid = box.querySelector('.vgrid');
  const picked = new Set(state.filterSelections[field] || []);
  const close = () => box.remove();
  box.querySelector('.vback').onclick = close;
  box.querySelector('.vdone').onclick = () => {
    state.filterSelections[field] = [...picked];
    updateFilterPreview(field);
    if (field === 'collections') showHero([...picked][0]);
    close();
  };
  try {
    const chosen = state.filterSelections.collections || [];
    const query = field !== 'collections' && chosen.length === 1 ? `&collection=${enc(chosen[0])}` : '';
    const [items, floors] = await Promise.all([giftItems(field), apiFetch(`/api/floors?field=${field}${query}`).catch(() => ({}))]);
    if (!items) { grid.textContent = 'Сначала выберите коллекцию'; return; }
    if (VMETA[field]) items.forEach((x) => { VMETA[field][x.name] = x; });
    const draw = () => {
      const q = box.querySelector('input').value.trim().toLowerCase();
      grid.innerHTML = items.filter((x) => x.name.toLowerCase().includes(q)).map((x) => `
        <button type="button" class="vtile${picked.has(x.name) ? ' on' : ''}" data-name="${escapeHtml(x.name)}">
          <span class="vpic ${field}" ${x.bg ? `style="background:radial-gradient(circle,${x.bg[0]},${x.bg[1]})"` : ''}>${field === 'collections' ? collectionImg(x.name) : x.img ? `<img loading="lazy" src="${escapeHtml(x.img)}" alt="" onerror="this.remove()">` : ''}</span>
          <b>${escapeHtml(x.name)}</b>
          <small>${x.chance ? `${x.chance}% ` : ''}${floors[x.name] ? `<i>${Number(floors[x.name]).toLocaleString('ru-RU')}</i>` : ''}</small>
        </button>`).join('');
    };
    grid.onclick = (event) => {
      const tile = event.target.closest('.vtile');
      if (!tile) return;
      const { name } = tile.dataset;
      if (picked.has(name)) picked.delete(name); else picked.add(name);
      tile.classList.toggle('on');
    };
    box.querySelector('input').oninput = draw;
    box.querySelector('.vreset').onclick = () => { picked.clear(); draw(); };
    draw();
  } catch (error) { grid.textContent = `Не удалось загрузить: ${error.message}`; }
}

function showHero(name) {
  let hero = document.getElementById('vhero');
  if (!hero) {
    hero = document.createElement('img');
    hero.id = 'vhero';
    document.querySelector('[data-picker-field="collections"]').closest('.picker-field').before(hero);
  }
  hero.hidden = !name;
  if (name) { hero.dataset.gift = name; hero.src = thumb(name); }
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-picker-field]');
  if (!trigger) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  openGrid(trigger.dataset.pickerField);
}, true);
