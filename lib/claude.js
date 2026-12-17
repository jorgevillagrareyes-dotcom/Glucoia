/**
 * Llamada a Claude que devuelve JSON con la forma de una herramienta.
 *
 * Desde Claude Sonnet 5.5 la API rechaza forzar una herramienta (tool_choice "tool" o "any").
 * Se usa tool_choice "auto" con la herramienta en modo estricto (strict: true), que garantiza
 * que la respuesta respete el esquema, y el prompt pide usarla siempre. Si aun así Claude
 * responde en texto, se intenta leer el JSON del texto.
 */
export const API_VERSION = '2026-10-21';

const NUM_LIMITS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems'];

/** Adapta un JSON Schema al subconjunto de las herramientas estrictas. */
export function strictify(schema) {
  if (Array.isArray(schema)) return schema.map(strictify);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  const limits = [];
  for (const [k, v] of Object.entries(schema)) {
    if (NUM_LIMITS.includes(k)) { limits.push(`${k} ${v}`); continue; }
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, strictify(pv)]));
    else if (k === 'items') out.items = strictify(v);
    else out[k] = v;
  }
  if (limits.length) out.description = [out.description, `(${limits.join(', ')})`].filter(Boolean).join(' ');
  if (out.type === 'object' && out.properties) {
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

function jsonFromText(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

export async function callTool({ apiKey, model, system, tool, content, maxTokens = 8000, effort = 'low', fetchImpl = fetch }) {
  const strictTool = { name: tool.name, description: tool.description, strict: true, input_schema: strictify(tool.input_schema) };
  const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': API_VERSION },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: `${system}\n\nEntrega siempre tu respuesta llamando a la herramienta ${tool.name}; no escribas texto aparte.`,
      tools: [strictTool],
      tool_choice: { type: 'auto' },
      output_config: { effort },
      messages: [{ role: 'user', content }],
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Claude: ${body?.error?.message || `HTTP ${r.status}`}`);
  const blocks = body.content || [];
  const use = blocks.find((b) => b.type === 'tool_use' && b.name === tool.name);
  if (use) return use.input;
  const fromText = jsonFromText(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
  if (fromText) return fromText;
  if (body.stop_reason === 'max_tokens') throw new Error('Claude: la respuesta se cortó; intenta de nuevo.');
  if (body.stop_reason === 'refusal') throw new Error('Claude no pudo analizar esta solicitud.');
  throw new Error('Claude no devolvió una respuesta con el formato esperado.');
}
