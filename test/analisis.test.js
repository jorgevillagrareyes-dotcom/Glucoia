import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayInRange, goalDays, detectPatterns, dailyNotice } from '../public/js/patterns.js';

const MIN = 60000; const H = 60 * MIN;
// 30 dic 2026 21:30 en Santiago (UTC-3) = 31 dic 00:30Z
const NOW = Date.UTC(2026, 11, 31, 0, 30);
/** Lecturas cada 5 min para los días locales indicados; f(horaLocal) → glucosa. */
function series(dates, f) {
  const out = [];
  for (const date of dates) {
    const start = Date.parse(`${date}T03:00:00Z`); // 00:00 local
    for (let m = 0; m < 24 * 60; m += 5) {
      const t = start + m * MIN; if (t > NOW) break;
      out.push({ t: new Date(t).toISOString(), v: f(m / 60, date) });
    }
  }
  return out;
}
const week = ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'];

test('tiempo en rango de un día', () => {
  const cgm = series(['2026-12-29'], (h) => (h < 6 ? 200 : 120)); // 6 h fuera de 24
  assert.equal(dayInRange(cgm, '2026-12-29').pct, 75);
  assert.equal(dayInRange(cgm, '2026-12-01').pct, null);
});

test('meta diaria: hoy y los días anteriores, solo días con suficientes lecturas', () => {
  const cgm = series(week, (h, d) => (d === '2026-12-28' ? 200 : 120));
  const g = goalDays({ cgm, goal: 70, now: NOW });
  assert.equal(g.length, 7);
  assert.equal(g[0].date, '2026-12-30'); assert.equal(g[0].today, true); assert.equal(g[0].met, true);
  assert.equal(g.find((x) => x.date === '2026-12-28').met, false);
});

test('patrón de altas en la tarde y de bajas en la madrugada', () => {
  const cgm = series(week, (h, d) => {
    if (h >= 13 && h < 15 && ['2026-12-25', '2026-12-26', '2026-12-29'].includes(d)) return 220;
    if (h >= 3 && h < 4 && ['2026-12-27', '2026-12-28'].includes(d)) return 62;
    return 120;
  });
  const p = detectPatterns({ cgm, now: NOW });
  assert.deepEqual(p.filter((x) => x.kind !== 'mejor').map((x) => x.key), ['baja-madrugada', 'alta-tarde']);
  assert.match(p.find((x) => x.key === 'alta-tarde').text, /3 de los últimos 6 días/);
  assert.equal(p.at(-1).kind, 'mejor');
});

test('sin patrones con días normales (solo el mejor día)', () => {
  const p = detectPatterns({ cgm: series(week, () => 120), now: NOW });
  assert.deepEqual(p.map((x) => x.kind), ['mejor']);
});

test('aviso del día: meta lograda con racha y patrones sin repetir en la semana', () => {
  const cgm = series(week, (h, d) => (h >= 13 && h < 15 && ['2026-12-25', '2026-12-26', '2026-12-29'].includes(d) ? 220 : 120));
  const prefs = { goalOn: true, goalPct: 70, patternsOn: true };
  const a = dailyNotice({ cgm, now: NOW, prefs, sent: {} });
  assert.match(a.lines[0], /^Lograste tu meta: \d+% en rango hoy \(meta 70%\), \d+ días seguidos\.$/);
  assert.deepEqual(a.keys, ['alta-tarde']);
  const b = dailyNotice({ cgm, now: NOW, prefs, sent: { 'alta-tarde': NOW - 2 * 24 * H } });
  assert.deepEqual(b.keys, []);
  assert.deepEqual(dailyNotice({ cgm, now: NOW, prefs: {}, sent: {} }).lines, []);
});

import { trendsInput, plainTrends, TRENDS_SYSTEM } from '../lib/trends.js';
test('tendencias: entrada con meta y patrones, respaldo sin IA y reglas de seguridad', () => {
  const cgm = series(week, (h, d) => (h >= 13 && h < 15 && ['2026-12-25', '2026-12-26', '2026-12-29'].includes(d) ? 220 : 120));
  const inp = trendsInput({ cgm, prefs: { goalPct: 80 }, now: NOW });
  assert.equal(inp.meta_diaria_en_rango.meta_pct, 80);
  assert.ok(inp.patrones_detectados.some((p) => p.tipo === 'alta'));
  const plain = plainTrends(inp);
  assert.equal(plain.sinIA, true);
  assert.ok(plain.hallazgos.length >= 1);
  assert.match(TRENDS_SYSTEM, /NUNCA propongas dosis/);
  assert.match(TRENDS_SYSTEM, /NUNCA sugieras comer menos/);
});
