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

// Índice ordenado del historial (se rehace solo si cambia): búsquedas binarias en vez de recorrer todo.
let IDX = null;
function index(cgm) {
  const last = cgm.length ? cgm[cgm.length - 1].t : null;
  if (IDX && IDX.src === cgm && IDX.len === cgm.length && IDX.last === last) return IDX;
  const pts = cgm.map((p) => ({ ms: ms(p.t), v: p.v, t: p.t }));
  let sorted = true;
  for (let i = 1; i < pts.length; i++) if (pts[i].ms < pts[i - 1].ms) { sorted = false; break; }
  if (!sorted) pts.sort((a, b) => a.ms - b.ms);
  IDX = { src: cgm, len: cgm.length, last, pts };
  return IDX;
}
/** Primer índice con ms ≥ t. */
function lowerBound(pts, t) {
  let lo = 0; let hi = pts.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].ms < t) lo = mid + 1; else hi = mid; }
  return lo;
}
/** Lecturas entre a y b (ms), con {t, v}. */
function slice(cgm, a, b, { incA = true, incB = true } = {}) {
  const { pts } = index(cgm);
  const out = [];
  for (let i = lowerBound(pts, a); i < pts.length && (incB ? pts[i].ms <= b : pts[i].ms < b); i++) {
    if (!incA && pts[i].ms === a) continue;
    out.push(pts[i]);
  }
  return out;
}
function nearest(cgm, t, tolMin) {
  const { pts } = index(cgm);
  const i = lowerBound(pts, t);
  let best = null; let bd = Infinity;
  for (const j of [i - 1, i]) { if (j >= 0 && j < pts.length) { const d = Math.abs(pts[j].ms - t); if (d < bd) { bd = d; best = pts[j]; } } }
  return best && bd <= tolMin * MIN ? best.v : null;
}
const between = (cgm, a, b) => slice(cgm, a, b, { incA: false }).map((p) => p.v);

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
  const win = slice(cgm, t - 10 * MIN, t + 3 * H);
  const after = win.filter((p) => p.ms > t);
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
    pre, at2, at3, peak: pk ? pk.v : null, peakMin: pk ? Math.round((pk.ms - t) / MIN) : null, rise,
    min4, low: min4 != null && min4 < 70, stacked, pending, minutesLeft: pending ? Math.ceil(120 - elapsed) : 0, grade,
    points: win.map((p) => ({ min: Math.round((p.ms - t) / MIN), v: p.v })),
  };
}

/** Las comidas que más y menos te subieron (completas, sin otra comida o corrección encima). */
export function rankMeals(rows, n = 3) {
  const ok = rows.filter((r) => r.res && !r.res.pending && !r.res.stacked && r.res.rise != null);
  const byRise = [...ok].sort((a, b) => b.res.rise - a.res.rise);
  return { worst: byRise.slice(0, n), best: byRise.slice(-n).reverse().filter((r) => !byRise.slice(0, n).includes(r)), count: ok.length };
}

/* ---------- Meta diaria en rango y avisos de patrones (teléfono y servidor) ---------- */

const PERIODS = [['madrugada', 0, 6], ['mañana', 6, 12], ['tarde', 12, 18], ['noche', 18, 24]];

/** Minutos que representa cada lectura (hasta 20 min si hay un hueco). */
function weighted(pts) {
  return pts.map((p, i) => ({ ...p, w: i + 1 < pts.length ? Math.min(20, ((pts[i + 1].ms ?? ms(pts[i + 1].t)) - (p.ms ?? ms(p.t))) / MIN) : 5 }));
}
function byLocalDay(cgm, tz, fromMs = -Infinity) {
  const days = new Map();
  for (const p of slice(cgm, fromMs, Infinity)) {
    const lp = localParts(p.ms, tz);
    if (!days.has(lp.date)) days.set(lp.date, []);
    days.get(lp.date).push({ ...p, hour: lp.hour });
  }
  return days;
}
function prevDays(date, n) {
  const out = []; const d = new Date(`${date}T12:00:00Z`);
  for (let i = 0; i < n; i++) { d.setUTCDate(d.getUTCDate() - 1); out.push(d.toISOString().slice(0, 10)); }
  return out;
}

/** Tiempo en rango (70–180) de un día local. `minutes` = minutos con lecturas. */
export function dayInRange(cgm, date, tz = 'America/Santiago', grouped = null) {
  const g = grouped || byLocalDay(cgm, tz, Date.parse(`${date}T00:00:00Z`) - 15 * H);
  const pts = weighted(g.get(date) || []);
  const total = pts.reduce((a, p) => a + p.w, 0);
  if (!total) return { date, pct: null, minutes: 0 };
  const inR = pts.filter((p) => p.v >= 70 && p.v <= 180).reduce((a, p) => a + p.w, 0);
  return { date, pct: Math.round((inR / total) * 100), minutes: Math.round(total) };
}

/** Hoy y los días anteriores con su % en rango y si llegaste a la meta (días con ≥ 12 h de lecturas). */
export function goalDays({ cgm = [], goal = 70, days = 7, now = Date.now(), tz = 'America/Santiago' }) {
  const today = localParts(now, tz).date;
  const grouped = byLocalDay(cgm, tz, now - (days + 1) * 24 * H);
  return [today, ...prevDays(today, days - 1)].map((date) => {
    const r = dayInRange(cgm, date, tz, grouped);
    const enough = date === today ? r.minutes >= 60 : r.minutes >= 12 * 60;
    return { ...r, today: date === today, enough, met: enough && r.pct != null ? r.pct >= goal : null };
  });
}

/**
 * Patrones que se repiten (solo aritmética, sin IA):
 * - alta en un horario: ≥ 3 de los últimos 7 días con ≥ 30 min sobre 180 en ese horario;
 * - baja en un horario: ≥ 2 de los últimos 7 días con ≥ 15 min bajo 70;
 * - comida: ≥ 3 comidas del mismo horario en 14 días que te subieron mucho (sin otra comida o insulina encima);
 * - mejor día de los últimos 7.
 */
export function detectPatterns({ cgm = [], meals = [], doses = [], now = Date.now(), tz = 'America/Santiago' }) {
  const today = localParts(now, tz).date;
  const days = prevDays(today, 7);
  const grouped = byLocalDay(cgm, tz, now - 9 * 24 * H);
  const out = [];
  for (const [name, from, to] of PERIODS) {
    let hi = 0; let lo = 0; let seen = 0;
    for (const d of days) {
      const pts = weighted((grouped.get(d) || []).filter((p) => p.hour >= from && p.hour < to));
      const cover = pts.reduce((a, p) => a + p.w, 0);
      if (cover < (to - from) * 30) continue; // al menos la mitad del horario con lecturas
      seen++;
      if (pts.filter((p) => p.v > 180).reduce((a, p) => a + p.w, 0) >= 30) hi++;
      if (pts.filter((p) => p.v < 70).reduce((a, p) => a + p.w, 0) >= 15) lo++;
    }
    if (lo >= 2) out.push({ key: `baja-${name}`, kind: 'baja', text: `Bajaste de 70 en la ${name} en ${lo} de los últimos ${seen} días.`, count: lo, of: seen });
    if (hi >= 3) out.push({ key: `alta-${name}`, kind: 'alta', text: `Estuviste sobre 180 más de 30 min en la ${name} en ${hi} de los últimos ${seen} días.`, count: hi, of: seen });
  }
  const since = now - 14 * 24 * H;
  const bySlot = {};
  for (const m of meals) {
    if (ms(m.t) < since || !((m.carbs || 0) >= 10)) continue;
    const r = mealResponse(m, { cgm, meals, doses, now });
    if (!r || r.pending || r.stacked || r.grade !== 'roja') continue;
    const slot = slotOf(localParts(ms(m.t), tz).hour);
    (bySlot[slot] ||= []).push(r.rise);
  }
  for (const [slot, rises] of Object.entries(bySlot)) {
    if (rises.length >= 3) out.push({ key: `comida-${slot}`, kind: 'comida', text: `Tu ${slot} te subió mucho ${rises.length} veces en 14 días (en promedio +${Math.round(avg(rises))} mg/dL).`, count: rises.length });
  }
  const best = days.map((d) => ({ ...dayInRange(cgm, d, tz, grouped) })).filter((r) => r.minutes >= 18 * 60 && r.pct != null).sort((a, b) => b.pct - a.pct)[0];
  if (best) {
    const label = new Date(`${best.date}T12:00:00Z`).toLocaleDateString('es-CL', { weekday: 'long', timeZone: 'UTC' });
    out.push({ key: `mejor-${best.date}`, kind: 'mejor', text: `Tu mejor día de la semana fue el ${label}: ${best.pct}% en rango.`, date: best.date, pct: best.pct });
  }
  const order = { baja: 0, alta: 1, comida: 2, mejor: 3 };
  return out.sort((a, b) => order[a.kind] - order[b.kind]);
}

/** Qué avisar a la hora del resumen del día: meta lograda y patrones nuevos (cada patrón como máximo 1 vez por semana). */
export function dailyNotice({ cgm = [], meals = [], doses = [], now = Date.now(), tz = 'America/Santiago', prefs = {}, sent = {} }) {
  const lines = []; const keys = [];
  if (prefs.goalOn) {
    const t = goalDays({ cgm, goal: prefs.goalPct || 70, days: 7, now, tz });
    const today = t[0];
    if (today.enough && today.met) {
      let streak = 0; for (const d of t) { if (d.met) streak++; else break; }
      lines.push(`Lograste tu meta: ${today.pct}% en rango hoy (meta ${prefs.goalPct || 70}%)${streak >= 2 ? `, ${streak} días seguidos` : ''}.`);
    }
  }
  if (prefs.patternsOn) {
    const fresh = detectPatterns({ cgm, meals, doses, now, tz }).filter((p) => p.kind !== 'mejor' && !(sent[p.key] && now - sent[p.key] < 7 * 24 * H));
    for (const p of fresh.slice(0, 2)) { lines.push(p.text); keys.push(p.key); }
  }
  return { lines, keys };
}
