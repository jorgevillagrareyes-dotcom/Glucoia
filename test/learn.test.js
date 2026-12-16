import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshot, resolveNight, fitModel, personalize, mergeNights, MIN_NIGHTS } from '../public/js/learn.js';

const H = 3600000;
const T0 = Date.parse('2026-12-01T02:00:00Z'); // 23:00 Santiago

/** Crea una noche: pronóstico plano en `bg`; la realidad baja `drift` mg/dL por hora (+ ruido). */
function night(i, { bg = 140, drift = -8, noise = 0, hypo = false } = {}) {
  const t0 = T0 + i * 24 * H;
  const rulesPoints = [];
  for (let k = 0; k <= 480; k += 10) rulesPoints.push({ t: t0 + k * 60000, v: bg });
  const cgm = [];
  for (let k = 0; k <= 490; k += 15) {
    const n = noise ? Math.sin(i * 7 + k) * noise : 0;
    let v = bg + (drift * k) / 60 + n;
    if (hypo && k >= 240 && k <= 300) v = 60;
    cgm.push({ t: new Date(t0 + k * 60000).toISOString(), v: Math.round(v) });
  }
  const date = new Date(t0 - 3 * H).toISOString().slice(0, 10);
  const snap = snapshot({ date, t0, bg, rulesPoints, level: 'bajo' });
  return { snap, cgm, t0 };
}

test('una noche se resuelve solo después de 8 h', () => {
  const { snap, cgm, t0 } = night(0);
  assert.equal(resolveNight(snap, cgm, t0 + 5 * H).resolved, false);
  const r = resolveNight(snap, cgm, t0 + 9 * H);
  assert.equal(r.resolved, true);
  assert.equal(r.valid, true);
  assert.equal(r.actual[0], 132);
  assert.equal(r.actual[7], 76);
  assert.equal(r.hypo, false);
});

test('detecta la baja de la noche', () => {
  const { snap, cgm, t0 } = night(0, { hypo: true });
  const r = resolveNight(snap, cgm, t0 + 9 * H);
  assert.equal(r.hypo, true);
  assert.ok(r.below70 >= 60);
});

test('noche sin datos suficientes no se usa', () => {
  const { snap, t0 } = night(0);
  const r = resolveNight(snap, [], t0 + 9 * H);
  assert.equal(r.valid, false);
  assert.equal(fitModel([r]).n, 0);
});

test('con pocas noches el modelo no se activa', () => {
  const recs = [0, 1, 2].map((i) => { const n = night(i); return resolveNight(n.snap, n.cgm, n.t0 + 9 * H); });
  const m = fitModel(recs);
  assert.equal(m.n, 3);
  assert.equal(m.active, false);
});

test('aprende tu bajada nocturna y se activa porque mejora a las reglas', () => {
  const recs = [];
  for (let i = 0; i < 14; i++) { const n = night(i, { drift: -8, noise: 6 }); recs.push(resolveNight(n.snap, n.cgm, n.t0 + 9 * H)); }
  const m = fitModel(recs);
  assert.equal(m.n, 14);
  assert.equal(m.active, true);
  assert.ok(m.maePersonal < m.maeRules, `${m.maePersonal} vs ${m.maeRules}`);
  // A las 8 h la realidad está 64 mg/dL bajo el pronóstico; con encogimiento 14/(14+4) ≈ 0,78.
  assert.ok(m.corr[7] < -40 && m.corr[7] > -64, String(m.corr[7]));
});

test('si las reglas ya aciertan, el modelo personal no se activa', () => {
  const recs = [];
  for (let i = 0; i < 14; i++) { const n = night(i, { drift: 0, noise: 10 }); recs.push(resolveNight(n.snap, n.cgm, n.t0 + 9 * H)); }
  const m = fitModel(recs);
  assert.equal(m.active, false);
});

test('personaliza el pronóstico y da probabilidad de baja', () => {
  const recs = [];
  for (let i = 0; i < 14; i++) { const n = night(i, { drift: -8, noise: 6 }); recs.push(resolveNight(n.snap, n.cgm, n.t0 + 9 * H)); }
  const m = fitModel(recs);
  const t0 = T0 + 30 * 24 * H;
  const pts = []; for (let k = 0; k <= 480; k += 10) pts.push({ t: t0 + k * 60000, v: 120 });
  const p = personalize(pts, t0, m);
  assert.ok(p.points[p.points.length - 1].v < 80);
  assert.ok(p.prob > 0.3, String(p.prob));
  const safe = personalize(pts.map((x) => ({ ...x, v: 220 })), t0, m);
  assert.ok(safe.prob < 0.05, String(safe.prob));
  assert.equal(personalize(pts, t0, { ...m, active: false }).prob, null);
});

test('cuenta bajas detectadas y falsas alarmas', () => {
  const recs = [];
  for (let i = 0; i < 8; i++) {
    const n = night(i, { hypo: i % 4 === 0 });
    n.snap.level = i === 0 ? 'alto' : i === 1 ? 'alto' : 'bajo';
    recs.push(resolveNight(n.snap, n.cgm, n.t0 + 9 * H));
  }
  const m = fitModel(recs);
  assert.equal(m.hypoNights, 2);
  assert.equal(m.caught, 1);
  assert.equal(m.falseHigh, 1);
});

test('fusión de noches prefiere las resueltas', () => {
  const a = { date: '2026-12-01', t0: 1, resolved: false };
  const b = { date: '2026-12-01', t0: 1, resolved: true };
  assert.equal(mergeNights([a], [b])[0].resolved, true);
  assert.equal(mergeNights([b], [a])[0].resolved, true);
  assert.equal(MIN_NIGHTS, 7);
});
