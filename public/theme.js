// Второй дизайн, загрузочный экран и аватар из Telegram.
(() => {
  const read = () => { try { return localStorage.getItem('theme') || 'classic'; } catch { return 'classic'; } };
  const select = document.getElementById('optTheme');
  const apply = (theme) => { document.documentElement.dataset.theme = theme; if (select) select.value = theme; };
  apply(read());
  select?.addEventListener('change', () => {
    try { localStorage.setItem('theme', select.value); } catch {}
    apply(select.value);
    const toggle = document.querySelector('.view-toggle');
    if (toggle && select.value === 'market' && !document.getElementById('feedList').classList.contains('grid')) toggle.click();
  });
  setTimeout(() => document.getElementById('splash')?.classList.add('gone'), 1200);
  const photo = window.Telegram?.WebApp?.initDataUnsafe?.user?.photo_url;
  const avatar = document.querySelector('.avatar');
  if (photo && avatar) {
    const img = document.createElement('img');
    img.src = photo;
    img.alt = '';
    avatar.replaceChildren(img);
  }
})();

// выбор темы живёт в профиле
(() => {
  const row = document.getElementById('optTheme')?.closest('label');
  const profile = document.querySelector('.avatar')?.closest('.screen, section');
  if (row && profile) { row.classList.add('card'); profile.append(row); }
})();
