// Карточка с картинкой подарка. Если Telegram не смог загрузить фото, шлём текст.
export interface CardButtons { buyUrl: string; openUrl: string }

const API = (token: string, method: string) => `https://api.telegram.org/bot${token}/${method}`;

export async function sendCard(
  token: string,
  chatId: number,
  caption: string,
  photoUrl: string | null,
  buttons: CardButtons,
  photoDataUrl?: string,
): Promise<boolean> {
  const keyboard = { inline_keyboard: [[
    { text: '🛒 Купить', url: buttons.buyUrl },
    { text: '🔗 Открыть', url: buttons.openUrl },
  ]] };
  const safeCaption = caption.length > 1000 ? `${caption.slice(0, 997)}…` : caption;
  if (photoDataUrl && photoDataUrl.length <= 500_000) {
    const match = photoDataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (match) {
      try {
        const bytes = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
        const form = new FormData();
        form.set('chat_id', String(chatId));
        form.set('photo', new Blob([bytes], { type: 'image/png' }), 'notigift.png');
        form.set('caption', safeCaption);
        form.set('parse_mode', 'HTML');
        form.set('reply_markup', JSON.stringify(keyboard));
        const uploaded = await fetch(API(token, 'sendPhoto'), { method: 'POST', body: form });
        if (uploaded.ok) return true;
        console.error('custom notification image rejected by Telegram', uploaded.status);
      } catch (error) {
        console.error('custom notification image upload failed', String(error));
      }
    } else {
      console.error('custom notification image has invalid data URL');
    }
  }
  if (photoUrl) {
    const res = await fetch(API(token, 'sendPhoto'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, photo: photoUrl, caption: safeCaption, parse_mode: 'HTML', reply_markup: keyboard }),
    });
    if (res.ok) return true;
  }
  const res = await fetch(API(token, 'sendMessage'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: caption, parse_mode: 'HTML', reply_markup: keyboard, disable_web_page_preview: true }),
  });
  return res.ok;
}

// Картинка подарка по шаблону, который используют открытые проекты про Telegram Gifts.
export function giftImageUrl(collection: string, number: number): string {
  const slug = collection.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return `https://nft.fragment.com/gift/${slug}-${number}.medium.jpg`;
}
