/**
 * Almacenamiento mínimo en Upstash Redis (API REST, sin dependencias).
 * Acepta las variables que crea la integración de Vercel (KV_REST_API_*)
 * o las de Upstash directo (UPSTASH_REDIS_REST_*).
 */
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

export const hasStore = () => Boolean(URL_() && TOKEN());

let mem = null; // almacenamiento en memoria para pruebas locales (STORE=memory)
const useMem = () => process.env.STORE === 'memory';

async function cmd(...args) {
  const r = await fetch(URL_(), {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`Redis: ${body.error || r.status}`);
  return body.result;
}

export const storeAvailable = () => useMem() || hasStore();

export async function getJSON(key, fallback = null) {
  if (useMem()) { mem ||= new Map(); return mem.has(key) ? structuredClone(mem.get(key)) : fallback; }
  const v = await cmd('GET', `glucoia:${key}`);
  if (v == null) return fallback;
  try { return JSON.parse(v); } catch { return fallback; }
}

export async function setJSON(key, value, ttlSec = 0) {
  if (useMem()) { mem ||= new Map(); mem.set(key, structuredClone(value)); return; }
  if (ttlSec) await cmd('SET', `glucoia:${key}`, JSON.stringify(value), 'EX', String(ttlSec));
  else await cmd('SET', `glucoia:${key}`, JSON.stringify(value));
}
