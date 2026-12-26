// Весь приём лотов делает несколько запросов к D1 на пачку, а не на каждый лот
// (бесплатный тариф: 50 запросов на один запуск Worker).
import { getAllowedUserIds, type Env } from './auth';
import { salesLast7d, sendListingCard } from './card';
import { matchesFilter, OKUP_ONLY_FILTER_SENTINEL, type FilterRow, type ListingInput } from './filters';
import { fetchGift } from './gift';
import { marketFloors } from './floors';
import { buildBuyUrl, buildTgNftUrl } from './markets';
import { evaluate } from './profit';

const MAX_ALERTS = 10;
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
      image_url: r.image_url || `https://nft.fragment.com/gift/${r.collection.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}-${r.gift_number}.medium.jpg`,
    });
  }
  let items = [...byId.values()];
  if (!items.length) return { inserted: 0, alerted: 0, alert_failures: 0 };
  const ids = JSON.stringify([...byId.keys()]);
  const names = JSON.stringify([...new Set(items.map((i) => i.collection))]);

  const known = await env.DB.prepare(
    'SELECT id, created_at, model, model_rarity, backdrop, backdrop_rarity, pattern, pattern_rarity, image_url FROM listings WHERE id IN (SELECT value FROM json_each(?))',
  ).bind(ids).all<any>();
  const seen = new Map<string, number>(known.results.map((r) => [r.id, r.created_at]));
  // Fragment не отдаёт атрибуты в списке: берём из базы или со страницы подарка (до 6 за запуск)
  const stored = new Map(known.results.filter((r) => r.model !== 'Fragment Lot').map((r) => [r.id, r]));
  let lookups = 0;
  for (const i of items) {
    if (i.model !== 'Fragment Lot') continue;
    const old = stored.get(i.id!);
    if (old) { const { id, created_at, ...traits } = old; Object.assign(i, traits); continue; }
    if (lookups++ >= 6) continue;
    const gift = await fetchGift(i.collection.replace(/[^a-zA-Z0-9]/g, ''), i.gift_number).catch(() => null);
    if (gift) Object.assign(i, gift, { collection: i.collection, image_url: gift.image_url || i.image_url });
  }
  items = items.filter((i) => i.model !== 'Fragment Lot'); // без атрибутов не шлём, попробуем в следующий запуск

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

  const site = String(env.WEBAPP_URL || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const mono: Record<string, Record<string, string[]>> = await fetch(`https://${site}/monochrome.json`,
    { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit)
    .then((r) => r.json() as Promise<Record<string, Record<string, string[]>>>).catch(() => ({}));
  for (const i of items) i.is_monochrome = Boolean(mono[i.collection]?.[i.model]?.includes(i.backdrop));

  // сначала новые лоты, чтобы им точно достался настоящий флор
  const real = await marketFloors(env, [...items].sort((a, b) => Number(seen.has(a.id!)) - Number(seen.has(b.id!))));

  for (const i of items) {
    const peers = (groups.get(`${i.collection}|${i.model}`) || []).filter((p) => p.id !== i.id);
    const floors: Record<string, number> = {};
    const offers = (real.get(`${i.collection}|${i.model}`) || []).filter((o) => o.id !== i.id);
    // без цен маркетов берём лоты из базы, но только если их хотя бы три
    const given = Object.entries((i as any).floors || {})
      .map(([market, price]) => ({ market, price_gram: Number(price) })).filter((f) => f.price_gram > 0);
    const source = given.length ? given : offers.length ? offers.map((o) => ({ market: o.market, price_gram: o.price }))
      : i.model !== 'Fragment Lot' && peers.length >= 3 ? peers : [];
    for (const p of source) floors[`floor_${p.market}`] = Math.min(floors[`floor_${p.market}`] ?? Infinity, p.price_gram);
    const values = Object.values(floors);
    i.model_floor = (values.length ? Math.min(...values) : 0);
    i.floor_is_baseline = !i.model_floor;
    const others = groups.get(i.collection)!.filter((p) => p.id !== i.id).map((p) => p.price_gram);
    i.collection_floor = others.length ? Math.min(...others) : 0;
    i.listed_at = i.listed_at || now;
  }

  const data = JSON.stringify(items.map((i: any) => Object.fromEntries(COLS.map((c) => [c,
    c === 'is_monochrome' ? (i[c] ? 1 : 0) : i[c] ?? (c.endsWith('rarity') ? 0 : '')]))));
  await env.DB.prepare(
    `INSERT INTO listings (${COLS.join(',')})
     SELECT ${COLS.map((c) => `json_extract(value,'$.${c}')`).join(',')} FROM json_each(?) WHERE true
     ON CONFLICT(id) DO UPDATE SET model=excluded.model, model_rarity=excluded.model_rarity,
       backdrop=excluded.backdrop, backdrop_rarity=excluded.backdrop_rarity, pattern=excluded.pattern,
       pattern_rarity=excluded.pattern_rarity, image_url=excluded.image_url, price_gram=excluded.price_gram, model_floor=excluded.model_floor,
       collection_floor=excluded.collection_floor, buy_url=excluded.buy_url, is_monochrome=excluded.is_monochrome`,
  ).bind(data).run();

  const filters = (await env.DB.prepare('SELECT * FROM filters WHERE enabled = 1').all<FilterRow>()).results;
  const sent = new Set((await env.DB.prepare(
    "SELECT listing_id || ':' || user_id AS k FROM sent_alerts WHERE listing_id IN (SELECT value FROM json_each(?))",
  ).bind(ids).all<{ k: string }>()).results.map((r) => r.k));
  const users = getAllowedUserIds(env);
  const log: unknown[] = [];
  let alerted = 0;
  let failures = 0;
  const salesCache = new Map<string, number[]>();
  for (const i of items) {
    // только свежие: новый лот или впервые увиденный меньше 10 минут назад
    if (seen.has(i.id!) && now - seen.get(i.id!)! > 600) continue;
    for (const user of users) {
      if (alerted + failures >= MAX_ALERTS) break;
      if (sent.has(`${i.id}:${user}`)) continue;
      let filter: FilterRow | undefined;
      for (const candidate of filters) {
        if ((candidate.user_id !== 0 && candidate.user_id !== user) || !matchesFilter(i, candidate).ok) continue;
        if (candidate.min_below_floor_pct === OKUP_ONLY_FILTER_SENTINEL) {
          const key = `${i.collection}\u0000${i.model}`;
          if (!salesCache.has(key)) salesCache.set(key, await salesLast7d(env, i.collection, i.model));
          const verdict = evaluate(i.price_gram, i.market, salesCache.get(key)!, i.model_floor || null, env as any);
          // пока нет истории продаж: окуп = минимум на 5% ниже флора модели
          const belowFloor = verdict.target === null && !!i.model_floor && i.price_gram <= i.model_floor * 0.95;
          if (verdict.kind !== 'okup' && !belowFloor) continue;
        }
        filter = candidate;
        break;
      }
      if (!filter) continue;
      try {
        const ok = await sendListingCard(env, user, i, filter.name);
        if (!ok) throw new Error('send failed');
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
