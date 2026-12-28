// Весь приём лотов делает несколько запросов к D1 на пачку, а не на каждый лот
// (бесплатный тариф: 50 запросов на один запуск Worker).
import { getAllowedUserIds, type Env } from './auth';
import { sendListingCard } from './card';
import { matchesFilter, OKUP_ONLY_FILTER_SENTINEL, type FilterRow, type ListingInput } from './filters';
import { fetchGift } from './gift';
import { marketFloors } from './floors';
import { loadMono } from './mono';
import { buildBuyUrl, buildTgNftUrl } from './markets';
import { flip, realMarket } from './flip';
import { median } from './profit';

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
      market: realMarket(r.market, buildBuyUrl(r.market, r.collection, r.gift_number, r.buy_url)) as ListingInput['market'],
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
  const foundFresh = new Set(items
    .filter((i) => !seen.has(i.id!) || now - seen.get(i.id!)! <= 600)
    .map((i) => i.id!));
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
  const unresolvedFresh = items.filter((i) => foundFresh.has(i.id!) && i.model === 'Fragment Lot').length;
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

  const mono = await loadMono(env);
  for (const i of items) i.is_monochrome = mono.keys.has(`${i.collection}|${i.model}|${i.backdrop}`.toLowerCase().trim());

  // сначала новые лоты, чтобы им точно достался настоящий флор
  const real = await marketFloors(env, [...items].sort((a, b) => Number(seen.has(a.id!)) - Number(seen.has(b.id!))));

  for (const i of items) {
    const peers = (groups.get(`${i.collection}|${i.model}`) || []).filter((p) => p.id !== i.id);
    const floors: Record<string, number> = {};
    const offers = (real.get(`${i.collection}|${i.model}`) || []).filter((o) => o.id !== i.id);
    // без цен маркетов берём лоты из базы, но только если их хотя бы три
    const given = Object.entries((i as any).floors || {})
      .map(([market, price]) => ({ market, price_gram: Number(price) })).filter((f) => f.price_gram > 0);
    // флор только по живым запросам к маркетам, старые лоты из базы не считаются
    const source = given.length ? given : offers.map((o) => ({ market: o.market, price_gram: o.price }));
    for (const p of source) floors[`floor_${p.market}`] = Math.min(floors[`floor_${p.market}`] ?? Infinity, p.price_gram);
    const values = Object.values(floors);
    (i as any).floors = Object.fromEntries(Object.entries(floors).map(([k, v]) => [k.slice(6), v]));
    i.model_floor = (values.length ? Math.min(...values) : 0);
    i.floor_is_baseline = !i.model_floor;
    i.collection_floor = 0;
    i.listed_at = i.listed_at || now;
  }

  const data = JSON.stringify(items.map((i: any) => Object.fromEntries(COLS.map((c) => [c,
    c === 'is_monochrome' ? (i[c] ? 1 : 0) : i[c] ?? (c.endsWith('rarity') ? 0 : '')]))));
  const marketFloorsByKey = new Map<string, { collection: string; model: string; market: string; price: number }>();
  const snapshotSamples = new Map<string, { collection: string; model: string; market: string; offers: Map<string, number> }>();
  for (const item of items) {
    const offers = real.get(`${item.collection}|${item.model}`) || [];
    for (const offer of offers) {
      const key = `${item.collection}\u0000${item.model}\u0000${offer.market}`;
      const sample = snapshotSamples.get(key) || {
        collection: item.collection, model: item.model, market: offer.market, offers: new Map<string, number>(),
      };
      sample.offers.set(offer.id, offer.price);
      snapshotSamples.set(key, sample);
    }
    for (const [market, rawPrice] of Object.entries(item.floors || {})) {
      const price = Number(rawPrice);
      if (!['telegram', 'mrkt', 'portals', 'fragment', 'tonnel'].includes(market) || !Number.isFinite(price) || price <= 0) continue;
      const key = `${item.collection}\u0000${item.model}\u0000${market}`;
      const sample = snapshotSamples.get(key) || {
        collection: item.collection, model: item.model, market, offers: new Map<string, number>(),
      };
      if (!sample.offers.size) sample.offers.set(`floor-${market}`, price);
      snapshotSamples.set(key, sample);
      const current = marketFloorsByKey.get(key);
      if (!current || price < current.price) {
        marketFloorsByKey.set(key, { collection: item.collection, model: item.model, market, price });
      }
    }
  }
  if (marketFloorsByKey.size) {
    await env.DB.prepare(
      `INSERT INTO model_market_floors (collection, model, market, price_gram, updated_at)
       SELECT json_extract(value,'$.collection'), json_extract(value,'$.model'),
         json_extract(value,'$.market'), json_extract(value,'$.price'), unixepoch()
       FROM json_each(?) WHERE true
       ON CONFLICT(collection, model, market) DO UPDATE SET
         price_gram = excluded.price_gram, updated_at = excluded.updated_at
       WHERE excluded.price_gram != model_market_floors.price_gram`,
    ).bind(JSON.stringify([...marketFloorsByKey.values()])).run();
  }
  const snapshots = [...snapshotSamples.values()].map(({ collection, model, market, offers }) => {
    const prices = [...offers.values()].filter((price) => price > 0);
    const center = median(prices);
    const accepted = prices.length < 3
      ? prices
      : prices.filter((price) => price >= center * 0.5 && price <= center * 1.8);
    return {
      collection, model, market, floor: Math.min(...prices),
      average: accepted.reduce((sum, price) => sum + price, 0) / accepted.length,
      count: prices.length,
    };
  }).filter((snapshot) => snapshot.count > 0);
  if (snapshots.length) {
    try {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO price_snapshots
         (bucket_ts, collection, model, market, floor_gram, avg_gram, lots_count)
         SELECT CAST(unixepoch() / 3600 AS INTEGER) * 3600,
           json_extract(value,'$.collection'), json_extract(value,'$.model'), json_extract(value,'$.market'),
           json_extract(value,'$.floor'), json_extract(value,'$.average'), json_extract(value,'$.count')
         FROM json_each(?) WHERE NOT EXISTS (
           SELECT 1 FROM price_snapshots p
           WHERE p.bucket_ts = CAST(unixepoch() / 3600 AS INTEGER) * 3600
             AND p.collection = json_extract(value,'$.collection')
             AND p.model = json_extract(value,'$.model')
             AND p.market = json_extract(value,'$.market')
         )`,
      ).bind(JSON.stringify(snapshots)).run();
    } catch (error) {
      console.error('price snapshot write failed', String(error));
    }
  }
  await env.DB.prepare(
    `INSERT INTO listings (${COLS.join(',')})
     SELECT ${COLS.map((c) => `json_extract(value,'$.${c}')`).join(',')} FROM json_each(?) WHERE true
     ON CONFLICT(id) DO UPDATE SET model=excluded.model, model_rarity=excluded.model_rarity,
       backdrop=excluded.backdrop, backdrop_rarity=excluded.backdrop_rarity, pattern=excluded.pattern,
       pattern_rarity=excluded.pattern_rarity, image_url=excluded.image_url, price_gram=excluded.price_gram, model_floor=excluded.model_floor,
       collection_floor=excluded.collection_floor, buy_url=excluded.buy_url, is_monochrome=excluded.is_monochrome
     WHERE excluded.price_gram != listings.price_gram
       OR excluded.model_floor != listings.model_floor
       OR excluded.is_monochrome != listings.is_monochrome
       OR excluded.model != listings.model
       OR excluded.model_rarity != listings.model_rarity
       OR excluded.backdrop != listings.backdrop
       OR excluded.backdrop_rarity != listings.backdrop_rarity
       OR excluded.pattern != listings.pattern
       OR excluded.pattern_rarity != listings.pattern_rarity
       OR excluded.collection_floor != listings.collection_floor
       OR excluded.image_url != listings.image_url
       OR excluded.buy_url != listings.buy_url`,
  ).bind(data).run();

  const filters = (await env.DB.prepare('SELECT * FROM filters WHERE enabled = 1').all<FilterRow>()).results;
  const sent = new Set((await env.DB.prepare(
    "SELECT listing_id || ':' || user_id AS k FROM sent_alerts WHERE listing_id IN (SELECT value FROM json_each(?))",
  ).bind(ids).all<{ k: string }>()).results.map((r) => r.k));
  const owners = getAllowedUserIds(env);
  const subscriptions = (await env.DB.prepare(
    'SELECT user_id, tier, expires_at FROM subscriptions',
  ).all<{ user_id: number; tier: number; expires_at: number | null }>()).results;
  const tiers = new Map(subscriptions.map(({ user_id, tier, expires_at }) => [
    user_id,
    expires_at != null && expires_at <= now ? 1 : Number(tier) || 1,
  ]));
  for (const user of owners) tiers.set(user, 3);
  const users = [...new Set([...owners, ...tiers.keys()])];
  const log: unknown[] = [];
  let alerted = 0;
  let failures = 0;
  const skipped = {
    stale: 0,
    unresolved_attributes: unresolvedFresh,
    free_tier: 0,
    alert_cap: 0,
    already_sent: 0,
    filter: 0,
    mono_tier: 0,
    deal: 0,
  };
  const freshItems = items.filter((i) => !seen.has(i.id!) || now - seen.get(i.id!)! <= 600);
  skipped.stale = items.length - freshItems.length;
  for (const i of items) {
    // только свежие: новый лот или впервые увиденный меньше 10 минут назад
    if (seen.has(i.id!) && now - seen.get(i.id!)! > 600) continue;
    for (const user of users) {
      if ((tiers.get(user) || 1) === 1) {
        skipped.free_tier++;
        continue;
      }
      if (alerted + failures >= MAX_ALERTS) {
        skipped.alert_cap++;
        break;
      }
      if (sent.has(`${i.id}:${user}`)) {
        skipped.already_sent++;
        continue;
      }
      let filter: FilterRow | undefined;
      let blockedByMonoTier = false;
      let blockedByDeal = false;
      let matchedUserFilter = false;
      for (const candidate of filters) {
        if ((candidate.user_id !== 0 && candidate.user_id !== user) || !matchesFilter(i, candidate).ok) continue;
        matchedUserFilter = true;
        if ((tiers.get(user) || 1) < 3 && candidate.monochrome_mode !== 'any') {
          blockedByMonoTier = true;
          continue;
        }
        // фильтры окупа требуют прибыль после комиссий и переноса, а не только цену ниже флора
        const need = candidate.min_below_floor_pct === OKUP_ONLY_FILTER_SENTINEL
          ? Number((env as any).OKUP_MIN_PCT || 3) : candidate.min_below_floor_pct;
        if (need > 0) {
          const result = flip(env, realMarket(i.market, i.buy_url), i.price_gram, (i as any).floors);
          if (!result || result.profit <= 0 || result.pct < need) {
            blockedByDeal = true;
            continue;
          }
        }
        filter = candidate;
        break;
      }
      if (!filter) {
        if (blockedByDeal) skipped.deal++;
        else if (blockedByMonoTier) skipped.mono_tier++;
        else if (!matchedUserFilter) skipped.filter++;
        continue;
      }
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
  if (foundFresh.size && alerted === 0) {
    console.warn('fresh listings were found but no alerts were sent', JSON.stringify({
      fresh: foundFresh.size,
      recipients: users.length,
      enabled_filters: filters.length,
      failures,
      skipped,
    }));
  }
  return { inserted: items.filter((i) => !seen.has(i.id!)).length, alerted, alert_failures: failures };
}
