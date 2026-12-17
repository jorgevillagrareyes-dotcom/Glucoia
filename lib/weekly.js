/**
 * Resumen semanal: la app calcula los números y Claude los explica en simple.
 * Claude NO entrega ratios, sensibilidades ni dosis nuevas: señala patrones con su
 * evidencia y qué conversar con el equipo tratante.
 */
import { buildReport } from '../public/js/report.js';
import { analyzeMeals, summarizeMeals, analyzeCorrections, summarizeCorrections, loggingCompleteness } from '../public/js/patterns.js';
import { fitModel } from '../public/js/learn.js';

const H = 3600000;
const ms = (t) => (typeof t === 'number' ? t : new Date(t).getTime());

export function weeklyInput({ cgm = [], meals = [], doses = [], settings = {}, nights = [], now = Date.now(), tz = 'America/Santiago' }) {
  const from = now - 7 * 24 * H;
  const inWeek = (x) => ms(x.t) >= from && ms(x.t) < now;
  const prev = buildReport({ cgm, doses, meals, settings, days: 7, now: from, tz });
  const cur = buildReport({ cgm, doses, meals, settings, days: 7, now, tz });
  const wMeals = meals.filter(inWeek); const wDoses = doses.filter(inWeek);
  const mealRows = analyzeMeals({ meals: wMeals, doses: wDoses, cgm, tz });
  const corr = analyzeCorrections({ meals: wMeals, doses: wDoses, cgm, target: settings.target || 110 });
  const wNights = nights.filter((n) => n.resolved && n.valid && n.t0 >= from);
  const model = fitModel(nights);
  const pick = (r) => ({
    lecturas: r.readings, uso_sensor_pct: r.sensorUse, promedio: r.mean, cv_pct: r.cv, gmi_estimado: r.gmi,
    tiempo_en_rango_pct: r.ranges.inRange, bajo_70_pct: r.ranges.low + r.ranges.vlow, bajo_54_pct: r.ranges.vlow,
    sobre_180_pct: r.ranges.high + r.ranges.vhigh, sobre_250_pct: r.ranges.vhigh,
    hipoglucemias: r.hypos.count, hipoglucemias_nocturnas: r.hypos.night,
    insulina_rapida_dia: r.insulin.rapidPerDay, insulina_basal_dia: r.insulin.basalPerDay,
    carbos_dia: r.food.carbsPerDay, kcal_dia: r.food.kcalPerDay, ig_prom: r.food.ig,
  });
  return {
    semana: { desde: new Date(from).toISOString().slice(0, 10), hasta: new Date(now).toISOString().slice(0, 10) },
    esta_semana: pick(cur),
    semana_anterior: prev.readings ? pick(prev) : null,
    perfil_por_hora_mediana: cur.agp.filter((a) => a.p50 != null && a.h % 3 === 0).map((a) => ({ hora: a.h, mediana: Math.round(a.p50), p25: Math.round(a.p25), p75: Math.round(a.p75) })),
    comidas_por_horario: summarizeMeals(mealRows),
    correcciones: summarizeCorrections(corr),
    noches: { registradas: wNights.length, con_baja: wNights.filter((n) => n.hypo).length, minimo_prom: wNights.length ? Math.round(wNights.reduce((a, n) => a + n.min, 0) / wNights.length) : null },
    modelo_tu_noche: { noches: model.n, activo: model.active, error_reglas: model.maeRules, error_personal: model.maePersonal },
    registro: loggingCompleteness({ meals: wMeals, doses: wDoses, now, tz }),
    indicacion_actual: { ratio_g_por_U: settings.icr, sensibilidad_mgdl_por_U: settings.isf, meta: settings.target, insulina: settings.insulin, duracion_h: settings.diaHours, basal: settings.basalName || null },
  };
}

export const WEEKLY_SYSTEM = `Eres el asistente de una app personal de diabetes con insulina (Chile). Cada domingo escribes un resumen de la semana para el usuario, en español de Chile, cercano y directo, sin sermones.

Reglas de seguridad (obligatorias):
- NUNCA propongas valores nuevos de ratio, sensibilidad, meta, basal ni dosis, ni porcentajes de cambio. Puedes decir hacia dónde apuntan los datos ("tus almuerzos tienden a terminar altos, lo que podría indicar que el ratio del almuerzo queda corto") y siempre derivar el ajuste a su equipo tratante.
- Si hubo hipoglucemias, sobre todo bajo 54 o nocturnas, ponlas primero.
- Usa SOLO los números entregados; no inventes datos. Si hay pocos registros (por ejemplo, menos de 4 días con comidas o dosis), dilo y baja la confianza de tus conclusiones.
- Un patrón necesita al menos 3 casos analizables; si no, no lo afirmes.
- "ratio_efectivo_prom" = gramos de carbohidratos por unidad que realmente se usó. "baja_por_unidad_prom" = cuánto bajó la glucosa por unidad en correcciones sin comida.
- Compara con la semana anterior cuando exista.
- Metas de referencia (consenso internacional 2019): tiempo en rango > 70%, bajo 70 < 4%, bajo 54 < 1%, sobre 180 < 25%, CV ≤ 36%.
Responde siempre con la herramienta registrar_resumen.`;

export const WEEKLY_TOOL = {
  name: 'registrar_resumen',
  description: 'Registra el resumen semanal.',
  input_schema: {
    type: 'object',
    properties: {
      titulo: { type: 'string', description: 'Título corto para la notificación (máx. 50 caracteres).' },
      notificacion: { type: 'string', description: 'Texto de la notificación, máx. 170 caracteres.' },
      como_estuviste: { type: 'string', description: '2 a 4 frases con lo principal de la semana y la comparación con la anterior.' },
      seguridad: { type: 'array', items: { type: 'string' }, description: 'Hipoglucemias u otros riesgos a atender primero. Vacío si no hay.' },
      lo_que_funciono: { type: 'array', items: { type: 'string' } },
      patrones: { type: 'array', items: { type: 'object', properties: { texto: { type: 'string' }, evidencia: { type: 'string' } }, required: ['texto', 'evidencia'] } },
      conversar_con_tu_medico: { type: 'array', items: { type: 'object', properties: { tema: { type: 'string' }, evidencia: { type: 'string' } }, required: ['tema', 'evidencia'] }, description: 'Posibles ajustes de indicación a revisar con el equipo, con su evidencia. Sin números nuevos.' },
      para_esta_semana: { type: 'array', items: { type: 'string' }, description: '1 a 3 hábitos concretos y realistas (registro, horarios, comidas, revisar glucosa antes de dormir, etc.).' },
    },
    required: ['titulo', 'notificacion', 'como_estuviste', 'seguridad', 'lo_que_funciono', 'patrones', 'conversar_con_tu_medico', 'para_esta_semana'],
  },
};

export async function weeklySummary({ apiKey, model, input }) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model, max_tokens: 1800, system: WEEKLY_SYSTEM, tools: [WEEKLY_TOOL], tool_choice: { type: 'tool', name: WEEKLY_TOOL.name },
      messages: [{ role: 'user', content: `Datos de la semana (JSON):\n${JSON.stringify(input)}` }],
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Claude: ${body?.error?.message || r.status}`);
  const b = (body.content || []).find((x) => x.type === 'tool_use');
  if (!b) throw new Error('Claude no devolvió el resumen.');
  return b.input;
}

/** Resumen sin IA (si falta la API key o Claude falla). */
export function plainSummary(input) {
  const c = (x) => (x == null ? '—' : String(x).replace('.', ','));
  const w0 = input.esta_semana;
  const w = Object.fromEntries(Object.entries(w0).map(([k, v]) => [k, typeof v === 'number' ? c(v) : v]));
  const p = input.semana_anterior;
  const diff = p && w0.tiempo_en_rango_pct != null && p.tiempo_en_rango_pct != null ? Math.round(w0.tiempo_en_rango_pct - p.tiempo_en_rango_pct) : null;
  return {
    titulo: 'Tu semana',
    notificacion: `Tiempo en rango ${w.tiempo_en_rango_pct ?? '—'}%${diff != null ? ` (${diff >= 0 ? '+' : ''}${diff} vs semana anterior)` : ''}, promedio ${w.promedio ?? '—'} mg/dL, ${w.hipoglucemias} bajas.`,
    como_estuviste: `Tiempo en rango ${w.tiempo_en_rango_pct ?? '—'}%, bajo 70 ${w.bajo_70_pct ?? '—'}%, promedio ${w.promedio ?? '—'} mg/dL y variabilidad ${w.cv_pct ?? '—'}%.`,
    seguridad: w0.hipoglucemias ? [`${w0.hipoglucemias} hipoglucemias (${w0.hipoglucemias_nocturnas} nocturnas).`] : [],
    lo_que_funciono: [], patrones: [], conversar_con_tu_medico: [], para_esta_semana: [], sinIA: true,
  };
}

/* ---------- Ejecutar (desde el cron o a pedido) ---------- */
import { getJSON, setJSON } from './store.js';

export async function runWeekly({ now = Date.now() } = {}) {
  const backup = await getJSON('backup', null);
  const state = await getJSON('state', {});
  const cgm = await getJSON('cgm', []);
  const nights = await getJSON('nights', []);
  const tz = state.tz || 'America/Santiago';
  const src = backup || state;
  const input = weeklyInput({ cgm, meals: src.meals || [], doses: src.doses || [], settings: src.settings || state.settings || {}, nights: [...(backup?.nights || []), ...nights], now, tz });
  let summary;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (process.env.MOCK === '1' || !apiKey) summary = plainSummary(input);
  else {
    try { summary = await weeklySummary({ apiKey, model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', input }); }
    catch (e) { summary = { ...plainSummary(input), error: e.message }; }
  }
  const result = { generatedAt: new Date(now).toISOString(), semana: input.semana, summary, numbers: input.esta_semana, previous: input.semana_anterior, meals: input.comidas_por_horario, corrections: input.correcciones, registro: input.registro, fromBackup: Boolean(backup) };
  await setJSON('weekly-last', result);
  return result;
}
