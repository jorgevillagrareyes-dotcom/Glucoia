import { checkPin } from '../lib/auth.js';
import { readSensor, storeHistory } from '../lib/glucose-source.js';

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  try {
    const data = await readSensor();
    // Con Redis configurado, el servidor guarda 14 días de lecturas (también las que llegan por el cron).
    const stored = await storeHistory(data.current ? [...data.history, data.current] : data.history).catch(() => null);
    // Solo se manda el historial guardado posterior a ?since= (el teléfono ya tiene lo anterior).
    const since = new URL(req.url, 'http://x').searchParams.get('since');
    const sinceMs = since ? new Date(since).getTime() : NaN;
    const extra = stored && Number.isFinite(sinceMs) ? stored.filter((p) => new Date(p.t).getTime() > sinceMs) : undefined;
    res.status(200).json({ ...data, stored: extra });
  } catch (e) {
    res.status(502).json({ error: e.message || 'Error al leer LibreLinkUp.' });
  }
}
