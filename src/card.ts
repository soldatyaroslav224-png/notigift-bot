import type { Env } from './auth';
import { fairPrice } from './fair';
import { flip, MARKET_NAMES, realMarket } from './flip';
import { giftImageUrl, sendCard } from './notify';
import { buildBuyUrl, buildTgNftUrl } from './markets';
import { marketFloors } from './floors';
import { quote } from './price';

const WEEK = 7 * 86400;

export async function salesLast7d(env: Env, collection: string, model: string): Promise<number[]> {
  const rows = await env.DB.prepare(
    'SELECT price_gram FROM sales WHERE collection = ? AND model = ? AND sold_at > unixepoch() - ? ORDER BY sold_at DESC LIMIT 200',
  ).bind(collection, model, WEEK).all<{ price_gram: number }>();
  return (rows.results || []).map((r) => Number(r.price_gram)).filter((p) => p > 0);
}

export async function salesLast7dForModels(env: Env, models: { collection: string; model: string }[]) {
  const result = new Map<string, number[]>();
  if (!models.length) return result;
  const rows = await env.DB.prepare(
    `SELECT s.collection, s.model, s.price_gram FROM sales s
     JOIN (SELECT DISTINCT json_extract(value,'$.collection') AS c, json_extract(value,'$.model') AS m FROM json_each(?)) w
       ON w.c = s.collection AND w.m = s.model
     WHERE s.sold_at > unixepoch() - ? ORDER BY s.sold_at DESC LIMIT 2000`,
  ).bind(JSON.stringify(models), WEEK).all<{ collection: string; model: string; price_gram: number }>();
  for (const r of rows.results || []) {
    const key = `${r.collection}\u0000${r.model}`;
    (result.get(key) || result.set(key, []).get(key)!).push(Number(r.price_gram));
  }
  return result;
}

export function rates(env: Env) {
  return { usd: Number(env.GRAM_TO_USD || '0.72'), stars: Number(env.GRAM_TO_STARS || '48.3') };
}

const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const gram = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export async function sendListingCard(env: Env, chatId: number, l: any, filterName: string): Promise<boolean> {
  const r = rates(env);
  const buyUrl = buildBuyUrl(l.market, l.collection, l.gift_number, l.buy_url);
  const market = realMarket(l.market, buyUrl);
  const floors: Record<string, number> = l.floors || (l.model_floor ? { [market]: l.model_floor } : {});
  const f = flip(env, market, l.price_gram, floors);
  const offers = (await marketFloors(env, [l], { persistCache: false }))
    .get(`${l.collection}|${l.model}`) || [];
  const fair = await fairPrice(env, { ...l, floors, offers });
  const rareBackdrop = (Number(l.backdrop_rarity) > 0 && Number(l.backdrop_rarity) <= 1.5)
    || /black|onyx/i.test(l.backdrop);
  const black = /black|onyx/i.test(l.backdrop);
  const backdropQuote = rareBackdrop
    ? await quote(env, l).catch((error) => { console.error('rare backdrop estimate', String(error)); return null; })
    : null;
  const ratio = f ? l.price_gram / f.floor : 0;
  const head = !f ? '🆕 <b>НОВЫЙ ЛОТ</b> · сравнить пока не с чем'
    : f.profit > 0 && f.pct >= 3 ? `🟢 <b>ОКУП +${gram(f.profit)} GRAM (+${f.pct.toFixed(0)}%) чистыми</b>`
      : ratio >= 2 ? `🔴 <b>ДОРОЖЕ в ${ratio.toFixed(2)} раза</b>`
        : ratio > 1.03 ? `🔴 <b>ДОРОЖЕ на ${((ratio - 1) * 100).toFixed(0)}%</b>` : '🟡 <b>ОКОЛО ФЛОРА</b> · после комиссий без прибыли';
  const trait = (title: string, name: string, rarity: number) => `${title}: <b>${esc(name)}</b>${rarity ? ` · ${rarity}%` : ''}`;
  const lines = [
    head,
    f && ratio < 0.5 ? '⚠️ Подозрительно дёшево: проверьте атрибуты перед покупкой' : '',
    f && f.entries.length === 1 ? '⚠️ Мало данных: цена только с 1 площадки' : '',
    `<b>${esc(l.collection)} #${l.gift_number}</b> · ${MARKET_NAMES[market] || esc(market)}`,
    `💎 <b>${gram(l.price_gram)} GRAM</b> · $${gram(l.price_gram * r.usd)} · ⭐️ ${Math.round(l.price_gram * r.stars)}`,
    fair ? `📉 Минимум модели: <b>${gram(fair.model_floor)} GRAM</b>` : '',
    fair ? `📐 Справедливая цена модели: <b>${gram(fair.fair_price)} GRAM</b>` : '',
    backdropQuote?.backdrop_assessed
      ? `🎨 С учётом фона ${esc(l.backdrop)}: <b>${gram(backdropQuote.fair_price)} GRAM</b> (точные лоты)`
      : backdropQuote?.backdrop_estimated
        ? `🎨 С учётом фона ${esc(l.backdrop)}: оценка <b>${gram(backdropQuote.fair_price)} GRAM</b>`
        : '',
    f ? `📍 Самый низкий лот: <b>${gram(f.floor)} GRAM</b> (${MARKET_NAMES[f.sellMarket]})` : '',
    f && f.entries.length > 1 ? f.entries.map(([m, p]) => `${MARKET_NAMES[m] || m} ${gram(p)}`).join(' · ') : '',
    f ? `💸 Комиссия продажи ${(f.sellFee * 100).toFixed(1)}%${f.transferStars ? ` · перенос ${f.transferStars} ⭐️` : ''}` : '',
    ' ',
    trait('Модель', l.model, l.model_rarity),
    trait('Фон', l.backdrop, l.backdrop_rarity),
    trait('Узор', l.pattern, l.pattern_rarity),
    l.is_monochrome ? '⚫️ <b>Монохром</b>' : black ? '🖤 Чёрный фон' : '',
    `🎯 ${esc(filterName)}${f ? ' · цены не старше 10 мин' : ''}`,
  ].filter(Boolean);
  return sendCard(env.BOT_TOKEN.trim(), chatId, lines.join('\n'), giftImageUrl(l.collection, l.gift_number), {
    buyUrl, openUrl: l.tg_url || buildTgNftUrl(l.collection, l.gift_number),
  }, l.notification_image);
}
