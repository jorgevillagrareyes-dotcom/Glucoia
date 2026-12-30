import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portionKey, learnPortions, mergePortions, portionsForPrompt } from '../public/js/portions.js';

const marraqueta = { nombre: 'Marraqueta', porcion: '1 unidad', gramos: 100, carbohidratos_g: 58 };
const palta = { nombre: 'Palta', porcion: '2 cucharadas', gramos: 40, carbohidratos_g: 3.4 };

test('normaliza nombres con tildes y mayúsculas', () => {
  assert.equal(portionKey('  Plátano  maduro!'), 'platano maduro');
});

test('aprende solo las correcciones grandes', () => {
  const final = [{ ...marraqueta, gramos: 80, carbohidratos_g: 46.4 }, { ...palta, gramos: 45, carbohidratos_g: 3.8 }];
  const got = learnPortions([marraqueta, palta], final, Date.UTC(2026, 11, 30));
  assert.equal(got.length, 1);
  assert.deepEqual({ ...got[0], t: undefined }, { key: 'marraqueta', nombre: 'Marraqueta', porcion: '1 unidad', gramos: 80, carbohidratos_g: 46.4, t: undefined });
});

test('una corrección de carbos sin cambiar gramos también cuenta', () => {
  const got = learnPortions([marraqueta], [{ ...marraqueta, carbohidratos_g: 48 }]);
  assert.equal(got[0].carbohidratos_g, 48);
});

test('alimentos agregados o quitados no se aprenden', () => {
  assert.deepEqual(learnPortions([marraqueta], [{ ...palta, gramos: 200 }]), []);
});

test('la corrección nueva reemplaza la anterior y queda primero', () => {
  const a = [{ key: 'palta', gramos: 40 }, { key: 'marraqueta', gramos: 90 }];
  const m = mergePortions(a, [{ key: 'marraqueta', gramos: 80 }], 40);
  assert.deepEqual(m.map((p) => [p.key, p.gramos]), [['marraqueta', 80], ['palta', 40]]);
  assert.equal(mergePortions(Array.from({ length: 50 }, (_, i) => ({ key: `k${i}` })), [], 40).length, 40);
});

test('al prompt van solo nombre, porción, gramos y carbos', () => {
  assert.deepEqual(portionsForPrompt([{ key: 'm', nombre: 'M', porcion: '1', gramos: 80, carbohidratos_g: 46, t: 'x' }]), [{ nombre: 'M', porcion: '1', gramos: 80, carbohidratos_g: 46 }]);
});
