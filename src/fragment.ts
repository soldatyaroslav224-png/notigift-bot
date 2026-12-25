// Fragment часто отдаёт 500 на страницы списков для IP Cloudflare.
// Здесь один запрос на коллекцию, честный статус и без повторов, чтобы не сжигать лимиты Worker.
export interface FragmentFetch { ok: boolean; status: number; html: string; error: string | null }

export async function fetchFragmentCollection(slug: string): Promise<FragmentFetch> {
  const url = `https://fragment.com/gifts/${encodeURIComponent(slug)}?filter=sale&sort=listed`;
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://fragment.com/gifts',
      },
    });
    const html = res.ok ? await res.text() : '';
    if (res.ok) return { ok: true, status: res.status, html, error: null };
    const hint = res.status >= 500
      ? 'Fragment отвечает HTTP ' + res.status + ': скорее всего блокирует IP Cloudflare. Запустите коллектор на ПК.'
      : 'Fragment отвечает HTTP ' + res.status;
    return { ok: false, status: res.status, html: '', error: hint };
  } catch (error) {
    return { ok: false, status: 0, html: '', error: `Fragment недоступен: ${String(error)}` };
  }
}
