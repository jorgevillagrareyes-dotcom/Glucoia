import { fetchGlucose, mockGlucose } from './librelinkup.js';
import { storeAvailable, getJSON, setJSON } from './store.js';

const KEEP_MS = 14 * 86400000;

export async function readSensor() {
  if (process.env.MOCK === '1') return mockGlucose();
  const email = process.env.LIBRE_EMAIL;
  const password = process.env.LIBRE_PASSWORD;
  if (!email || !password) throw new Error('Faltan LIBRE_EMAIL y LIBRE_PASSWORD en Vercel.');
  return fetchGlucose({ email, password, region: process.env.LIBRE_REGION || '' });
}

/** Agrega lecturas al historial del servidor (14 días, sin duplicados). Devuelve el historial completo. */
export async function storeHistory(points) {
  if (!storeAvailable()) return null;
  const cur = await getJSON('cgm', []);
  const seen = new Set(cur.map((p) => p.t));
  for (const p of points || []) if (p && !seen.has(p.t)) { cur.push({ t: p.t, v: p.v }); seen.add(p.t); }
  const cutoff = Date.now() - KEEP_MS;
  const out = cur.filter((p) => new Date(p.t).getTime() >= cutoff).sort((a, b) => a.t.localeCompare(b.t));
  await setJSON('cgm', out);
  return out;
}
