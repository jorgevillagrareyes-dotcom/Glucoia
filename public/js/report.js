/**
 * Métricas del informe (función pura). Consenso internacional de tiempo en rango
 * (Battelino 2019): rangos, metas, GMI, coeficiente de variación y perfil AGP.
 */
import { gmi } from './bolus.js';
import { localParts } from './forecast.js';
import { dayTotals, withGlycemic } from './nutri.js';

const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());
const H = 3600000;

export const TARGETS = { inRange: '> 70%', low: '< 4%', vlow: '< 1%', high: '< 25%', vhigh: '< 5%', cv: '≤ 36%' };

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i); const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/** Una lectura por bloque de 15 min (evita que los tramos con lecturas cada 5 min pesen más). */
export function regularize(points, from, to) {
  const slots = new Map();
  for (const p of points) {
    const t = ms(p.t);
    if (t < from || t >= to) continue;
    const k = Math.floor(t / (15 * 60000));
    if (!slots.has(k)) slots.set(k, { t, v: p.v });
  }
  return [...slots.values()].sort((a, b) => a.t - b.t);
}

/** Episodios de hipoglucemia: ≥ 15 min seguidos bajo 70 (termina con ≥ 15 min sobre 70). */
export function hypoEpisodes(pts) {
  const eps = []; let cur = null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.v < 70) {
      if (!cur) cur = { start: p.t, end: p.t, min: p.v };
      cur.end = p.t; cur.min = Math.min(cur.min, p.v);
    } else if (cur) {
      if (cur.end - cur.start + 15 * 60000 >= 15 * 60000) eps.push({ ...cur, minutes: Math.round((cur.end - cur.start) / 60000) + 15 });
      cur = null;
    }
  }
  if (cur) eps.push({ ...cur, minutes: Math.round((cur.end - cur.start) / 60000) + 15 });
  return eps;
}

export function buildReport({ cgm = [], doses = [], meals = [], settings = {}, days = 14, now = Date.now(), tz = 'America/Santiago' }) {
  const to = ms(now); const from = to - days * 24 * H;
  const pts = regularize(cgm, from, to);
  const n = pts.length;
  const expected = (days * 24 * 60) / 15;
  const vals = pts.map((p) => p.v);
  const mean = n ? vals.reduce((a, b) => a + b, 0) / n : null;
  const sd = n > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const pct = (f) => (n ? Math.round((vals.filter(f).length / n) * 1000) / 10 : null);
  const ranges = {
    vlow: pct((v) => v < 54), low: pct((v) => v >= 54 && v < 70), inRange: pct((v) => v >= 70 && v <= 180),
    high: pct((v) => v > 180 && v <= 250), vhigh: pct((v) => v > 250),
  };

  // Perfil AGP: percentiles por hora del día (hora local), suavizado con la hora vecina.
  const byHour = Array.from({ length: 24 }, () => []);
  for (const p of pts) byHour[localParts(p.t, tz).hour].push(p.v);
  const agp = byHour.map((_, h) => {
    const pool = [...byHour[(h + 23) % 24], ...byHour[h], ...byHour[h], ...byHour[(h + 1) % 24]].sort((a, b) => a - b);
    return pool.length >= 4
      ? { h, p5: percentile(pool, 0.05), p25: percentile(pool, 0.25), p50: percentile(pool, 0.5), p75: percentile(pool, 0.75), p95: percentile(pool, 0.95) }
      : { h, p5: null, p25: null, p50: null, p75: null, p95: null };
  });

  const eps = hypoEpisodes(pts);
  const nightEps = eps.filter((e) => localParts(e.start, tz).hour < 6);

  // Por día
  const dayKeys = []; for (let i = days - 1; i >= 0; i--) dayKeys.push(localParts(to - i * 24 * H, tz).date);
  const inPeriod = (t) => ms(t) >= from && ms(t) < to;
  const dPeriod = doses.filter((d) => inPeriod(d.t));
  const mPeriod = meals.filter((m) => inPeriod(m.t)).map(withGlycemic);
  const daily = dayKeys.map((date) => {
    const dp = pts.filter((p) => localParts(p.t, tz).date === date).map((p) => p.v);
    const dm = mPeriod.filter((m) => localParts(ms(m.t), tz).date === date);
    const dd = dPeriod.filter((d) => localParts(ms(d.t), tz).date === date);
    const tot = dayTotals(dm);
    return {
      date,
      readings: dp.length,
      mean: dp.length ? Math.round(dp.reduce((a, b) => a + b, 0) / dp.length) : null,
      tir: dp.length ? Math.round((dp.filter((v) => v >= 70 && v <= 180).length / dp.length) * 100) : null,
      min: dp.length ? Math.min(...dp) : null, max: dp.length ? Math.max(...dp) : null,
      carbs: tot.carbs, kcal: tot.kcal, meals: tot.n,
      rapid: Math.round(dd.filter((d) => d.kind !== 'basal').reduce((a, d) => a + d.units, 0) * 10) / 10,
      basal: Math.round(dd.filter((d) => d.kind === 'basal').reduce((a, d) => a + d.units, 0) * 10) / 10,
    };
  });
  const withMeals = daily.filter((d) => d.meals);
  const withDoses = daily.filter((d) => d.rapid || d.basal);
  const avg = (arr, k) => (arr.length ? Math.round((arr.reduce((a, d) => a + d[k], 0) / arr.length) * 10) / 10 : null);
  const food = dayTotals(mPeriod);

  return {
    from, to, days, readings: n,
    sensorUse: Math.min(100, Math.round((n / expected) * 100)),
    mean: mean == null ? null : Math.round(mean),
    sd: sd == null ? null : Math.round(sd),
    cv: mean && sd != null ? Math.round((sd / mean) * 1000) / 10 : null,
    gmi: mean ? gmi(mean) : null,
    gmiValid: days >= 14 && n / expected >= 0.7,
    ranges, agp, hypos: { count: eps.length, night: nightEps.length, episodes: eps.slice(-12) },
    daily,
    insulin: { rapidPerDay: avg(withDoses, 'rapid'), basalPerDay: avg(withDoses, 'basal'), daysLogged: withDoses.length },
    food: {
      daysLogged: withMeals.length, carbsPerDay: avg(withMeals, 'carbs'), kcalPerDay: avg(withMeals, 'kcal'),
      protPerDay: withMeals.length ? Math.round(food.prot / withMeals.length) : null,
      fatPerDay: withMeals.length ? Math.round(food.fat / withMeals.length) : null,
      fiberPerDay: withMeals.length ? Math.round(food.fiber / withMeals.length) : null,
      cgPerDay: withMeals.length ? Math.round(food.cg / withMeals.length) : null,
      ig: food.ig, pct: food.pct,
    },
    settings,
  };
}
