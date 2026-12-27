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
import { evaluate } from './profit';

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
      return json(await chat(env, user.id, user.first_name || user.username || 'user', text));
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
      const token = (env.BOT_TOKEN || '').trim();
      if (!token) return json({ ok: false, problem: 'BOT_TOKEN не задан в Worker' });
      const api = (method: string, body: object = {}) => fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => r.json() as Promise<any>);
      const before = await api('getWebhookInfo');
      const set = await api('setWebhook', { url: `${url.origin}/webhook`, allowed_updates: ['message'] });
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
      const listings = await env.DB.prepare(`${sql} ORDER BY ${orderBy} LIMIT 100`).bind(...bindings).all<any>();
      const items = listings.results || [];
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
      const listingCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM listings WHERE listed_at >= ?')
        .bind(since).first<{ cnt: number }>();
      const stats = await env.DB.prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(price_gram), 0) AS vol, COALESCE(AVG(price_gram), 0) AS avg_p FROM sales WHERE sold_at >= ?',
      ).bind(since).first<{ cnt: number; vol: number; avg_p: number }>();
      return json({
        period, sales: stats?.cnt ?? 0, volume_gram: Math.round(stats?.vol ?? 0),
        avg_sale_gram: Number((stats?.avg_p ?? 0).toFixed(1)), new_listings: listingCount?.cnt ?? 0,
      });
    }
    if (path === '/api/valuate' && request.method === 'GET') {
      const parsed = parseGiftLink(url.searchParams.get('link') || '');
      if (!parsed) return json({ error: 'Неверный формат ссылки. Пример: t.me/nft/PlushPepe-123' }, 400);
      const item: any = await fetchGift(parsed.slug, parsed.number);
      if (!item) return json({ error: 'Подарок не найден на t.me/nft' }, 404);
      const offers = (await marketFloors(env, [item])).get(`${item.collection}|${item.model}`) || [];
      const seen = (await env.DB.prepare(
        `SELECT market, MIN(price_gram) AS price FROM listings
         WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 86400 GROUP BY market`,
      ).bind(item.collection, item.model).all<{ market: string; price: number }>()).results;
      const floors: Record<string, number> = {};
      for (const o of [...seen, ...offers]) floors[o.market] = Math.min(floors[o.market] ?? Infinity, o.price);
      const marketPrices = (await env.DB.prepare(
        `SELECT market, MIN(model_floor) AS model, MIN(collection_floor) AS collection
         FROM listings WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 604800
         GROUP BY market`,
      ).bind(item.collection, item.model).all<{ market: string; model: number; collection: number }>()).results;
      const values = Object.values(floors);
      const q = await quote(env, item);
      if (q) Object.assign(floors, q.floors);
      const estimate = q ? Math.round(q.price * 100) / 100 : 0;
      const stars = (gram: number) => Math.round(gram * Number(env.GRAM_TO_STARS || '48.3'));
      const n = parsed.number;
      const nice = n <= 100 || /^(\d)\1{2,}$/.test(String(n)) || n % 1000 === 0;
      const value = q ? q.price * (nice ? 1.15 : 1) : 0;
      const g = (x: number) => `${x.toFixed(2)} GRAM · ⭐️ ${stars(x)}`;
      const factors = q ? [
        `Примерная цена: ${g(value)}`,
        nice ? `Красивый номер #${n}: добавлено 15% (условно)` : '',
        `Выставлять на продажу: ${g(value * 0.99)}`,
        `Окуп, если купить дешевле: ${g(value * 0.92)}`,
        `Самый дешёвый такой лот: ${g(q.cheapest)}`,
        `Совпадение: ${q.level} · ${Object.keys(q.floors).join(', ')}`,
      ].filter(Boolean) : ['Не удалось найти цену: нет активных лотов даже по коллекции'];
      const verdict = item.price_gram != null
        ? evaluate(item.price_gram, item.market || 'telegram', await salesLast7d(env, item.collection, item.model), estimate || null, env as any)
        : undefined;
      return json({ item, floors, factors, estimate, market_prices: marketPrices, ...(verdict ? { verdict } : {}) });
    }
    if (path === '/api/profile' && request.method === 'GET') {
      const filters = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM filters WHERE user_id = ? OR user_id = 0')
        .bind(user.id).first<{ cnt: number }>();
      const finds = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM sent_alerts WHERE user_id = ?')
        .bind(user.id).first<{ cnt: number }>();
      const recentFinds = await env.DB.prepare(
        `SELECT l.*, a.reason, a.sent_at FROM sent_alerts a JOIN listings l ON l.id = a.listing_id
         WHERE a.user_id = ? ORDER BY a.sent_at DESC LIMIT 20`,
      ).bind(user.id).all();
      return json({
        user,
        stats: { found: finds?.cnt ?? 0, filters: filters?.cnt ?? 0, markets: 4 },
        recent_finds: recentFinds.results || [],
      });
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
