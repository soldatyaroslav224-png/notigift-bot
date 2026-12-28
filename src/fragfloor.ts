// Самые дешёвые лоты Fragment с фильтром по модели, фону, узору.
import { fetchGift } from './gift';
import { parseFragmentPage } from './scrapers';

export type Traits = { model?: string; backdrop?: string; pattern?: string };
export type FragLot = { id: string; price: number; number: number };

export async function fragmentLots(collection: string, f: Traits): Promise<FragLot[]> {
  const slug = collection.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const q = new URLSearchParams({ sort: 'price_asc', filter: 'sale' });
  if (f.model) q.set('attr[Model]', JSON.stringify([f.model]));
  if (f.backdrop) q.set('attr[Backdrop]', JSON.stringify([f.backdrop]));
  if (f.pattern) q.set('attr[Symbol]', JSON.stringify([f.pattern]));
  const url = `https://fragment.com/gifts/${slug}?${q}`;
  const headers = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1', 'Accept-Language': 'en' };
  let res = await fetch(url, { headers });
  if (res.status >= 500) res = await fetch(url, { headers });
  if (!res.ok) return [];
  const lots = parseFragmentPage(await res.text(), slug).items
    .map((i) => ({ id: i.id!, price: i.price_gram, number: i.gift_number }))
    .sort((a, b) => a.price - b.price).slice(0, 5);
  if (!lots.length || !(f.model || f.backdrop || f.pattern)) return lots;
  // Проверка: если Fragment проигнорировал фильтр, цену не берём
  const gift = await fetchGift(slug, lots[0].number).catch(() => null);
  const same = gift && (!f.model || gift.model === f.model) && (!f.backdrop || gift.backdrop === f.backdrop)
    && (!f.pattern || gift.pattern === f.pattern);
  return same ? lots : [];
}
