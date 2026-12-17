/**
 * Recordatorios (función pura): basal, cambio de sensor y personalizados.
 * El cron corre cada 5 min; un recordatorio se manda una vez dentro de los 20 min
 * siguientes a su hora. `sent` guarda las claves ya enviadas.
 */
import { localParts } from '../public/js/forecast.js';

const H = 3600000;
const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());
const toMin = (hhmm) => { const [h, m] = String(hhmm || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; };
const WINDOW = 20;

export const DEFAULT_REMINDERS = {
  basal: { on: false, time: '22:00', name: '' },
  sensor: { on: false, start: null, days: 14 },
  custom: [], // { id, text, time, days: [0..6] (0 = domingo), on }
};

export function dueReminders({ now, tz = 'America/Santiago', reminders = {}, doses = [], sensorActivated = null, sent = {} }) {
  const r = { ...DEFAULT_REMINDERS, ...reminders };
  const lp = localParts(now, tz);
  const nowMin = lp.hour * 60 + lp.minute;
  const weekday = new Date(`${lp.date}T12:00:00Z`).getUTCDay();
  const out = [];
  // Minutos desde la hora objetivo, cruzando la medianoche si hace falta.
  const inWindow = (target) => target != null && ((nowMin - (target % 1440) + 1440) % 1440) < WINDOW;
  const push = (key, title, body, extra = {}) => { if (!sent[key]) out.push({ key, title, body, ...extra }); };

  // Basal: recuerda a la hora si no hay basal registrada en las últimas 20 h; insiste 1 h después.
  if (r.basal?.on) {
    const t = toMin(r.basal.time);
    const taken = doses.some((d) => d.kind === 'basal' && now - ms(d.t) < 20 * H && ms(d.t) <= now);
    const name = r.basal.name ? ` (${r.basal.name})` : '';
    if (!taken && inWindow(t)) push(`${lp.date}:basal`, `Hora de tu insulina basal${name}`, 'Cuando te la pongas, regístrala en GlucoIA.', { url: '/?tab=insulina&kind=basal' });
    if (!taken && inWindow(t + 60)) push(`${lp.date}:basal2`, `¿Te pusiste la basal${name}?`, 'No hay una dosis basal registrada hoy.', { url: '/?tab=insulina&kind=basal' });
  }

  // Sensor: el día anterior a las 20:00 y 2 h antes de que venza.
  const start = r.sensor?.start ? ms(r.sensor.start) : sensorActivated;
  if (r.sensor?.on && start) {
    const end = start + (Number(r.sensor.days) || 14) * 24 * H;
    const endLp = localParts(end, tz);
    const dayBefore = localParts(end - 24 * H, tz).date;
    if (lp.date === dayBefore && inWindow(20 * 60)) push(`sensor:${end}:eve`, 'Mañana vence tu sensor', `Vence el ${endLp.date.split('-').reverse().slice(0, 2).join('/')} a las ${String(endLp.hour).padStart(2, '0')}:${String(endLp.minute).padStart(2, '0')}. Prepara el cambio.`);
    if (now >= end - 2 * H && now < end - 2 * H + WINDOW * 60000) push(`sensor:${end}:2h`, 'Tu sensor vence en 2 horas', 'Ten listo el sensor nuevo.');
  }

  for (const c of r.custom || []) {
    if (c.on === false || !c.text) continue;
    if (Array.isArray(c.days) && c.days.length && !c.days.includes(weekday)) continue;
    if (inWindow(toMin(c.time))) push(`${lp.date}:c:${c.id}`, 'Recordatorio', c.text);
  }
  return out;
}
