import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strictify, callTool } from '../lib/claude.js';
import { TOOL } from '../lib/nutrition.js';
import { WEEKLY_TOOL } from '../lib/weekly.js';

const walk = (s, fn) => { fn(s); if (s?.properties) Object.values(s.properties).forEach((v) => walk(v, fn)); if (s?.items) walk(s.items, fn); };

test('esquemas estrictos: sin límites numéricos, additionalProperties false y todo requerido', () => {
  for (const t of [TOOL, WEEKLY_TOOL]) {
    walk(strictify(t.input_schema), (n) => {
      for (const k of ['minimum', 'maximum', 'minLength', 'maxLength']) assert.equal(k in n, false, k);
      if (n.type === 'object' && n.properties) {
        assert.equal(n.additionalProperties, false);
        assert.deepEqual([...n.required].sort(), Object.keys(n.properties).sort());
      }
    });
  }
  const s = strictify({ type: 'object', properties: { a: { type: 'number', minimum: 0, maximum: 110, description: 'IG' } } });
  assert.match(s.properties.a.description, /minimum 0, maximum 110/);
});

const fakeFetch = (body, ok = true, capture = {}) => async (url, opts) => { capture.req = JSON.parse(opts.body); capture.headers = opts.headers; return { ok, status: ok ? 200 : 400, json: async () => body }; };

test('la petición usa tool_choice auto, herramienta estricta y effort', async () => {
  const cap = {};
  const out = await callTool({ apiKey: 'k', model: 'claude-sonnet-5-5', system: 's', tool: TOOL, content: 'x', fetchImpl: fakeFetch({ content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', name: TOOL.name, input: { ok: 1 } }] }, true, cap) });
  assert.deepEqual(out, { ok: 1 });
  assert.deepEqual(cap.req.tool_choice, { type: 'auto' });
  assert.equal(cap.req.tools[0].strict, true);
  assert.equal(cap.req.output_config.effort, 'low');
  assert.ok(!('temperature' in cap.req) && !('thinking' in cap.req));
});

test('si responde en texto, se lee el JSON', async () => {
  const out = await callTool({ apiKey: 'k', model: 'm', system: 's', tool: TOOL, content: 'x', fetchImpl: fakeFetch({ content: [{ type: 'text', text: 'Aquí va: {"items": [], "confianza": "baja"}' }] }) });
  assert.equal(out.confianza, 'baja');
});

test('errores de la API se muestran claros', async () => {
  await assert.rejects(callTool({ apiKey: 'k', model: 'm', system: 's', tool: TOOL, content: 'x', fetchImpl: fakeFetch({ error: { message: 'tool_choice: type "tool" and "any" are not supported for this model.' } }, false) }), /Claude: tool_choice/);
  await assert.rejects(callTool({ apiKey: 'k', model: 'm', system: 's', tool: TOOL, content: 'x', fetchImpl: fakeFetch({ content: [], stop_reason: 'max_tokens' }) }), /se cortó/);
});
