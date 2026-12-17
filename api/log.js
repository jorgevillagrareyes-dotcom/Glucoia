import { checkPin } from '../lib/auth.js';
import { storeAvailable, getJSON, setJSON } from '../lib/store.js';

/**
 * Registro rápido desde Siri / Atajos de iOS. Lo anotado queda en una bandeja que la app
 * incorpora al abrirse, y las dosis cuentan de inmediato para alertas y recordatorios.
 *   POST /api/log {"type":"rapid","value":6}         rapid | basal | carbs | bg
 *   POST /api/log {"action":"inbox"}                  → lo pendiente (lo usa la app)
 *   POST /api/log {"action":"ack","ids":[...]}        → marca como incorporado
 */
const LIMITS = { rapid: [0.5, 50, 'U de insulina rápida'], basal: [1, 100, 'U de insulina basal'], carbs: [1, 500, 'g de carbohidratos'], bg: [20, 600, 'mg/dL de glucosa'] };
const uid = () => Math.random().toString(36).slice(2, 10);

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST.' });
  const b = req.body || {};
  try {
    const inbox = await getJSON('inbox', []);
    if (b.action === 'inbox') return res.status(200).json({ items: inbox });
    if (b.action === 'ack') {
      const ids = new Set(Array.isArray(b.ids) ? b.ids : []);
      await setJSON('inbox', inbox.filter((x) => !ids.has(x.id)));
      return res.status(200).json({ ok: true });
    }
    const type = String(b.type || '').toLowerCase();
    const value = Number(String(b.value ?? '').replace(',', '.'));
    const lim = LIMITS[type];
    if (!lim) return res.status(400).json({ error: 'Tipo inválido: usa rapid, basal, carbs o bg.', message: 'No entendí qué registrar.' });
    if (!(value >= lim[0] && value <= lim[1])) return res.status(400).json({ error: 'Valor fuera de rango.', message: `El valor debe estar entre ${lim[0]} y ${lim[1]}.` });
    const t = b.t && !Number.isNaN(Date.parse(b.t)) ? new Date(b.t).toISOString() : new Date().toISOString();
    const item = { id: uid(), t, type, value, source: 'siri' };
    inbox.push(item);
    await setJSON('inbox', inbox.slice(-100));
    if (type === 'rapid' || type === 'basal') {
      const state = await getJSON('state', {});
      state.doses = [...(state.doses || []), { t, units: value, kind: type }].slice(-200);
      await setJSON('state', state);
    }
    const nice = String(value).replace('.', ',');
    res.status(200).json({ ok: true, item, message: `Registrado: ${nice} ${lim[2]}.` });
  } catch (e) {
    res.status(500).json({ error: e.message, message: 'No se pudo registrar.' });
  }
}
