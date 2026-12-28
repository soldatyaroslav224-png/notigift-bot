// Справедливая цена использует несколько нижних лотов; минимум остаётся отдельной метрикой.
import type { Env } from './auth';
import { median } from './profit';
import { quoteMonochrome } from './price';

type Offer = { id: string; market: string; price: number; backdrop?: string };
type ListingPrice = { id: string; market: string; model: string; backdrop: string; pattern: string; price_gram: number };

function fairSamples(offers: Offer[]) {
  const grouped = new Map<string, number[]>();
  const valid = offers.filter((offer) => offer.price > 0);
  for (const offer of valid) {
    (grouped.get(offer.market) || grouped.set(offer.market, []).get(offer.market)!).push(offer.price);
  }
  const marketPrices = [...grouped.values()].map((prices) => {
    const center = median(prices);
    const accepted = prices.length < 3
      ? prices
      : prices.filter((price) => price >= center * 0.5 && price <= center * 1.8);
    return median(accepted.length ? accepted : prices);
  });
  return {
    model_floor: valid.length ? Math.min(...valid.map((offer) => offer.price)) : 0,
    fair_price: marketPrices.length ? median(marketPrices) : 0,
    markets: [...grouped].map(([market, prices]) => [market, median(prices)] as [string, number]),
    market_floors: [...grouped].map(([market, prices]) => [market, Math.min(...prices)] as [string, number]),
  };
}

export async function fairPrice(
  env: Env,
  item: {
    id?: string;
    collection: string;
    model: string;
    backdrop: string;
    backdrop_rarity?: number;
    pattern?: string;
    offers?: Offer[];
    floors?: Record<string, number>;
    is_monochrome?: boolean | number;
  },
) {
  const rows = (await env.DB.prepare(
    `SELECT id, market, model, backdrop, pattern, price_gram FROM listings
     WHERE collection = ? AND model = ? AND listed_at > unixepoch() - 3600 ORDER BY price_gram ASC LIMIT 100`,
  ).bind(item.collection, item.model).all<ListingPrice>()).results.filter((row) => row.id !== item.id);
  const byId = new Map<string, Offer>();
  for (const row of rows) byId.set(row.id, { id: row.id, market: row.market, price: Number(row.price_gram), backdrop: row.backdrop });
  for (const offer of item.offers || []) {
    if (offer.id !== item.id && offer.price > 0) byId.set(offer.id, offer);
  }
  for (const [market, price] of Object.entries(item.floors || {})) {
    if (Number(price) > 0 && ![...byId.values()].some((offer) => offer.market === market)) {
      byId.set(`cached-${market}`, { id: `cached-${market}`, market, price: Number(price) });
    }
  }

  const offers = [...byId.values()];
  const base = fairSamples(offers);

  if (Boolean(item.is_monochrome)) {
    const exactRows = rows
      .filter((row) => row.backdrop === item.backdrop && row.id !== item.id)
      .map((row) => ({ id: row.id, market: row.market, price: Number(row.price_gram), backdrop: row.backdrop }));
    const exactOffers = new Map<string, Offer>(exactRows.map((offer) => [offer.id, offer]));
    for (const offer of item.offers || []) {
      if (offer.id !== item.id && offer.backdrop === item.backdrop && offer.price > 0) exactOffers.set(offer.id, offer);
    }
    const liveQuote = await quoteMonochrome(env, item);
    for (const offer of liveQuote?.offers || []) {
      exactOffers.set(offer.id, { ...offer, backdrop: item.backdrop });
    }
    const exactSamples = [...exactOffers.values()];
    if (exactSamples.length >= 2) {
      const exact = fairSamples(exactSamples);
      return {
        price: exact.fair_price,
        fair_price: exact.fair_price,
        model_floor: base.model_floor || exact.model_floor,
        backdrop_floor: exact.model_floor,
        base: base.fair_price,
        backdropK: 1,
        patternK: 1,
        backdrop_assessed: true,
        backdrop_estimated: false,
        monochrome_assessed: true,
        monochrome_insufficient: false,
        markets: exact.market_floors,
      };
    }
    return {
      price: base.fair_price,
      fair_price: base.fair_price,
      model_floor: base.model_floor,
      backdrop_floor: 0,
      base: base.fair_price,
      backdropK: 1,
      patternK: 1,
      backdrop_assessed: false,
      backdrop_estimated: false,
      monochrome_assessed: false,
      monochrome_insufficient: true,
      markets: base.markets,
    };
  }
  if (!base.model_floor) return null;

  const rareBackdrop = (Number(item.backdrop_rarity) > 0 && Number(item.backdrop_rarity) <= 1.5)
    || /black|onyx/i.test(item.backdrop);
  let exact = { model_floor: 0, fair_price: 0, markets: [] as [string, number][], market_floors: [] as [string, number][] };
  let backdrop_assessed = false;
  let backdrop_estimated = false;
  let backdropK = 1;
  if (rareBackdrop) {
    const sameBackdrop = offers.filter((offer) => offer.backdrop === item.backdrop);
    const counts = new Map<string, number>();
    for (const offer of sameBackdrop) counts.set(offer.market, (counts.get(offer.market) || 0) + 1);
    const enough = sameBackdrop.filter((offer) => (counts.get(offer.market) || 0) >= 2);
    exact = fairSamples(enough);
    if (exact.model_floor) {
      backdrop_assessed = true;
    } else {
      const historical = rows.filter((row) => row.backdrop === item.backdrop).map((row) => Number(row.price_gram));
      const all = rows.map((row) => Number(row.price_gram));
      if (historical.length >= 5 && all.length >= 5) {
        backdropK = Math.min(3, Math.max(1, median(historical) / median(all)));
      }
      backdrop_estimated = true;
    }
  }
  const pattern = rows.filter((row) => item.pattern && row.pattern === item.pattern).map((row) => Number(row.price_gram));
  const allPrices = rows.map((row) => Number(row.price_gram));
  const patternK = pattern.length >= 5 && allPrices.length >= 5
    ? Math.min(2, Math.max(1, median(pattern) / median(allPrices))) : 1;
  const fair_price = (backdrop_assessed ? exact.fair_price : base.fair_price * backdropK) * patternK;
  return {
    price: fair_price,
    fair_price,
    model_floor: base.model_floor,
    backdrop_floor: backdrop_assessed ? exact.model_floor : 0,
    base: base.fair_price,
    backdropK,
    patternK,
    backdrop_assessed,
    backdrop_estimated,
    monochrome_assessed: false,
    monochrome_insufficient: false,
    markets: backdrop_assessed ? exact.markets : base.markets,
  };
}
