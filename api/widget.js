import { checkPin } from '../lib/auth.js';
import { readSensor, storeHistory, cachedCurrent } from '../lib/glucose-source.js';
import { storeAvailable, getJSON } from '../lib/store.js';
import { insulinOnBoard } from '../public/js/bolus.js';

/**
 * Datos compactos para el widget (Scriptable) y para "Oye Siri, mi glucosa".
 *   GET /api/widget  (header x-app-pin)
 */
const level = (v) => (v < 54 ? 'muy baja' : v < 70 ? 'baja' : v <= 180 ? 'en rango' : v <= 250 ? 'alta' : 'muy alta');

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  try {
    // Rápido: usa la lectura que el cron guardó hace menos de 6 min (así iOS no corta el widget por lento).
    let cur = await cachedCurrent(6);
    let history = null;
    if (cur) {
      const all = await getJSON('cgm', []).catch(() => []);
      history = all.filter((p) => Date.now() - new Date(p.t).getTime() <= 3 * 3600000);
    } else {
      const g = await readSensor();
      if (storeAvailable()) await storeHistory(g.current ? [...g.history, g.current] : g.history).catch(() => {});
      cur = g.current; history = g.history;
    }
    const g = { history };
    let iob = null;
    if (storeAvailable()) {
      const state = await getJSON('state', {});
      if (state.settings) iob = insulinOnBoard(state.doses || [], Date.now(), state.settings);
    }
    const now = Date.now();
    const spark = (g.history || []).filter((p) => now - new Date(p.t).getTime() <= 3 * 3600000).map((p) => p.v);
    const plain = new URL(req.url, 'http://x').searchParams.get('format') === 'text';
    if (!cur) return plain ? res.status(200).send('No hay una lectura reciente del sensor.') : res.status(200).json({ ok: false, text: 'No hay una lectura reciente del sensor.' });
    const minutes = Math.max(0, Math.round((now - new Date(cur.t).getTime()) / 60000));
    const lv = level(cur.v);
    const trend = (cur.trendLabel || '').toLowerCase();
    const out = {
      ok: true, v: cur.v, arrow: cur.arrow || '', trend, t: cur.t, minutes, level: lv,
      iob: iob == null ? null : Math.round(iob * 10) / 10, spark,
      text: `Tu glucosa es ${cur.v}, ${lv}${trend ? `, ${trend}` : ''}. Lectura de hace ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.${iob ? ` Insulina activa ${String(Math.round(iob * 10) / 10).replace('.', ',')} unidades.` : ''}`,
    };
    // ?format=text → solo la frase, para que el atajo de Siri la lea sin pasos extra.
    if (plain) { res.setHeader('content-type', 'text/plain; charset=utf-8'); return res.status(200).send(out.text); }
    res.status(200).json(out);
  } catch (e) {
    if (new URL(req.url, 'http://x').searchParams.get('format') === 'text') return res.status(200).send('No pude leer tu sensor.');
    res.status(502).json({ ok: false, error: e.message, text: 'No pude leer tu sensor.' });
  }
}
