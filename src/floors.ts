// Минимум и нижние активные лоты модели на подключённых площадках, кэш 3 минуты.
import type { Env } from './auth';
import { fragmentLots } from './fragfloor';
import type { ListingInput } from './filters';

export type Offer = {
  id: string; market: 'telegram' | 'mrkt' | 'portals' | 'fragment' | 'tonnel'; price: number; number?: number;
};
const keyOf = (i: ListingInput) => `${i.collection}|${i.model}`;

async function lookup(env: Env, i: ListingInput): Promise<Offer[]> {
  const offers: Offer[] = [];
  const recent = await env.DB.prepare(
    `SELECT id, market, price_gram AS price, gift_number AS number FROM (
       SELECT id, market, price_gram, gift_number,
         ROW_NUMBER() OVER (PARTITION BY market ORDER BY price_gram ASC) AS rank
       FROM listings
       WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 3600
     ) WHERE rank <= 5`,
  ).bind(i.collection, i.model).all<{ id: string; market: Offer['market']; price: number; number: number }>();
  for (const row of recent.results || []) {
    offers.push({ id: row.id, market: row.market, price: Number(row.price), number: Number(row.number) });
  }
  const tonnel = await env.DB.prepare(
    `SELECT price_gram FROM model_market_floors
     WHERE collection = ? AND model = ? AND market = 'tonnel' AND updated_at > unixepoch() - 86400`,
  ).bind(i.collection, i.model).first<{ price_gram: number }>();
  if (tonnel && Number(tonnel.price_gram) > 0) {
    offers.push({ id: `tonnel-${i.collection}-${i.model}`, market: 'tonnel', price: Number(tonnel.price_gram) });
  }
  if (env.PORTALS_AUTH) {
    try {
      const auth = env.PORTALS_AUTH.startsWith('tma ') ? env.PORTALS_AUTH : `tma ${env.PORTALS_AUTH}`;
      const res = await fetch('https://portal-market.com/api/nfts/search?offset=0&limit=5&sort_by=price+asc&status=listed'
        + `&filter_by_collections=${encodeURIComponent(i.collection)}&filter_by_models=${encodeURIComponent(i.model)}`,
      { headers: { Authorization: auth, 'User-Agent': 'Mozilla/5.0' } });
      if (res.ok) {
        for (const g of ((await res.json()) as any).results || []) {
          offers.push({
            id: `portals-${g.id}`, market: 'portals', price: Number(g.price),
            number: Number(g.external_collection_number || g.tg_id || 0) || undefined,
          });
        }
      }
    } catch (error) { console.error('portals floor', String(error)); }
  }
  if (env.MRKT_TOKEN) {
    try {
      const res = await fetch(env.MRKT_SALE_ENDPOINT || 'https://api.tgmrkt.io/api/v1/gifts/saling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: env.MRKT_TOKEN, Referer: 'https://cdn.tgmrkt.io/' },
        body: JSON.stringify({
          collectionNames: [i.collection], modelNames: [i.model], backdropNames: [], symbolNames: [],
          ordering: 'Price', lowToHigh: true, count: 5, cursor: '',
        }),
      });
      if (res.ok) {
        for (const g of ((await res.json()) as any).gifts || []) {
          offers.push({
            id: `mrkt-${g.id}`, market: 'mrkt', price: Number(g.salePrice) / 1e9,
            number: Number(g.number || g.giftNumber || 0) || undefined,
          });
        }
      }
    } catch (error) { console.error('mrkt floor', String(error)); }
  }
  try {
    for (const l of await fragmentLots(i.collection, { model: i.model })) {
      offers.push({ id: l.id, market: 'fragment', price: l.price, number: l.number });
    }
  } catch (error) { console.error('fragment floor', String(error)); }
  return offers.filter((o) => o.price > 0);
}

export async function marketFloors(
  env: Env,
  items: ListingInput[],
  options: { persistCache?: boolean } = {},
): Promise<Map<string, Offer[]>> {
  const wanted = new Map(items.filter((i) => !['Fragment Lot', 'Unknown', ''].includes(i.model)).map((i) => [keyOf(i), i]));
  const excluded = new Map<string, { ids: Set<string>; numbers: Set<number> }>();
  for (const item of items) {
    const key = keyOf(item);
    const values = excluded.get(key) || { ids: new Set<string>(), numbers: new Set<number>() };
    if (item.id) values.ids.add(item.id);
    if (item.gift_number) values.numbers.add(item.gift_number);
    excluded.set(key, values);
  }
  const result = new Map<string, Offer[]>();
  try {
    const cached = await env.DB.prepare(
      'SELECT key, data FROM floor_cache WHERE updated_at > unixepoch() - 180 AND key IN (SELECT value FROM json_each(?))',
    ).bind(JSON.stringify([...wanted.keys()])).all<{ key: string; data: string }>();
    for (const row of cached.results) {
      try { result.set(row.key, JSON.parse(row.data) as Offer[]); }
      catch (error) { console.error('invalid floor cache entry', row.key, String(error)); }
    }
  } catch (error) {
    console.error('floor cache read failed; using live market prices', String(error));
  }
  const fresh: { k: string; d: string }[] = [];
  // не больше 5 моделей за запуск: лимит внешних запросов Worker
  for (const [key, item] of [...wanted].filter(([k]) => !result.has(k)).slice(0, 5)) {
    const offers = await lookup(env, item);
    if (!offers.length) continue;
    result.set(key, offers);
    fresh.push({ k: key, d: JSON.stringify(offers) });
  }
  if (options.persistCache !== false && fresh.length) {
    try {
      await env.DB.prepare(
        `INSERT INTO floor_cache (key, data, updated_at)
         SELECT json_extract(value,'$.k'), json_extract(value,'$.d'), unixepoch() FROM json_each(?) WHERE true
         ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
         WHERE excluded.data != floor_cache.data`,
      ).bind(JSON.stringify(fresh)).run();
    } catch (error) {
      console.error('floor cache write failed', String(error));
    }
  }
  for (const [key, offers] of result) {
    const values = excluded.get(key);
    if (values) result.set(key, offers.filter((offer) =>
      !values.ids.has(offer.id) && !(offer.number && values.numbers.has(offer.number))));
  }
  return result;
}
