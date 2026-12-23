import type { Env } from './auth';
import type { ListingInput, Market } from './filters';
import { buildBuyUrl, buildTgNftUrl } from './markets';

export interface ScrapeResult {
  market: Market;
  ok: boolean;
  items: ListingInput[];
  error?: string;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function fetchFragmentListings(env: Env): Promise<ScrapeResult> {
  const slugs = (env.FRAGMENT_COLLECTIONS || '')
    .split(',')
    .map((slug) => slug.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 6);
  const urls = slugs.length
    ? slugs.map((slug) => `https://fragment.com/gifts/${encodeURIComponent(slug)}?sort=listed&filter=sale`)
    : ['https://fragment.com/gifts?sort=listed&filter=sale'];
  const items: ListingInput[] = [];
  const errors: string[] = [];

  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NotiGiftBot/1.0)',
          Accept: 'text/html',
        },
      });
      if (!response.ok) {
        errors.push(`${url}: HTTP ${response.status}`);
        continue;
      }
      const html = await response.text();
      const rowRegex = /<a\b[^>]*href="\/gift\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let match: RegExpExecArray | null;
      while ((match = rowRegex.exec(html)) !== null && items.length < 40) {
        const slugFull = match[1];
        const split = slugFull.lastIndexOf('-');
        if (split <= 0) continue;
        const collectionSlug = slugFull.slice(0, split);
        const giftNumber = Number(slugFull.slice(split + 1));
        if (!Number.isSafeInteger(giftNumber) || giftNumber <= 0) continue;

        const body = match[2];
        const text = stripTags(body);
        const priceMatch = body.match(/icon-ton[^>]*>[\s]*([\d,]+(?:\.\d+)?)/i)
          || text.match(/([\d,]+(?:\.\d+)?)\s*(?:TON|GRAM)/i);
        if (!priceMatch) continue;
        const price = Number(priceMatch[1].replace(/,/g, ''));
        if (!Number.isFinite(price) || price <= 0) continue;

        const image = body.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
        const title = body.match(/table-cell-value[^>]*>([^<]+)/i)?.[1]?.trim();
        const collection = title?.replace(/\s#\d+.*$/, '').trim() || collectionSlug;
        items.push({
          id: `fragment-${collectionSlug}-${giftNumber}`,
          market: 'fragment',
          collection,
          gift_number: giftNumber,
          model: 'Fragment Lot',
          backdrop: '—',
          pattern: '—',
          price_gram: price,
          image_url: image,
          buy_url: `https://fragment.com/gift/${slugFull}`,
          tg_url: buildTgNftUrl(collection, giftNumber),
          listed_at: Math.floor(Date.now() / 1000),
        });
      }
    } catch (error) {
      errors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    market: 'fragment',
    ok: errors.length === 0 || items.length > 0,
    items,
    error: errors.join('; '),
  };
}

export async function fetchMrktListings(env: Env): Promise<ScrapeResult> {
  if (!env.MRKT_TOKEN) {
    return { market: 'mrkt', ok: false, items: [], error: 'MRKT_TOKEN is not configured' };
  }
  try {
    const response = await fetch('https://api.tgmrkt.io/api/v1/gifts/saling', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: env.MRKT_TOKEN,
        Referer: 'https://cdn.tgmrkt.io/',
        'User-Agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({
        collectionNames: [],
        modelNames: [],
        backdropNames: [],
        symbolNames: [],
        ordering: null,
        lowToHigh: false,
        count: 20,
        cursor: '',
      }),
    });
    if (!response.ok) return { market: 'mrkt', ok: false, items: [], error: `HTTP ${response.status}` };
    const data = await response.json() as { gifts?: any[] };
    const rows = Array.isArray(data.gifts) ? data.gifts : [];
    const items = rows.map((gift): ListingInput => {
      const collection = String(gift.collectionName || gift.title || 'Gift');
      const number = Number(gift.number || gift.giftNumber || 0);
      const rawPrice = Number(gift.salePrice ?? gift.price ?? 0);
      const price = rawPrice > 100_000 ? rawPrice / 1e9 : rawPrice;
      return {
        id: `mrkt-${gift.id || `${collection.toLowerCase().replace(/\s+/g, '')}-${number}`}`,
        market: 'mrkt',
        collection,
        gift_number: number,
        model: String(gift.modelName || gift.model || 'Unknown'),
        model_rarity: Number(gift.modelRarityPerMille ? gift.modelRarityPerMille / 10 : gift.modelRarity || 0),
        backdrop: String(gift.backdropName || gift.backdrop || '—'),
        backdrop_rarity: Number(gift.backdropRarityPerMille ? gift.backdropRarityPerMille / 10 : gift.backdropRarity || 0),
        pattern: String(gift.symbolName || gift.pattern || '—'),
        pattern_rarity: Number(gift.symbolRarityPerMille ? gift.symbolRarityPerMille / 10 : gift.symbolRarity || 0),
        price_gram: Number(price.toFixed(2)),
        image_url: gift.photoUrl || gift.imageUrl || '',
        buy_url: buildBuyUrl('mrkt', collection, number),
        tg_url: buildTgNftUrl(collection, number),
        listed_at: Math.floor(Date.now() / 1000),
      };
    }).filter((item) => item.price_gram > 0 && item.gift_number > 0);
    return { market: 'mrkt', ok: true, items };
  } catch (error) {
    return { market: 'mrkt', ok: false, items: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function fetchPortalsListings(env: Env): Promise<ScrapeResult> {
  if (!env.PORTALS_AUTH) {
    return { market: 'portals', ok: false, items: [], error: 'PORTALS_AUTH is not configured' };
  }
  try {
    const authHeader = env.PORTALS_AUTH.startsWith('tma ')
      ? env.PORTALS_AUTH
      : `tma ${env.PORTALS_AUTH}`;
    const response = await fetch(
      'https://portals-market.com/api/nfts/search?offset=0&limit=20&sort_by=listed_at+desc&status=listed',
      { headers: { Authorization: authHeader, Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
    );
    if (!response.ok) return { market: 'portals', ok: false, items: [], error: `HTTP ${response.status}` };
    const data = await response.json() as { results?: any[] } | any[];
    const rows = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
    const items = rows.map((gift): ListingInput => {
      const attrs = Array.isArray(gift.attributes) ? gift.attributes : [];
      const getAttr = (type: string) => attrs.find((attr: any) => String(attr.type).toLowerCase() === type);
      const model = getAttr('model');
      const backdrop = getAttr('backdrop');
      const symbol = getAttr('symbol');
      const collection = String(gift.name || gift.collection_name || 'Gift');
      const number = Number(gift.external_collection_number || gift.tg_id || 0);
      return {
        id: `portals-${gift.id || `${collection.toLowerCase().replace(/\s+/g, '')}-${number}`}`,
        market: 'portals',
        collection,
        gift_number: number,
        model: String(model?.value || 'Unknown'),
        model_rarity: Number(model?.rarity_per_mille ? model.rarity_per_mille / 10 : 0),
        backdrop: String(backdrop?.value || '—'),
        backdrop_rarity: Number(backdrop?.rarity_per_mille ? backdrop.rarity_per_mille / 10 : 0),
        pattern: String(symbol?.value || '—'),
        pattern_rarity: Number(symbol?.rarity_per_mille ? symbol.rarity_per_mille / 10 : 0),
        price_gram: Number(gift.price || 0),
        collection_floor: Number(gift.floor_price || 0),
        image_url: gift.photo_url || '',
        buy_url: buildBuyUrl('portals', collection, number),
        tg_url: buildTgNftUrl(collection, number),
        listed_at: gift.listed_at ? Math.floor(new Date(gift.listed_at).getTime() / 1000) : Math.floor(Date.now() / 1000),
      };
    }).filter((item) => item.price_gram > 0 && item.gift_number > 0);
    return { market: 'portals', ok: true, items };
  } catch (error) {
    return { market: 'portals', ok: false, items: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function syncAllMarkets(
  env: Env,
): Promise<{ results: ScrapeResult[]; allItems: ListingInput[] }> {
  const results = await Promise.all([
    fetchFragmentListings(env),
    fetchMrktListings(env),
    fetchPortalsListings(env),
  ]);
  const now = Math.floor(Date.now() / 1000);
  for (const result of results) {
    await env.DB.prepare(
      `INSERT INTO market_status (market, ok, last_sync, last_count, last_error)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(market) DO UPDATE SET ok = excluded.ok, last_sync = excluded.last_sync,
         last_count = excluded.last_count, last_error = excluded.last_error`,
    ).bind(result.market, result.ok ? 1 : 0, now, result.items.length, result.error || '').run();
  }
  return { results, allItems: results.flatMap((result) => result.items) };
}
