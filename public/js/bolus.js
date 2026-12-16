/**
 * Calculadora de bolo de GlucoIA. Módulo puro (sin DOM) para poder testearlo.
 *
 * Fórmula (estilo "Bolus Wizard"):
 *   bolo comida   = carbohidratos / ratio (g por U)
 *   corrección    = (glucosa − meta) / sensibilidad (mg/dL por U)
 *   - glucosa ≥ meta: la insulina activa (IOB) se descuenta SOLO de la corrección, sin bajar de 0
 *   - glucosa < meta: la corrección es negativa y reduce el bolo de comida
 *   modo ejercicio: reduce el total el % elegido (Riddell 2017)
 *   total         = max(0, …) redondeado HACIA ABAJO al paso del lápiz
 *   tope          = máximo de insulina rápida en 6 h − lo ya puesto en las últimas 6 h
 *
 * Es una sugerencia. Los parámetros deben venir de tu equipo tratante.
 */

export const INSULINS = {
  humalog: { name: 'Humalog (lispro)', peak: 75 },
  admelog: { name: 'Admelog (lispro)', peak: 75 },
  novorapid: { name: 'NovoRapid (aspart)', peak: 75 },
  apidra: { name: 'Apidra (glulisina)', peak: 75 },
  fiasp: { name: 'Fiasp (aspart rápida)', peak: 55 },
  lyumjev: { name: 'Lyumjev (lispro rápida)', peak: 55 },
};

export const DEFAULT_SETTINGS = {
  icr: null, // g de carbohidratos por 1 U
  isf: null, // mg/dL que baja 1 U
  target: 120, // mg/dL
  insulin: 'humalog',
  diaHours: 6, // curva larga para no contar de menos la insulina activa
  step: 1, // paso del lápiz (U)
  maxRapid6h: 20, // máximo de insulina rápida en 6 h
  basalName: '',
  hypoThreshold: 70,
  staleMinutes: 20,
};

export function peakFor(settings) {
  return INSULINS[settings.insulin]?.peak ?? 75;
}

export function validateSettings(s) {
  const errors = [];
  if (!(s.icr > 0)) errors.push('Ingresa tu ratio de carbohidratos (g por U).');
  if (!(s.isf > 0)) errors.push('Ingresa tu sensibilidad (mg/dL por U).');
  if (!(s.target >= 80 && s.target <= 180)) errors.push('La meta de glucosa debe estar entre 80 y 180 mg/dL.');
  if (!INSULINS[s.insulin]) errors.push('Elige tu insulina rápida.');
  if (!(s.diaHours >= 3 && s.diaHours <= 8)) errors.push('La duración de la insulina debe estar entre 3 y 8 h.');
  if (!(s.step > 0)) errors.push('Indica de a cuánto marca tu lápiz.');
  if (!(s.maxRapid6h > 0)) errors.push('Ingresa el máximo de rápida en 6 h.');
  return errors;
}

/**
 * Fracción de insulina que sigue activa t minutos después de la dosis.
 * Modelo exponencial de Loop/OpenAPS (td = duración, tp = pico).
 */
export function iobFraction(tMin, diaHours, peakMinutes) {
  const td = diaHours * 60;
  const tp = Math.min(peakMinutes, td / 2 - 1);
  if (tMin <= 0) return 1;
  if (tMin >= td) return 0;
  const tau = (tp * (1 - tp / td)) / (1 - (2 * tp) / td);
  const a = (2 * tau) / td;
  const S = 1 / (1 - a + (1 + a) * Math.exp(-td / tau));
  const f = 1 - S * (1 - a) * ((tMin ** 2 / (tau * td * (1 - a)) - tMin / tau - 1) * Math.exp(-tMin / tau) + 1);
  return Math.min(1, Math.max(0, f));
}

const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());

/** doses: [{ t, units, kind: 'rapid' | 'basal' }] — solo cuenta la rápida */
export function insulinOnBoard(doses, now, settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const nowMs = ms(now);
  let iob = 0;
  for (const d of doses || []) {
    if (d.kind && d.kind !== 'rapid') continue;
    const mins = (nowMs - ms(d.t)) / 60000;
    if (mins < 0) continue;
    iob += (Number(d.units) || 0) * iobFraction(mins, s.diaHours, peakFor(s));
  }
  return Math.round(iob * 100) / 100;
}

export function rapidInLast(doses, now, hours = 6) {
  const nowMs = ms(now);
  return (doses || [])
    .filter((d) => (!d.kind || d.kind === 'rapid'))
    .filter((d) => { const m = (nowMs - ms(d.t)) / 60000; return m >= 0 && m < hours * 60; })
    .reduce((a, d) => a + (Number(d.units) || 0), 0);
}

const r2 = (x) => Math.round(x * 100) / 100;

/**
 * @param {object} p
 * @param {number} p.carbs           g de carbohidratos
 * @param {number|null} p.bg         glucosa mg/dL (null si no hay)
 * @param {number} [p.bgAgeMin]      antigüedad de la lectura
 * @param {string|null} [p.trend]    falling_fast | falling | stable | rising | rising_fast
 * @param {number} [p.iob]           insulina activa (U)
 * @param {number} [p.rapid6h]       insulina rápida puesta en las últimas 6 h (U)
 * @param {number} [p.exercisePct]   reducción por modo ejercicio (0–100)
 * @param {object} p.settings
 */
export function calcBolus({ carbs, bg = null, bgAgeMin = 0, trend = null, iob = 0, rapid6h = 0, exercisePct = 0, settings }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const out = {
    blocked: false, reason: '', warnings: [],
    carbBolus: 0, correction: 0, iobUsed: 0, exerciseCut: 0,
    raw: 0, suggested: 0, capped: false, allowed6h: null,
  };

  const errors = validateSettings(s);
  if (errors.length) { out.blocked = true; out.reason = errors.join(' '); return out; }
  if (!(carbs >= 0)) { out.blocked = true; out.reason = 'Cantidad de carbohidratos inválida.'; return out; }

  if (bg != null && bg < s.hypoThreshold) {
    out.blocked = true;
    out.reason = bg < 54
      ? `Glucosa ${bg} mg/dL: hipoglucemia nivel 2. Trátala ahora según tu plan y vuelve a medir. No se calcula bolo.`
      : `Glucosa ${bg} mg/dL: hipoglucemia. Trátala primero según tu plan y vuelve a medir antes de cualquier bolo.`;
    return out;
  }

  const stale = bg != null && bgAgeMin > s.staleMinutes;
  const useBg = bg != null && !stale;
  if (bg == null) out.warnings.push('Sin lectura de glucosa: se calcula solo el bolo de comida.');
  if (stale) out.warnings.push(`La lectura tiene ${Math.round(bgAgeMin)} min: no se usa para corregir. Verifica tu glucosa.`);

  out.carbBolus = r2(carbs / s.icr);

  if (useBg) {
    const corr = (bg - s.target) / s.isf;
    if (corr >= 0) {
      out.iobUsed = r2(Math.min(iob, corr));
      out.correction = r2(Math.max(0, corr - iob));
    } else {
      out.correction = r2(corr);
    }
    if (trend === 'falling_fast') out.warnings.push('Glucosa bajando rápido: considera esperar o reducir la dosis.');
    else if (trend === 'falling' && bg < 120) out.warnings.push('Glucosa bajando y cerca del rango bajo: considera reducir la dosis.');
    if (trend === 'rising_fast') out.warnings.push('Glucosa subiendo rápido.');
  }

  if (iob > 0 && (!useBg || bg < s.target)) {
    out.warnings.push(`Tienes ${String(Math.round(iob * 10) / 10).replace('.', ',')} U de insulina activa que no se descontaron del bolo de comida.`);
  }

  let total = Math.max(0, out.carbBolus + out.correction);
  const pct = Math.min(100, Math.max(0, Number(exercisePct) || 0));
  if (pct > 0 && total > 0) {
    out.exerciseCut = r2(total * pct / 100);
    total -= out.exerciseCut;
    out.warnings.push(`Modo ejercicio: dosis reducida un ${pct}%.`);
  }
  out.raw = r2(total);

  let suggested = Math.floor(out.raw / s.step + 1e-9) * s.step;
  const allowed = Math.max(0, s.maxRapid6h - (Number(rapid6h) || 0));
  out.allowed6h = r2(allowed);
  if (suggested > allowed) {
    suggested = Math.floor(allowed / s.step + 1e-9) * s.step;
    out.capped = true;
    out.warnings.push(`Llevas ${r2(rapid6h)} U de rápida en 6 h; tu máximo es ${s.maxRapid6h} U. La sugerencia quedó limitada a ${r2(suggested)} U (el cálculo daba ${out.raw} U).`);
  }
  out.suggested = r2(suggested);
  return out;
}

/* ---------- Métricas de glucosa ---------- */

/** Tiempo en rangos (Battelino 2019). points: [{t, v}] */
export function timeInRanges(points) {
  const n = points.length;
  if (!n) return null;
  const c = { vlow: 0, low: 0, inRange: 0, high: 0, vhigh: 0 };
  for (const { v } of points) {
    if (v < 54) c.vlow++;
    else if (v < 70) c.low++;
    else if (v <= 180) c.inRange++;
    else if (v <= 250) c.high++;
    else c.vhigh++;
  }
  const pct = (k) => Math.round((c[k] / n) * 1000) / 10;
  return { vlow: pct('vlow'), low: pct('low'), inRange: pct('inRange'), high: pct('high'), vhigh: pct('vhigh') };
}

/** GMI (Bergenstal 2018): 3.31 + 0.02392 × promedio mg/dL */
export function gmi(meanMgdl) {
  return Math.round((3.31 + 0.02392 * meanMgdl) * 10) / 10;
}

/**
 * Cobertura: fracción del período con lecturas (asume 1 lectura cada `intervalMin`).
 */
export function coverage(points, days, intervalMin = 15, now = Date.now()) {
  const from = ms(now) - days * 86400000;
  const n = points.filter((p) => ms(p.t) >= from).length;
  return Math.min(1, n / ((days * 1440) / intervalMin));
}

export function daysWithData(points) {
  return new Set(points.map((p) => new Date(p.t).toDateString())).size;
}
