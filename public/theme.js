(() => {
  const select = document.getElementById('optTheme');
  const root = document.documentElement;
  const themes = new Set([...select.options].map((option) => option.value));
  const setWinterDecor = (enabled) => {
    document.getElementById('winterGarland')?.remove();
    if (!enabled) return;
    const garland = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    garland.id = 'winterGarland';
    garland.setAttribute('viewBox', '0 0 480 54');
    garland.setAttribute('preserveAspectRatio', 'none');
    garland.setAttribute('aria-hidden', 'true');
    garland.innerHTML = `<path d="M-5 5Q60 52 120 18T240 17T360 18T485 5" fill="none" stroke="#52725d" stroke-width="2"/>
      ${Array.from({ length: 16 }, (_, index) => {
        const x = 12 + index * 30;
        const y = Math.round(14 + 24 * Math.abs(Math.sin(index * Math.PI / 7)));
        const colors = ['#e7b85c', '#d97565', '#8fc6aa', '#87a8d7'];
        return `<circle class="garland-light" style="--light-delay:${index * -0.17}s" cx="${x}" cy="${y}" r="3.3" fill="${colors[index % colors.length]}"/>`;
      }).join('')}`;
    document.body.append(garland);
  };
  const apply = (value) => {
    const theme = themes.has(value) ? value : 'obsidian';
    root.dataset.theme = theme;
    select.value = theme;
    setWinterDecor(theme === 'winter');
    const background = theme === 'glossy' ? '#eef7fb' : '#101316';
    window.Telegram?.WebApp?.setHeaderColor(background);
    window.Telegram?.WebApp?.setBackgroundColor(background);
  };
  let saved = 'obsidian';
  try { saved = localStorage.getItem('theme') || saved; } catch {}
  apply(saved);
  select.addEventListener('change', () => {
    try { localStorage.setItem('theme', select.value); } catch {}
    apply(select.value);
  });
  setTimeout(() => document.getElementById('splash')?.classList.add('gone'), 900);
  const photo = window.Telegram?.WebApp?.initDataUnsafe?.user?.photo_url;
  const avatar = document.getElementById('profileAvatar');
  if (photo && avatar) {
    const image = document.createElement('img');
    image.src = photo;
    image.alt = '';
    avatar.replaceChildren(image);
  }
})();
