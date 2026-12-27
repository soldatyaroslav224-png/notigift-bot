(() => {
  const tierNames = ['Free', 'Plus', 'PRO'];
  const durationFor = (selectId, customId) => {
    const value = document.getElementById(selectId).value;
    return value === 'custom' ? Number(document.getElementById(customId).value) : Number(value);
  };
  const showMessage = (id, message, error = false) => {
    const target = document.getElementById(id);
    target.textContent = message;
    target.classList.toggle('error-text', error);
  };
  const dateLabel = (timestamp) => timestamp
    ? new Date(Number(timestamp) * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
    : 'Без срока';

  const renderKeys = async () => {
    const list = document.getElementById('keyList');
    try {
      const { items = [] } = await apiFetch('/api/keys');
      list.innerHTML = items.length ? items.map((item) => `<div class="key-row">
        <code>${escapeHtml(item.code)}</code><span>${tierNames[Number(item.tier) - 1]} · ${Number(item.duration_days)} дн.</span>
        <small>${item.used_by ? 'Использован' : 'Активен'}</small></div>`).join('') : '<small>Ключей пока нет</small>';
    } catch (error) {
      list.textContent = error.message;
    }
  };

  window.renderProfile = async (data) => {
    const user = data.user || {};
    const name = user.username || user.first_name || 'NotiGift';
    const tier = Number(data.subscription?.tier) || 1;
    window.profileTier = tier;
    window.setFeedRefreshRate?.(tier);
    document.getElementById('profileName').textContent = name;
    const avatar = document.getElementById('profileAvatar');
    if (!avatar.querySelector('img')) avatar.textContent = name[0].toUpperCase();
    document.getElementById('profileTier').textContent = tierNames[tier - 1];
    document.getElementById('profileTier').dataset.tier = String(tier);
    document.getElementById('profileExpiry').textContent = tier === 1
      ? 'Базовые возможности'
      : `До ${dateLabel(data.subscription?.expires_at)}`;
    document.getElementById('profileFeatures').textContent = tier === 3
      ? 'Все фильтры · ускоренный поиск 3×'
      : tier === 2 ? 'Уведомления в личные сообщения · базовые фильтры'
        : 'Лента · базовые фильтры · уведомления выключены';
    document.getElementById('statFound').textContent = data.stats?.found ?? 0;
    document.getElementById('statFilters').textContent = data.stats?.filters ?? 0;
    document.getElementById('statMarkets').textContent = data.stats?.markets ?? 4;
    document.getElementById('ownerPanel').hidden = !data.is_owner;
    const mono = document.getElementById('fMonochrome');
    if (mono) {
      mono.disabled = tier < 3;
      mono.nextElementSibling?.querySelectorAll('button').forEach((button) => { button.disabled = tier < 3; });
      const badge = document.getElementById('monoProBadge');
      if (badge) badge.hidden = tier >= 3;
    }
    const sync = document.getElementById('btnSync');
    sync.disabled = tier < 3;
    sync.title = tier < 3 ? 'Ускоренный поиск доступен на PRO' : 'Запустить ускоренный поиск';
    if (data.is_owner) await renderKeys();
  };
  if (window.pendingProfileData) window.renderProfile(window.pendingProfileData);

  document.getElementById('keyDuration').addEventListener('change', (event) => {
    document.getElementById('keyCustomDuration').hidden = event.target.value !== 'custom';
  });
  document.getElementById('createKey').addEventListener('click', async () => {
    const output = document.getElementById('createdKey');
    output.hidden = true;
    try {
      const result = await apiFetch('/api/keys/create', {
        method: 'POST',
        body: JSON.stringify({
          tier: Number(document.getElementById('keyTier').value),
          duration_days: durationFor('keyDuration', 'keyCustomDuration'),
        }),
      });
      output.innerHTML = `<code>${escapeHtml(result.key.code)}</code><button class="button secondary" type="button">Копировать</button>`;
      output.hidden = false;
      output.querySelector('button').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(result.key.code);
          output.querySelector('button').textContent = 'Скопировано';
        } catch (error) {
          output.querySelector('button').textContent = 'Не удалось скопировать';
          console.error('clipboard copy failed', error);
        }
      });
      await renderKeys();
    } catch (error) {
      output.textContent = error.message;
      output.hidden = false;
    }
  });
  document.getElementById('redeemButton').addEventListener('click', async () => {
    const button = document.getElementById('redeemButton');
    button.disabled = true;
    try {
      await apiFetch('/api/keys/redeem', {
        method: 'POST',
        body: JSON.stringify({ code: document.getElementById('redeemKey').value }),
      });
      document.getElementById('redeemKey').value = '';
      showMessage('redeemMessage', 'Подписка активирована');
      await loadProfile();
    } catch (error) {
      showMessage('redeemMessage', error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('testSubscription').addEventListener('click', async () => {
    try {
      const tier = Number(document.getElementById('testTier').value);
      await apiFetch('/api/subscription/test', {
        method: 'POST',
        body: JSON.stringify({
          tier,
          duration_days: tier === 1 ? null : Number(document.getElementById('testDuration').value),
        }),
      });
      showMessage('testMessage', 'Тестовый тариф обновлён');
      await loadProfile();
    } catch (error) {
      showMessage('testMessage', error.message, true);
    }
  });
  document.getElementById('resetSubscription').addEventListener('click', async () => {
    try {
      await apiFetch('/api/subscription/test', {
        method: 'POST',
        body: JSON.stringify({ tier: 1 }),
      });
      showMessage('testMessage', 'Тариф сброшен на Free');
      await loadProfile();
    } catch (error) {
      showMessage('testMessage', error.message, true);
    }
  });
})();
