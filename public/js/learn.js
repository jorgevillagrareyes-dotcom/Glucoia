/**
 * Modelo personal de «Tu noche». Aprende SOLO de tus noches.
 *
 * 1. Cada noche se guarda el pronóstico de reglas hora por hora (h = 1…8).
 * 2. En la mañana se compara con lo que marcó tu sensor → error por hora.
 * 3. El modelo es: corrección(h) = promedio de tus errores a esa hora, encogido
 *    hacia 0 cuando hay pocas noches; dispersión(h) = cuánto varían tus errores.
 * 4. Probabilidad de baja = P(glucosa < 70) en la hora más baja, asumiendo error normal.
 * 5. Se activa solo con ≥ 7 noches Y si, validado dejando cada noche fuera
 *    (leave-one-out), se equivoca menos que las reglas solas.
 *
 * Solo cambia la predicción nocturna. Nunca cambia el cálculo de dosis.
 */

const H = 3600000;
export const HOURS = [1, 2, 3, 4, 5, 6, 7, 8];
export const MIN_NIGHTS = 7;
const SHRINK = 4; // noches "virtuales" que empujan la corrección hacia 0
const priorSd = (h) => 15 + 7 * h; // mg/dL, la incertidumbre crece con la hora

const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());

function nearest(points, t, tolMin) {
  let best = null; let bd = Infinity;
  for (const p of points) {
    const d = Math.abs(ms(p.t) - t);
    if (d < bd) { bd = d; best = p; }
  }
  return best && bd <= tolMin * 60000 ? best.v : null;
}

/** Guarda el pronóstico de reglas de esta noche (puntos cada 5–10 min desde t0). */
export function snapshot({ date, t0, bg, rulesPoints, level, prob = null, personal = false }) {
  return {
    date, t0: ms(t0), bg,
    pred: HOURS.map((h) => nearest(rulesPoints, ms(t0) + h * H, 10)),
    level, prob, personal, resolved: false,
  };
}

/** Completa la noche con lo que marcó el sensor, si ya pasaron las 8 h. */
export function resolveNight(rec, cgm, now = Date.now()) {
  if (rec.resolved || ms(now) < rec.t0 + 8 * H + 15 * 60000) return rec;
  const actual = HOURS.map((h) => nearest(cgm, rec.t0 + h * H, 15));
  const win = cgm.filter((p) => ms(p.t) > rec.t0 && ms(p.t) <= rec.t0 + 8 * H).sort((a, b) => ms(a.t) - ms(b.t));
  const valid = actual.filter((v) => v != null).length >= 6 && win.length >= 16;
  let below70 = 0;
  for (let i = 0; i < win.length; i++) {
    if (win[i].v < 70) below70 += i + 1 < win.length ? Math.min(20, (ms(win[i + 1].t) - ms(win[i].t)) / 60000) : 5;
  }
  const min = win.length ? Math.min(...win.map((p) => p.v)) : null;
  return { ...rec, resolved: true, valid, actual, min, below70: Math.round(below70), hypo: below70 >= 15 };
}

function fitCore(recs) {
  const corr = []; const sd = []; const m = [];
  HOURS.forEach((h, i) => {
    const res = recs.map((r) => (r.actual[i] != null && r.pred[i] != null ? r.actual[i] - r.pred[i] : null)).filter((x) => x != null);
    const n = res.length;
    const c = res.reduce((a, b) => a + b, 0) / (n + SHRINK);
    const ss = res.reduce((a, b) => a + (b - c) ** 2, 0);
    corr.push(c);
    sd.push(Math.sqrt((ss + SHRINK * priorSd(h) ** 2) / (n + SHRINK)));
    m.push(n);
  });
  return { corr, sd, m };
}

function mae(pairs) { return pairs.length ? pairs.reduce((a, [p, y]) => a + Math.abs(p - y), 0) / pairs.length : null; }

export function fitModel(records) {
  const recs = (records || []).filter((r) => r.resolved && r.valid);
  const n = recs.length;
  const core = fitCore(recs);
  // Validación honesta: cada noche se predice con un modelo que no la vio.
  const rulesPairs = []; const persPairs = [];
  if (n >= 3) {
    recs.forEach((r, k) => {
      const others = fitCore(recs.filter((_, j) => j !== k));
      HOURS.forEach((_, i) => {
        if (r.actual[i] == null || r.pred[i] == null) return;
        rulesPairs.push([r.pred[i], r.actual[i]]);
        persPairs.push([r.pred[i] + others.corr[i], r.actual[i]]);
      });
    });
  }
  const maeRules = mae(rulesPairs);
  const maePersonal = mae(persPairs);
  const active = n >= MIN_NIGHTS && maePersonal != null && maePersonal < maeRules;
  const hypoNights = recs.filter((r) => r.hypo);
  return {
    n, active, corr: core.corr.map((x) => Math.round(x * 10) / 10), sd: core.sd.map((x) => Math.round(x * 10) / 10),
    maeRules: maeRules == null ? null : Math.round(maeRules), maePersonal: maePersonal == null ? null : Math.round(maePersonal),
    hypoNights: hypoNights.length,
    caught: hypoNights.filter((r) => r.level === 'alto' || r.level === 'medio').length,
    falseHigh: recs.filter((r) => !r.hypo && r.level === 'alto').length,
  };
}

function normCdf(z) {
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Aplica tu corrección personal a un pronóstico y estima la probabilidad de bajar de 70. */
export function personalize(points, t0, model, threshold = 70) {
  if (!model?.active || !points?.length) return { points, prob: null };
  const corrAt = (t) => {
    const x = (ms(t) - ms(t0)) / H;
    if (x <= 0) return 0;
    if (x >= 8) return model.corr[7];
    const i = Math.floor(x); const f = x - i;
    const a = i === 0 ? 0 : model.corr[i - 1]; const b = model.corr[i];
    return a + (b - a) * f;
  };
  const adj = points.map((p) => ({ t: p.t, v: Math.max(39, Math.min(400, Math.round(p.v + corrAt(p.t)))) }));
  let prob = 0;
  HOURS.forEach((h, i) => {
    const v = nearest(adj, ms(t0) + h * H, 10);
    if (v == null) return;
    prob = Math.max(prob, normCdf((threshold - v) / model.sd[i]));
  });
  return { points: adj, prob: Math.round(prob * 100) / 100 };
}

/** Une registros de noches por fecha (prefiere los ya resueltos). */
export function mergeNights(a = [], b = []) {
  const by = new Map();
  for (const r of [...a, ...b]) {
    const cur = by.get(r.date);
    if (!cur || (!cur.resolved && r.resolved)) by.set(r.date, r); // a igual estado gana el primero (servidor)
  }
  return [...by.values()].sort((x, y) => x.date.localeCompare(y.date)).slice(-180);
}
