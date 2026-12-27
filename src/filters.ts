export type Market = 'telegram' | 'mrkt' | 'portals' | 'fragment';
// Persist окуп-only filters in the existing numeric field without changing the D1 schema.
export const OKUP_ONLY_FILTER_SENTINEL = -999;

export interface ListingInput {
  id?: string;
  market: Market;
  collection: string;
  gift_number: number;
  model: string;
  model_rarity?: number;
  backdrop: string;
  backdrop_rarity?: number;
  pattern: string;
  pattern_rarity?: number;
  price_gram: number;
  model_floor?: number;
  collection_floor?: number;
  floor_is_baseline?: boolean;
  is_monochrome?: boolean | number;
  image_url?: string;
  notification_image?: string;
  floors?: Record<string, number>;
  buy_url?: string;
  tg_url?: string;
  listed_at?: number;
}

export interface FilterRow {
  id: number;
  user_id: number;
  name: string;
  enabled: number;
  collections_json: string;
  models_json: string;
  backdrops_json: string;
  patterns_json: string;
  min_price: number | null;
  max_price: number | null;
  numbers_expr: string;
  rare_numbers_only: number;
  min_below_floor_pct: number;
  monochrome_mode: 'any' | 'only' | 'without';
  markets_json: string;
}

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.map((item) => String(item).trim().toLowerCase()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export function isRareGiftNumber(num: number): boolean {
  const value = String(num);
  if (!Number.isInteger(num) || num <= 0) return false;
  if (num <= 100) return true;
  if (/^(\d)\1+$/.test(value)) return true;
  if (/^\d0{2,}/.test(value)) return true;
  if (value === [...value].reverse().join('') && value.length >= 3) return true;
  return (value.length >= 3 && '0123456789'.includes(value))
    || (value.length >= 3 && '9876543210'.includes(value));
}

export function matchesNumberExpr(num: number, expr: string): boolean {
  const parts = (expr || '').trim().split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.some((part) => {
    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      return num >= Math.min(start, end) && num <= Math.max(start, end);
    }
    return /^\d+$/.test(part) && num === Number(part);
  });
}

export function calcDiffPct(priceGram: number, modelFloor: number): number | null {
  if (!Number.isFinite(modelFloor) || modelFloor <= 0) return null;
  return ((priceGram - modelFloor) / modelFloor) * 100;
}

export function matchesFilter(
  listing: ListingInput,
  filter: FilterRow,
): { ok: boolean; reason: string } {
  if (!filter.enabled) return { ok: false, reason: '' };
  const fields: Array<[string, string]> = [
    [filter.markets_json, listing.market],
    [filter.collections_json, listing.collection],
    [filter.models_json, listing.model],
    [filter.backdrops_json, listing.backdrop],
    [filter.patterns_json, listing.pattern],
  ];
  const selections = fields.map(([raw, value]) => ({
    accepted: parseList(raw),
    value: value.toLowerCase(),
  }));
  const isAnyFilter = selections.every(({ accepted }) => accepted.length === 0)
    && (!filter.min_below_floor_pct || filter.min_below_floor_pct === OKUP_ONLY_FILTER_SENTINEL)
    && filter.monochrome_mode === 'any';
  if (!isAnyFilter && selections.some(({ accepted, value }) =>
    accepted.length > 0 && !accepted.includes(value))) return { ok: false, reason: '' };

  if (filter.min_price != null && listing.price_gram < filter.min_price) return { ok: false, reason: '' };
  if (filter.max_price != null && listing.price_gram > filter.max_price) return { ok: false, reason: '' };
  if (filter.numbers_expr && !matchesNumberExpr(listing.gift_number, filter.numbers_expr)) {
    return { ok: false, reason: '' };
  }
  if (filter.rare_numbers_only && !isRareGiftNumber(listing.gift_number)) return { ok: false, reason: '' };

  const monochrome = Boolean(listing.is_monochrome);
  if (filter.monochrome_mode === 'only' && !monochrome) return { ok: false, reason: '' };
  if (filter.monochrome_mode === 'without' && monochrome) return { ok: false, reason: '' };
  // > 0: ниже флора минимум на N%; < 0: не дороже флора больше чем на N%
  if (filter.min_below_floor_pct && filter.min_below_floor_pct !== OKUP_ONLY_FILTER_SENTINEL) {
    const diff = calcDiffPct(listing.price_gram, listing.model_floor || 0);
    if (diff === null || diff > -filter.min_below_floor_pct) return { ok: false, reason: '' };
  }
  return { ok: true, reason: filter.name };
}
