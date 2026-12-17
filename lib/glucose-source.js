import { fetchGlucose, mockGlucose } from './librelinkup.js';
import { storeAvailable, getJSON, setJSON } from './store.js';

const KEEP_MS = 90 * 86400000;
const FULL_MS = 14 * 86400000; // después de 14 días se guarda una lectura cada 15 min

export async function readSensor() {
  const g = await readSensorRaw();
  if (g?.current && storeAvailable()) await setJSON('last-current', { ...g.current, sensorActivated: g.sensorActivated || null }).catch(() => {});
  return g;
}

/** Última lectura guardada (la deja el cron cada 5 min); null si tiene más de `maxMin` minutos. */
export async function cachedCurrent(maxMin = 6) {
  if (!storeAvailable()) return null;
  const c = await getJSON('last-current', null).catch(() => null);
  if (!c || Date.now() - new Date(c.t).getTime() > maxMin * 60000) return null;
  return c;
}

async function readSensorRaw() {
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
  const now = Date.now();
  const sorted = cur.filter((p) => new Date(p.t).getTime() >= now - KEEP_MS).sort((a, b) => a.t.localeCompare(b.t));
  const out = []; let lastOld = 0;
  for (const p of sorted) {
    const t = new Date(p.t).getTime();
    if (t < now - FULL_MS) { if (t - lastOld < 14 * 60000) continue; lastOld = t; }
    out.push(p);
  }
  await setJSON('cgm', out);
  return out;
}
