import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mealResponse, rankMeals } from '../public/js/patterns.js';

const T0 = Date.UTC(2026, 11, 30, 16, 0);
const MIN = 60000;
const curve = (f, from = -30, to = 240) => { const out = []; for (let m = from; m <= to; m += 5) out.push({ t: new Date(T0 + m * MIN).toISOString(), v: Math.round(f(m)) }); return out; };
const meal = { id: 'a', t: new Date(T0).toISOString(), carbs: 60 };

test('comida que sube poco: verde, con antes, 2 h, 3 h y pico', () => {
  const cgm = curve((m) => (m < 0 ? 110 : 110 + 40 * Math.sin(Math.min(m, 180) / 180 * Math.PI)));
  const r = mealResponse(meal, { cgm, now: T0 + 5 * 3600000 });
  assert.equal(r.pre, 110); assert.equal(r.grade, 'verde');
  assert.ok(r.rise >= 38 && r.rise <= 40);
  assert.ok(r.peakMin >= 85 && r.peakMin <= 95);
  assert.ok(r.at2 > 110 && r.at3 === 110);
  assert.equal(r.points[0].min, -10);
});

test('sobre 180 a las 2 h: roja', () => {
  const cgm = curve((m) => (m < 0 ? 140 : 140 + Math.min(m, 120) * 0.5));
  assert.equal(mealResponse(meal, { cgm, now: T0 + 4 * 3600000 }).grade, 'roja');
});

test('subida de 60 sin pasar 180: amarilla', () => {
  const cgm = curve((m) => (m < 0 ? 100 : 100 + Math.min(m, 60)));
  assert.equal(mealResponse(meal, { cgm, now: T0 + 4 * 3600000 }).grade, 'amarilla');
});

test('antes de 2 h queda pendiente, sin nota', () => {
  const cgm = curve((m) => 120, -30, 60);
  const r = mealResponse(meal, { cgm, now: T0 + 70 * MIN });
  assert.equal(r.pending, true); assert.equal(r.grade, null); assert.equal(r.minutesLeft, 50);
});

test('sin datos del sensor no hay respuesta', () => {
  assert.equal(mealResponse(meal, { cgm: [], now: T0 + 5 * 3600000 }), null);
});

test('otra comida encima marca la respuesta como mezclada y detecta bajas', () => {
  const cgm = curve((m) => (m < 120 ? 120 : 65));
  const r = mealResponse(meal, { cgm, meals: [meal, { id: 'b', t: new Date(T0 + 60 * MIN).toISOString(), carbs: 30 }], now: T0 + 5 * 3600000 });
  assert.equal(r.stacked, true); assert.equal(r.low, true);
});

test('ranking: las que más y menos suben, sin repetir', () => {
  const row = (name, rise) => ({ name, res: { pending: false, stacked: false, rise } });
  const r = rankMeals([row('a', 90), row('b', 20), row('c', 60), row('d', 40)], 2);
  assert.deepEqual(r.worst.map((x) => x.name), ['a', 'c']);
  assert.deepEqual(r.best.map((x) => x.name), ['b', 'd']);
});

import { localParts } from '../public/js/forecast.js';
test('el historial desordenado da el mismo resultado (índice ordenado)', () => {
  const cgm = curve((m) => (m < 0 ? 100 : 100 + Math.min(m, 60)));
  const shuffled = [...cgm].reverse();
  assert.deepEqual(mealResponse(meal, { cgm: shuffled, now: T0 + 4 * 3600000 }), mealResponse(meal, { cgm, now: T0 + 4 * 3600000 }));
});
test('localParts con caché entrega copias correctas', () => {
  const a = localParts(T0, 'America/Santiago'); a.hour = 99;
  assert.deepEqual(localParts(T0, 'America/Santiago'), { date: '2026-12-30', hour: 13, minute: 0 });
});
