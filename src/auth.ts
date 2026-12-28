export interface Env {
  DB: D1Database;
  BOT_TOKEN: string;
  INGEST_SECRET: string;
  PORTALS_AUTH?: string;
  MRKT_TOKEN?: string;
  WEBAPP_URL: string;
  GRAM_TO_USD: string;
  GRAM_TO_STARS: string;
  ALLOWED_USER_IDS: string;
  WEBHOOK_SECRET?: string;
  FRAGMENT_COLLECTIONS?: string;
  MRKT_SALE_ENDPOINT?: string;
}

export interface TgUser {
  id: number;
  username?: string;
  first_name?: string;
}

export function getAllowedUserIds(env: Env): number[] {
  return (env.ALLOWED_USER_IDS || '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

export function isUserAllowed(env: Env, userId: number): boolean {
  const allowed = getAllowedUserIds(env);
  return allowed.includes(userId);
}

async function hmacSha256(key: BufferSource, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifyInitData(initData: string, botToken: string): Promise<TgUser | null> {
  botToken = botToken.trim();
  if (!initData || !botToken) return null;

  const params = new URLSearchParams(initData);
  const issued = Number(params.get('auth_date'));
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(issued) || issued < now - 86400 || issued > now + 60) return null;
  if (new Set(params.keys()).size !== Array.from(params.keys()).length) return null;
  const hash = params.get('hash');
  if (!hash || !/^[a-f\d]{64}$/i.test(hash)) return null;
  params.delete('hash');

  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = await hmacSha256(new TextEncoder().encode('WebAppData'), botToken);
  const computed = toHex(await hmacSha256(secretKey, dataCheckString));
  if (computed !== hash) return null;

  const userJson = params.get('user');
  if (!userJson) return null;
  try {
    const user = JSON.parse(userJson) as TgUser;
    return Number.isSafeInteger(user.id) && user.id > 0 ? user : null;
  } catch {
    return null;
  }
}
