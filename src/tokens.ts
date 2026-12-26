// Коллектор на ПК присылает свежие доступы MRKT и Portals, Worker ищет по ним живые цены.
import type { Env } from './auth';

const TABLE = 'CREATE TABLE IF NOT EXISTS tokens (name TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)';

export async function saveTokens(env: Env, body: { mrkt?: string; portals?: string }) {
  await env.DB.prepare(TABLE).run();
  for (const [name, value] of Object.entries(body)) {
    if (value) await env.DB.prepare('INSERT OR REPLACE INTO tokens VALUES (?, ?, unixepoch())').bind(name, value).run();
  }
}

export async function withTokens(env: Env): Promise<Env> {
  try {
    const rows = (await env.DB.prepare('SELECT name, value FROM tokens WHERE updated_at > unixepoch() - 3600')
      .all<{ name: string; value: string }>()).results;
    const t = Object.fromEntries(rows.map((r) => [r.name, r.value]));
    return { ...env, MRKT_TOKEN: t.mrkt || env.MRKT_TOKEN, PORTALS_AUTH: t.portals || env.PORTALS_AUTH };
  } catch { return env; } // таблицы ещё нет
}
