/**
 * «Tus porciones»: cuando corriges los gramos o los carbos de un alimento que estimó Claude,
 * GlucoIA guarda tu porción y se la pasa a Claude en las próximas estimaciones.
 * Sin DOM, testeado.
 */

/** Nombre normalizado para comparar alimentos ("Marraqueta " → "marraqueta"). */
export function portionKey(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const n = (x) => Number(x) || 0;
const changed = (a, b, rel, abs) => Math.abs(a - b) >= abs && Math.abs(a - b) >= rel * Math.max(a, 1);

/**
 * Compara lo que estimó Claude (`orig`) con lo que aceptaste (`final`) y devuelve
 * las porciones que corregiste: gramos ≥15 % y ≥10 g, o carbos ≥20 % y ≥5 g.
 */
export function learnPortions(orig = [], final = [], now = Date.now()) {
  const byKey = new Map(orig.map((o) => [portionKey(o.nombre), o]));
  const out = [];
  for (const it of final) {
    const key = portionKey(it.nombre);
    const o = byKey.get(key);
    if (!key || !o) continue;
    const g = changed(n(it.gramos), n(o.gramos), 0.15, 10);
    const c = changed(n(it.carbohidratos_g), n(o.carbohidratos_g), 0.2, 5);
    if (!g && !c) continue;
    out.push({
      key, nombre: String(it.nombre).slice(0, 60), porcion: String(it.porcion || o.porcion || '').slice(0, 60),
      gramos: Math.round(n(it.gramos)), carbohidratos_g: Math.round(n(it.carbohidratos_g) * 10) / 10,
      t: new Date(now).toISOString(),
    });
  }
  return out;
}

/** Agrega correcciones nuevas (la más reciente reemplaza a la anterior del mismo alimento). */
export function mergePortions(list = [], updates = [], max = 40) {
  const keys = new Set(updates.map((u) => u.key));
  return [...updates, ...list.filter((p) => !keys.has(p.key))].slice(0, max);
}

/** Lo que se manda a Claude: las más recientes, solo los campos útiles. */
export function portionsForPrompt(list = [], max = 20) {
  return list.slice(0, max).map(({ nombre, porcion, gramos, carbohidratos_g }) => ({ nombre, porcion, gramos, carbohidratos_g }));
}
