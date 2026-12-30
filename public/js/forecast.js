/**
 * Pronóstico de glucosa y riesgo nocturno («Tu noche»). Módulo puro: lo usan
 * la app (en el teléfono) y el servidor (notificaciones).
 *
 * Pronóstico (inspirado en Loop):
 *   glucosa(t) = glucosa actual
 *              + inercia: pendiente de los últimos 20 min, que se apaga en 30 min
 *              − sensibilidad × insulina rápida que se absorberá entre ahora y t
 *              + (sensibilidad / ratio) × carbohidratos que se absorberán entre ahora y t
 *   Una comida con bolo se absorbe con la curva de la insulina (bolo exacto = neutro).
 *   La basal se asume bien ajustada (efecto neutro).
 *
 * Riesgo «Tu noche»: mínimo pronosticado + factores de riesgo de hipoglucemia
 * nocturna conocidos (ejercicio, alcohol, baja en las últimas 24 h, glucosa al
 * acostarse bajo 120, insulina rápida tardía, noches previas con bajas).
 * Son reglas explicables, NO un modelo validado clínicamente.
 */

import { iobFraction, peakFor, DEFAULT_SETTINGS } from './bolus.js';
import { personalize } from './learn.js';

const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());
const MIN = 60000;

export const ABSORPTION_MIN = { rapida: 120, media: 180, lenta: 240 };
const CARB_DELAY = 10;

/** Fracción de carbohidratos ya absorbida a los tMin de comer (lineal, con retardo). */
export function carbAbsorbed(tMin, absorptionMin = 180) {
  if (tMin <= CARB_DELAY) return 0;
  return Math.min(1, (tMin - CARB_DELAY) / absorptionMin);
}

/** Pendiente (mg/dL por min) de las lecturas de los últimos `windowMin` minutos. */
export function recentSlope(points, nowMs, windowMin = 20) {
  const pts = points.filter((p) => nowMs - ms(p.t) <= windowMin * MIN && ms(p.t) <= nowMs);
  if (pts.length < 2) return 0;
  const xs = pts.map((p) => (ms(p.t) - nowMs) / MIN);
  const ys = pts.map((p) => p.v);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0; let den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  if (!den) return 0;
  return Math.max(-4, Math.min(4, num / den));
}

/**
 * @returns {{ points: {t:number, v:number}[], min: {t:number, v:number}|null, usedInsulin: boolean }}
 */
export function forecast({ bg, now = Date.now(), cgm = [], doses = [], meals = [], settings = {}, horizonMin = 360, stepMin = 5 }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const nowMs = ms(now);
  if (bg == null) return { points: [], min: null, usedInsulin: false };
  const canInsulin = s.isf > 0;
  const canCarbs = s.isf > 0 && s.icr > 0;
  const slope = recentSlope(cgm, nowMs);
  const peak = peakFor(s);
  const rapid = doses.filter((d) => (!d.kind || d.kind === 'rapid') && ms(d.t) <= nowMs && nowMs - ms(d.t) < s.diaHours * 60 * MIN);
  const recentMeals = meals.filter((m) => ms(m.t) <= nowMs && nowMs - ms(m.t) < Math.max(6, s.diaHours) * 60 * MIN);

  const iobAt = (tMs) => rapid.reduce((a, d) => a + d.units * iobFraction((tMs - ms(d.t)) / MIN, s.diaHours, peak), 0);
  // Una comida con su bolo (±30 min) se absorbe siguiendo la misma curva que la insulina:
  // así un bolo bien calculado queda neutro y solo se ven los desajustes. Sin bolo, absorción lineal.
  const bolused = (m) => rapid.some((d) => Math.abs(ms(d.t) - ms(m.t)) <= 30 * MIN);
  const mealFrac = (m, tMs) => {
    const tMin = (tMs - ms(m.t)) / MIN;
    return bolused(m) ? 1 - iobFraction(tMin, s.diaHours, peak) : carbAbsorbed(tMin, ABSORPTION_MIN[m.absorption] || 180);
  };
  const carbsAbsAt = (tMs) => recentMeals.reduce((a, m) => a + m.carbs * mealFrac(m, tMs), 0);
  const iob0 = iobAt(nowMs);
  const cab0 = carbsAbsAt(nowMs);

  const points = [];
  let min = null;
  for (let k = 0; k <= horizonMin; k += stepMin) {
    const t = nowMs + k * MIN;
    const momentum = k <= 30 ? slope * (k - (k * k) / 60) : slope * 15;
    const ins = canInsulin ? -s.isf * (iob0 - iobAt(t)) : 0;
    const carb = canCarbs ? (s.isf / s.icr) * (carbsAbsAt(t) - cab0) : 0;
    const v = Math.max(39, Math.min(400, Math.round(bg + momentum + ins + carb)));
    const p = { t, v };
    points.push(p);
    if (!min || v < min.v) min = p;
  }
  return { points, min, usedInsulin: canInsulin };
}

/* ---------- Zona horaria ---------- */

// Crear un Intl.DateTimeFormat es caro: se guarda uno por zona horaria, y los resultados por minuto.
const FMT = new Map();
const PARTS = new Map();
export function localParts(tMs, tz = 'America/Santiago') {
  const minute = Math.floor(Number(tMs) / 60000);
  const key = `${tz}|${minute}`;
  const hit = PARTS.get(key);
  if (hit) return { ...hit };
  let f = FMT.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); FMT.set(tz, f); }
  const o = Object.fromEntries(f.formatToParts(new Date(tMs)).map((p) => [p.type, p.value]));
  const r = { date: `${o.year}-${o.month}-${o.day}`, hour: Number(o.hour), minute: Number(o.minute) };
  if (PARTS.size > 50000) PARTS.clear();
  PARTS.set(key, r);
  return { ...r };
}

/**
 * Noche = lecturas entre las 00:00 y las 06:59 (hora local) de la fecha `date`.
 * Devuelve el mínimo, minutos bajo 70 y bajo 54 (asumiendo una lectura cada ~5–15 min).
 */
export function nightSummary(cgm, date, tz = 'America/Santiago') {
  const pts = cgm.filter((p) => { const lp = localParts(ms(p.t), tz); return lp.date === date && lp.hour < 7; })
    .sort((a, b) => ms(a.t) - ms(b.t));
  if (pts.length < 6) return null;
  let below70 = 0; let below54 = 0;
  for (let i = 0; i < pts.length; i++) {
    const dt = i + 1 < pts.length ? Math.min(20, (ms(pts[i + 1].t) - ms(pts[i].t)) / MIN) : 5;
    if (pts[i].v < 70) below70 += dt;
    if (pts[i].v < 54) below54 += dt;
  }
  const minP = pts.reduce((a, p) => (p.v < a.v ? p : a), pts[0]);
  return { date, min: minP.v, minAt: ms(minP.t), below70: Math.round(below70), below54: Math.round(below54), hypo: below70 >= 15, n: pts.length };
}

function prevDates(date, n) {
  const out = [];
  const d = new Date(`${date}T12:00:00Z`);
  for (let i = 0; i < n; i++) { d.setUTCDate(d.getUTCDate() - 1); out.push(d.toISOString().slice(0, 10)); }
  return out;
}

/** Hubo una baja (≥15 min bajo 70) en las 24 h anteriores a `nowMs`. */
export function hypoInLast24h(cgm, nowMs) {
  const pts = cgm.filter((p) => nowMs - ms(p.t) < 24 * 60 * MIN && ms(p.t) <= nowMs).sort((a, b) => ms(a.t) - ms(b.t));
  let run = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].v < 70) {
      const dt = i + 1 < pts.length ? Math.min(20, (ms(pts[i + 1].t) - ms(pts[i].t)) / MIN) : 5;
      run += dt;
      if (run >= 15) return true;
    } else run = 0;
  }
  return false;
}

/**
 * Riesgo de baja nocturna.
 * @param {object} p
 * @param {{t, v}|null} p.bg       lectura actual
 * @param {number} p.now
 * @param {Array} p.cgm, p.doses, p.meals
 * @param {object} p.settings
 * @param {{exercise?: boolean, alcohol?: boolean}} [p.flags]  lo que marcaste hoy
 * @param {boolean} [p.exerciseModeToday]
 * @param {string} [p.tz]
 * @param {object} [p.model]      modelo personal (learn.js); si está activo corrige el pronóstico
 */
export function nightRisk({ bg, now = Date.now(), cgm = [], doses = [], meals = [], settings = {}, flags = {}, exerciseModeToday = false, tz = 'America/Santiago', model = null }) {
  const nowMs = ms(now);
  if (!bg || nowMs - ms(bg.t) > 30 * MIN) {
    return { level: 'sin-datos', label: 'Sin datos', reasons: ['No hay una lectura reciente del sensor.'], predMin: null, points: [] };
  }
  const f = forecast({ bg: bg.v, now: nowMs, cgm, doses, meals, settings, horizonMin: 480, stepMin: 10 });
  const pers = personalize(f.points, nowMs, model);
  const personal = pers.prob != null;
  const pts = pers.points;
  const pMin = pts.reduce((a, p) => (p.v < a.v ? p : a), pts[0]);
  const reasons = [];
  let score = 0;

  if (pMin.v < 70) { score = 2; reasons.push(`El pronóstico${personal ? ' personal' : ''} baja hasta ${pMin.v} mg/dL durante la noche.`); }
  else if (pMin.v < 90) { score = 1; reasons.push(`El pronóstico${personal ? ' personal' : ''} queda cerca del límite (${pMin.v} mg/dL).`); }
  if (personal) {
    const pct = Math.round(pers.prob * 100);
    if (pers.prob >= 0.3) score = Math.max(score, 2); else if (pers.prob >= 0.1) score = Math.max(score, 1);
    reasons.push(`Según tus ${model.n} noches anteriores, la probabilidad de bajar de 70 es ${pct < 1 ? 'menor a 1' : pct}%.`);
  }

  const iobNow = doses.filter((d) => (!d.kind || d.kind === 'rapid'))
    .reduce((a, d) => a + d.units * iobFraction((nowMs - ms(d.t)) / MIN, settings.diaHours ?? DEFAULT_SETTINGS.diaHours, peakFor({ ...DEFAULT_SETTINGS, ...settings })), 0);
  const lateDose = doses.some((d) => (!d.kind || d.kind === 'rapid') && nowMs - ms(d.t) < 3 * 60 * MIN && ms(d.t) <= nowMs);

  if (exerciseModeToday || flags.exercise) { score++; reasons.push('Hiciste ejercicio hoy: el riesgo de baja sigue alto durante la noche.'); }
  if (flags.alcohol) { score++; reasons.push('Tomaste alcohol: disminuye la producción de glucosa del hígado por horas.'); }
  if (hypoInLast24h(cgm, nowMs)) { score++; reasons.push('Tuviste una baja en las últimas 24 h.'); }
  if (bg.v < 120) { score++; reasons.push(`Te acuestas con ${bg.v} mg/dL (bajo 120).`); }
  if (lateDose && iobNow >= 1) { score++; reasons.push(`Tienes ${(Math.round(iobNow * 10) / 10).toString().replace('.', ',')} U de insulina rápida activa de una dosis reciente.`); }

  const today = localParts(nowMs, tz).date;
  const past = prevDates(today, 7).map((d) => nightSummary(cgm, d, tz)).filter(Boolean);
  const hypoNights = past.filter((n) => n.hypo).length;
  if (past.length >= 4 && hypoNights >= 2) { score++; reasons.push(`Tuviste bajas en ${hypoNights} de tus últimas ${past.length} noches.`); }

  if (!f.usedInsulin) reasons.push('Sin tu sensibilidad ingresada, el pronóstico no considera la insulina activa.');
  if (!reasons.length) reasons.push('No se ven factores de riesgo de baja para esta noche.');

  const level = score >= 2 ? 'alto' : score === 1 ? 'medio' : 'bajo';
  const label = { alto: 'Riesgo alto', medio: 'Riesgo moderado', bajo: 'Riesgo bajo' }[level];
  const advice = {
    alto: 'Hay señales de que tu glucosa podría bajar esta noche. Revisa tu plan antes de dormir, ten carbohidratos rápidos a mano y deja activadas las alarmas de tu sensor.',
    medio: 'Hay algunas señales de riesgo. Revisa tu glucosa antes de dormir y ten carbohidratos rápidos a mano.',
    bajo: 'No se ven señales importantes de baja para esta noche. Mantén activadas las alarmas de tu sensor.',
  }[level];
  return {
    level, label, advice, reasons, predMin: pMin.v, predMinAt: pMin.t, points: pts, rulesPoints: f.points,
    personal, prob: pers.prob, bedtimeBg: bg.v, iob: Math.round(iobNow * 10) / 10, pastNights: past.length, hypoNights,
  };
}
