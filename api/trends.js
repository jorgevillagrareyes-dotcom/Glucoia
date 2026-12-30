import { checkPin } from '../lib/auth.js';
import { storeAvailable, getJSON } from '../lib/store.js';
import { runTrends } from '../lib/trends.js';

export const config = { maxDuration: 60 };

/** GET → tus análisis anteriores (hasta 12). POST → analizar ahora (una consulta a Claude). */
export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  try {
    if (req.method === 'POST') return res.status(200).json(await runTrends());
    res.status(200).json({ history: await getJSON('trends', []) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
