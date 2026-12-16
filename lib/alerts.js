/**
 * Decide qué notificaciones mandar. Función pura (se testea sin red).
 * last: { tipo: timestamp del último envío }
 */
const MIN = 60000;
export const REPEAT_MIN = { urgent: 15, low: 30, predicted: 60, high: 120, loss: 120 };

export const DEFAULT_PREFS = { low: 70, high: 250, lowOn: true, highOn: true, predictOn: true, lossOn: true, nightOn: true, nightHour: 23 };

const due = (type, now, last) => !last[type] || now - last[type] >= REPEAT_MIN[type] * MIN;

export function decideAlerts({ now, current, predMin30 = null, trendArrow = '', prefs = {}, last = {} }) {
  const p = { ...DEFAULT_PREFS, ...prefs };
  const out = [];
  if (!current) return out;
  const age = (now - new Date(current.t).getTime()) / MIN;
  const v = current.v;
  const arrow = trendArrow ? ` ${trendArrow}` : '';

  if (age > 30) {
    if (p.lossOn && due('loss', now, last)) {
      out.push({ type: 'loss', title: 'Sin lecturas del sensor', body: `La última lectura es de hace ${Math.round(age)} min. Revisa tu sensor o la app LibreLink.`, urgency: 'normal' });
    }
    return out;
  }
  if (v < 54) {
    if (due('urgent', now, last)) out.push({ type: 'urgent', title: `Glucosa muy baja: ${v} mg/dL${arrow}`, body: 'Trátala ahora según tu plan.', urgency: 'high' });
    return out;
  }
  if (v < p.low) {
    if (p.lowOn && due('low', now, last)) out.push({ type: 'low', title: `Glucosa baja: ${v} mg/dL${arrow}`, body: 'Revisa tu glucosa y sigue tu plan para hipoglucemia.', urgency: 'high' });
    return out;
  }
  if (predMin30 != null && predMin30 < p.low && p.predictOn && due('predicted', now, last)) {
    out.push({ type: 'predicted', title: `Podrías bajar de ${p.low} en 30 min`, body: `Ahora ${v} mg/dL${arrow}. El pronóstico llega a ${predMin30} mg/dL.`, urgency: 'high' });
  }
  if (v > p.high && p.highOn && due('high', now, last)) {
    out.push({ type: 'high', title: `Glucosa alta: ${v} mg/dL${arrow}`, body: 'Revisa si te falta registrar una comida o una dosis.', urgency: 'normal' });
  }
  return out;
}
