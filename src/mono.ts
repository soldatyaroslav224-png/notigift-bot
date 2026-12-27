// Список монохромов из Pages. Ошибки видны в логах и в /api/health.
import type { Env } from './auth';

export async function loadMono(env: Env) {
  const site = String(env.WEBAPP_URL || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const keys = new Set<string>();
  try {
    const res = await fetch(`https://${site}/monochrome.json`, { cf: { cacheTtl: 600, cacheEverything: true } } as RequestInit);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as Record<string, Record<string, string[]>>;
    for (const [c, models] of Object.entries(data)) {
      for (const [m, backs] of Object.entries(models)) {
        for (const b of backs) keys.add(`${c}|${m}|${b}`.toLowerCase().trim());
      }
    }
    return { keys, error: null as string | null };
  } catch (error) {
    console.error('monochrome.json не загружен', String(error));
    return { keys, error: String(error) };
  }
}
