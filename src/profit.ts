// «Окуп» считается только по реальным продажам, а не по текущим лотам.
// Продажи берутся из таблицы sales за последние 7 дней по той же модели.
import { feeFor } from './fees';

export const MIN_SALES = 5;          // меньше продаж: окуп не проверяем, честно пишем «нет данных»
export const MIN_PROFIT_PCT = 3;     // запас сверх комиссии, чтобы не считать ноль окупом

export type Kind = 'okup' | 'below' | 'fair' | 'above' | 'unknown';

export interface Verdict {
  kind: Kind;
  profitGram: number;   // прибыль после комиссии, если продать по медиане продаж
  profitPct: number;    // к цене покупки
  target: number | null; // медиана продаж за 7 дней
  salesCount: number;
  feePct: number;
  text: string;         // короткая строка для карточки
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function evaluate(
  price: number,
  market: string,
  salesLast7d: number[],
  modelFloor: number | null,
  env: Record<string, string | undefined>,
): Verdict {
  const fee = feeFor(market, env);
  const feePct = Math.round(fee * 1000) / 10;
  const minPct = Number(env.OKUP_MIN_PCT || MIN_PROFIT_PCT);

  if (salesLast7d.length >= MIN_SALES) {
    const target = median(salesLast7d);
    const profitGram = target * (1 - fee) - price;
    const profitPct = (profitGram / price) * 100;
    const kind: Kind = profitPct >= minPct ? 'okup' : 'fair';
    const text = kind === 'okup'
      ? `🟢 ОКУП: +${profitGram.toFixed(1)} GRAM (${profitPct.toFixed(0)}%) после комиссии ${feePct}%`
      : `⚪️ Не окуп: после комиссии ${feePct}% прибыли ${profitPct.toFixed(0)}% (медиана продаж ${target.toFixed(1)})`;
    return { kind, profitGram, profitPct, target, salesCount: salesLast7d.length, feePct, text };
  }

  if (modelFloor && modelFloor > 0) {
    const diff = ((price - modelFloor) / modelFloor) * 100;
    const kind: Kind = diff <= -1 ? 'below' : diff >= 1 ? 'above' : 'fair';
    const text = `⚠️ Окуп не проверен: продаж за 7 дней ${salesLast7d.length} (нужно ${MIN_SALES}). Сравнение с флором: ${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%`;
    return { kind, profitGram: 0, profitPct: 0, target: null, salesCount: salesLast7d.length, feePct, text };
  }

  return {
    kind: 'unknown', profitGram: 0, profitPct: 0, target: null, salesCount: salesLast7d.length, feePct,
    text: '❔ Нет данных ни о продажах, ни о флоре',
  };
}
