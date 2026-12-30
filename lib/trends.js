/**
 * «Analiza mis tendencias»: la app calcula los números (los mismos del resumen semanal,
 * más patrones y meta diaria) y Claude entrega un par de hallazgos y tips.
 * Claude NO propone dosis, ratios ni comer menos.
 */
import { weeklyInput } from './weekly.js';
import { detectPatterns, goalDays } from '../public/js/patterns.js';
import { callTool } from './claude.js';
import { getJSON, setJSON } from './store.js';

export const TRENDS_SYSTEM = `Eres el asistente de una app personal de diabetes con insulina (Chile). El usuario tocó «Analiza mis tendencias»: entrégale un par de hallazgos y tips concretos sobre sus datos de los últimos 7 a 14 días, en español de Chile, cercano y breve, sin sermones.

Reglas de seguridad (obligatorias):
- NUNCA propongas dosis, ratios, sensibilidad, meta, basal ni cambios de cuándo o cuánto inyectarse. Si los datos apuntan a eso, va en "conversar_con_tu_medico", sin números nuevos.
- NUNCA sugieras comer menos, saltarse comidas, contar calorías, bajar de peso ni metas de calorías o carbohidratos. Puedes sugerir cambios de tipo o de orden (por ejemplo, pan integral en vez de blanco, partir por la ensalada), registrar, revisar la glucosa antes de dormir, caminar un rato después de comer si no está bajo, tener carbohidratos rápidos a mano.
- Si hubo bajas (sobre todo bajo 54 o nocturnas), van primero.
- Usa SOLO los números entregados; no inventes datos. Un patrón necesita al menos 3 casos; con pocos registros, dilo.
- Reconoce lo que va bien con datos concretos (por ejemplo, la meta de tiempo en rango lograda).
- Metas de referencia (consenso 2019): tiempo en rango > 70%, bajo 70 < 4%, bajo 54 < 1%, sobre 180 < 25%, CV ≤ 36%. Respuesta a comida: idealmente bajo 180 a las 2 h.
Responde siempre con la herramienta registrar_tendencias.`;

export const TRENDS_TOOL = {
  name: 'registrar_tendencias',
  description: 'Registra el análisis de tendencias.',
  input_schema: {
    type: 'object',
    properties: {
      titulo: { type: 'string', description: 'Título corto (máx. 50 caracteres).' },
      resumen: { type: 'string', description: '1 o 2 frases con lo principal.' },
      seguridad: { type: 'array', items: { type: 'string' }, description: 'Bajas u otros riesgos. Vacío si no hay.' },
      hallazgos: { type: 'array', items: { type: 'object', properties: { texto: { type: 'string' }, evidencia: { type: 'string' } }, required: ['texto', 'evidencia'] }, description: '2 o 3 hallazgos con su evidencia numérica.' },
      tips: { type: 'array', items: { type: 'string' }, description: '2 o 3 tips concretos y realistas, sin dosis ni comer menos.' },
      conversar_con_tu_medico: { type: 'array', items: { type: 'string' }, description: 'Temas para el equipo tratante, sin números nuevos. Vacío si no hay.' },
    },
    required: ['titulo', 'resumen', 'seguridad', 'hallazgos', 'tips', 'conversar_con_tu_medico'],
  },
};

export function trendsInput({ cgm = [], meals = [], doses = [], settings = {}, nights = [], prefs = {}, now = Date.now(), tz = 'America/Santiago' }) {
  const w = weeklyInput({ cgm, meals, doses, settings, nights, now, tz });
  const goal = prefs.goalPct || 70;
  const days = goalDays({ cgm, goal, days: 7, now, tz });
  return {
    ...w,
    meta_diaria_en_rango: { meta_pct: goal, dias: days.filter((d) => d.enough).map((d) => ({ fecha: d.date, en_rango_pct: d.pct, lograda: d.met })) },
    patrones_detectados: detectPatterns({ cgm, meals, doses, now, tz }).map(({ kind, text }) => ({ tipo: kind, texto: text })),
  };
}

/** Sin IA: los números y los patrones tal cual (si falta la API key o Claude falla). */
export function plainTrends(input) {
  const w = input.esta_semana || {};
  return {
    titulo: 'Tus tendencias',
    resumen: `Últimos 7 días: ${w.tiempo_en_rango_pct ?? '—'}% en rango, promedio ${w.promedio ?? '—'} mg/dL, ${w.hipoglucemias ?? 0} bajas.`,
    seguridad: w.hipoglucemias ? [`${w.hipoglucemias} bajas en 7 días (${w.hipoglucemias_nocturnas || 0} nocturnas).`] : [],
    hallazgos: (input.patrones_detectados || []).slice(0, 3).map((p) => ({ texto: p.texto, evidencia: 'Calculado por la app' })),
    tips: [], conversar_con_tu_medico: [], sinIA: true,
  };
}

export async function runTrends({ now = Date.now() } = {}) {
  const backup = await getJSON('backup', null);
  const state = await getJSON('state', {});
  const cgm = await getJSON('cgm', []);
  const nights = await getJSON('nights', []);
  const tz = state.tz || 'America/Santiago';
  const src = backup || state;
  const input = trendsInput({ cgm, meals: src.meals || [], doses: src.doses || [], settings: src.settings || state.settings || {}, nights: [...(backup?.nights || []), ...nights], prefs: state.prefs || {}, now, tz });
  let analysis;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (process.env.MOCK === '1' || !apiKey) analysis = plainTrends(input);
  else {
    try {
      analysis = await callTool({
        apiKey, model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', system: TRENDS_SYSTEM, tool: TRENDS_TOOL,
        maxTokens: 10000, effort: 'medium', content: `Datos (JSON):\n${JSON.stringify(input)}`,
      });
    } catch (e) { analysis = { ...plainTrends(input), error: e.message }; }
  }
  const result = { id: String(now), generatedAt: new Date(now).toISOString(), analysis, numbers: input.esta_semana, fromBackup: Boolean(backup) };
  const history = await getJSON('trends', []);
  await setJSON('trends', [result, ...history].slice(0, 12));
  return result;
}
