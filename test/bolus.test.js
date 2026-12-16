import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcBolus, iobFraction, insulinOnBoard, rapidInLast, timeInRanges, gmi } from '../public/js/bolus.js';
import { parseLibreTimestamp } from '../lib/librelinkup.js';
import { withTotals } from '../lib/nutrition.js';

const S = { icr: 10, isf: 50, target: 110, insulin: 'humalog', diaHours: 4, step: 0.5, maxRapid6h: 15 };

test('curva IOB: 1 al inicio, 0 al final, decreciente', () => {
  assert.equal(iobFraction(0, 4, 75), 1);
  assert.equal(iobFraction(240, 4, 75), 0);
  let prev = 1;
  for (let t = 5; t < 240; t += 5) {
    const f = iobFraction(t, 4, 75);
    assert.ok(f <= prev + 1e-12, `no decreciente en t=${t}`);
    assert.ok(f >= 0 && f <= 1);
    prev = f;
  }
  const mid = iobFraction(120, 4, 75);
  assert.ok(mid > 0.25 && mid < 0.6, `IOB a 2h fuera de rango: ${mid}`);
});

test('IOB suma dosis e ignora futuras y vencidas', () => {
  const now = Date.parse('2026-12-16T20:00:00Z');
  const doses = [
    { t: '2026-12-16T20:00:00Z', units: 4 },
    { t: '2026-12-16T10:00:00Z', units: 10 },
    { t: '2026-12-16T21:00:00Z', units: 3 },
  ];
  assert.equal(insulinOnBoard(doses, now, S), 4);
});

test('solo comida, glucosa en objetivo', () => {
  const r = calcBolus({ carbs: 60, bg: 110, settings: S });
  assert.equal(r.blocked, false);
  assert.equal(r.carbBolus, 6);
  assert.equal(r.correction, 0);
  assert.equal(r.suggested, 6);
});

test('corrección positiva menos IOB', () => {
  const r = calcBolus({ carbs: 45, bg: 210, iob: 0.5, settings: S });
  // comida 4.5, corrección 2 − 0.5 = 1.5 → 6.0
  assert.equal(r.carbBolus, 4.5);
  assert.equal(r.correction, 1.5);
  assert.equal(r.suggested, 6);
});

test('IOB mayor que la corrección no resta del bolo de comida', () => {
  const r = calcBolus({ carbs: 30, bg: 160, iob: 3, settings: S });
  assert.equal(r.correction, 0);
  assert.equal(r.suggested, 3);
});

test('glucosa bajo objetivo reduce el bolo', () => {
  const r = calcBolus({ carbs: 40, bg: 85, settings: S });
  // 4 − 0.5 = 3.5
  assert.equal(r.suggested, 3.5);
});

test('redondea hacia abajo al paso', () => {
  const r = calcBolus({ carbs: 47, bg: null, settings: S });
  assert.equal(r.raw, 4.7);
  assert.equal(r.suggested, 4.5);
  assert.ok(r.warnings.some((w) => w.includes('Sin lectura')));
});

test('hipoglucemia bloquea', () => {
  const r = calcBolus({ carbs: 60, bg: 62, settings: S });
  assert.equal(r.blocked, true);
  assert.equal(r.suggested, 0);
});

test('lectura antigua no corrige', () => {
  const r = calcBolus({ carbs: 20, bg: 300, bgAgeMin: 45, settings: S });
  assert.equal(r.correction, 0);
  assert.equal(r.suggested, 2);
});

test('tope de rápida en 6 h', () => {
  const r = calcBolus({ carbs: 300, bg: 110, settings: S });
  assert.equal(r.capped, true);
  assert.equal(r.suggested, 15);
  const r2 = calcBolus({ carbs: 100, bg: 110, rapid6h: 12, settings: S });
  assert.equal(r2.capped, true);
  assert.equal(r2.suggested, 3);
});

test('modo ejercicio reduce el total', () => {
  const r = calcBolus({ carbs: 60, bg: 160, exercisePct: 50, settings: S });
  // comida 6 + corrección 1 = 7 → −50% = 3.5
  assert.equal(r.raw, 3.5);
  assert.equal(r.suggested, 3.5);
});

test('basal no cuenta como insulina activa ni en el tope', () => {
  const now = Date.parse('2026-12-16T20:00:00Z');
  const doses = [
    { t: '2026-12-16T19:00:00Z', units: 20, kind: 'basal' },
    { t: '2026-12-16T19:00:00Z', units: 4, kind: 'rapid' },
  ];
  assert.equal(rapidInLast(doses, now, 6), 4);
  const iob = insulinOnBoard(doses, now, S);
  assert.ok(iob > 0 && iob < 4);
});

test('hipoglucemia nivel 2', () => {
  const r = calcBolus({ carbs: 30, bg: 50, settings: S });
  assert.equal(r.blocked, true);
  assert.match(r.reason, /nivel 2/);
});

test('tiempo en rango y GMI', () => {
  const pts = [50, 65, 100, 150, 200, 300, 120, 110, 90, 170].map((v, i) => ({ t: i, v }));
  const t = timeInRanges(pts);
  assert.equal(t.inRange, 60);
  assert.equal(t.vlow, 10);
  assert.equal(gmi(154), 7);
});

test('sin ratio configurado bloquea', () => {
  const r = calcBolus({ carbs: 30, bg: 120, settings: { ...S, icr: null } });
  assert.equal(r.blocked, true);
});

test('nunca negativo', () => {
  const r = calcBolus({ carbs: 0, bg: 75, settings: S });
  assert.equal(r.suggested, 0);
});

test('timestamps de LibreLinkUp', () => {
  assert.equal(parseLibreTimestamp('12/16/2026 7:05:00 PM').toISOString(), '2026-12-16T19:05:00.000Z');
  assert.equal(parseLibreTimestamp('1/2/2026 12:30:00 AM').toISOString(), '2026-01-02T00:30:00.000Z');
  assert.equal(parseLibreTimestamp('1/2/2026 12:30:00 PM').toISOString(), '2026-01-02T12:30:00.000Z');
  assert.equal(parseLibreTimestamp('basura'), null);
});

test('totales nutricionales cuadran con los ítems', () => {
  const e = withTotals({ items: [
    { nombre: 'a', carbohidratos_g: 10.04, fibra_g: 1, proteinas_g: 2, grasas_g: 3, kcal: 100.4, gramos: 50 },
    { nombre: 'b', carbohidratos_g: 20, fibra_g: 0, proteinas_g: 1, grasas_g: 0, kcal: 80, gramos: 30 },
  ] });
  assert.equal(e.total.carbohidratos_g, 30);
  assert.equal(e.total.kcal, 180);
});
