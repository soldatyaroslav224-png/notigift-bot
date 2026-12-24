import { isUserAllowed, type Env } from './auth';
import { calcDiffPct, type ListingInput } from './filters';
import { buildBuyUrl, buildTgNftUrl, MARKET_LABELS, parseGiftLink } from './markets';

function esc(value: string): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtNum(value: number, digits = 2): string {
  return Number(value).toLocaleString('ru-RU', { maximumFractionDigits: digits });
}

export async function tgApi(env: Env, method: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN.trim()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json() as { ok?: boolean; description?: string };
  if (!response.ok || data.ok !== true) {
    throw new Error(`Telegram API ${method} failed: ${data.description || `HTTP ${response.status}`}`);
  }
  return data;
}

export interface FloorSummary {
  floor_portals?: number | null;
  floor_telegram?: number | null;
  floor_mrkt?: number | null;
  floor_fragment?: number | null;
}

export function formatListingCardHtml(
  env: Env,
  listing: ListingInput,
  reason: string,
  floors?: FloorSummary,
): string {
  const label = MARKET_LABELS[listing.market] || listing.market;
  const usd = listing.price_gram * Number(env.GRAM_TO_USD || '0.72');
  const stars = Math.round(listing.price_gram * Number(env.GRAM_TO_STARS || '48.3'));
  const diff = listing.floor_is_baseline ? null : calcDiffPct(listing.price_gram, listing.model_floor || 0);
  const diffLine = diff === null
    ? '➖ Первый лот / базовый флор'
    : diff < 0
      ? `📉 <b>${fmtNum(Math.abs(diff), 1)}% ниже флора модели</b>`
      : diff > 0
        ? `⚠️ ${fmtNum(diff, 1)}% выше флора модели`
        : '➖ На уровне флора модели';
  const marketFloors = [
    floors?.floor_portals && `Portals от ${fmtNum(floors.floor_portals)}`,
    floors?.floor_telegram && `Telegram от ${fmtNum(floors.floor_telegram)}`,
    floors?.floor_mrkt && `MRKT от ${fmtNum(floors.floor_mrkt)}`,
    floors?.floor_fragment && `Fragment от ${fmtNum(floors.floor_fragment)}`,
  ].filter(Boolean);
  const lines = [
    `🆕 <b>Новый лот · ${esc(label)}</b>`,
    `<blockquote>🎁 <b>${esc(listing.collection)} #${listing.gift_number}</b>\n${esc(listing.model)} ${listing.model_rarity ?? 0}% · ${esc(listing.backdrop)} ${listing.backdrop_rarity ?? 0}% · ${esc(listing.pattern)} ${listing.pattern_rarity ?? 0}%</blockquote>`,
    `💰 <b>${fmtNum(listing.price_gram)} GRAM</b> · ${esc(label)}`,
    `💵 ≈ ${fmtNum(usd)} USDT · ⭐️ ${stars.toLocaleString('ru-RU')}`,
  ];
  if (listing.model_floor && listing.model_floor > 0) {
    const collectionFloor = listing.collection_floor ? ` · коллекция ${fmtNum(listing.collection_floor)}` : '';
    lines.push(`📊 Флор модели <b>${fmtNum(listing.model_floor)}</b>${collectionFloor}`);
  }
  lines.push(diffLine);
  if (marketFloors.length) lines.push(`💹 За 24ч: ${marketFloors.join(' · ')}`);
  if (listing.is_monochrome) lines.push('⚫️ Monochrome');
  if (reason) lines.push(`🎯 <i>Почему пришло: "${esc(reason)}"</i>`);
  return lines.join('\n');
}

export async function sendListingAlert(
  env: Env,
  chatId: number,
  listing: ListingInput,
  reason: string,
  floors?: FloorSummary,
): Promise<unknown> {
  const text = formatListingCardHtml(env, listing, reason, floors);
  const replyMarkup = {
    inline_keyboard: [[
      { text: '🛒 Купить', url: buildBuyUrl(listing.market, listing.collection, listing.gift_number, listing.buy_url) },
      { text: '🔗 Открыть', url: listing.tg_url || buildTgNftUrl(listing.collection, listing.gift_number) },
    ]],
  };
  if (listing.image_url && /^https:\/\//i.test(listing.image_url)) {
    return tgApi(env, 'sendPhoto', {
      chat_id: chatId, photo: listing.image_url, caption: text, parse_mode: 'HTML', reply_markup: replyMarkup,
    });
  }
  return tgApi(env, 'sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: false, reply_markup: replyMarkup,
  });
}

export async function sendStartMenu(env: Env, chatId: number, username: string): Promise<unknown> {
  await env.DB.prepare(
    "INSERT INTO filters (user_id, name) SELECT ?, 'Все новые лоты' WHERE NOT EXISTS (SELECT 1 FROM filters WHERE user_id = ?)",
  ).bind(chatId, chatId).run();
  const filterStats = await env.DB.prepare(
    'SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS active FROM filters WHERE user_id = ? OR user_id = 0',
  ).bind(chatId).first<{ total: number; active: number }>();
  const dayStart = Math.floor(new Date().setUTCHours(0, 0, 0, 0) / 1000);
  const alertStats = await env.DB.prepare(
    'SELECT COUNT(*) AS total, SUM(CASE WHEN sent_at >= ? THEN 1 ELSE 0 END) AS today FROM sent_alerts WHERE user_id = ?',
  ).bind(dayStart, chatId).first<{ total: number; today: number }>();
  const text = [
    `👋 <b>${esc(username)}</b> · 🟢 Трекер работает`,
    `<blockquote>💎 <b>Приватный доступ</b> · NotiGift\n🎯 Активные фильтры: <b>${filterStats?.active ?? 0} из ${filterStats?.total ?? 0}</b>\n🔔 Найдено сегодня: <b>${alertStats?.today ?? 0}</b> · всего ${alertStats?.total ?? 0}</blockquote>`,
    '🟢 Telegram  🟢 MRKT  🟢 Portals · Fragment',
    '💡 <i>Отправь ссылку на подарок (<code>t.me/nft/...</code>) — покажу его оценку и флоры.</i>',
  ].join('\n');
  return tgApi(env, 'sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📱 Открыть приложение', web_app: { url: env.WEBAPP_URL } }],
        [
          { text: '👤 Аккаунт', web_app: { url: `${env.WEBAPP_URL}?tab=profile` } },
          { text: '📊 Аналитика', web_app: { url: `${env.WEBAPP_URL}?tab=analytics` } },
        ],
      ],
    },
  });
}

export async function handleBotUpdate(env: Env, update: any): Promise<void> {
  const message = update.message;
  if (!message?.chat || !message?.from) return;
  const chatId = Number(message.chat.id);
  const userId = Number(message.from.id);
  const text = String(message.text || '').trim();
  const username = message.from.username || message.from.first_name || 'Трейдер';

  if (!isUserAllowed(env, userId)) {
    await tgApi(env, 'sendMessage', {
      chat_id: chatId, text: `Приватный бот. Твой Telegram ID: ${userId}`,
    });
    return;
  }
  if (/^\/start(?:@notigiftbot)?(?:\s|$)/i.test(text) || /^\/menu(?:\s|$)/i.test(text)) {
    await sendStartMenu(env, chatId, username);
    return;
  }
  if (text.startsWith('/id')) {
    await tgApi(env, 'sendMessage', { chat_id: chatId, text: `Твой Telegram ID: <code>${userId}</code>`, parse_mode: 'HTML' });
    return;
  }

  const parsed = parseGiftLink(text);
  if (parsed) {
    const row = await env.DB.prepare(
      "SELECT * FROM listings WHERE LOWER(REPLACE(collection, ' ', '')) = LOWER(?) AND gift_number = ? ORDER BY listed_at DESC LIMIT 1",
    ).bind(parsed.slug, parsed.number).first<ListingInput>();
    if (!row) {
      await tgApi(env, 'sendMessage', {
        chat_id: chatId,
        text: `🔍 Подарок <b>${esc(parsed.slug)} #${parsed.number}</b> пока не найден в базе.`,
        parse_mode: 'HTML',
      });
      return;
    }
    const floors = await env.DB.prepare(
      'SELECT floor_portals, floor_telegram, floor_mrkt, floor_fragment FROM model_floors WHERE collection = ? AND model = ? LIMIT 1',
    ).bind(row.collection, row.model).first<FloorSummary>();
    await sendListingAlert(env, chatId, row, 'Оценка по ссылке', floors || undefined);
    return;
  }
  await tgApi(env, 'sendMessage', {
    chat_id: chatId,
    text: '🤔 Не понял сообщение.\nВыбери раздел в меню ниже 👇',
    reply_markup: { inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: env.WEBAPP_URL } }]] },
  });
}
