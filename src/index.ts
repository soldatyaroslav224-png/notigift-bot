import { getAllowedUserIds, isUserAllowed, verifyInitData, type Env, type TgUser } from './auth';
import { handleBotUpdate } from './bot';
import { quote } from './price';
import { loadMono } from './mono';
import { chat } from './chat';
import { saveTokens, withTokens } from './tokens';
import type { ListingInput } from './filters';
import { ingestListings } from './ingest';
import { parseGiftLink } from './markets';
import { fetchGift, giftList } from './gift';
import { marketFloors } from './floors';
import { POPULAR_COLLECTIONS } from './catalog';
import { fetchFragmentPage, parseFragmentPage, syncAllMarkets } from './scrapers';
import { salesLast7d, salesLast7dForModels } from './card';
import { evaluate, median } from './profit';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data, X-Ingest-Secret, Authorization',
  'Access-Control-Max-Age': '86400',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

function validListing(value: unknown): value is ListingInput {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ListingInput>;
  return ['telegram', 'mrkt', 'portals', 'fragment'].includes(String(item.market))
    && typeof item.collection === 'string' && item.collection.length > 0
    && Number.isSafeInteger(item.gift_number) && Number(item.gift_number) > 0
    && typeof item.model === 'string'
    && typeof item.backdrop === 'string'
    && typeof item.pattern === 'string'
    && Number.isFinite(item.price_gram) && Number(item.price_gram) > 0;
}

function subscriptionTier(row?: { tier: number; expires_at: number | null } | null): number {
  if (!row || (row.expires_at != null && row.expires_at <= Math.floor(Date.now() / 1000))) return 1;
  return Math.max(1, Math.min(3, Number(row.tier) || 1));
}

function isOwner(env: Env, userId: number): boolean {
  return isUserAllowed(env, userId);
}

async function priceSnapshotsAvailable(env: Env): Promise<boolean> {
  try {
    await env.DB.prepare('SELECT 1 FROM price_snapshots LIMIT 1').first();
    return true;
  } catch (error) {
    console.error('price snapshots unavailable; falling back to listings', String(error));
    return false;
  }
}

function validDuration(value: unknown): number | null {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : null;
}

async function handleIngest(request: Request, env: Env): Promise<Response> {
  const secret = request.headers.get('X-Ingest-Secret') || '';
  if (!env.INGEST_SECRET || secret !== env.INGEST_SECRET) return json({ error: 'Unauthorized' }, 401);
  const payload = await request.json() as { listings?: unknown; floors?: any[] };
  if (payload.listings !== undefined && !Array.isArray(payload.listings)) {
    return json({ error: 'listings must be an array' }, 400);
  }
  const listings = (payload.listings || []) as unknown[];
  if (!listings.every(validListing)) return json({ error: 'Invalid listing payload' }, 400);
  if (payload.floors !== undefined && !Array.isArray(payload.floors)) {
    return json({ error: 'floors must be an array' }, 400);
  }
  for (const floor of payload.floors || []) {
    if (!floor || typeof floor.collection !== 'string' || typeof floor.model !== 'string'
      || !Number.isFinite(floor.floor_gram) || floor.floor_gram <= 0) {
      return json({ error: 'Invalid floor payload' }, 400);
    }
    await env.DB.prepare(
      `INSERT INTO model_floors
       (collection, model, floor_gram, collection_floor_gram, floor_portals, floor_telegram, floor_mrkt, floor_fragment, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
       ON CONFLICT(collection, model) DO UPDATE SET floor_gram = excluded.floor_gram,
         collection_floor_gram = excluded.collection_floor_gram,
         floor_portals = COALESCE(excluded.floor_portals, model_floors.floor_portals),
         floor_telegram = COALESCE(excluded.floor_telegram, model_floors.floor_telegram),
         floor_mrkt = COALESCE(excluded.floor_mrkt, model_floors.floor_mrkt),
         floor_fragment = COALESCE(excluded.floor_fragment, model_floors.floor_fragment), updated_at = unixepoch()`,
    ).bind(
      floor.collection, floor.model, floor.floor_gram, floor.collection_floor_gram ?? 0,
      floor.floor_portals ?? null, floor.floor_telegram ?? null, floor.floor_mrkt ?? null, floor.floor_fragment ?? null,
    ).run();
  }
  const result = await ingestListings(env, listings);
  for (const market of new Set((listings as ListingInput[]).map((item) => item.market))) {
    await env.DB.prepare(
      `INSERT INTO market_status (market, ok, last_sync, last_count, last_error) VALUES (?, 1, unixepoch(), ?, '')
       ON CONFLICT(market) DO UPDATE SET ok = 1, last_sync = unixepoch(), last_count = excluded.last_count, last_error = ''`,
    ).bind(market, (listings as ListingInput[]).filter((item) => item.market === market).length).run();
  }
  return json({ ok: true, ...result });
}

async function authenticate(request: Request, env: Env): Promise<TgUser | null> {
  if (!env.BOT_TOKEN) throw new Error('BOT_TOKEN не задан в Worker: Settings → Variables and Secrets, тип Secret');
  const initData = request.headers.get('X-Telegram-Init-Data') || '';
  const user = await verifyInitData(initData, env.BOT_TOKEN.trim());
  return user && isUserAllowed(env, user.id) ? user : null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/webhook' && (!env.WEBHOOK_SECRET ||
        request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET)) {
      return json({ error: 'Forbidden' }, 403);
    }
    if (['/api/setup', '/api/bot-check', '/api/fragment-debug'].includes(path) &&
        (!env.INGEST_SECRET || request.headers.get('X-Ingest-Secret') !== env.INGEST_SECRET)) {
      return json({ error: 'Forbidden' }, 403);
    }
    if (path === '/api/tokens' && request.method === 'POST') {
      if (!env.INGEST_SECRET || request.headers.get('X-Ingest-Secret') !== env.INGEST_SECRET) return json({ error: 'forbidden' }, 403);
      await saveTokens(env, await request.json());
      return json({ ok: true });
    }
    env = await withTokens(env);
    if (path === '/api/ingest' && request.method === 'POST') return handleIngest(request, env);
    if (path === '/api/chat') {
      const user = await authenticate(request, env);
      if (!user) return json({ error: 'unauthorized' }, 401);
      const text = request.method === 'POST' ? String(((await request.json()) as any).text || '') : null;
      try {
        return json(await chat(env, user.id, user.first_name || user.username || 'user', text));
      } catch (error) {
        console.error('chat storage unavailable', String(error));
        return json({ error: 'Чат временно недоступен. Попробуйте позже.', messages: [] }, 503);
      }
    }

    if (path === '/' || path === '/api/health') {
      const status = await env.DB.prepare('SELECT * FROM market_status').all();
      const listings = await env.DB.prepare('SELECT COUNT(*) AS total FROM listings')
        .first<{ total: number }>();
      return json({
        ok: true, service: 'notigift-bot', monochrome: await loadMono(env).then((m) => ({ entries: m.keys.size, error: m.error })), markets: status.results || [], listings_total: listings?.total ?? 0,
      });
    }
    if (path === '/api/bot-check' && request.method === 'GET') {
      try {
        const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN.trim()}/getMe`);
        const data = await response.json() as {
          ok?: boolean;
          result?: { username?: string; id?: number };
          description?: string;
        };
        return json({
          ok: Boolean(response.ok && data.ok),
          bot_username: data.result?.username ?? null,
          bot_id: data.result?.id ?? null,
          webapp_url: env.WEBAPP_URL,
          allowed_user_ids: getAllowedUserIds(env),
          telegram_error: response.ok && data.ok ? null : data.description || `HTTP ${response.status}`,
        });
      } catch (error) {
        return json({
          ok: false,
          bot_username: null,
          bot_id: null,
          webapp_url: env.WEBAPP_URL,
          allowed_user_ids: getAllowedUserIds(env),
          telegram_error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (path === '/api/setup') {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
      if (!env.WEBHOOK_SECRET) return json({ error: 'WEBHOOK_SECRET не задан' }, 503);
      const token = (env.BOT_TOKEN || '').trim();
      if (!token) return json({ ok: false, problem: 'BOT_TOKEN не задан в Worker' });
      const api = (method: string, body: object = {}) => fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => r.json() as Promise<any>);
      const before = await api('getWebhookInfo');
      const set = await api('setWebhook', { url: `${url.origin}/webhook`, allowed_updates: ['message'], secret_token: env.WEBHOOK_SECRET });
      let database: unknown;
      try {
        database = await env.DB.prepare(
          `SELECT (SELECT COUNT(*) FROM filters WHERE enabled = 1) AS filters_on,
           (SELECT COUNT(*) FROM listings WHERE listed_at > unixepoch() - 600) AS lots_10min`,
        ).first();
      } catch (error) { database = String(error); }
      return json({ ok: Boolean(set.ok), webhook_before: before.result?.url || before.description, last_error: before.result?.last_error_message || null, webhook_set: set.description, database });
    }
    if (path === '/webhook' && request.method === 'POST') {
      const update = await request.json();
      const botEnv = { ...env, BOT_TOKEN: env.BOT_TOKEN.trim() };
      ctx.waitUntil(handleBotUpdate(botEnv, update)
        .catch((err) => console.error('handleBotUpdate error:', err?.stack || err)));
      return new Response('OK', { headers: CORS });
    }
    if (path === '/api/fragment-debug' && request.method === 'GET') {
      const fragmentUrl = 'https://fragment.com/gifts/plushpepe?filter=sale&sort=listed';
      try {
        const { response, html } = await fetchFragmentPage(fragmentUrl);
        const parsed = parseFragmentPage(html, 'plushpepe');
        return json({
          ok: response.ok && parsed.items.length > 0,
          url: fragmentUrl,
          status: response.status,
          html_length: html.length,
          links_found: parsed.linksFound,
          sample_lots: parsed.items.slice(0, 5),
          first_error: parsed.firstError || (!response.ok ? `HTTP ${response.status}` : null),
        });
      } catch (error) {
        return json({
          ok: false,
          url: fragmentUrl,
          status: null,
          html_length: 0,
          links_found: 0,
          sample_lots: [],
          first_error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const user = await authenticate(request, env);
    if (!user) return json({ error: 'Forbidden' }, 403);

    if (path === '/api/gifts' && request.method === 'GET') {
      const kind = url.searchParams.get('kind') || '';
      const route = ['models', 'backdrops', 'symbols'].includes(kind)
        ? `${kind}/${encodeURIComponent(url.searchParams.get('gift') || '')}?sorted` : 'gifts';
      const res = await fetch(`https://api.changes.tg/${route}`, { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit);
      return json(res.ok ? await res.json() : []);
    }
    if (path === '/api/floors' && request.method === 'GET') {
      const columns: Record<string, string> = { collections: 'collection', models: 'model', backdrops: 'backdrop', patterns: 'pattern' };
      const column = columns[url.searchParams.get('field') || ''] || 'collection';
      const collection = url.searchParams.get('collection') || '';
      const rows = await env.DB.prepare(
        `SELECT ${column} AS name, MIN(price_gram) AS price FROM listings
         WHERE listed_at > unixepoch() - 86400 AND (?1 = '' OR collection = ?1) GROUP BY ${column}`,
      ).bind(collection).all<{ name: string; price: number }>();
      return json(Object.fromEntries(rows.results.map((r) => [r.name, r.price])));
    }
    if (path === '/api/catalog' && request.method === 'GET') {
      const gift = url.searchParams.get('collection');
      if (gift) {
        const [models, backdrops, patterns] = await Promise.all(
          ['models', 'backdrops', 'symbols'].map((kind) => giftList(`${kind}/${encodeURIComponent(gift)}?sorted`)));
        return json({ models, backdrops, patterns });
      }
      const all = await giftList('gifts');
      const [collections, models, backdrops, patterns] = await Promise.all([
        env.DB.prepare("SELECT DISTINCT collection AS value FROM listings WHERE TRIM(collection) != '' ORDER BY collection COLLATE NOCASE").all<{ value: string }>(),
        env.DB.prepare("SELECT DISTINCT model AS value FROM listings WHERE TRIM(model) != '' ORDER BY model COLLATE NOCASE").all<{ value: string }>(),
        env.DB.prepare("SELECT DISTINCT backdrop AS value FROM listings WHERE TRIM(backdrop) != '' ORDER BY backdrop COLLATE NOCASE").all<{ value: string }>(),
        env.DB.prepare("SELECT DISTINCT pattern AS value FROM listings WHERE TRIM(pattern) != '' ORDER BY pattern COLLATE NOCASE").all<{ value: string }>(),
      ]);
      const collectionFloors = await env.DB.prepare(
        'SELECT collection, MIN(collection_floor) AS floor FROM listings WHERE collection_floor > 0 GROUP BY collection',
      ).all<{ collection: string; floor: number }>();
      const sortUnique = (values: string[]) => [...new Map(
        values.map((value): [string, string] => [value.toLocaleLowerCase('en'), value]),
      ).values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
      return json({
        collections: sortUnique([
          ...POPULAR_COLLECTIONS.map(({ name }) => name),
          ...all.map(({ name }) => name),
          ...(collections.results || []).map(({ value }) => value),
        ]),
        models: sortUnique((models.results || []).map(({ value }) => value)),
        backdrops: sortUnique((backdrops.results || []).map(({ value }) => value)),
        patterns: sortUnique((patterns.results || []).map(({ value }) => value)),
        collection_floors: Object.fromEntries((collectionFloors.results || []).map(({ collection, floor }) => [collection, floor])),
      });
    }

    if (path === '/api/sync' && request.method === 'POST') {
      const current = await env.DB.prepare('SELECT tier, expires_at FROM subscriptions WHERE user_id = ?')
        .bind(user.id).first<{ tier: number; expires_at: number | null }>();
      if (subscriptionTier(current) < 3) return json({ error: 'Ускоренный поиск доступен только на тарифе PRO' }, 403);
      const { results, allItems } = await syncAllMarkets(env);
      const ingested = await ingestListings(env, allItems);
      return json({
        ok: true,
        ...ingested,
        markets: results.map(({ market, ok, items, error }) => ({ market, ok, found: items.length, error: error || '' })),
      });
    }

    if (path === '/api/feed' && request.method === 'GET') {
      const market = url.searchParams.get('market') || 'all';
      const query = (url.searchParams.get('q') || '').trim().toLowerCase();
      const sort = url.searchParams.get('sort') || 'newest';
      const orderBy = sort === 'price_asc' ? 'price_gram ASC'
        : sort === 'price_desc' ? 'price_gram DESC'
          : sort === 'discount'
            ? '(CASE WHEN model_floor > 0 THEN (price_gram - model_floor) / model_floor ELSE 999 END) ASC'
            : 'listed_at DESC';
      let sql = 'SELECT * FROM listings WHERE 1=1';
      const bindings: (string | number)[] = [];
      if (['telegram', 'mrkt', 'portals', 'fragment'].includes(market)) {
        sql += ' AND market = ?';
        bindings.push(market);
      } else if (market !== 'all') return json({ error: 'Invalid market' }, 400);
      if (query) {
        sql += ` AND (CAST(gift_number AS TEXT) LIKE ? OR LOWER(pattern) LIKE ?
          OR LOWER(collection) LIKE ? OR LOWER(model) LIKE ?)`;
        const like = `%${query}%`;
        bindings.push(like, like, like, like);
      }
      const snapshotsReady = await priceSnapshotsAvailable(env);
      const snapshotFairPrice = snapshotsReady
        ? `(SELECT AVG(ps.avg_gram) FROM price_snapshots ps
           WHERE ps.collection = listings.collection AND ps.model = listings.model
             AND ps.bucket_ts = (SELECT MAX(ps2.bucket_ts) FROM price_snapshots ps2
               WHERE ps2.collection = ps.collection AND ps2.model = ps.model AND ps2.market = ps.market))`
        : 'NULL';
      const listings = await env.DB.prepare(
        `${sql.replace('SELECT * FROM listings', `SELECT listings.*,
          (SELECT COUNT(*) FROM listing_views v WHERE v.listing_id = listings.id) AS views_count,
          COALESCE(
            ${snapshotFairPrice},
            (SELECT AVG(market_avg) FROM (
              SELECT AVG(l2.price_gram) AS market_avg FROM listings l2
              WHERE l2.collection = listings.collection AND l2.model = listings.model
                AND l2.listed_at > unixepoch() - 3600 GROUP BY l2.market
            ))
          ) AS fair_price FROM listings`)} ORDER BY ${orderBy} LIMIT 100`,
      ).bind(...bindings).all<any>();
      const items = listings.results || [];
      const rareItems = items.filter((item) =>
        (Number(item.backdrop_rarity) > 0 && Number(item.backdrop_rarity) <= 1.5)
        || /black|onyx/i.test(String(item.backdrop)),
      );
      if (rareItems.length) {
        const backdropRows = await env.DB.prepare(
          `SELECT l.collection, l.model, l.backdrop, l.market,
             AVG(l.price_gram) AS avg_price, COUNT(*) AS history_count,
             SUM(CASE WHEN l.listed_at > unixepoch() - 3600 THEN 1 ELSE 0 END) AS active_count,
             AVG(CASE WHEN l.listed_at > unixepoch() - 3600 THEN l.price_gram END) AS active_avg
           FROM listings l
           JOIN (SELECT DISTINCT json_extract(value,'$.collection') AS collection,
                   json_extract(value,'$.model') AS model FROM json_each(?)) wanted
             ON wanted.collection = l.collection AND wanted.model = l.model
           WHERE l.listed_at > unixepoch() - 2592000
           GROUP BY l.collection, l.model, l.backdrop, l.market`,
        ).bind(JSON.stringify(rareItems.map((item) => ({
          collection: item.collection, model: item.model,
        })))).all<any>();
        const byModel = new Map<string, any[]>();
        for (const row of backdropRows.results || []) {
          const key = `${row.collection}\u0000${row.model}`;
          (byModel.get(key) || byModel.set(key, []).get(key)!).push(row);
        }
        for (const item of rareItems) {
          const rows = byModel.get(`${item.collection}\u0000${item.model}`) || [];
          const exact = rows.filter((row) => row.backdrop === item.backdrop && Number(row.active_count) >= 3);
          if (exact.length) {
            item.fair_price = median(exact.map((row) => Number(row.active_avg)).filter((price) => price > 0));
            item.backdrop_price = item.fair_price;
            item.backdrop_price_kind = 'exact';
            continue;
          }
          const backdropRowsForItem = rows.filter((row) => row.backdrop === item.backdrop);
          const totalHistory = rows.reduce((sum, row) => sum + Number(row.history_count), 0);
          const backdropHistory = backdropRowsForItem.reduce((sum, row) => sum + Number(row.history_count), 0);
          const base = Number(item.fair_price) || 0;
          if (base > 0 && backdropHistory >= 5 && totalHistory >= 5) {
            const modelAverage = rows.reduce((sum, row) => sum + Number(row.avg_price) * Number(row.history_count), 0) / totalHistory;
            const backdropAverage = backdropRowsForItem.reduce(
              (sum, row) => sum + Number(row.avg_price) * Number(row.history_count), 0,
            ) / backdropHistory;
            item.fair_price = base * Math.min(3, Math.max(1, backdropAverage / modelAverage));
          }
          item.backdrop_price = Number(item.fair_price) || 0;
          item.backdrop_price_kind = 'estimated';
        }
      }
      const salesByModel = await salesLast7dForModels(env, items.map((item) => ({
        collection: String(item.collection),
        model: String(item.model),
      })));
      const feedItems = items.map((item) => ({
        ...item,
        verdict: evaluate(
          Number(item.price_gram),
          String(item.market),
          salesByModel.get(`${item.collection}\u0000${item.model}`) || [],
          Number(item.model_floor) || null,
          env as any,
        ),
      }));
      const markets = await env.DB.prepare('SELECT * FROM market_status').all();
      return json({
        items: feedItems,
        markets: markets.results || [],
        rates: {
          gram_to_usd: Number(env.GRAM_TO_USD || '0.72'),
          gram_to_stars: Number(env.GRAM_TO_STARS || '48.3'),
        },
      });
    }

    if (path === '/api/filters' && request.method === 'GET') {
      const filters = await env.DB.prepare(
        'SELECT * FROM filters WHERE user_id = ? OR user_id = 0 ORDER BY id DESC',
      ).bind(user.id).all();
      return json({ items: filters.results || [] });
    }
    if (path === '/api/filters' && request.method === 'POST') {
      const body = await request.json() as Record<string, any>;
      const name = String(body.name || 'Новый фильтр').trim().slice(0, 100);
      const validModes = ['any', 'only', 'without'];
      const mode = validModes.includes(body.monochrome_mode) ? body.monochrome_mode : 'any';
      const current = await env.DB.prepare('SELECT tier, expires_at FROM subscriptions WHERE user_id = ?')
        .bind(user.id).first<{ tier: number; expires_at: number | null }>();
      if (subscriptionTier(current) < 3 && mode !== 'any') {
        return json({ error: 'Фильтр «Монохром» доступен только на тарифе PRO' }, 403);
      }
      const result = await env.DB.prepare(
        `INSERT INTO filters
         (user_id, name, enabled, collections_json, models_json, backdrops_json, patterns_json,
          min_price, max_price, numbers_expr, rare_numbers_only, min_below_floor_pct, monochrome_mode, markets_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        user.id, name, body.enabled ? 1 : 0,
        JSON.stringify(Array.isArray(body.collections) ? body.collections : []),
        JSON.stringify(Array.isArray(body.models) ? body.models : []),
        JSON.stringify(Array.isArray(body.backdrops) ? body.backdrops : []),
        JSON.stringify(Array.isArray(body.patterns) ? body.patterns : []),
        body.min_price !== '' && body.min_price != null ? Number(body.min_price) : null,
        body.max_price !== '' && body.max_price != null ? Number(body.max_price) : null,
        String(body.numbers_expr || '').slice(0, 200),
        body.rare_numbers_only ? 1 : 0,
        Math.max(-1000, Math.min(100, Number(body.min_below_floor_pct) || 0)),
        mode,
        JSON.stringify(Array.isArray(body.markets) ? body.markets : []),
      ).run();
      return json({ ok: true, id: result.meta.last_row_id });
    }
    const filterMatch = path.match(/^\/api\/filters\/(\d+)$/);
    if (filterMatch && ['DELETE', 'PATCH'].includes(request.method)) {
      const filterId = Number(filterMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM filters WHERE id = ? AND user_id = ?').bind(filterId, user.id).run();
      } else {
        const body = await request.json() as { enabled?: boolean };
        await env.DB.prepare('UPDATE filters SET enabled = ? WHERE id = ? AND user_id = ?')
          .bind(body.enabled ? 1 : 0, filterId, user.id).run();
      }
      return json({ ok: true });
    }

    if (path === '/api/analytics' && request.method === 'GET') {
      const period = url.searchParams.get('period') || '24h';
      const seconds = period === '30d' ? 30 * 86400 : period === '7d' ? 7 * 86400 : 86400;
      const since = Math.floor(Date.now() / 1000) - seconds;
      const step = period === '24h' ? 3600 : 86400;
      const bucketCount = Math.ceil(seconds / step);
      const listingCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM listings WHERE listed_at >= ?')
        .bind(since).first<{ cnt: number }>();
      const stats = await env.DB.prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(price_gram), 0) AS vol, COALESCE(AVG(price_gram), 0) AS avg_p FROM sales WHERE sold_at >= ?',
      ).bind(since).first<{ cnt: number; vol: number; avg_p: number }>();
      const snapshotsReady = await priceSnapshotsAvailable(env);
      const snapshotCount = snapshotsReady
        ? await env.DB.prepare(
          'SELECT COUNT(*) AS cnt FROM price_snapshots WHERE bucket_ts >= ?',
        ).bind(since).first<{ cnt: number }>()
        : null;
      const hasEnoughSnapshots = Number(snapshotCount?.cnt || 0) >= Math.min(6, bucketCount);
      const floors = hasEnoughSnapshots
        ? await env.DB.prepare(
          `SELECT market, CAST((bucket_ts - ?) / ? AS INTEGER) AS bucket, MIN(floor_gram) AS value
           FROM price_snapshots WHERE bucket_ts >= ? AND floor_gram > 0 GROUP BY market, bucket`,
        ).bind(since, step, since).all<{ market: string; bucket: number; value: number }>()
        : await env.DB.prepare(
          `SELECT market, CAST((listed_at - ?) / ? AS INTEGER) AS bucket, MIN(model_floor) AS value
           FROM listings WHERE listed_at >= ? AND model_floor > 0 GROUP BY market, bucket`,
        ).bind(since, step, since).all<{ market: string; bucket: number; value: number }>();
      const salesSeries = await env.DB.prepare(
        `SELECT CAST((sold_at - ?) / ? AS INTEGER) AS bucket, COUNT(*) AS count
         FROM sales WHERE sold_at >= ? GROUP BY bucket`,
      ).bind(since, step, since).all<{ bucket: number; count: number }>();
      const floorSeries: Record<string, { bucket: number; value: number }[]> = {};
      for (const row of floors.results || []) {
        (floorSeries[row.market] ||= []).push({ bucket: row.bucket, value: Number(row.value) });
      }
      const salesBuckets = new Map((salesSeries.results || []).map((row) => [row.bucket, Number(row.count)]));
      return json({
        period, sales: stats?.cnt ?? 0, volume_gram: Math.round(stats?.vol ?? 0),
        avg_sale_gram: Number((stats?.avg_p ?? 0).toFixed(1)), new_listings: listingCount?.cnt ?? 0,
        bucket_count: bucketCount, floor_series: floorSeries,
        sales_series: Array.from({ length: bucketCount }, (_, bucket) => ({ bucket, count: salesBuckets.get(bucket) || 0 })),
      });
    }
    if (path === '/api/valuate' && request.method === 'GET') {
      const parsed = parseGiftLink(url.searchParams.get('link') || '');
      if (!parsed) return json({ error: 'Неверный формат ссылки. Пример: t.me/nft/PlushPepe-123' }, 400);
      const item: any = await fetchGift(parsed.slug, parsed.number);
      if (!item) return json({ error: 'Подарок не найден на t.me/nft' }, 404);
      const offers = (await marketFloors(env, [item], { persistCache: false })).get(`${item.collection}|${item.model}`) || [];
      let seen: { market: string; price: number }[] = [];
      let collectedFloors: { market: string; price: number }[] = [];
      let marketPrices: { market: string; model: number; collection: number }[] = [];
      try {
        seen = (await env.DB.prepare(
          `SELECT market, MIN(price_gram) AS price FROM listings
           WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 86400 GROUP BY market`,
        ).bind(item.collection, item.model).all<{ market: string; price: number }>()).results;
      } catch (error) {
        console.error('valuation listing cache unavailable', String(error));
      }
      try {
        collectedFloors = (await env.DB.prepare(
          `SELECT market, price_gram AS price FROM model_market_floors
           WHERE collection = ? AND model = ? AND updated_at > unixepoch() - 86400`,
        ).bind(item.collection, item.model).all<{ market: string; price: number }>()).results;
      } catch (error) {
        console.error('valuation collector floor cache unavailable', String(error));
      }
      const floors: Record<string, number> = {};
      for (const o of [...seen, ...collectedFloors, ...offers]) floors[o.market] = Math.min(floors[o.market] ?? Infinity, o.price);
      try {
        marketPrices = (await env.DB.prepare(
          `SELECT market, MIN(model_floor) AS model, MIN(collection_floor) AS collection
           FROM listings WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 604800
           GROUP BY market`,
        ).bind(item.collection, item.model).all<{ market: string; model: number; collection: number }>()).results;
      } catch (error) {
        console.error('valuation market price cache unavailable', String(error));
      }
      let q: Awaited<ReturnType<typeof quote>> = null;
      try { q = await quote(env, item); }
      catch (error) { console.error('valuation estimate unavailable', String(error)); }
      if (q) Object.assign(floors, q.floors);
      const estimate = q ? Math.round(q.price * 100) / 100 : 0;
      const onlineEstimate = Object.values(floors).length
        ? Object.values(floors).reduce((sum, price) => sum + price, 0) / Object.values(floors).length
        : 0;
      const finalEstimate = estimate || Math.round(onlineEstimate * 100) / 100;
      const stars = (gram: number) => Math.round(gram * Number(env.GRAM_TO_STARS || '48.3'));
      const n = parsed.number;
      const nice = n <= 100 || /^(\d)\1{2,}$/.test(String(n)) || n % 1000 === 0;
      const value = finalEstimate ? finalEstimate * (nice ? 1.15 : 1) : 0;
      const g = (x: number) => `${x.toFixed(2)} GRAM · ⭐️ ${stars(x)}`;
      const factors = finalEstimate ? [
        `Примерная цена: ${g(value)}`,
        q ? `Минимум модели (реальный лот): ${g(q.model_floor)}` : '',
        q ? `Справедливая цена модели: ${g(q.fair_price)}` : '',
        nice ? `Красивый номер #${n}: добавлено 15% (условно)` : '',
        `Выставлять на продажу: ${g(value * 0.99)}`,
        `Окуп, если купить дешевле: ${g(value * 0.92)}`,
        `Самый дешёвый такой лот: ${g(q?.cheapest ?? Math.min(...Object.values(floors)))}`,
        q?.backdrop_assessed ? `Цена с учётом фона ${item.backdrop}: точные активные лоты` : '',
        q?.backdrop_estimated ? `Цена с учётом фона ${item.backdrop}: оценка по истории` : '',
        q ? `Совпадение: ${q.level} · ${Object.keys(q.floors).join(', ')}` : 'Оценка по доступным ценам маркетов',
      ].filter(Boolean) : ['Не удалось найти цену: нет активных лотов даже по коллекции'];
      let verdict;
      let salesCount7d = 0;
      try { salesCount7d = (await salesLast7d(env, item.collection, item.model)).length; }
      catch (error) { console.error('valuation demand unavailable', String(error)); }
      if (item.price_gram != null) {
        try {
          const sales = await salesLast7d(env, item.collection, item.model);
          verdict = evaluate(item.price_gram, item.market || 'telegram', sales, finalEstimate || null, env as any);
        } catch (error) { console.error('valuation sales unavailable', String(error)); }
      }
      return json({
        item, floors, factors, estimate: finalEstimate, market_prices: marketPrices,
        model_floor: q?.model_floor || 0, fair_price: q?.fair_price || 0,
        backdrop_price: q?.backdrop_assessed ? q.backdrop_floor : null,
        backdrop_estimated: Boolean(q?.backdrop_estimated),
        demand: { sales_7d: salesCount7d },
        prices_available: Object.keys(floors).length > 0,
        ...(verdict ? { verdict } : {}),
      });
    }
    const viewMatch = path.match(/^\/api\/listings\/([^/]+)\/view$/);
    if (viewMatch && request.method === 'POST') {
      const listingId = decodeURIComponent(viewMatch[1]);
      const listing = await env.DB.prepare('SELECT id FROM listings WHERE id = ?').bind(listingId).first();
      if (!listing) return json({ error: 'Лот не найден' }, 404);
      await env.DB.prepare('INSERT OR IGNORE INTO listing_views (listing_id, user_id, viewed_at) VALUES (?, ?, unixepoch())')
        .bind(listingId, user.id).run();
      const count = await env.DB.prepare('SELECT COUNT(*) AS count FROM listing_views WHERE listing_id = ?')
        .bind(listingId).first<{ count: number }>();
      return json({ ok: true, views_count: count?.count ?? 0 });
    }
    if (path === '/api/profile' && request.method === 'GET') {
      const filters = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM filters WHERE user_id = ? OR user_id = 0')
        .bind(user.id).first<{ cnt: number }>();
      const finds = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM sent_alerts WHERE user_id = ?')
        .bind(user.id).first<{ cnt: number }>();
      const current = await env.DB.prepare('SELECT tier, expires_at, updated_at FROM subscriptions WHERE user_id = ?')
        .bind(user.id).first<{ tier: number; expires_at: number | null; updated_at: number | null }>();
      const tier = subscriptionTier(current);
      return json({
        user,
        stats: { found: finds?.cnt ?? 0, filters: filters?.cnt ?? 0, markets: 4 },
        subscription: {
          tier,
          name: ['Free', 'Plus', 'PRO'][tier - 1],
          expires_at: tier === 1 ? null : current?.expires_at ?? null,
        },
        limits: {
          notifications: tier >= 2,
          monochrome: tier >= 3,
          fast_hunt: tier >= 3,
          refresh_multiplier: tier >= 3 ? 3 : 1,
        },
        is_owner: isOwner(env, user.id),
      });
    }
    if (path === '/api/subscription/test' && request.method === 'POST') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const body = await request.json() as { tier?: unknown; duration_days?: unknown };
      const tier = Number(body.tier);
      const duration = validDuration(body.duration_days);
      if (![1, 2, 3].includes(tier) || (tier > 1 && !duration)) {
        return json({ error: 'Укажите тариф 1–3 и срок от 1 до 3650 дней' }, 400);
      }
      await env.DB.prepare(
        `INSERT INTO subscriptions (user_id, tier, expires_at, updated_at)
         VALUES (?, ?, ?, unixepoch())
         ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier,
           expires_at = excluded.expires_at, updated_at = unixepoch()`,
      ).bind(user.id, tier, tier === 1 ? null : Math.floor(Date.now() / 1000) + duration! * 86400).run();
      return json({ ok: true, tier, duration_days: tier === 1 ? null : duration });
    }
    if (path === '/api/admin/subscription' && request.method === 'POST') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const body = await request.json() as { user_id?: unknown; tier?: unknown; duration_days?: unknown };
      const targetId = Number(body.user_id);
      const tier = Number(body.tier);
      const duration = validDuration(body.duration_days);
      if (!Number.isSafeInteger(targetId) || targetId <= 0 || ![1, 2, 3].includes(tier)
        || (tier > 1 && !duration)) {
        return json({ error: 'Укажите корректный Telegram ID, тариф 1–3 и срок от 1 до 3650 дней' }, 400);
      }
      await env.DB.prepare(
        `INSERT INTO subscriptions (user_id, tier, expires_at, updated_at)
         VALUES (?, ?, ?, unixepoch())
         ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier,
           expires_at = excluded.expires_at, updated_at = unixepoch()`,
      ).bind(targetId, tier, tier === 1 ? null : Math.floor(Date.now() / 1000) + duration! * 86400).run();
      return json({ ok: true, user_id: targetId, tier, duration_days: tier === 1 ? null : duration });
    }
    if (path === '/api/admin/users' && request.method === 'GET') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const rows = await env.DB.prepare(
        `SELECT user_id, tier, expires_at FROM subscriptions
         WHERE tier > 1 AND (expires_at IS NULL OR expires_at > unixepoch())
         ORDER BY tier DESC, expires_at ASC LIMIT 200`,
      ).all();
      return json({ items: rows.results || [] });
    }
    if (path === '/api/keys/create' && request.method === 'POST') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const body = await request.json() as { tier?: unknown; duration_days?: unknown };
      const tier = Number(body.tier);
      const duration = validDuration(body.duration_days);
      if (![2, 3].includes(tier) || !duration) return json({ error: 'Укажите тариф Plus/PRO и срок от 1 до 3650 дней' }, 400);
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const bytes = crypto.getRandomValues(new Uint8Array(12));
      const raw = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
      const code = `PRO-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
      await env.DB.prepare(
        'INSERT INTO license_keys (code, tier, duration_days, created_by, created_at) VALUES (?, ?, ?, ?, unixepoch())',
      ).bind(code, tier, duration, user.id).run();
      return json({ ok: true, key: { code, tier, duration_days: duration } });
    }
    if (path === '/api/keys' && request.method === 'GET') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const rows = await env.DB.prepare(
        'SELECT code, tier, duration_days, used_by, used_at, created_at, revoked_at FROM license_keys WHERE created_by = ? ORDER BY created_at DESC LIMIT 100',
      ).bind(user.id).all();
      return json({ items: rows.results || [] });
    }
    const keyMatch = path.match(/^\/api\/keys\/([^/]+)$/);
    if (keyMatch && request.method === 'DELETE') {
      if (!isOwner(env, user.id)) return json({ error: 'forbidden' }, 403);
      const code = decodeURIComponent(keyMatch[1]).toUpperCase();
      const result = await env.DB.prepare(
        'UPDATE license_keys SET revoked_at = unixepoch() WHERE code = ? AND created_by = ? AND revoked_at IS NULL',
      ).bind(code, user.id).run();
      if (!result.meta.changes) return json({ error: 'Ключ не найден или уже отозван' }, 404);
      return json({ ok: true });
    }
    if (path === '/api/keys/redeem' && request.method === 'POST') {
      const body = await request.json() as { code?: unknown };
      const code = String(body.code || '').trim().toUpperCase();
      if (!/^PRO-[A-Z2-9]{4}(?:-[A-Z2-9]{4}){2}$/.test(code)) {
        return json({ error: 'Введите ключ в формате PRO-XXXX-XXXX-XXXX' }, 400);
      }
      const results = await env.DB.batch([
        env.DB.prepare(
          'UPDATE license_keys SET used_by = ?, used_at = unixepoch() WHERE code = ? AND used_by IS NULL AND revoked_at IS NULL RETURNING tier, duration_days',
        ).bind(user.id, code),
        env.DB.prepare(
          `INSERT INTO subscriptions (user_id, tier, expires_at, updated_at)
           SELECT ?, tier, unixepoch() + duration_days * 86400, unixepoch()
           FROM license_keys WHERE code = ? AND used_by = ? AND changes() = 1
           ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier,
             expires_at = excluded.expires_at,
             updated_at = unixepoch()`,
        ).bind(user.id, code, user.id),
      ]);
      const redeemed = results[0].results?.[0] as { tier: number; duration_days: number } | undefined;
      if (!redeemed) return json({ error: 'Ключ недействителен или уже использован' }, 400);
      const current = await env.DB.prepare('SELECT expires_at FROM subscriptions WHERE user_id = ?')
        .bind(user.id).first<{ expires_at: number }>();
      return json({ ok: true, tier: redeemed.tier, expires_at: current?.expires_at ?? null });
    }
    return json({ error: 'Not found' }, 404);
    } catch (error) {
      console.error('Worker request failed:', error);
      return json({ error: error instanceof Error ? error.message : 'Internal Server Error' }, 500);
    }
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      const live = await withTokens(env);
      const { allItems, results } = await syncAllMarkets(live);
      const ingested = await ingestListings(live, allItems);
      console.log('Live sync done:', JSON.stringify({
        inserted: ingested.inserted,
        alerted: ingested.alerted,
        alert_failures: ingested.alert_failures,
        markets: results.map((result) => `${result.market}:${result.ok ? result.items.length : result.error}`),
      }));
    })());
  },
};
