/**
 * Decide qué notificaciones mandar. Función pura (se testea sin red).
 * last: { tipo: timestamp del último envío }
 */
const MIN = 60000;
export const REPEAT_MIN = { urgent: 15, low: 30, predicted: 60, high: 120, loss: 120 };

export const DEFAULT_PREFS = { low: 70, high: 250, lowOn: true, highOn: true, predictOn: true, lossOn: true, nightOn: true, nightHour: 23, bolusOn: true, weeklyOn: true, weeklyHour: 20, goalOn: true, goalPct: 70, patternsOn: true, dailyHour: 21 };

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

/* ---------- Aviso de bolo ---------- */

const H = 3600000;
const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());

/**
 * - Comida registrada (≥ 15 g) hace 20–90 min sin insulina rápida desde 30 min antes de comer.
 * - Glucosa sobre 180 que subió ≥ 50 mg/dL en la última hora sin insulina rápida en 2 h ni comida registrada en 3 h.
 * sentMeals: ids de comidas ya avisadas.
 */
export function decideBolusAlerts({ now, current, cgm = [], doses = [], meals = [], prefs = {}, last = {}, sentMeals = [] }) {
  const p = { ...DEFAULT_PREFS, ...prefs };
  const out = [];
  if (!p.bolusOn) return out;
  const rapid = doses.filter((d) => !d.kind || d.kind === 'rapid');

  for (const m of meals) {
    const age = (now - ms(m.t)) / 60000;
    if (!m.id || sentMeals.includes(m.id) || m.carbs < 15 || age < 20 || age > 90) continue;
    const covered = rapid.some((d) => ms(d.t) >= ms(m.t) - 30 * 60000 && ms(d.t) <= now);
    if (!covered) {
      out.push({ type: 'mealbolus', mealId: m.id, title: 'Comida sin dosis registrada', body: `Registraste ${Math.round(m.carbs)} g de carbohidratos hace ${Math.round(age)} min y no hay insulina rápida anotada. Si ya te la pusiste, regístrala.`, urgency: 'normal' });
    }
  }

  if (current && current.v > 180 && now - ms(current.t) < 20 * 60000) {
    const before = cgm.filter((x) => { const d = (ms(current.t) - ms(x.t)) / 60000; return d >= 50 && d <= 75; });
    const ref = before.length ? before[before.length - 1].v : null;
    const rising = ref != null && current.v - ref >= 50;
    const noDose = !rapid.some((d) => now - ms(d.t) < 2 * H && ms(d.t) <= now);
    const noMeal = !meals.some((m) => now - ms(m.t) < 3 * H && ms(m.t) <= now);
    const due = !last.rise || now - last.rise >= 3 * H;
    if (rising && noDose && noMeal && due) {
      out.push({ type: 'rise', title: `Glucosa subiendo: ${current.v} mg/dL`, body: `Subió ${current.v - ref} mg/dL en una hora sin comida ni insulina registradas. ¿Comiste sin registrar o te faltó una dosis?`, urgency: 'normal' });
    }
  }
  return out;
}

/**
 * Qué hacer con «Tu noche» en una pasada del cron dentro de la hora elegida.
 * Sin lectura reciente no se marca la noche como enviada: se reintenta cada 5 min y,
 * si a los :50 sigue sin datos, se avisa que no se pudo calcular (antes no llegaba nada).
 */
export function nightStep({ level, minute }) {
  if (level !== 'sin-datos') return 'send';
  return minute >= 50 ? 'no-data' : 'wait';
}
