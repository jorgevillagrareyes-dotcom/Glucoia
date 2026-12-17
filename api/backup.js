import { checkPin } from '../lib/auth.js';
import { storeAvailable, getJSON, setJSON } from '../lib/store.js';

/**
 * Respaldo en la nube de tus datos del teléfono (comidas, dosis, indicación, frecuentes,
 * noches, recordatorios). Las lecturas del sensor ya se guardan aparte en el servidor.
 *   GET  /api/backup        → último respaldo
 *   POST /api/backup        → guarda uno nuevo
 */
const MAX_BYTES = 900_000;

export const config = { api: { bodyParser: { sizeLimit: '2mb' } } };

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  try {
    if (req.method === 'GET') {
      const meta = await getJSON('backup-meta', null);
      if (new URL(req.url, 'http://x').searchParams.get('meta') === '1') return res.status(200).json({ meta });
      const data = await getJSON('backup', null);
      return res.status(200).json({ meta, data });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Usa GET o POST.' });
    const data = req.body?.data;
    if (!data || typeof data !== 'object' || !Array.isArray(data.meals)) return res.status(400).json({ error: 'Respaldo inválido.' });
    delete data.pin;
    const raw = JSON.stringify(data);
    if (raw.length > MAX_BYTES) return res.status(413).json({ error: 'El respaldo es demasiado grande.' });
    const meta = { savedAt: new Date().toISOString(), bytes: raw.length, meals: data.meals.length, doses: (data.doses || []).length };
    await setJSON('backup', data);
    await setJSON('backup-meta', meta);
    res.status(200).json({ ok: true, meta });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
