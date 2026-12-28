// Цена модели оценивается по нескольким нижним активным лотам на каждой площадке.
import type { Env } from './auth';
import { median } from './profit';
import { fragmentLots } from './fragfloor';

type Item = {
  id?: string;
  gift_number?: number;
  collection: string;
  model: string;
  backdrop: string;
  backdrop_rarity?: number;
  pattern: string;
};
type Filter = { model?: string; backdrop?: string; pattern?: string };
type MarketOffer = { id: string; market: string; price: number; number?: number };
type SampleStats = { floors: Record<string, number>; model_floor: number; fair_price: number; offers: MarketOffer[] };

const LEVELS: [string, (keyof Filter)[]][] = [
  ['модель + фон + узор', ['model', 'backdrop', 'pattern']],
  ['модель + фон', ['model', 'backdrop']],
  ['только модель', ['model']],
  ['вся коллекция', []],
];

async function mrkt(env: Env, collection: string, f: Filter): Promise<MarketOffer[]> {
  if (!env.MRKT_TOKEN) return [];
  const res = await fetch(env.MRKT_SALE_ENDPOINT || 'https://api.tgmrkt.io/api/v1/gifts/saling', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: env.MRKT_TOKEN, Referer: 'https://cdn.tgmrkt.io/' },
    body: JSON.stringify({
      collectionNames: [collection], modelNames: f.model ? [f.model] : [], backdropNames: f.backdrop ? [f.backdrop] : [],
      symbolNames: f.pattern ? [f.pattern] : [], ordering: 'Price', lowToHigh: true, count: 5, cursor: '',
    }),
  });
  if (!res.ok) return [];
  return (((await res.json()) as any).gifts || []).map((gift: any) => ({
    id: `mrkt-${gift.id}`, market: 'mrkt', price: Number(gift.salePrice) / 1e9,
    number: Number(gift.number || gift.giftNumber || 0) || undefined,
  })).filter((offer: MarketOffer) => offer.price > 0);
}

export async function quoteMonochrome(
  env: Env,
  item: { id?: string; gift_number?: number; collection: string; model: string; backdrop: string },
) {
  const filter = { model: item.model, backdrop: item.backdrop };
  const [mrktOffers, portalsOffers, fragmentOffers, tonnelOffers, listings] = await Promise.all([
    mrkt(env, item.collection, filter).catch((error) => { console.error('mrkt monochrome quote', String(error)); return []; }),
    portals(env, item.collection, filter).catch((error) => { console.error('portals monochrome quote', String(error)); return []; }),
    fragmentLots(item.collection, filter).then((lots) => lots.map((lot) => ({
      id: lot.id, market: 'fragment', price: lot.price, number: lot.number,
    }))).catch((error) => { console.error('fragment monochrome quote', String(error)); return []; }),
    tonnel(item.collection, filter).catch((error) => { console.error('tonnel monochrome quote', String(error)); return []; }),
    env.DB.prepare(
      `SELECT id, market, price_gram AS price, gift_number AS number FROM listings
       WHERE collection = ? AND model = ? AND backdrop = ? AND listed_at > unixepoch() - 3600
         AND id != ? AND (? = 0 OR gift_number != ?) ORDER BY price_gram ASC LIMIT 100`,
    ).bind(item.collection, item.model, item.backdrop, item.id || '', item.gift_number || 0, item.gift_number || 0)
      .all<MarketOffer>(),
  ]);
  const offers = [...new Map(
    [...mrktOffers, ...portalsOffers, ...fragmentOffers, ...tonnelOffers, ...(listings.results || [])]
      .filter((offer) => offer.id !== item.id && !(offer.number && offer.number === item.gift_number))
      .map((offer) => [offer.id, offer]),
  ).values()];
  return offers.length >= 2 ? { offers } : null;
}

async function portals(env: Env, collection: string, f: Filter): Promise<MarketOffer[]> {
  if (!env.PORTALS_AUTH) return [];
  const q = new URLSearchParams({ limit: '5', sort_by: 'price asc', status: 'listed', filter_by_collections: collection });
  if (f.model) q.set('filter_by_models', f.model);
  if (f.backdrop) q.set('filter_by_backdrops', f.backdrop);
  if (f.pattern) q.set('filter_by_symbols', f.pattern);
  const auth = env.PORTALS_AUTH.startsWith('tma ') ? env.PORTALS_AUTH : `tma ${env.PORTALS_AUTH}`;
  const res = await fetch(`https://portal-market.com/api/nfts/search?${q}`, { headers: { Authorization: auth, 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) return [];
  return (((await res.json()) as any).results || []).map((gift: any) => ({
    id: `portals-${gift.id}`, market: 'portals', price: Number(gift.price),
    number: Number(gift.external_collection_number || gift.tg_id || 0) || undefined,
  })).filter((offer: MarketOffer) => offer.price > 0);
}

function tonnelTitle(value: string) {
  return value.replace(/\w+(?:'\w+)?/g, (word) => word[0].toUpperCase() + word.slice(1));
}

function tonnelPrefix(value: string) {
  return `^${tonnelTitle(value.trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(`;
}

async function tonnel(collection: string, f: Filter): Promise<MarketOffer[]> {
  const filter: Record<string, unknown> = {
    price: { $exists: true },
    buyer: { $exists: false },
    asset: 'TON',
    refunded: { $ne: true },
    export_at: { $exists: true },
    gift_name: tonnelTitle(collection.trim()),
  };
  if (f.model) filter.model = { $regex: tonnelPrefix(f.model) };
  if (f.backdrop) filter.backdrop = { $regex: tonnelPrefix(f.backdrop) };
  const response = await fetch('https://gifts2.tonnel.network/api/pageGifts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://market.tonnel.network',
      Referer: 'https://market.tonnel.network/',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      filter: JSON.stringify(filter),
      limit: 5,
      page: 1,
      sort: '{"price":1,"gift_id":-1}',
      ref: 0,
      user_auth: '',
      price_range: 0,
    }),
  });
  if (!response.ok) return [];
  const gifts = await response.json() as any[];
  return gifts.map((gift) => ({
    id: `tonnel-${gift.gift_id || gift._id || `${gift.gift_name}-${gift.gift_num}`}`,
    market: 'tonnel',
    price: Number(gift.price),
    number: Number(gift.gift_num) || undefined,
  })).filter((offer: MarketOffer) => offer.price > 0);
}

function stats(offers: MarketOffer[]): SampleStats {
  const unique = [...new Map(offers.filter((offer) => offer.price > 0).map((offer) => [offer.id, offer])).values()];
  const groups = new Map<string, number[]>();
  for (const offer of unique) {
    (groups.get(offer.market) || groups.set(offer.market, []).get(offer.market)!).push(offer.price);
  }
  const floors: Record<string, number> = {};
  const marketMedians: number[] = [];
  for (const [market, prices] of groups) {
    floors[market] = Math.min(...prices);
    const center = median(prices);
    const clean = prices.length >= 3
      ? prices.filter((price) => price >= center * 0.5 && price <= center * 1.8)
      : prices;
    if (clean.length) marketMedians.push(median(clean));
  }
  return {
    floors,
    model_floor: unique.length ? Math.min(...unique.map((offer) => offer.price)) : 0,
    fair_price: marketMedians.length ? median(marketMedians) : 0,
    offers: unique,
  };
}

function rareBackdrop(item: Item) {
  return (Number(item.backdrop_rarity) > 0 && Number(item.backdrop_rarity) <= 1.5)
    || /black|onyx/i.test(item.backdrop);
}

export async function quote(env: Env, item: Item) {
  const rare = rareBackdrop(item);
  let base: SampleStats | null = null;
  let baseLevel = 'только модель';
  let exactBackdrop: { label: string; stats: SampleStats } | null = null;
  for (const [label, keys] of LEVELS) {
    const f: Filter = Object.fromEntries(keys.map((key) => [key, item[key]]));
    const responses = await Promise.all([
      mrkt(env, item.collection, f).catch((error) => { console.error('mrkt', String(error)); return []; }),
      portals(env, item.collection, f).catch((error) => { console.error('portals', String(error)); return []; }),
      fragmentLots(item.collection, f).then((lots) => lots.map((lot) => ({
        id: lot.id, market: 'fragment', price: lot.price, number: lot.number,
      }))).catch((error) => { console.error('fragment', String(error)); return []; }),
    ]);
    const listings = await env.DB.prepare(
      `SELECT id, market, price_gram AS price, number FROM (
         SELECT id, market, price_gram, gift_number AS number,
           ROW_NUMBER() OVER (PARTITION BY market ORDER BY price_gram ASC) AS rank
         FROM listings
         WHERE collection = ?1 AND (?2 = '' OR model = ?2) AND (?3 = '' OR backdrop = ?3)
           AND (?4 = '' OR pattern = ?4) AND listed_at > unixepoch() - 3600
           AND id != ?5 AND (?6 = 0 OR gift_number != ?6)
       ) WHERE rank <= 5`,
    ).bind(item.collection, f.model || '', f.backdrop || '', f.pattern || '', item.id || '', item.gift_number || 0)
      .all<MarketOffer>();
    const sampled = stats([...responses.flat(), ...(listings.results || [])]
      .filter((offer) => offer.id !== item.id && !(offer.number && offer.number === item.gift_number)));
    if (!sampled.model_floor) continue;

    if (!rare && !base && f.model) base = sampled;
    const exactCount = new Map<string, number>();
    for (const offer of sampled.offers) exactCount.set(offer.market, (exactCount.get(offer.market) || 0) + 1);
    const hasEnoughBackdropLots = [...exactCount.values()].some((count) => count >= 2);
    if (rare && keys.includes('backdrop') && keys.includes('model') && !hasEnoughBackdropLots) continue;
    if (rare && keys.includes('backdrop') && keys.includes('model')) {
      exactBackdrop = { label, stats: sampled };
      continue;
    }
    if (keys.length === 1 && keys[0] === 'model') {
      base = sampled;
      baseLevel = label;
    }
    if (keys.length === 0 && !base) {
      base = sampled;
      baseLevel = label;
    }
    if (rare && base && keys.length === 1 && keys[0] === 'model') break;
    if (!rare) {
      return {
        level: label, floors: sampled.floors, model_floor: sampled.model_floor,
        fair_price: sampled.fair_price, price: sampled.fair_price, cheapest: sampled.model_floor,
        backdrop: '', backdrop_assessed: false, backdrop_estimated: false,
      };
    }
  }
  if (!base) return null;
  if (exactBackdrop) {
    return {
      level: exactBackdrop.label, floors: base.floors, model_floor: base.model_floor,
      fair_price: exactBackdrop.stats.fair_price, price: exactBackdrop.stats.fair_price,
      cheapest: base.model_floor, backdrop_floor: exactBackdrop.stats.model_floor,
      backdrop_floors: exactBackdrop.stats.floors, backdrop: item.backdrop,
      backdrop_assessed: true, backdrop_estimated: false,
    };
  }

  let backdropK = 1;
  const historical = await env.DB.prepare(
    `SELECT price_gram FROM listings
     WHERE collection = ? AND model = ? AND backdrop = ? AND listed_at > unixepoch() - 2592000
     ORDER BY listed_at DESC LIMIT 100`,
  ).bind(item.collection, item.model, item.backdrop).all<{ price_gram: number }>();
  const overall = await env.DB.prepare(
    `SELECT price_gram FROM listings
     WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 2592000
     ORDER BY listed_at DESC LIMIT 100`,
  ).bind(item.collection, item.model).all<{ price_gram: number }>();
  const backdropPrices = (historical.results || []).map((row) => Number(row.price_gram));
  const modelPrices = (overall.results || []).map((row) => Number(row.price_gram));
  if (backdropPrices.length >= 5 && modelPrices.length >= 5) {
    backdropK = Math.min(3, Math.max(1, median(backdropPrices) / median(modelPrices)));
  }
  const fair_price = base.fair_price * backdropK;
  return {
    level: baseLevel, floors: base.floors, model_floor: base.model_floor,
    fair_price, price: fair_price, cheapest: base.model_floor, backdrop: item.backdrop,
    backdrop_assessed: false, backdrop_estimated: true, backdropK,
  };
}
