import { checkPin } from '../lib/auth.js';
import { readSensor, storeHistory } from '../lib/glucose-source.js';

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  try {
    const data = await readSensor();
    // Con Redis configurado, el servidor guarda 14 días de lecturas (también las que llegan por el cron).
    const stored = await storeHistory(data.current ? [...data.history, data.current] : data.history).catch(() => null);
    res.status(200).json({ ...data, stored: stored || undefined });
  } catch (e) {
    res.status(502).json({ error: e.message || 'Error al leer LibreLinkUp.' });
  }
}
