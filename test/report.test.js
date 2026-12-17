import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, regularize, hypoEpisodes, percentile } from '../public/js/report.js';

const NOW = Date.parse('2026-12-17T02:00:00Z');
const H = 3600000;

function series(days, fn) {
  const out = [];
  for (let t = NOW - days * 24 * H; t < NOW; t += 5 * 60000) out.push({ t: new Date(t).toISOString(), v: fn(t) });
  return out;
}

test('regulariza a una lectura cada 15 min', () => {
  const r = regularize(series(1, () => 100), NOW - 24 * H, NOW);
  assert.equal(r.length, 96);
});

test('percentiles', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentile([10, 20], 0.25), 12.5);
});

test('métricas de 14 días con glucosa constante en rango', () => {
  const r = buildReport({ cgm: series(14, () => 140), days: 14, now: NOW });
  assert.equal(r.mean, 140);
  assert.equal(r.ranges.inRange, 100);
  assert.equal(r.sensorUse, 100);
  assert.equal(r.gmiValid, true);
  assert.equal(r.gmi, 6.7);
  assert.equal(r.cv, 0);
  assert.equal(r.daily.length, 14);
  assert.equal(r.agp[3].p50, 140);
});

test('rangos suman 100 y CV', () => {
  let i = 0;
  const vals = [50, 65, 100, 150, 200, 300];
  const r = buildReport({ cgm: series(7, () => vals[(i++) % 6]), days: 7, now: NOW });
  const s = Object.values(r.ranges).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(s - 100) < 0.5, String(s));
  assert.ok(r.cv > 36);
  assert.equal(r.gmiValid, false);
});

test('episodios de hipoglucemia y nocturnos', () => {
  const pts = [];
  const t0 = Date.parse('2026-12-16T06:00:00Z'); // 03:00 Santiago
  for (let k = 0; k < 12; k++) pts.push({ t: t0 + k * 15 * 60000, v: k >= 3 && k < 6 ? 60 : 120 });
  const eps = hypoEpisodes(pts);
  assert.equal(eps.length, 1);
  assert.equal(eps[0].minutes, 45);
  assert.equal(eps[0].min, 60);
  const r = buildReport({ cgm: pts.map((p) => ({ ...p, t: new Date(p.t).toISOString() })), days: 2, now: NOW });
  assert.equal(r.hypos.night, 1);
});

test('insulina y comidas por día', () => {
  const r = buildReport({
    cgm: series(2, () => 120), days: 2, now: NOW,
    doses: [{ t: new Date(NOW - 5 * H).toISOString(), units: 6, kind: 'rapid' }, { t: new Date(NOW - 4 * H).toISOString(), units: 20, kind: 'basal' }],
    meals: [{ t: new Date(NOW - 5 * H).toISOString(), carbs: 60, prot: 20, fat: 10, fiber: 5, kcal: 410, ig: 60, cg: 33 }],
  });
  assert.equal(r.insulin.rapidPerDay, 6);
  assert.equal(r.insulin.basalPerDay, 20);
  assert.equal(r.food.carbsPerDay, 60);
  assert.equal(r.food.daysLogged, 1);
});
