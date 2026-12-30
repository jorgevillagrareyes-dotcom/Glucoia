import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, nightRisk, nightSummary, carbAbsorbed, recentSlope, hypoInLast24h, localParts } from '../public/js/forecast.js';
import { decideAlerts } from '../lib/alerts.js';

const S = { icr: 10, isf: 50, target: 110, insulin: 'humalog', diaHours: 5, step: 1, maxRapid6h: 20 };
const NOW = Date.parse('2026-12-17T02:00:00Z'); // 23:00 en Santiago (UTC−3)
const ago = (min) => new Date(NOW - min * 60000).toISOString();

test('sin insulina ni carbos ni tendencia: plano', () => {
  const f = forecast({ bg: 140, now: NOW, settings: S });
  assert.ok(f.points.every((p) => p.v === 140));
});

test('2 U activas recién puestas bajan ~100 mg/dL al terminar su acción', () => {
  const f = forecast({ bg: 200, now: NOW, settings: S, doses: [{ t: ago(0), units: 2, kind: 'rapid' }], horizonMin: 360 });
  const last = f.points[f.points.length - 1].v;
  assert.ok(Math.abs(last - 100) <= 2, `final ${last}`);
  assert.equal(f.min.v, last);
});

test('basal no afecta el pronóstico', () => {
  const f = forecast({ bg: 150, now: NOW, settings: S, doses: [{ t: ago(10), units: 20, kind: 'basal' }] });
  assert.ok(f.points.every((p) => p.v === 150));
});

test('carbos sin insulina suben glucosa (ISF/ICR × g)', () => {
  const f = forecast({ bg: 120, now: NOW, settings: S, meals: [{ t: ago(0), carbs: 30, absorption: 'media' }] });
  assert.equal(f.points[f.points.length - 1].v, 270);
  assert.equal(carbAbsorbed(5, 180), 0);
  assert.equal(carbAbsorbed(190, 180), 1);
});

test('comida con su bolo exacto termina cerca de donde empezó', () => {
  const f = forecast({ bg: 120, now: NOW, settings: S, meals: [{ t: ago(0), carbs: 50, absorption: 'media' }], doses: [{ t: ago(0), units: 5, kind: 'rapid' }] });
  assert.ok(Math.abs(f.points[f.points.length - 1].v - 120) <= 2);
});

test('inercia: pendiente se calcula y se apaga', () => {
  const cgm = [0, 5, 10, 15, 20].map((m) => ({ t: ago(m), v: 150 - (20 - m) * 2 }));
  // valores suben con el tiempo → 150 en ago(0)... revisa signo
  const s = recentSlope(cgm.map((p) => ({ ...p })), NOW);
  assert.ok(Math.abs(Math.abs(s) - 2) < 0.01);
  const f = forecast({ bg: 110, now: NOW, cgm: [0, 5, 10, 15, 20].map((m) => ({ t: ago(m), v: 110 + m * 2 })), settings: S });
  // bajando 2 mg/dL/min → pierde 30 mg/dL y se estabiliza
  assert.equal(f.points[f.points.length - 1].v, 80);
});

test('hora local de Santiago', () => {
  const lp = localParts(NOW);
  assert.equal(lp.hour, 23);
  assert.equal(lp.date, '2026-12-16');
});

test('resumen de noche y bajas en 24 h', () => {
  const cgm = [];
  const start = Date.parse('2026-12-16T03:00:00Z'); // 00:00 local
  for (let i = 0; i < 7 * 12; i++) cgm.push({ t: new Date(start + i * 5 * 60000).toISOString(), v: i >= 30 && i < 36 ? 62 : 120 });
  const n = nightSummary(cgm, '2026-12-16');
  assert.equal(n.min, 62);
  assert.equal(n.below70, 30);
  assert.equal(n.hypo, true);
  assert.equal(hypoInLast24h(cgm, NOW), true);
});

test('Tu noche: riesgo bajo con glucosa estable y sin factores', () => {
  const r = nightRisk({ bg: { t: ago(2), v: 150 }, now: NOW, settings: S });
  assert.equal(r.level, 'bajo');
});

test('Tu noche: insulina tardía + glucosa límite → riesgo alto', () => {
  const r = nightRisk({ bg: { t: ago(2), v: 140 }, now: NOW, settings: S, doses: [{ t: ago(30), units: 1.5, kind: 'rapid' }] });
  assert.equal(r.level, 'alto');
  assert.ok(r.predMin < 90);
});

test('Tu noche: ejercicio sube un nivel', () => {
  const r = nightRisk({ bg: { t: ago(2), v: 150 }, now: NOW, settings: S, flags: { exercise: true } });
  assert.equal(r.level, 'medio');
});

test('Tu noche: sin lectura reciente', () => {
  assert.equal(nightRisk({ bg: { t: ago(90), v: 150 }, now: NOW, settings: S }).level, 'sin-datos');
});

/* ---------- Alertas ---------- */

const P = { low: 70, high: 250, lowOn: true, highOn: true, predictOn: true, lossOn: true };

test('alerta urgente bajo 54 y repetición cada 15 min', () => {
  const a = decideAlerts({ now: NOW, current: { t: ago(1), v: 50 }, predMin30: 45, prefs: P, last: {} });
  assert.equal(a[0].type, 'urgent');
  const b = decideAlerts({ now: NOW, current: { t: ago(1), v: 50 }, predMin30: 45, prefs: P, last: { urgent: NOW - 5 * 60000 } });
  assert.equal(b.length, 0);
  const c = decideAlerts({ now: NOW, current: { t: ago(1), v: 50 }, predMin30: 45, prefs: P, last: { urgent: NOW - 16 * 60000 } });
  assert.equal(c[0].type, 'urgent');
});

test('baja, baja prevista, alta y sin señal', () => {
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(1), v: 65 }, prefs: P, last: {} })[0].type, 'low');
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(1), v: 85 }, predMin30: 64, prefs: P, last: {} })[0].type, 'predicted');
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(1), v: 85 }, predMin30: 64, prefs: { ...P, predictOn: false }, last: {} }).length, 0);
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(1), v: 290 }, prefs: P, last: {} })[0].type, 'high');
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(45), v: 120 }, prefs: P, last: {} })[0].type, 'loss');
  assert.equal(decideAlerts({ now: NOW, current: { t: ago(1), v: 140 }, predMin30: 120, prefs: P, last: {} }).length, 0);
});

test('la baja urgente no se puede apagar', () => {
  const a = decideAlerts({ now: NOW, current: { t: ago(1), v: 50 }, prefs: { ...P, lowOn: false }, last: {} });
  assert.equal(a[0].type, 'urgent');
});

test('comida con bolo exacto es neutra también a mitad de camino', () => {
  const f = forecast({ bg: 120, now: NOW, settings: S, meals: [{ t: ago(150), carbs: 80, absorption: 'media' }], doses: [{ t: ago(150), units: 8, kind: 'rapid' }] });
  assert.ok(f.points.every((p) => Math.abs(p.v - 120) <= 1), f.points.map((p) => p.v).join(','));
});

test('bolo excesivo para la comida pronostica baja', () => {
  const f = forecast({ bg: 120, now: NOW, settings: S, meals: [{ t: ago(60), carbs: 40, absorption: 'media' }], doses: [{ t: ago(60), units: 6, kind: 'rapid' }] });
  assert.ok(f.min.v < 120 - 50);
});

/* ---------- Aviso de bolo y recordatorios ---------- */
import { decideBolusAlerts } from '../lib/alerts.js';
import { dueReminders } from '../lib/reminders.js';

test('comida sin dosis avisa una vez entre 20 y 90 min', () => {
  const meals = [{ id: 'm1', t: ago(30), carbs: 50 }];
  assert.equal(decideBolusAlerts({ now: NOW, meals, prefs: P })[0].type, 'mealbolus');
  assert.equal(decideBolusAlerts({ now: NOW, meals, prefs: P, sentMeals: ['m1'] }).length, 0);
  assert.equal(decideBolusAlerts({ now: NOW, meals, doses: [{ t: ago(35), units: 5, kind: 'rapid' }], prefs: P }).length, 0);
  assert.equal(decideBolusAlerts({ now: NOW, meals: [{ id: 'm2', t: ago(10), carbs: 50 }], prefs: P }).length, 0);
  assert.equal(decideBolusAlerts({ now: NOW, meals: [{ id: 'm3', t: ago(30), carbs: 8 }], prefs: P }).length, 0);
  assert.equal(decideBolusAlerts({ now: NOW, meals, prefs: { ...P, bolusOn: false } }).length, 0);
});

test('subida sin comida ni dosis', () => {
  const cgm = [{ t: ago(60), v: 130 }, { t: ago(30), v: 170 }, { t: ago(1), v: 205 }];
  const a = decideBolusAlerts({ now: NOW, current: { t: ago(1), v: 205 }, cgm, prefs: P });
  assert.equal(a[0].type, 'rise');
  assert.equal(decideBolusAlerts({ now: NOW, current: { t: ago(1), v: 205 }, cgm, prefs: P, meals: [{ id: 'x', t: ago(100), carbs: 60 }] }).filter((x) => x.type === 'rise').length, 0);
  assert.equal(decideBolusAlerts({ now: NOW, current: { t: ago(1), v: 205 }, cgm, prefs: P, last: { rise: NOW - 3600000 } }).length, 0);
});

test('recordatorio de basal a la hora y 1 h después si no está registrada', () => {
  const rem = { basal: { on: true, time: '23:00', name: 'Tresiba' } };
  const a = dueReminders({ now: NOW, reminders: rem });
  assert.equal(a.length, 1); assert.match(a[0].title, /Tresiba/);
  assert.equal(dueReminders({ now: NOW, reminders: rem, sent: { [a[0].key]: NOW } }).length, 0);
  assert.equal(dueReminders({ now: NOW, reminders: rem, doses: [{ t: ago(60), units: 20, kind: 'basal' }] }).length, 0);
  assert.equal(dueReminders({ now: NOW + 60 * 60000, reminders: rem })[0].key.endsWith('basal2'), true);
  assert.equal(dueReminders({ now: NOW + 30 * 60000, reminders: rem }).length, 0);
});

test('recordatorio de sensor y personalizados', () => {
  // Sensor que vence 26 h después de NOW (23:00) → el día anterior a las 20:00 sería hoy a las 20:00 (fuera de ventana a las 23:00)
  const start = NOW - 14 * 86400000 + 2 * 3600000; // vence en 2 h
  const s = dueReminders({ now: NOW, reminders: { sensor: { on: true, start, days: 14 } } });
  assert.match(s[0].title, /2 horas/);
  const c = dueReminders({ now: NOW, reminders: { custom: [{ id: 'a', text: 'Cambiar aguja', time: '23:00', days: [] }] } });
  assert.equal(c[0].body, 'Cambiar aguja');
  const wd = new Date('2026-12-16T12:00:00Z').getUTCDay();
  assert.equal(dueReminders({ now: NOW, reminders: { custom: [{ id: 'a', text: 'x', time: '23:00', days: [(wd + 1) % 7] }] } }).length, 0);
});

import { nightStep } from '../lib/alerts.js';
test('Tu noche sin lectura reintenta en la hora y a los :50 avisa que no se pudo calcular', () => {
  assert.equal(nightStep({ level: 'sin-datos', minute: 0 }), 'wait');
  assert.equal(nightStep({ level: 'sin-datos', minute: 45 }), 'wait');
  assert.equal(nightStep({ level: 'sin-datos', minute: 50 }), 'no-data');
  assert.equal(nightStep({ level: 'bajo', minute: 0 }), 'send');
  assert.equal(nightStep({ level: 'alto', minute: 55 }), 'send');
});
