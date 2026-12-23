import type { Market } from './filters';

export const MARKET_LABELS: Record<Market, string> = {
  telegram: 'Telegram',
  mrkt: 'MRKT',
  portals: 'Portals',
  fragment: 'Fragment',
};

export function toSlug(collection: string): string {
  return collection.replace(/[^a-zA-Z0-9]/g, '');
}

export function buildTgNftUrl(collection: string, giftNumber: number): string {
  return `https://t.me/nft/${toSlug(collection)}-${giftNumber}`;
}

export function buildBuyUrl(
  market: Market,
  collection: string,
  giftNumber: number,
  customUrl?: string,
): string {
  if (customUrl && /^https?:\/\//i.test(customUrl)) return customUrl;
  const slug = toSlug(collection);
  switch (market) {
    case 'portals':
      return `https://t.me/portals/market?startapp=gift_${slug}-${giftNumber}`;
    case 'mrkt':
      return `https://t.me/mrkt/app?startapp=gift_${slug}-${giftNumber}`;
    case 'fragment':
      return `https://fragment.com/gift/${slug.toLowerCase()}-${giftNumber}`;
    default:
      return buildTgNftUrl(collection, giftNumber);
  }
}

export function parseGiftLink(text: string): { slug: string; number: number } | null {
  const match = text.match(/(?:https?:\/\/)?t\.me\/nft\/([A-Za-z0-9]+)-(\d+)/i);
  if (!match) return null;
  return { slug: match[1], number: Number(match[2]) };
}
