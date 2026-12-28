import type { Env } from './auth';
import { fairPrice } from './fair';
import { flip, MARKET_NAMES, realMarket } from './flip';
import { giftImageUrl, sendCard } from './notify';
import { buildBuyUrl, buildTgNftUrl } from './markets';
import { marketFloors } from './floors';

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
const rarity = (value: number) => Number(Number(value || 0).toFixed(2));

export async function sendListingCard(env: Env, chatId: number, l: any, filterName: string): Promise<boolean> {
  const r = rates(env);
  const buyUrl = buildBuyUrl(l.market, l.collection, l.gift_number, l.buy_url);
  const market = realMarket(l.market, buyUrl);
  const floors: Record<string, number> = l.floors || (l.model_floor ? { [market]: l.model_floor } : {});
  const offers = (await marketFloors(env, [l], { persistCache: false }))
    .get(`${l.collection}|${l.model}`) || [];
  const fair = await fairPrice(env, { ...l, floors, offers });
  const monoFloors = fair?.monochrome_assessed
    ? Object.fromEntries(fair.markets)
    : floors;
  const f = flip(env, market, l.price_gram, monoFloors);
  const ratio = f ? l.price_gram / f.floor : 1;
  const head = f && f.profit > 0 && f.pct >= 3 ? `🟢 <b>ОКУП +${gram(f.profit)} GRAM (+${f.pct.toFixed(0)}%)</b>`
    : !f || ratio <= 1.03 ? '🟡 <b>Около флора</b>'
      : ratio >= 2 ? `🔴 <b>Дороже в ${ratio.toFixed(2)}x</b>`
        : `🔴 <b>Дороже на ${((ratio - 1) * 100).toFixed(0)}%</b>`;
  const marketPrices = fair?.monochrome_assessed ? fair.markets : Object.entries(floors);
  const abbreviations: Record<string, string> = { telegram: 'TG', portals: 'Portals', fragment: 'Frag', mrkt: 'MRKT', tonnel: 'Tonnel' };
  const marketLine = ['telegram', 'portals', 'fragment', 'mrkt', 'tonnel'].map((name) => {
    const price = marketPrices.find(([marketName]) => marketName === name)?.[1];
    return `${abbreviations[name]} ${price ? gram(Number(price)) : '—'}`;
  }).join(' · ');
  const floorLabel = f
    ? `Флор модели: ${gram(f.floor)} GRAM (${MARKET_NAMES[f.sellMarket] || esc(f.sellMarket)})`
    : 'Флор модели: нет данных';
  const transferLabel = f?.transferStars ? ` · перенос ${f.transferStars} ⭐️` : ' · без переноса';
  const totalFee = f ? (1 - (1 - f.buyFee) * (1 - f.sellFee)) * 100 : 0;
  const feeLabel = f ? `Комиссия ${totalFee.toFixed(0)}%${transferLabel}` : 'Комиссия — · без переноса';
  const trait = (title: string, name: string, chance: number) =>
    `${title}: ${esc(name)} · ${rarity(chance)}%`;
  const lines = [
    head,
    `<b>${esc(l.collection)} #${l.gift_number}</b> · ${MARKET_NAMES[market] || esc(market)}`,
    `💎 ${gram(l.price_gram)} GRAM · $${gram(l.price_gram * r.usd)} · ⭐️ ${Math.round(l.price_gram * r.stars)}`,
    `<blockquote>${floorLabel}\n${marketLine}\n${feeLabel}</blockquote>`,
    `<blockquote>${trait('Модель', l.model, l.model_rarity)}\n${trait('Фон', l.backdrop, l.backdrop_rarity)}\n${trait('Узор', l.pattern, l.pattern_rarity)}${l.is_monochrome ? '\n⚫️ Монохром' : ''}</blockquote>`,
    l.is_monochrome && fair?.monochrome_insufficient ? 'Оценка по монохрому: мало данных' : '',
    `🎯 ${esc(filterName)}`,
  ].filter(Boolean);
  return sendCard(env.BOT_TOKEN.trim(), chatId, lines.join('\n'), giftImageUrl(l.collection, l.gift_number), {
    buyUrl, openUrl: l.tg_url || buildTgNftUrl(l.collection, l.gift_number),
  }, l.notification_image);
}
