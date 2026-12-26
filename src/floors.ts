// Настоящий флор модели: два самых дешёвых активных лота на Portals и MRKT, кэш 3 минуты.
import type { Env } from './auth';
import { fragmentLots } from './fragfloor';
import type { ListingInput } from './filters';

export type Offer = { id: string; market: 'portals' | 'mrkt' | 'fragment'; price: number };
const keyOf = (i: ListingInput) => `${i.collection}|${i.model}`;

async function lookup(env: Env, i: ListingInput): Promise<Offer[]> {
  const offers: Offer[] = [];
  if (env.PORTALS_AUTH) {
    try {
      const auth = env.PORTALS_AUTH.startsWith('tma ') ? env.PORTALS_AUTH : `tma ${env.PORTALS_AUTH}`;
      const res = await fetch('https://portal-market.com/api/nfts/search?offset=0&limit=2&sort_by=price+asc&status=listed'
        + `&filter_by_collections=${encodeURIComponent(i.collection)}&filter_by_models=${encodeURIComponent(i.model)}`,
      { headers: { Authorization: auth, 'User-Agent': 'Mozilla/5.0' } });
      if (res.ok) {
        for (const g of ((await res.json()) as any).results || []) {
          offers.push({ id: `portals-${g.id}`, market: 'portals', price: Number(g.price) });
        }
      }
    } catch (error) { console.error('portals floor', String(error)); }
  }
  if (env.MRKT_TOKEN) {
    try {
      const res = await fetch('https://api.tgmrkt.io/api/v1/gifts/saling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: env.MRKT_TOKEN, Referer: 'https://cdn.tgmrkt.io/' },
        body: JSON.stringify({
          collectionNames: [i.collection], modelNames: [i.model], backdropNames: [], symbolNames: [],
          ordering: 'Price', lowToHigh: true, count: 2, cursor: '',
        }),
      });
      if (res.ok) {
        for (const g of ((await res.json()) as any).gifts || []) {
          offers.push({ id: `mrkt-${g.id}`, market: 'mrkt', price: Number(g.salePrice) / 1e9 });
        }
      }
    } catch (error) { console.error('mrkt floor', String(error)); }
  }
  try {
    for (const l of await fragmentLots(i.collection, { model: i.model })) offers.push({ id: l.id, market: 'fragment', price: l.price });
  } catch (error) { console.error('fragment floor', String(error)); }
  return offers.filter((o) => o.price > 0);
}

export async function marketFloors(env: Env, items: ListingInput[]): Promise<Map<string, Offer[]>> {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS floor_cache (key TEXT PRIMARY KEY, data TEXT, updated_at INTEGER)').run();
  const wanted = new Map(items.filter((i) => !['Fragment Lot', 'Unknown', ''].includes(i.model)).map((i) => [keyOf(i), i]));
  const cached = await env.DB.prepare(
    'SELECT key, data FROM floor_cache WHERE updated_at > unixepoch() - 180 AND key IN (SELECT value FROM json_each(?))',
  ).bind(JSON.stringify([...wanted.keys()])).all<{ key: string; data: string }>();
  const result = new Map<string, Offer[]>(cached.results.map((r) => [r.key, JSON.parse(r.data)]));
  const fresh: { k: string; d: string }[] = [];
  // не больше 8 моделей за запуск: лимит внешних запросов Worker
  for (const [key, item] of [...wanted].filter(([k]) => !result.has(k)).slice(0, 5)) {
    const offers = await lookup(env, item);
    if (!offers.length) continue;
    result.set(key, offers);
    fresh.push({ k: key, d: JSON.stringify(offers) });
  }
  if (fresh.length) {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO floor_cache (key, data, updated_at)
       SELECT json_extract(value,'$.k'), json_extract(value,'$.d'), unixepoch() FROM json_each(?)`,
    ).bind(JSON.stringify(fresh)).run();
  }
  return result;
}
