// Настоящие атрибуты и шансы со страницы t.me/nft, списки коллекций из открытого API @GiftChanges.
const clean = (s = '') => s.replace(/<[^>]+>/g, '').replace(/&#0?39;|&#x27;/g, "'").replace(/&amp;/g, '&').trim();

export async function fetchGift(slug: string, num: number) {
  const res = await fetch(`https://t.me/nft/${slug}-${num}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) return null;
  const html = await res.text();
  const meta = (p: string) => clean(html.match(new RegExp(`(?:property|name)="${p}"\\s+content="([^"]*)"`))?.[1]);
  const trait = (label: string): [string, number] => {
    const cell = html.match(new RegExp(`<th>${label}</th>\\s*<td>([\\s\\S]*?)</td>`))?.[1] || '';
    const rarity = Number(cell.match(/([\d.]+)%/)?.[1] || 0);
    const name = clean(cell.replace(/<mark[\s\S]*?<\/mark>/g, '')).replace(/\s*[\d.]+%$/, '')
      || meta('twitter:description').match(new RegExp(`${label}: (.+)`))?.[1]?.trim() || '';
    return [name, rarity];
  };
  const [model, model_rarity] = trait('Model');
  if (!model) return null;
  const [backdrop, backdrop_rarity] = trait('Backdrop');
  const [pattern, pattern_rarity] = trait('Symbol');
  const release = html.match(/(?:released|release date|issued)\s*(?:on|at|date)?\s*[:#]?\s*((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)/i)?.[1];
  const supply = html.match(/(?:total\s+(?:supply|issued)|(?:supply|issued)\s+of)\s*[:#]?\s*([\d,]+)/i)?.[1];
  return {
    collection: meta('og:title').replace(/\s*#\d+$/, '') || slug, gift_number: num, image_url: meta('og:image'),
    model, model_rarity, backdrop, backdrop_rarity, pattern, pattern_rarity,
    release_period: release || null,
    collection_supply: supply ? Number(supply.replace(/,/g, '')) || null : null,
  };
}

export async function giftList(path: string): Promise<{ name: string; chance: number }[]> {
  try {
    const res = await fetch(`https://api.changes.tg/${path}`, { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit);
    if (!res.ok) return [];
    const data = await res.json() as any[];
    return data.map((x) => typeof x === 'string' ? { name: x, chance: 0 }
      : { name: String(x.name || x.model || ''), chance: (x.rarityPermille || 0) / 10 }).filter((x) => x.name);
  } catch { return []; }
}
