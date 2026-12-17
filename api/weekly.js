import { checkPin } from '../lib/auth.js';
import { storeAvailable, getJSON } from '../lib/store.js';
import { runWeekly } from '../lib/weekly.js';

export const config = { maxDuration: 60 };

/** GET → último resumen semanal. POST → generarlo ahora (una consulta a Claude). */
export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  try {
    if (req.method === 'POST') return res.status(200).json(await runWeekly());
    res.status(200).json(await getJSON('weekly-last', null));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
