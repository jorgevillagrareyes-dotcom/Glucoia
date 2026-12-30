import { mealGlycemic, itemGlycemic } from '../public/js/nutri.js';
import { callTool } from './claude.js';

/**
 * Estimación de carbohidratos y macros con Claude (visión + tool use para
 * obtener siempre JSON estructurado).
 */

export const SYSTEM_PROMPT = `Eres el estimador nutricional de una app personal de manejo de diabetes con insulina, usada en Chile.
Recibes una foto de comida y/o una descripción. Tu tarea es estimar, por cada alimento visible:
porción, gramos, carbohidratos, fibra, proteínas, grasas y kcal.

Reglas:
- Usa porciones y preparaciones típicas chilenas cuando aplique (marraqueta, hallulla, porotos, cazuela, completo, sopaipilla, pastel de choclo, etc.).
- Estima gramos usando referencias visuales (tamaño del plato ~26 cm, cubiertos, manos, envases).
- Los carbohidratos son TOTALES (incluyen fibra); informa la fibra aparte.
- Para cada alimento estima su índice glucémico (IG, escala glucosa = 100) usando como referencia las Tablas Internacionales de IG (Atkinson et al. 2021) y considerando la preparación (cocción, madurez, procesamiento: p. ej. puré > papa cocida entera, pan blanco > pan integral de grano entero). Si el alimento tiene menos de 1 g de carbohidratos usa 0.
- Las proteínas y grasas de la comida enlentecen la absorción: tenlo en cuenta en "absorcion", no en el IG de cada alimento.
- Si la descripción del usuario contradice la foto, prioriza la descripción (él sabe qué comió).
- Si hay mucha incertidumbre (salsas, frituras, cantidades ocultas), baja la confianza y entrega un rango amplio.
- Si no ves comida, devuelve items vacíos y explícalo en notas.
- Agrega hasta 3 preguntas cortas que mejorarían la estimación (por ejemplo, "¿el jugo era natural o light?").
- Responde siempre en español y siempre llamando a la herramienta registrar_estimacion.`;

const num = { type: 'number', minimum: 0 };

export const TOOL = {
  name: 'registrar_estimacion',
  description: 'Registra la estimación nutricional de la comida.',
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nombre: { type: 'string' },
            porcion: { type: 'string', description: 'Porción en lenguaje casero, ej. "1 taza", "1/2 marraqueta"' },
            gramos: num,
            carbohidratos_g: num,
            fibra_g: num,
            proteinas_g: num,
            grasas_g: num,
            kcal: num,
            indice_glucemico: { type: 'number', minimum: 0, maximum: 110, description: 'IG del alimento (glucosa = 100); 0 si casi no tiene carbohidratos' },
          },
          required: ['nombre', 'porcion', 'gramos', 'carbohidratos_g', 'fibra_g', 'proteinas_g', 'grasas_g', 'kcal', 'indice_glucemico'],
        },
      },
      rango_carbohidratos_g: {
        type: 'object',
        properties: { min: num, max: num },
        required: ['min', 'max'],
      },
      confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
      absorcion: {
        type: 'string',
        enum: ['rapida', 'media', 'lenta'],
        description: 'Velocidad esperada de absorción según índice glucémico, grasa y proteína.',
      },
      notas: { type: 'string' },
      preguntas: { type: 'array', items: { type: 'string' } },
    },
    required: ['items', 'rango_carbohidratos_g', 'confianza', 'absorcion', 'notas', 'preguntas'],
  },
};

const round1 = (x) => Math.round((Number(x) || 0) * 10) / 10;

/** Recalcula totales desde los ítems para que siempre cuadren. */
export function withTotals(est) {
  const items = (est.items || []).map((i) => ({
    ...i,
    gramos: round1(i.gramos),
    carbohidratos_g: round1(i.carbohidratos_g),
    fibra_g: round1(i.fibra_g),
    proteinas_g: round1(i.proteinas_g),
    grasas_g: round1(i.grasas_g),
    kcal: Math.round(Number(i.kcal) || 0),
    indice_glucemico: Math.round(Math.min(110, Math.max(0, Number(i.indice_glucemico) || 0))),
  })).map((i) => ({ ...i, carga_glucemica: itemGlycemic(i).cg }));
  const gly = mealGlycemic(items);
  const sum = (k) => round1(items.reduce((a, i) => a + (Number(i[k]) || 0), 0));
  return {
    ...est,
    items,
    total: {
      carbohidratos_g: sum('carbohidratos_g'),
      fibra_g: sum('fibra_g'),
      proteinas_g: sum('proteinas_g'),
      grasas_g: sum('grasas_g'),
      kcal: Math.round(items.reduce((a, i) => a + i.kcal, 0)),
      indice_glucemico: gly.ig,
      carga_glucemica: gly.cg,
    },
  };
}

const str = (x, max) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const g1 = (x) => Math.round((Number(x) || 0) * 10) / 10;

/** Limpia lo que manda el teléfono (respuestas, estimación anterior y porciones habituales). */
export function sanitizeContext({ answers, previous, portions } = {}) {
  const arr = (a, max) => (Array.isArray(a) ? a.slice(0, max) : []);
  return {
    answers: arr(answers, 3).map((x) => ({ q: str(x?.q, 200), a: str(x?.a, 200) })).filter((x) => x.q && x.a),
    previous: arr(previous, 20).map((x) => ({ nombre: str(x?.nombre, 60), porcion: str(x?.porcion, 60), gramos: g1(x?.gramos), carbohidratos_g: g1(x?.carbohidratos_g) })).filter((x) => x.nombre),
    portions: arr(portions, 20).map((x) => ({ nombre: str(x?.nombre, 60), porcion: str(x?.porcion, 60), gramos: g1(x?.gramos), carbohidratos_g: g1(x?.carbohidratos_g) })).filter((x) => x.nombre && x.gramos > 0),
  };
}

/** Texto que acompaña la foto: porciones habituales, segunda pasada con respuestas y descripción. */
export function buildUserText({ description = '', answers = [], previous = [], portions = [] } = {}) {
  const parts = [];
  if (portions.length) {
    parts.push(`Porciones habituales de este usuario (corrigió estimaciones anteriores; úsalas cuando un alimento coincida, salvo que la foto o la descripción muestren claramente otra cantidad):\n${portions.map((p) => `- ${p.nombre}${p.porcion ? ` (${p.porcion})` : ''}: ${p.gramos} g, ${p.carbohidratos_g} g de carbohidratos`).join('\n')}`);
  }
  if (answers.length) {
    if (previous.length) parts.push(`Tu estimación anterior de esta comida, con las correcciones del usuario:\n${previous.map((p) => `- ${p.nombre}${p.porcion ? ` (${p.porcion})` : ''}: ${p.gramos} g, ${p.carbohidratos_g} g de carbohidratos`).join('\n')}`);
    parts.push(`Respuestas del usuario a tus preguntas:\n${answers.map((x) => `- ${x.q} → ${x.a}`).join('\n')}\nActualiza la estimación con estas respuestas, manteniendo las correcciones del usuario que no contradigan sus respuestas. No repitas preguntas ya respondidas.`);
  }
  parts.push(description ? `Descripción del usuario: ${description}` : 'Estima esta comida.');
  return parts.join('\n\n');
}

export async function estimateMeal({ apiKey, model, image, mediaType, description, context = {} }) {
  const content = [];
  if (image) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: image },
    });
  }
  content.push({ type: 'text', text: buildUserText({ description, ...sanitizeContext(context) }) });

  const input = await callTool({ apiKey, model, system: SYSTEM_PROMPT, tool: TOOL, content, maxTokens: 8000, effort: 'low' });
  return withTotals(input);
}

export function mockEstimate() {
  return withTotals({
    items: [
      { nombre: 'Arroz blanco', porcion: '1 taza', gramos: 160, carbohidratos_g: 45, fibra_g: 0.6, proteinas_g: 4.3, grasas_g: 0.4, kcal: 205, indice_glucemico: 73 },
      { nombre: 'Pollo a la plancha', porcion: '1 trutro deshuesado', gramos: 120, carbohidratos_g: 0, fibra_g: 0, proteinas_g: 31, grasas_g: 6, kcal: 190, indice_glucemico: 0 },
      { nombre: 'Ensalada chilena', porcion: '1 plato pequeño', gramos: 150, carbohidratos_g: 6.5, fibra_g: 1.8, proteinas_g: 1.3, grasas_g: 5, kcal: 75, indice_glucemico: 30 },
    ],
    rango_carbohidratos_g: { min: 42, max: 62 },
    confianza: 'media',
    absorcion: 'media',
    notas: 'Datos simulados (MOCK=1).',
    preguntas: ['¿El arroz era una taza llena o media?'],
  });
}

/* ---------- Productos envasados (código de barras) ---------- */

const GI_TOOL = {
  name: 'registrar_ig',
  description: 'Registra el índice glucémico estimado del producto.',
  input_schema: {
    type: 'object',
    properties: {
      indice_glucemico: { type: 'number', minimum: 0, maximum: 110 },
      absorcion: { type: 'string', enum: ['rapida', 'media', 'lenta'] },
    },
    required: ['indice_glucemico', 'absorcion'],
  },
};

/** Pide a Claude el IG de un producto envasado a partir de su nombre y su tabla nutricional. */
export async function estimateProductGI({ apiKey, model, name, per100 }) {
  const input = await callTool({
    apiKey, model, tool: GI_TOOL, maxTokens: 3000, effort: 'low',
    system: 'Estimas el índice glucémico (glucosa = 100) de productos envasados vendidos en Chile, usando como referencia las Tablas Internacionales de IG (Atkinson et al. 2021) y la composición. Si casi no tiene carbohidratos, usa 0.',
    content: `Producto: ${name}. Por 100 g: carbohidratos ${per100.carbs} g, fibra ${per100.fiber} g, azúcares ${per100.sugars ?? '?'} g, proteínas ${per100.prot} g, grasas ${per100.fat} g.`,
  });
  if (!input) return null;
  return { ig: Math.round(Math.min(110, Math.max(0, Number(input.indice_glucemico) || 0))), absorcion: input.absorcion };
}

const n1 = (x) => (x == null || x === '' || Number.isNaN(Number(x)) ? null : Math.round(Number(x) * 10) / 10);

/** Convierte un producto de Open Food Facts a nuestro formato (por 100 g). */
export function parseOFF(code, p) {
  const nm = p?.nutriments || {};
  const kcal = n1(nm['energy-kcal_100g']) ?? (nm.energy_100g != null ? n1(nm.energy_100g / 4.184) : null);
  const per100 = {
    carbs: n1(nm.carbohydrates_100g), fiber: n1(nm.fiber_100g) ?? 0, sugars: n1(nm.sugars_100g),
    prot: n1(nm.proteins_100g) ?? 0, fat: n1(nm.fat_100g) ?? 0, kcal,
  };
  const name = [p.product_name_es || p.product_name || 'Producto', p.brands ? `(${String(p.brands).split(',')[0].trim()})` : ''].join(' ').trim();
  const servingG = Number(p.serving_quantity) > 0 ? Math.round(Number(p.serving_quantity)) : null;
  return { code, name, per100, servingG, servingText: p.serving_size || null, complete: per100.carbs != null && per100.kcal != null };
}
