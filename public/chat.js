// Кнопка чата и окно сообщений.
(() => {
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'chat-fab';
  open.textContent = '💬';
  document.body.append(open);
  open.onclick = () => {
    const box = document.createElement('div');
    box.className = 'vpick';
    box.innerHTML = '<div class="vhead"><button type="button" class="vback">‹</button><b>Чат (тест)</b><span></span></div><div class="chat-list"></div><small></small><input class="input" maxlength="300" placeholder="Сообщение"><button type="button" class="vdone">Отправить</button>';
    document.body.append(box);
    const [list, note, input] = [box.querySelector('.chat-list'), box.querySelector('small'), box.querySelector('input')];
    const show = (data) => {
      note.textContent = data.error || '';
      if (!data.messages) return;
      list.innerHTML = data.messages.map((m) => `<p><b>${escapeHtml(m.name)}</b><br>${escapeHtml(m.text)}</p>`).join('');
      list.scrollTop = list.scrollHeight;
    };
    const load = () => apiFetch('/api/chat').then(show).catch((e) => { note.textContent = e.message; });
    load();
    const timer = setInterval(load, 5000);
    box.querySelector('.vback').onclick = () => { clearInterval(timer); box.remove(); };
    box.querySelector('.vdone').onclick = async () => {
      try {
        const data = await apiFetch('/api/chat', { method: 'POST', body: JSON.stringify({ text: input.value }) });
        if (!data.error) input.value = '';
        show(data);
      } catch (e) { note.textContent = e.message; }
    };
  };
})();
