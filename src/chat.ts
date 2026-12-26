// Тестовый чат: не чаще одного сообщения в 5 секунд.
import type { Env } from './auth';

export async function chat(env: Env, userId: number, name: string, text: string | null) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, text TEXT, at INTEGER)').run();
  if (text !== null) {
    const clean = text.trim().slice(0, 300);
    const last = await env.DB.prepare('SELECT MAX(at) AS at FROM chat WHERE user_id = ?').bind(userId).first<{ at: number }>();
    const wait = 5 - (Math.floor(Date.now() / 1000) - (last?.at || 0));
    if (wait > 0) return { error: `Подождите ${wait} с` };
    if (clean) await env.DB.prepare('INSERT INTO chat (user_id, name, text, at) VALUES (?, ?, ?, unixepoch())').bind(userId, name, clean).run();
  }
  const rows = await env.DB.prepare('SELECT name, text FROM chat ORDER BY id DESC LIMIT 50').all();
  return { messages: rows.results.reverse() };
}
