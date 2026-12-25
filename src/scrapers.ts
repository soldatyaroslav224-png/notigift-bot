import type { Env } from './auth';
import type { ListingInput, Market } from './filters';
import { POPULAR_COLLECTIONS, collectionNameForSlug } from './catalog';
import { buildBuyUrl, buildTgNftUrl } from './markets';
import { fetchFragmentCollection } from './fragment';

export interface ScrapeResult {
  market: Market;
  ok: boolean;
  items: ListingInput[];
  error?: string;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, ' ');
}

function collectionTitle(slug: string, heading: string): string {
  const known = collectionNameForSlug(slug);
  if (known) return known;
  if (heading) return heading;
  return slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function priceFromHtml(html: string): number | null {
  const parseAmount = (value: string): number | null => {
    const match = decodeHtml(stripTags(value)).match(/(\d[\d,\s]*(?:\.\d+)?)/);
    if (!match) return null;
    const price = Number(match[1].replace(/[,\s]/g, ''));
    return Number.isFinite(price) && price > 0 ? price : null;
  };
  const tmValueAttribute = html.match(/class=["'][^"']*\btm-value\b[^"']*["'][^>]*data-value=["']([^"']+)["']/i);
  if (tmValueAttribute) {
    const price = parseAmount(tmValueAttribute[1]);
    if (price) return price;
  }
  const tmValue = html.match(/class=["'][^"']*\btm-value\b[^"']*["'][^>]*>([\s\S]{0,200})/i);
  if (tmValue) {
    const price = parseAmount(tmValue[1]);
    if (price) return price;
  }
  const iconTon = html.match(/icon-ton[\s\S]{0,120}?(\d[\d,\s]*(?:\.\d+)?)/i);
  if (iconTon) {
    const price = Number(iconTon[1].replace(/[,\s]/g, ''));
    if (Number.isFinite(price) && price > 0) return price;
  }
  const plainText = decodeHtml(stripTags(html));
  const explicitUnit = plainText.match(/(\d[\d,\s]*(?:\.\d+)?)\s*(?:TON|GRAM)\b/i);
  return explicitUnit ? parseAmount(explicitUnit[1]) : null;
}

export interface FragmentPageListings {
  items: ListingInput[];
  linksFound: number;
  firstError: string | null;
}

export function parseFragmentPage(html: string, requestedSlug = 'plushpepe'): FragmentPageListings {
  const heading = decodeHtml(stripTags(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || ''))
    .replace(/\s+/g, ' ').trim();
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const items: ListingInput[] = [];
  let linksFound = 0;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const href = match[1].match(/href=["'](https:\/\/fragment\.com)?\/gift\/([a-z0-9-]+)(?:\?[^"']*)?["']/i);
    if (!href) continue;
    linksFound++;
    const giftSlug = href[2];
    const numberSeparator = giftSlug.lastIndexOf('-');
    if (numberSeparator <= 0) continue;
    const giftNumber = Number(giftSlug.slice(numberSeparator + 1));
    if (!Number.isSafeInteger(giftNumber) || giftNumber <= 0) continue;

    const rowStart = html.lastIndexOf('<tr', match.index);
    const previousRowEnd = html.lastIndexOf('</tr>', match.index);
    const rowEnd = html.indexOf('</tr>', anchorRegex.lastIndex);
    const rowHtml = rowStart > previousRowEnd && rowEnd >= 0
      ? html.slice(rowStart, rowEnd + 5)
      : html.slice(Math.max(0, match.index - 250), Math.min(html.length, anchorRegex.lastIndex + 500));
    const price = priceFromHtml(match[2]) || priceFromHtml(rowHtml);
    if (!price || items.length >= 40) continue;

    const collectionSlug = giftSlug.slice(0, numberSeparator);
    const collection = collectionTitle(collectionSlug || requestedSlug, heading);
    const image = (match[2].match(/<img\b[^>]*src=["']([^"']+)["']/i)?.[1] || '');
    items.push({
      id: `fragment-${giftSlug}`,
      market: 'fragment',
      collection,
      gift_number: giftNumber,
      model: 'Fragment Lot',
      backdrop: '—',
      pattern: '—',
      price_gram: price,
      image_url: image,
      buy_url: `https://fragment.com/gift/${giftSlug}`,
      tg_url: buildTgNftUrl(collection, giftNumber),
      listed_at: Math.floor(Date.now() / 1000),
    });
  }

  const collectionFloors = new Map<string, number>();
  for (const item of items) {
    const key = item.collection.toLowerCase();
    collectionFloors.set(key, Math.min(collectionFloors.get(key) ?? Infinity, item.price_gram));
  }
  for (const item of items) {
    const floor = collectionFloors.get(item.collection.toLowerCase())!;
    item.collection_floor = floor;
    item.model_floor = floor;
  }
  return {
    items,
    linksFound,
    firstError: linksFound === 0 ? 'No supported Fragment gift links found' : items.length === 0 ? 'No valid lots with prices found' : null,
  };
}

export async function fetchFragmentPage(url: string): Promise<{ response: Response; html: string }> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; NotiGiftBot/1.0)',
      Accept: 'text/html',
    },
  });
  return { response, html: await response.text() };
}

export async function fetchFragmentListings(env: Env): Promise<ScrapeResult> {
  const configuredSlugs = (env.FRAGMENT_COLLECTIONS || '')
    .split(',')
    .map((slug) => slug.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 6);
  let slugs = configuredSlugs;
  if (slugs.length === 0) {
    const popular = POPULAR_COLLECTIONS.map(({ slug }) => slug);
    slugs = [popular[Math.floor(Date.now() / 60_000) % popular.length]];
  }
  const items: ListingInput[] = [];
  const errors: string[] = [];

  let serverErrorRecorded = false;
  for (const slug of slugs) {
    const result = await fetchFragmentCollection(slug);
    if (!result.ok) {
      if (result.status >= 500) {
        if (!serverErrorRecorded) errors.push(result.error || `Fragment отвечает HTTP ${result.status}`);
        serverErrorRecorded = true;
      } else {
        errors.push(`${slug}: ${result.error || 'Fragment fetch failed'}`);
      }
      continue;
    }
    try {
      const parsed = parseFragmentPage(result.html, slug);
      items.push(...parsed.items.slice(0, Math.max(0, 40 - items.length)));
      if (parsed.firstError) errors.push(`${slug}: ${parsed.firstError}`);
      if (items.length >= 40) break;
    } catch (error) {
      errors.push(`${slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    market: 'fragment',
    ok: errors.length === 0 || items.length > 0,
    items,
    error: errors[0] || '',
  };
}

export async function fetchMrktListings(env: Env): Promise<ScrapeResult> {
  if (!env.MRKT_TOKEN) {
    return { market: 'mrkt', ok: false, items: [], error: 'MRKT_TOKEN is not configured' };
  }
  try {
    const response = await fetch('https://api.tgmrkt.io/api/v1/feed', {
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
        type: ['listing'],
        ordering: 'Latest',
        lowToHigh: false,
        count: 20,
        cursor: '',
      }),
    });
    if (!response.ok) return { market: 'mrkt', ok: false, items: [], error: `HTTP ${response.status}` };
    const data = await response.json() as { items?: any[] };
    const rows = (data.items || []).filter((e) => e.gift).map((e) => ({ ...e.gift, salePrice: e.amount || e.gift.salePrice }));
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
        buy_url: gift.id ? `https://t.me/mrkt/app?startapp=${String(gift.id).replace(/-/g, '')}` : buildBuyUrl('mrkt', collection, number),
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
      'https://portal-market.com/api/nfts/search?offset=0&limit=20&sort_by=listed_at+desc&status=listed',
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
        buy_url: gift.id ? `https://t.me/portals/market?startapp=gift_${gift.id}` : buildBuyUrl('portals', collection, number),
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
         last_count = excluded.last_count, last_error = excluded.last_error
       WHERE excluded.ok = 1 OR market_status.ok = 0 OR market_status.last_sync < excluded.last_sync - 600`,
    ).bind(result.market, result.ok ? 1 : 0, now, result.items.length, result.error || '').run();
  }
  return { results, allItems: results.flatMap((result) => result.items) };
}
