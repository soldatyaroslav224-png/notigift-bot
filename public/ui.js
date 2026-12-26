// Кнопки вместо списков и галочек, вид «список / сетка» с запоминанием.
function segmented(id, labels) {
  const select = document.getElementById(id);
  if (!select) return;
  const bar = document.createElement('div');
  bar.className = 'seg';
  const draw = () => bar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === select.value));
  [...select.options].forEach((option, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.v = option.value;
    button.textContent = labels?.[index] || option.textContent;
    button.onclick = () => { select.value = option.value; select.dispatchEvent(new Event('change')); draw(); };
    bar.append(button);
  });
  select.hidden = true;
  select.after(bar);
  select.addEventListener('change', draw);
  document.addEventListener('click', () => setTimeout(draw, 0));
  draw();
}
segmented('fMonochrome', ['Без разницы', 'Да', 'Нет']);
segmented('fDeal');
segmented('optUnit', ['GRAM', '⭐️ Stars']);

(() => {
  const list = document.getElementById('feedList');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'view-toggle';
  const apply = () => {
    let grid = false;
    try { grid = localStorage.getItem('view') === 'grid'; } catch {}
    list.classList.toggle('grid', grid);
    toggle.textContent = grid ? '☰ Списком' : '▦ Сеткой';
  };
  toggle.onclick = () => {
    try { localStorage.setItem('view', list.classList.contains('grid') ? 'list' : 'grid'); } catch {}
    apply();
  };
  list.before(toggle);
  apply();
})();
