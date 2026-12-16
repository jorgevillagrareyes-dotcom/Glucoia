/**
 * Cálculos nutricionales puros (los usan la app y el servidor).
 *
 * Índice glucémico (IG, glucosa = 100) por alimento: lo estima Claude a partir de
 * las Tablas Internacionales de IG (Atkinson 2021).
 * IG de la comida = promedio de los IG ponderado por los carbohidratos disponibles
 *                   (carbohidratos − fibra) de cada alimento.
 * Carga glucémica (CG) = IG × carbohidratos disponibles (g) ÷ 100.
 * Categorías: IG bajo ≤ 55, medio 56–69, alto ≥ 70. CG baja ≤ 10, media 11–19, alta ≥ 20.
 */

const r1 = (x) => Math.round((Number(x) || 0) * 10) / 10;

export function availableCarbs(item) {
  return Math.max(0, (Number(item.carbohidratos_g) || 0) - (Number(item.fibra_g) || 0));
}

export function itemGlycemic(item, mult = 1) {
  const ig = Number(item.indice_glucemico);
  const avail = availableCarbs(item) * mult;
  if (!(ig > 0) || avail < 1) return { ig: null, cg: 0, avail: r1(avail) };
  return { ig: Math.round(ig), cg: r1((ig * avail) / 100), avail: r1(avail) };
}

/** IG ponderado y CG total de una comida. IG null si ningún alimento con carbos tiene IG. */
export function mealGlycemic(items = [], mult = 1) {
  let w = 0; let sum = 0; let cg = 0; let missing = 0;
  for (const it of items) {
    const g = itemGlycemic(it, mult);
    if (g.avail < 1) continue;
    if (g.ig == null) { missing += g.avail; continue; }
    w += g.avail; sum += g.ig * g.avail; cg += g.cg;
  }
  return { ig: w ? Math.round(sum / w) : null, cg: r1(cg), partial: missing > 0 && w > 0 };
}

export const igCategory = (ig) => (ig == null ? null : ig <= 55 ? 'bajo' : ig < 70 ? 'medio' : 'alto');
export const cgCategory = (cg) => (cg == null ? null : cg <= 10 ? 'baja' : cg < 20 ? 'media' : 'alta');

/** Totales de una comida con multiplicador de porción. */
export function mealTotals(items = [], mult = 1) {
  const s = (k) => items.reduce((a, i) => a + (Number(i[k]) || 0), 0) * mult;
  const g = mealGlycemic(items, mult);
  return {
    carbs: Math.round(s('carbohidratos_g')), prot: Math.round(s('proteinas_g')), fat: Math.round(s('grasas_g')),
    fiber: Math.round(s('fibra_g')), kcal: Math.round(s('kcal')), ig: g.ig, cg: g.cg,
  };
}

/** Escala un alimento a nuevos gramos (proporcional a su estimación original). */
export function scaleItem(item, grams) {
  const base = Number(item.gramos) || 0;
  if (!(base > 0) || !(grams >= 0)) return item;
  const f = grams / base;
  const k = ['carbohidratos_g', 'fibra_g', 'proteinas_g', 'grasas_g'];
  const out = { ...item, gramos: Math.round(grams) };
  for (const key of k) out[key] = r1((Number(item[key]) || 0) * f);
  out.kcal = Math.round((Number(item.kcal) || 0) * f);
  return out;
}

/** Totales de un conjunto de comidas guardadas (un día, por ejemplo). */
export function dayTotals(meals = []) {
  const s = (k) => meals.reduce((a, m) => a + (Number(m[k]) || 0), 0);
  const carbs = s('carbs'); const prot = s('prot'); const fat = s('fat');
  const kcalMacros = carbs * 4 + prot * 4 + fat * 9;
  // IG del día ponderado por carbohidratos disponibles de cada comida con IG.
  let w = 0; let sum = 0;
  for (const m of meals) {
    const avail = Math.max(0, (Number(m.carbs) || 0) - (Number(m.fiber) || 0));
    if (m.ig > 0 && avail >= 1) { w += avail; sum += m.ig * avail; }
  }
  return {
    n: meals.length, carbs: Math.round(carbs), prot: Math.round(prot), fat: Math.round(fat),
    fiber: Math.round(s('fiber')), kcal: Math.round(s('kcal')), cg: r1(s('cg')), ig: w ? Math.round(sum / w) : null,
    pct: kcalMacros
      ? { carbs: Math.round((carbs * 4 / kcalMacros) * 100), prot: Math.round((prot * 4 / kcalMacros) * 100), fat: Math.round((fat * 9 / kcalMacros) * 100) }
      : { carbs: 0, prot: 0, fat: 0 },
  };
}

/** Completa IG/CG de comidas antiguas guardadas sin esos campos. */
export function withGlycemic(meal) {
  if (meal.ig !== undefined && meal.cg !== undefined) return meal;
  const g = mealGlycemic(meal.items || [], meal.mult || 1);
  return { ...meal, ig: g.ig, cg: g.cg };
}
