import type { Env } from './auth';
import { evaluate, type Verdict } from './profit';
import { fairPrice } from './fair';
import { feeFor } from './fees';
import { giftImageUrl, sendCard } from './notify';
import { buildBuyUrl, buildTgNftUrl } from './markets';

const WEEK = 7 * 86400;
const modelKey = (collection: string, model: string) => `${collection}\u0000${model}`;

// Продажи модели за 7 дней. Таблица sales пока пуста, пока не подключены коллекторы продаж.
export async function salesLast7d(env: Env, collection: string, model: string): Promise<number[]> {
  const rows = await env.DB.prepare(
    'SELECT price_gram FROM sales WHERE collection = ? AND model = ? AND sold_at > unixepoch() - ? ORDER BY sold_at DESC LIMIT 200',
  ).bind(collection, model, WEEK).all<{ price_gram: number }>();
  return (rows.results || []).map((r) => Number(r.price_gram)).filter((p) => p > 0);
}

export async function salesLast7dForModels(
  env: Env,
  models: { collection: string; model: string }[],
): Promise<Map<string, number[]>> {
  const unique = [...new Map(models.map((entry) => [modelKey(entry.collection, entry.model), entry])).values()];
  if (!unique.length) return new Map();
  const rows = await env.DB.prepare(
    `WITH wanted AS (
       SELECT json_extract(value, '$.collection') AS collection,
              json_extract(value, '$.model') AS model
       FROM json_each(?)
     ), ranked AS (
       SELECT s.collection, s.model, s.price_gram,
              ROW_NUMBER() OVER (PARTITION BY s.collection, s.model ORDER BY s.sold_at DESC) AS row_num
       FROM sales s JOIN wanted w ON w.collection = s.collection AND w.model = s.model
       WHERE s.sold_at > unixepoch() - ?
     )
     SELECT collection, model, price_gram FROM ranked WHERE row_num <= 200`,
  ).bind(JSON.stringify(unique), WEEK).all<{ collection: string; model: string; price_gram: number }>();
  const result = new Map<string, number[]>();
  for (const row of rows.results || []) {
    const key = modelKey(row.collection, row.model);
    const prices = result.get(key) || [];
    prices.push(Number(row.price_gram));
    result.set(key, prices);
  }
  return result;
}

export function rates(env: Env) {
  return {
    usd: Number(env.GRAM_TO_USD || '0.72'),
    stars: Number(env.GRAM_TO_STARS || '48.3'),
  };
}

export function buildCaption(
  listing: { collection: string; gift_number: number; model: string; backdrop: string; pattern: string;
    model_rarity: number; backdrop_rarity: number; pattern_rarity: number; price_gram: number; market: string;
    model_floor?: number; collection_floor?: number },
  v: Verdict,
  env: Env,
  filterName: string,
): string {
  const r = rates(env);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const usd = (listing.price_gram * r.usd).toFixed(2);
  const stars = Math.round(listing.price_gram * r.stars).toLocaleString('ru-RU');
  const gram = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  const base = listing.model_floor || listing.collection_floor || 0;
  const trait = (title: string, name: string, rarity: number) => `${title}: <b>${esc(name)}</b>${rarity ? ` · ${rarity}%` : ''}`;
  const lines = [
    v.text,
    `🎁 <b>${esc(listing.collection)} #${listing.gift_number}</b>`,
    '',
    `💎 <b>${gram(listing.price_gram)} GRAM</b>   ⭐️ <b>${stars}</b>   ≈ $${usd}`,
    base ? `📊 Флор ${listing.model_floor ? 'модели' : 'коллекции'}: ${gram(base)} GRAM · ⭐️ ${Math.round(base * r.stars).toLocaleString('ru-RU')}` : '',
    (listing as any).sales?.avg ? `🧾 Средняя продажа коллекции за месяц: ${gram((listing as any).sales.avg / r.usd)} GRAM` : '',
    `🏪 ${esc(listing.market.toUpperCase())}`,
    '',
    `<blockquote>${trait('Модель', listing.model, listing.model_rarity)}\n${trait('Фон', listing.backdrop, listing.backdrop_rarity)}\n${trait('Узор', listing.pattern, listing.pattern_rarity)}</blockquote>`,
    `🎯 ${esc(filterName)}`,
  ].filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== ''));
  return lines.join('\n');
}

// «в 2.36 раза дороже» вместо «на 136%»
export function relation(price: number, base: number): string {
  const k = price / base;
  if (k >= 2) return `в ${k.toFixed(2)} раза дороже`;
  if (k > 1.01) return `дороже на ${((k - 1) * 100).toFixed(0)}%`;
  if (k < 0.99) return `дешевле на ${((1 - k) * 100).toFixed(0)}%`;
  return 'по средней цене';
}

export async function sendListingCard(
  env: Env,
  chatId: number,
  listing: any,
  filterName: string,
): Promise<boolean> {
  const sales = await salesLast7d(env, listing.collection, listing.model);
  const floor = listing.model_floor || null;
  const v = evaluate(listing.price_gram, listing.market, sales, floor, env as any);
  const fair = await fairPrice(env, listing);
  if (fair && v.target === null) {
    const profit = fair.price * (1 - feeFor(listing.market, env as any)) - listing.price_gram;
    const diff = ((listing.price_gram - fair.price) / fair.price) * 100;
    const head = profit / listing.price_gram >= 0.03 ? `🟢 <b>ВЫГОДНО: +${profit.toFixed(1)} GRAM расчётно</b>`
      : diff > 1 ? `🔴 <b>${relation(listing.price_gram, fair.price).toUpperCase()}</b>` : '🟡 <b>ОКОЛО СРЕДНЕЙ</b>';
    v.text = `${head}\n📐 Средняя по ${fair.markets.length} площ.: ${fair.price.toFixed(1)} GRAM (${fair.markets.map(([m, p]) => `${m} ${p}`).join(' · ')})`
      + `${fair.backdropK > 1.1 ? ` · фон ×${fair.backdropK.toFixed(1)}` : ''}\n<i>По ценам продавцов, не по продажам</i>`;
  }
  if (v.kind === 'unknown' && listing.collection_floor > 0) {
    const diff = ((listing.price_gram - listing.collection_floor) / listing.collection_floor) * 100;
    v.text = `⚠️ Лотов этой модели пока нет. К самому дешёвому в коллекции: ${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%`;
  }
  if (v.target === null && !fair) {
    const base = listing.model_floor || listing.collection_floor;
    v.text = base ? `📊 К минимуму ${listing.model_floor ? 'модели' : 'коллекции'}: ${relation(listing.price_gram, base)}` : '';
  }
  const caption = buildCaption(listing, v, env, filterName);
  const photo = listing.image_url && /^https:\/\//.test(listing.image_url)
    ? listing.image_url : giftImageUrl(listing.collection, listing.gift_number);
  return sendCard(env.BOT_TOKEN.trim(), chatId, caption, photo, {
    buyUrl: buildBuyUrl(listing.market, listing.collection, listing.gift_number, listing.buy_url),
    openUrl: listing.tg_url || buildTgNftUrl(listing.collection, listing.gift_number),
  });
}
