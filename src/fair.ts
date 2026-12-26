// Средняя цена: самый дешёвый лот этой модели на каждой площадке за 24 часа, затем среднее.
// Это цены продавцов, а не продажи.
import type { Env } from './auth';
import { median } from './profit';

export async function fairPrice(env: Env, item: { id?: string; collection: string; model: string; backdrop: string; pattern?: string }) {
  const rows = (await env.DB.prepare(
    `SELECT id, market, model, backdrop, pattern, price_gram FROM listings
     WHERE collection = ? AND listed_at > unixepoch() - 86400 ORDER BY listed_at DESC LIMIT 1000`,
  ).bind(item.collection).all<any>()).results.filter((r) => r.id !== item.id);
  const floors = new Map<string, number>();
  for (const r of rows) {
    if (r.model === item.model) floors.set(r.market, Math.min(floors.get(r.market) ?? Infinity, r.price_gram));
  }
  // свежие цены, присланные парсером, важнее старых из базы
  for (const [market, price] of Object.entries((item as any).floors || {})) {
    if (Number(price) > 0) floors.set(market, Number(price));
  }
  if (!floors.size) return null;
  const base = [...floors.values()].reduce((a, b) => a + b, 0) / floors.size;
  // надбавка за фон: во сколько раз лоты с этим фоном дороже обычных (нужно от 5 лотов)
  const same = rows.filter((r) => r.backdrop === item.backdrop).map((r) => r.price_gram);
  const k = same.length >= 5 ? Math.min(3, Math.max(1, median(same) / median(rows.map((r) => r.price_gram)))) : 1;
  const symbol = rows.filter((r) => r.pattern === item.pattern).map((r) => r.price_gram);
  const patternK = symbol.length >= 5 ? Math.min(2, Math.max(1, median(symbol) / median(rows.map((r) => r.price_gram)))) : 1;
  return { price: base * k * patternK, base, backdropK: k, patternK, markets: [...floors] };
}
