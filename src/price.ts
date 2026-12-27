// Цена только по активным лотам. Если точного совпадения нет, условия убираются по одному.
import type { Env } from './auth';
import { fragmentLots } from './fragfloor';

type Item = { collection: string; model: string; backdrop: string; pattern: string };
type Filter = { model?: string; backdrop?: string; pattern?: string };

const LEVELS: [string, (keyof Filter)[]][] = [
  ['модель + фон + узор', ['model', 'backdrop', 'pattern']],
  ['модель + фон', ['model', 'backdrop']],
  ['только модель', ['model']],
  ['вся коллекция', []],
];

async function mrkt(env: Env, collection: string, f: Filter): Promise<number[]> {
  if (!env.MRKT_TOKEN) return [];
  const res = await fetch('https://api.tgmrkt.io/api/v1/gifts/saling', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: env.MRKT_TOKEN, Referer: 'https://cdn.tgmrkt.io/' },
    body: JSON.stringify({
      collectionNames: [collection], modelNames: f.model ? [f.model] : [], backdropNames: f.backdrop ? [f.backdrop] : [],
      symbolNames: f.pattern ? [f.pattern] : [], ordering: 'Price', lowToHigh: true, count: 3, cursor: '',
    }),
  });
  if (!res.ok) return [];
  return (((await res.json()) as any).gifts || []).map((g: any) => Number(g.salePrice) / 1e9);
}

async function portals(env: Env, collection: string, f: Filter): Promise<number[]> {
  if (!env.PORTALS_AUTH) return [];
  const q = new URLSearchParams({ limit: '3', sort_by: 'price asc', status: 'listed', filter_by_collections: collection });
  if (f.model) q.set('filter_by_models', f.model);
  if (f.backdrop) q.set('filter_by_backdrops', f.backdrop);
  if (f.pattern) q.set('filter_by_symbols', f.pattern);
  const auth = env.PORTALS_AUTH.startsWith('tma ') ? env.PORTALS_AUTH : `tma ${env.PORTALS_AUTH}`;
  const res = await fetch(`https://portal-market.com/api/nfts/search?${q}`, { headers: { Authorization: auth, 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) return [];
  return (((await res.json()) as any).results || []).map((g: any) => Number(g.price));
}

export async function quote(env: Env, item: Item) {
  for (const [label, keys] of LEVELS) {
    const f: Filter = Object.fromEntries(keys.map((k) => [k, item[k]]));
    const floors: Record<string, number> = {};
    const add = (market: string, price: number) => {
      if (price > 0) floors[market] = Math.min(floors[market] ?? Infinity, price);
    };
    for (const [market, source] of [['mrkt', mrkt], ['portals', portals]] as const) {
      try { (await source(env, item.collection, f)).forEach((p) => add(market, p)); } catch (error) { console.error(market, String(error)); }
    }
    try { (await fragmentLots(item.collection, f)).forEach((l) => add('fragment', l.price)); } catch (error) { console.error('fragment', String(error)); }
    // лоты из ленты за последний час (Telegram, Fragment и то, что прислал коллектор)
    const rows = (await env.DB.prepare(
      `SELECT market, MIN(price_gram) AS price FROM listings
       WHERE collection = ?1 AND (?2 = '' OR model = ?2) AND (?3 = '' OR backdrop = ?3) AND (?4 = '' OR pattern = ?4)
       AND listed_at > unixepoch() - 3600 GROUP BY market`,
    ).bind(item.collection, f.model || '', f.backdrop || '', f.pattern || '').all<{ market: string; price: number }>()).results;
    rows.forEach((r) => add(r.market, r.price));
    const values = Object.values(floors);
    if (values.length) {
      return { level: label, floors, price: values.reduce((a, b) => a + b, 0) / values.length, cheapest: Math.min(...values) };
    }
  }
  return null;
}
