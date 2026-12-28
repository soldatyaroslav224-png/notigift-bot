(() => {
  const list = document.querySelector('#tab-chat .chat-list');
  const input = document.querySelector('#tab-chat .chat-input');
  const note = document.querySelector('#tab-chat .chat-note');
  const send = document.querySelector('#tab-chat .chat-send');
  const show = (data) => {
    note.textContent = data.error || '';
    list.innerHTML = (data.messages || []).map((message) =>
      `<p><b>${escapeHtml(message.name)}</b><br>${escapeHtml(message.text)}</p>`,
    ).join('') || '<small>Пока нет сообщений</small>';
    list.scrollTop = list.scrollHeight;
  };
  window.loadChat = () => apiFetch('/api/chat').then(show).catch((error) => { note.textContent = error.message; });
  send.addEventListener('click', async () => {
    send.disabled = true;
    try {
      const data = await apiFetch('/api/chat', { method: 'POST', body: JSON.stringify({ text: input.value }) });
      if (!data.error) input.value = '';
      show(data);
    } catch (error) {
      note.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  });
  setInterval(() => {
    if (document.getElementById('tab-chat').classList.contains('active')) window.loadChat();
  }, 5000);
})();
