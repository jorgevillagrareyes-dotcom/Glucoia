import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMeals, summarizeMeals, analyzeCorrections, summarizeCorrections, loggingCompleteness, slotOf } from '../public/js/patterns.js';
import { weeklyInput, plainSummary, WEEKLY_SYSTEM } from '../lib/weekly.js';

const H = 3600000;
const NOW = Date.parse('2026-12-20T23:00:00Z'); // domingo 20:00 Santiago
const iso = (t) => new Date(t).toISOString();

function cgmFrom(fn, days = 8) {
  const out = []; for (let t = NOW - days * 24 * H; t <= NOW; t += 5 * 60000) out.push({ t: iso(t), v: Math.round(fn(t)) }); return out;
}

test('horarios de comida', () => {
  assert.equal(slotOf(8), 'desayuno'); assert.equal(slotOf(13), 'almuerzo'); assert.equal(slotOf(18), 'once'); assert.equal(slotOf(21), 'cena'); assert.equal(slotOf(2), 'madrugada');
});

test('respuesta a una comida: pico, 3 h y ratio efectivo', () => {
  const mt = Date.parse('2026-12-20T16:00:00Z'); // 13:00 local
  const cgm = cgmFrom((t) => { const m = (t - mt) / 60000; if (m < 0 || m > 240) return 110; return m < 90 ? 110 + m : 200 - (m - 90) * 0.4; });
  const rows = analyzeMeals({ meals: [{ t: iso(mt), carbs: 64, name: 'Almuerzo', ig: 70 }], doses: [{ t: iso(mt), units: 8, kind: 'rapid' }], cgm });
  const r = rows[0];
  assert.equal(r.slot, 'almuerzo'); assert.equal(r.pre, 110); assert.equal(r.peak, 200); assert.equal(r.ratio, 8);
  assert.equal(r.at3, 164); assert.equal(r.complete, true); assert.equal(r.stacked, false);
  const s = summarizeMeals(rows).almuerzo;
  assert.equal(s.subida_prom, 90); assert.equal(s.sobre_180_a_las_3h, 0); assert.equal(s.sin_dosis, 0);
});

test('comida seguida de otra en 3 h no cuenta para el ratio', () => {
  const mt = Date.parse('2026-12-20T16:00:00Z');
  const rows = analyzeMeals({ meals: [{ t: iso(mt), carbs: 50 }, { t: iso(mt + 2 * H), carbs: 20 }], doses: [], cgm: cgmFrom(() => 150) });
  assert.equal(rows[0].stacked, true);
  assert.equal(summarizeMeals(rows).almuerzo.analizables, 1);
  assert.equal(summarizeMeals(rows).almuerzo.sin_dosis, 2);
});

test('correcciones: baja por unidad', () => {
  const dt = Date.parse('2026-12-20T05:00:00Z');
  const cgm = cgmFrom((t) => { const m = (t - dt) / 60000; return m < 0 ? 250 : m > 180 ? 130 : 250 - (120 * m) / 180; });
  const rows = analyzeCorrections({ doses: [{ t: iso(dt), units: 3, kind: 'rapid' }], cgm, target: 120 });
  assert.equal(rows[0].isfEff, 40);
  assert.equal(summarizeCorrections(rows).baja_por_unidad_prom, 40);
});

test('completitud del registro', () => {
  const c = loggingCompleteness({ meals: [{ t: iso(NOW - H) }, { t: iso(NOW - 30 * H) }], doses: [{ t: iso(NOW - H), kind: 'basal' }], now: NOW });
  assert.equal(c.dias_con_comidas, 2); assert.equal(c.dias_con_basal, 1); assert.equal(c.dias_con_rapida, 0);
});

test('datos semanales para Claude y resumen sin IA', () => {
  const input = weeklyInput({ cgm: cgmFrom(() => 140, 15), settings: { icr: 8, isf: 40, target: 120 }, now: NOW });
  assert.equal(input.esta_semana.tiempo_en_rango_pct, 100);
  assert.ok(input.semana_anterior);
  const p = plainSummary(input);
  assert.match(p.notificacion, /100%/);
  assert.match(WEEKLY_SYSTEM, /NUNCA propongas valores nuevos/);
});
