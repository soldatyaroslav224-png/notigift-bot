// Весь приём лотов делает несколько запросов к D1 на пачку, а не на каждый лот
// (бесплатный тариф: 50 запросов на один запуск Worker).
import { getAllowedUserIds, type Env } from './auth';
import { sendListingAlert, type FloorSummary } from './bot';
import { matchesFilter, type FilterRow, type ListingInput } from './filters';
import { marketFloors } from './floors';
import { buildBuyUrl, buildTgNftUrl } from './markets';

const MAX_ALERTS = 15;
const COLS = ['id', 'market', 'collection', 'gift_number', 'model', 'model_rarity', 'backdrop', 'backdrop_rarity',
  'pattern', 'pattern_rarity', 'price_gram', 'model_floor', 'collection_floor', 'is_monochrome',
  'image_url', 'buy_url', 'tg_url', 'listed_at'];

export async function ingestListings(env: Env, raw: ListingInput[]) {
  const now = Math.floor(Date.now() / 1000);
  const byId = new Map<string, ListingInput>();
  for (const r of raw) {
    const id = r.id || `${r.market}-${r.collection.replace(/\s+/g, '').toLowerCase()}-${r.gift_number}`;
    byId.set(id, {
      ...r, id,
      buy_url: buildBuyUrl(r.market, r.collection, r.gift_number, r.buy_url),
      tg_url: r.tg_url || buildTgNftUrl(r.collection, r.gift_number),
    });
  }
  const items = [...byId.values()];
  if (!items.length) return { inserted: 0, alerted: 0, alert_failures: 0 };
  const ids = JSON.stringify([...byId.keys()]);
  const names = JSON.stringify([...new Set(items.map((i) => i.collection))]);

  const known = await env.DB.prepare(
    'SELECT id, created_at FROM listings WHERE id IN (SELECT value FROM json_each(?))',
  ).bind(ids).all<{ id: string; created_at: number }>();
  const seen = new Map(known.results.map((r) => [r.id, r.created_at]));

  // Флор: минимум среди ДРУГИХ лотов за 24 часа (текущий лот не участвует).
  const rows = (await env.DB.prepare(
    `SELECT id, market, collection, model, price_gram FROM listings
     WHERE listed_at >= ? AND collection IN (SELECT value FROM json_each(?))`,
  ).bind(now - 86400, names).all<any>()).results;
  const pool = new Map<string, any>(rows.map((r) => [r.id, r]));
  for (const i of items) pool.set(i.id!, i);
  const groups = new Map<string, any[]>();
  for (const p of pool.values()) {
    for (const key of [p.collection, `${p.collection}|${p.model}`]) {
      (groups.get(key) || groups.set(key, []).get(key)!).push(p);
    }
  }

  // сначала новые лоты, чтобы им точно достался настоящий флор
  const real = await marketFloors(env, [...items].sort((a, b) => Number(seen.has(a.id!)) - Number(seen.has(b.id!))));

  const floorsById = new Map<string, FloorSummary>();
  for (const i of items) {
    const peers = (groups.get(`${i.collection}|${i.model}`) || []).filter((p) => p.id !== i.id);
    const floors: Record<string, number> = {};
    const offers = (real.get(`${i.collection}|${i.model}`) || []).filter((o) => o.id !== i.id);
    // без цен маркетов берём лоты из базы, но только если их хотя бы три
    const source = offers.length ? offers.map((o) => ({ market: o.market, price_gram: o.price }))
      : i.model !== 'Fragment Lot' && peers.length >= 3 ? peers : [];
    for (const p of source) floors[`floor_${p.market}`] = Math.min(floors[`floor_${p.market}`] ?? Infinity, p.price_gram);
    floorsById.set(i.id!, floors);
    const values = Object.values(floors);
    i.model_floor = (values.length ? Math.min(...values) : 0);
    i.floor_is_baseline = !i.model_floor;
    i.collection_floor = i.collection_floor
      || Math.min(...groups.get(i.collection)!.map((p) => p.price_gram));
    i.listed_at = i.listed_at || now;
  }

  const data = JSON.stringify(items.map((i: any) => Object.fromEntries(COLS.map((c) => [c,
    c === 'is_monochrome' ? (i[c] ? 1 : 0) : i[c] ?? (c.endsWith('rarity') ? 0 : '')]))));
  await env.DB.prepare(
    `INSERT INTO listings (${COLS.join(',')})
     SELECT ${COLS.map((c) => `json_extract(value,'$.${c}')`).join(',')} FROM json_each(?) WHERE true
     ON CONFLICT(id) DO UPDATE SET price_gram=excluded.price_gram, model_floor=excluded.model_floor,
       collection_floor=excluded.collection_floor, buy_url=excluded.buy_url`,
  ).bind(data).run();

  const filters = (await env.DB.prepare('SELECT * FROM filters WHERE enabled = 1').all<FilterRow>()).results;
  const sent = new Set((await env.DB.prepare(
    "SELECT listing_id || ':' || user_id AS k FROM sent_alerts WHERE listing_id IN (SELECT value FROM json_each(?))",
  ).bind(ids).all<{ k: string }>()).results.map((r) => r.k));
  const users = getAllowedUserIds(env);
  const log: unknown[] = [];
  let alerted = 0;
  let failures = 0;
  for (const i of items) {
    // только свежие: новый лот или впервые увиденный меньше 10 минут назад
    if (seen.has(i.id!) && now - seen.get(i.id!)! > 600) continue;
    for (const user of users) {
      if (alerted + failures >= MAX_ALERTS) break;
      if (sent.has(`${i.id}:${user}`)) continue;
      const filter = filters.find((f) => (f.user_id === 0 || f.user_id === user) && matchesFilter(i, f).ok);
      if (!filter) continue;
      try {
        await sendListingAlert(env, user, i, filter.name, floorsById.get(i.id!));
        log.push({ l: i.id, u: user, f: filter.id, r: filter.name });
        alerted++;
      } catch (error) {
        failures++;
        console.error('alert failed', i.id, String(error));
      }
    }
  }
  if (log.length) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO sent_alerts (listing_id, user_id, filter_id, reason)
       SELECT json_extract(value,'$.l'), json_extract(value,'$.u'), json_extract(value,'$.f'), json_extract(value,'$.r')
       FROM json_each(?)`,
    ).bind(JSON.stringify(log)).run();
  }
  return { inserted: items.filter((i) => !seen.has(i.id!)).length, alerted, alert_failures: failures };
}
