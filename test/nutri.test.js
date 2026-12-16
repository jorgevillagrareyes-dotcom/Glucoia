import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mealGlycemic, itemGlycemic, igCategory, cgCategory, mealTotals, scaleItem, dayTotals, withGlycemic } from '../public/js/nutri.js';
import { withTotals, mockEstimate } from '../lib/nutrition.js';

const arroz = { nombre: 'Arroz', gramos: 160, carbohidratos_g: 45, fibra_g: 1, proteinas_g: 4, grasas_g: 0, kcal: 200, indice_glucemico: 73 };
const lentejas = { nombre: 'Lentejas', gramos: 200, carbohidratos_g: 40, fibra_g: 16, proteinas_g: 18, grasas_g: 1, kcal: 230, indice_glucemico: 32 };
const pollo = { nombre: 'Pollo', gramos: 120, carbohidratos_g: 0, fibra_g: 0, proteinas_g: 31, grasas_g: 6, kcal: 190, indice_glucemico: 0 };

test('CG de un alimento = IG × carbos disponibles / 100', () => {
  assert.deepEqual(itemGlycemic(arroz), { ig: 73, cg: 32.1, avail: 44 });
  assert.equal(itemGlycemic(pollo).ig, null);
});

test('IG de la comida ponderado por carbos disponibles; el pollo no cuenta', () => {
  const g = mealGlycemic([arroz, lentejas, pollo]);
  // (73×44 + 32×24) / 68 = 58.5
  assert.equal(g.ig, 59);
  assert.equal(g.cg, 39.8);
  assert.equal(igCategory(g.ig), 'medio');
  assert.equal(cgCategory(g.cg), 'alta');
});

test('categorías de IG y CG', () => {
  assert.equal(igCategory(55), 'bajo'); assert.equal(igCategory(56), 'medio'); assert.equal(igCategory(70), 'alto');
  assert.equal(cgCategory(10), 'baja'); assert.equal(cgCategory(11), 'media'); assert.equal(cgCategory(20), 'alta');
  assert.equal(igCategory(null), null);
});

test('la porción escala la CG pero no el IG', () => {
  const a = mealTotals([arroz], 0.5);
  assert.equal(a.ig, 73);
  assert.equal(a.cg, 16.1);
  assert.equal(a.carbs, 23);
});

test('comida sin carbohidratos: IG sin dato, CG 0', () => {
  const g = mealGlycemic([pollo]);
  assert.equal(g.ig, null); assert.equal(g.cg, 0);
});

test('alimento con carbos sin IG marca el cálculo como parcial', () => {
  const g = mealGlycemic([arroz, { ...lentejas, indice_glucemico: 0 }]);
  assert.equal(g.ig, 73); assert.equal(g.partial, true);
});

test('escalar gramos escala todos los macros', () => {
  const x = scaleItem(arroz, 80);
  assert.equal(x.gramos, 80); assert.equal(x.carbohidratos_g, 22.5); assert.equal(x.kcal, 100); assert.equal(x.indice_glucemico, 73);
});

test('totales del día y distribución calórica', () => {
  const d = dayTotals([
    { carbs: 100, prot: 50, fat: 20, fiber: 10, kcal: 780, ig: 70, cg: 63 },
    { carbs: 50, prot: 25, fat: 10, fiber: 10, kcal: 390, ig: 40, cg: 16 },
  ]);
  assert.equal(d.carbs, 150); assert.equal(d.cg, 79);
  // (70×90 + 40×40)/130 = 60.8
  assert.equal(d.ig, 61);
  assert.equal(d.pct.carbs + d.pct.prot + d.pct.fat, 100);
  assert.equal(d.pct.fat, 23); // 270 de 1170 kcal
});

test('comidas antiguas sin IG se completan desde sus alimentos', () => {
  const m = withGlycemic({ items: [arroz], mult: 1, carbs: 45 });
  assert.equal(m.ig, 73);
});

test('el servidor agrega IG y CG a la estimación de Claude', () => {
  const e = mockEstimate();
  assert.equal(e.total.indice_glucemico, 69);
  assert.ok(e.total.carga_glucemica > 30);
  const w = withTotals({ items: [{ ...arroz, indice_glucemico: 250 }] });
  assert.equal(w.items[0].indice_glucemico, 110);
});
