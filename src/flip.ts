// Чистый расчётный профит: продать по минимальному флору модели минус комиссии и перенос.
// Флор это цены продавцов, а не гарантированная продажа.
import type { Env } from './auth';
import { feeFor } from './fees';

export const MARKET_NAMES: Record<string, string> = { telegram: 'Telegram', mrkt: 'MRKT', portals: 'Portals', fragment: 'Fragment', tonnel: 'Tonnel' };

// Площадка должна совпадать с тем, куда ведёт кнопка «Купить»
export function realMarket(market: string, url = ''): string {
  if (url.includes('t.me/portals')) return 'portals';
  if (url.includes('t.me/mrkt')) return 'mrkt';
  if (url.includes('fragment.com/')) return 'fragment';
  if (url.includes('t.me/nft/')) return 'telegram';
  return market;
}

export function flip(env: Env, buyMarket: string, price: number, floors: Record<string, number>) {
  const vars = env as unknown as Record<string, string | undefined>;
  const entries = Object.entries(floors).filter(([, p]) => p > 0).sort((a, b) => a[1] - b[1]);
  if (!entries.length) return null;
  const [sellMarket, floor] = entries[0];
  // перенос нужен, только если продавать на другой площадке; значения проверьте в самих маркетах
  const transferStars = sellMarket === buyMarket ? 0 : Number(vars[`TRANSFER_STARS_${buyMarket.toUpperCase()}`] ?? 25);
  const transfer = transferStars / Number(env.GRAM_TO_STARS || '48.3');
  const buyFee = Number(vars[`FEE_BUY_${buyMarket.toUpperCase()}`] ?? 0);
  const sellFee = feeFor(sellMarket, vars);
  const cost = price * (1 + buyFee) + transfer;
  const profit = floor * 0.99 * (1 - sellFee) - cost;
  return { floor, sellMarket, buyFee, sellFee, transferStars, profit, pct: (profit / cost) * 100, entries };
}
