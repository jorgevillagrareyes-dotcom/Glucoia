/**
 * Patrones de tus comidas y correcciones (función pura, sin IA).
 * Respuesta a cada comida: glucosa antes, pico en 3 h, glucosa a las 3 h y bajas en 4 h.
 * Correcciones: dosis sin comida con glucosa alta → dónde quedaste 3 h después.
 */
import { localParts } from './forecast.js';

const H = 3600000; const MIN = 60000;
const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());
const r0 = (x) => (x == null ? null : Math.round(x));
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

function nearest(cgm, t, tolMin) {
  let best = null; let bd = Infinity;
  for (const p of cgm) { const d = Math.abs(ms(p.t) - t); if (d < bd) { bd = d; best = p; } }
  return best && bd <= tolMin * MIN ? best.v : null;
}
const between = (cgm, a, b) => cgm.filter((p) => ms(p.t) > a && ms(p.t) <= b).map((p) => p.v);

export function slotOf(hour) {
  if (hour >= 5 && hour < 11) return 'desayuno';
  if (hour >= 11 && hour < 16) return 'almuerzo';
  if (hour >= 16 && hour < 20) return 'once';
  if (hour >= 20 && hour < 24) return 'cena';
  return 'madrugada';
}

export function analyzeMeals({ meals = [], doses = [], cgm = [], tz = 'America/Santiago' }) {
  const rapid = doses.filter((d) => !d.kind || d.kind === 'rapid');
  const sorted = [...meals].sort((a, b) => ms(a.t) - ms(b.t));
  return sorted.filter((m) => m.carbs >= 10).map((m) => {
    const t = ms(m.t);
    const pre = nearest(cgm, t - 5 * MIN, 20);
    const at3 = nearest(cgm, t + 3 * H, 20);
    const win = between(cgm, t, t + 3 * H);
    const win4 = between(cgm, t, t + 4 * H);
    const dose = rapid.filter((d) => Math.abs(ms(d.t) - t) <= 30 * MIN).reduce((a, d) => a + d.units, 0);
    const stacked = sorted.some((o) => o !== m && ms(o.t) > t && ms(o.t) < t + 3 * H && o.carbs >= 10)
      || rapid.some((d) => ms(d.t) > t + 30 * MIN && ms(d.t) < t + 3 * H);
    return {
      t, slot: slotOf(localParts(t, tz).hour), name: m.name, carbs: m.carbs, ig: m.ig ?? null, dose: r1(dose),
      pre, peak: win.length ? Math.max(...win) : null, at3, low: win4.length ? Math.min(...win4) < 70 : false,
      rise: pre != null && win.length ? Math.max(...win) - pre : null,
      ratio: dose > 0 ? r1(m.carbs / dose) : null, stacked,
      complete: pre != null && at3 != null && win.length >= 6,
    };
  });
}

export function summarizeMeals(rows) {
  const out = {};
  for (const slot of ['desayuno', 'almuerzo', 'once', 'cena', 'madrugada']) {
    const all = rows.filter((r) => r.slot === slot);
    const ok = all.filter((r) => r.complete && !r.stacked);
    if (!all.length) continue;
    out[slot] = {
      comidas: all.length, analizables: ok.length,
      carbos_prom: r0(avg(all.map((r) => r.carbs))),
      dosis_prom: r1(avg(all.filter((r) => r.dose > 0).map((r) => r.dose))),
      sin_dosis: all.filter((r) => !(r.dose > 0)).length,
      ratio_efectivo_prom: r1(avg(ok.filter((r) => r.ratio).map((r) => r.ratio))),
      glucosa_antes_prom: r0(avg(ok.map((r) => r.pre))),
      pico_prom: r0(avg(ok.map((r) => r.peak))),
      subida_prom: r0(avg(ok.map((r) => r.rise))),
      glucosa_3h_prom: r0(avg(ok.map((r) => r.at3))),
      sobre_180_a_las_3h: ok.filter((r) => r.at3 > 180).length,
      bajo_70_en_4h: all.filter((r) => r.low).length,
      ig_prom: r0(avg(all.filter((r) => r.ig > 0).map((r) => r.ig))),
    };
  }
  return out;
}

/** Correcciones: insulina rápida sin comida (±60 min) con glucosa ≥ meta + 30. */
export function analyzeCorrections({ meals = [], doses = [], cgm = [], target = 110 }) {
  const rapid = doses.filter((d) => !d.kind || d.kind === 'rapid');
  return rapid.filter((d) => !meals.some((m) => Math.abs(ms(m.t) - ms(d.t)) <= 60 * MIN)).map((d) => {
    const t = ms(d.t);
    const pre = nearest(cgm, t, 15);
    const at3 = nearest(cgm, t + 3 * H, 20);
    const clean = !rapid.some((o) => o !== d && ms(o.t) > t && ms(o.t) < t + 3 * H) && !meals.some((m) => ms(m.t) > t && ms(m.t) < t + 3 * H);
    const win = between(cgm, t, t + 4 * H);
    return { t, units: d.units, pre, at3, clean, low: win.length ? Math.min(...win) < 70 : false, isfEff: pre != null && at3 != null && clean ? r0((pre - at3) / d.units) : null };
  }).filter((c) => c.pre != null && c.pre >= target + 30);
}

export function summarizeCorrections(rows) {
  const ok = rows.filter((r) => r.isfEff != null);
  return {
    correcciones: rows.length,
    analizables: ok.length,
    glucosa_antes_prom: r0(avg(rows.map((r) => r.pre))),
    glucosa_3h_prom: r0(avg(ok.map((r) => r.at3))),
    baja_por_unidad_prom: r0(avg(ok.map((r) => r.isfEff))),
    terminaron_bajo_70: rows.filter((r) => r.low).length,
  };
}

/** Cuántos días tienen registros (para saber qué tan confiable es el análisis). */
export function loggingCompleteness({ meals = [], doses = [], days = 7, now = Date.now(), tz = 'America/Santiago' }) {
  const keys = new Set(); for (let i = 0; i < days; i++) keys.add(localParts(now - i * 24 * H, tz).date);
  const d = (arr, f) => new Set(arr.filter(f).map((x) => localParts(ms(x.t), tz).date).filter((k) => keys.has(k))).size;
  return {
    dias: days,
    dias_con_comidas: d(meals, () => true),
    dias_con_rapida: d(doses, (x) => !x.kind || x.kind === 'rapid'),
    dias_con_basal: d(doses, (x) => x.kind === 'basal'),
  };
}

/**
 * Subida por comida: cómo respondió tu glucosa a una comida.
 * Antes (±20 min), a las 2 h y 3 h (±20 min), pico en 3 h y cuándo, mínimo en 4 h y la curva 0–3 h.
 * Nota: verde = subida < 50 y ≤ 180 a las 2 h; roja = > 180 a las 2 h o subida ≥ 80; amarilla = el resto.
 * Es una referencia personal (meta posprandial < 180 de la ADA), no una indicación.
 */
export function mealResponse(meal, { cgm = [], meals = [], doses = [], now = Date.now() } = {}) {
  const t = ms(meal.t);
  const elapsed = (now - t) / MIN;
  const pre = nearest(cgm, t - 5 * MIN, 20);
  const win = cgm.filter((p) => ms(p.t) >= t - 10 * MIN && ms(p.t) <= t + 3 * H).sort((a, b) => ms(a.t) - ms(b.t));
  const after = win.filter((p) => ms(p.t) > t);
  if (pre == null && after.length < 3) return null;
  const at2 = elapsed >= 120 ? nearest(cgm, t + 2 * H, 20) : null;
  const at3 = elapsed >= 180 ? nearest(cgm, t + 3 * H, 20) : null;
  const pk = after.reduce((a, p) => (!a || p.v > a.v ? p : a), null);
  const lows = between(cgm, t, t + 4 * H);
  const min4 = lows.length ? Math.min(...lows) : null;
  const rise = pre != null && pk ? Math.max(0, pk.v - pre) : null;
  const rapid = doses.filter((d) => !d.kind || d.kind === 'rapid');
  const stacked = meals.some((o) => o.id !== meal.id && ms(o.t) > t + 15 * MIN && ms(o.t) < t + 3 * H && (o.carbs || 0) >= 10)
    || rapid.some((d) => ms(d.t) > t + 30 * MIN && ms(d.t) < t + 3 * H);
  const pending = elapsed < 120;
  let grade = null;
  if (!pending && rise != null) {
    if ((at2 != null && at2 > 180) || rise >= 80) grade = 'roja';
    else if (rise >= 50) grade = 'amarilla';
    else grade = 'verde';
  }
  return {
    pre, at2, at3, peak: pk ? pk.v : null, peakMin: pk ? Math.round((ms(pk.t) - t) / MIN) : null, rise,
    min4, low: min4 != null && min4 < 70, stacked, pending, minutesLeft: pending ? Math.ceil(120 - elapsed) : 0, grade,
    points: win.map((p) => ({ min: Math.round((ms(p.t) - t) / MIN), v: p.v })),
  };
}

/** Las comidas que más y menos te subieron (completas, sin otra comida o corrección encima). */
export function rankMeals(rows, n = 3) {
  const ok = rows.filter((r) => r.res && !r.res.pending && !r.res.stacked && r.res.rise != null);
  const byRise = [...ok].sort((a, b) => b.res.rise - a.res.rise);
  return { worst: byRise.slice(0, n), best: byRise.slice(-n).reverse().filter((r) => !byRise.slice(0, n).includes(r)), count: ok.length };
}
