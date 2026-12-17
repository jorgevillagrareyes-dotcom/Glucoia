import { checkPin } from '../lib/auth.js';
import { storeAvailable, setJSON, getJSON } from '../lib/store.js';

const H = 3600000;

/**
 * El teléfono manda aquí tu indicación, dosis y comidas recientes y tus preferencias
 * de alertas, para que el servidor pueda pronosticar y avisarte aunque la app esté cerrada.
 */
export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  if (req.method === 'GET') {
    return res.status(200).json({ state: await getJSON('state', null), night: await getJSON('night-last', null), nights: await getJSON('nights', []) });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST.' });
  const b = req.body || {};
  const now = Date.now();
  const recent = (arr, hours) => (Array.isArray(arr) ? arr : []).filter((x) => x && now - new Date(x.t).getTime() < hours * H).slice(-200);
  const state = {
    settings: b.settings || {},
    doses: recent(b.doses, 48).map(({ t, units, kind }) => ({ t, units: Number(units) || 0, kind })),
    meals: recent(b.meals, 24).map(({ id, t, carbs, absorption }) => ({ id: String(id || '').slice(0, 20), t, carbs: Number(carbs) || 0, absorption })),
    reminders: b.reminders && typeof b.reminders === 'object' ? b.reminders : {},
    exercise: b.exercise || null,
    flags: b.flags || null,
    prefs: b.prefs || {},
    tz: typeof b.tz === 'string' ? b.tz.slice(0, 64) : 'America/Santiago',
    updated: new Date(now).toISOString(),
  };
  await setJSON('state', state);
  res.status(200).json({ ok: true });
}
