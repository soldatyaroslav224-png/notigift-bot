// Комиссии, которые платит продавец. Источники расходятся, поэтому значения можно
// переопределить переменными FEE_TELEGRAM, FEE_MRKT, FEE_PORTALS, FEE_FRAGMENT (доли: 0.02 = 2%).
// Проверяйте актуальные комиссии в самих маркетах перед тем, как доверять «окупу».
export const DEFAULT_FEES: Record<string, number> = {
  telegram: 0.02, // Telegram с ноября 2026: 2% для P2P-продаж коллекционных подарков
  mrkt: 0,        // MRKT: 0% (по источникам на октябрь 2026)
  portals: 0.02,  // Portals: источники дают от 2% до 6–7%, поставьте актуальное значение
  fragment: 0.05, // Fragment: 5% по справке площадки
  getgems: 0.02,
};

export function feeFor(market: string, env: Record<string, string | undefined>): number {
  const raw = env[`FEE_${market.toUpperCase()}`];
  if (raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return DEFAULT_FEES[market] ?? 0.05;
}
