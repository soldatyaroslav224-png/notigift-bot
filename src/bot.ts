import { isUserAllowed, type Env } from './auth';
import { quote } from './price';
import { withTokens } from './tokens';
import { fetchGift } from './gift';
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
  const modelFloor = listing.floor_is_baseline ? 0 : listing.model_floor || 0;
  const floor = modelFloor || listing.collection_floor || 0;
  const scope = modelFloor ? 'модели' : 'коллекции';
  const diff = calcDiffPct(listing.price_gram, floor);
  const profit = floor * 0.98 - listing.price_gram; // минус ~2% комиссии при перепродаже
  const headline = diff === null ? '⚪️ <b>ФЛОР НЕИЗВЕСТЕН</b>'
    : !modelFloor ? `${diff < 0 ? '🟢 ДЕШЕВЛЕ' : '🔴 ДОРОЖЕ'} флора коллекции на ${fmtNum(Math.abs(diff), 1)}%`
    : profit > 0 ? `🟢🟢 <b>ОКУП +${fmtNum(profit)} GRAM</b> (на ${fmtNum(-diff, 1)}% ниже флора)`
      : diff <= 0.5 ? '🟡 <b>ПО ФЛОРУ</b> (с комиссией без прибыли)'
        : `🔴 <b>ПЕРЕПЛАТА +${fmtNum(diff, 1)}%</b>`;
  const names: Array<[string, number | null | undefined]> = [['Portals', floors?.floor_portals], ['MRKT', floors?.floor_mrkt],
    ['Telegram', floors?.floor_telegram], ['Fragment', floors?.floor_fragment]];
  const markets = names.filter(([, v]) => v).map(([n, v]) => `   ${n}: ${fmtNum(v!)}`);
  const trait = (title: string, value: string, rarity?: number) =>
    `${title}: <b>${esc(value)}</b>${rarity ? ` (${rarity}%)` : ''}`;
  return [
    headline,
    '',
    `🎁 <b>${esc(listing.collection)} #${listing.gift_number}</b> · ${esc(label)}`,
    `💰 Цена: <b>${fmtNum(listing.price_gram)} GRAM</b> (≈$${fmtNum(usd)} · ⭐️${stars.toLocaleString('ru-RU')})`,
    floor ? `📊 Флор ${scope}: <b>${fmtNum(floor)} GRAM</b>` : '',
    ...markets,
    '',
    trait('Модель', listing.model, listing.model_rarity),
    trait('Фон', listing.backdrop, listing.backdrop_rarity),
    trait('Узор', listing.pattern, listing.pattern_rarity),
    /black/i.test(listing.backdrop) ? '⚫️ Чёрный фон' : '',
    reason ? `\n🎯 <i>Фильтр: ${esc(reason)}</i>` : '',
  ].filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n');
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
  let stats: { total: number; on_count: number; lots: number } | null = null;
  try {
    stats = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM filters) AS total, (SELECT COUNT(*) FROM filters WHERE enabled = 1) AS on_count,
       (SELECT COUNT(*) FROM listings WHERE listed_at > unixepoch() - 600) AS lots`,
    ).first();
  } catch (error) { console.error('start stats', String(error)); }
  const text = [
    `👋 <b>${esc(username)}</b>`,
    stats ? `<blockquote>🎯 Включено фильтров: <b>${stats.on_count} из ${stats.total}</b>\n🆕 Лотов за 10 минут: <b>${stats.lots}</b></blockquote>` : '⚠️ База данных сейчас не отвечает, алерты не отправляются.',
    stats && !stats.on_count ? '⚠️ Включите хотя бы один фильтр, чтобы получать алерты.' : '',
    stats && !stats.lots ? '⚠️ Новых лотов нет: проверьте, запущен ли коллектор на ПК.' : '',
    '💡 <i>Пришлите ссылку t.me/nft/..., и я покажу цену.</i>',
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
    const item = await fetchGift(parsed.slug, parsed.number);
    const found = item ? await quote(await withTokens(env), item) : null;
    const price = found ? `≈ <b>${found.price.toFixed(2)} GRAM</b> · ⭐️ ${Math.round(found.price * Number(env.GRAM_TO_STARS || '48.3'))}\nСовпадение: ${found.level}` : 'Не удалось найти цену';
    await tgApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: item ? `🎁 <b>${esc(item.collection)} #${parsed.number}</b>\n${price}\n\nМодель: ${esc(item.model)} · ${item.model_rarity}%\nФон: ${esc(item.backdrop)} · ${item.backdrop_rarity}%\nУзор: ${esc(item.pattern)} · ${item.pattern_rarity}%` : 'Подарок не найден.',
    });
    return;
  }
  await tgApi(env, 'sendMessage', {
    chat_id: chatId,
    text: '🤔 Не понял сообщение.\nВыбери раздел в меню ниже 👇',
    reply_markup: { inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: env.WEBAPP_URL } }]] },
  });
}
