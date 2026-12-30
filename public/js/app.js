import {
  INSULINS, DEFAULT_SETTINGS, calcBolus, insulinOnBoard, rapidInLast, validateSettings,
  timeInRanges, gmi, coverage, daysWithData,
} from './bolus.js';
import { nightRisk, nightSummary, localParts } from './forecast.js';
import { snapshot, resolveNight, fitModel, mergeNights, MIN_NIGHTS } from './learn.js';
import { mealTotals, itemGlycemic, igCategory, cgCategory, scaleItem, dayTotals, withGlycemic } from './nutri.js';
import { buildReport } from './report.js';
import { ICON, LOGO } from './icons.js';
import { SOURCES_HTML } from './sources.js';
import { learnPortions, mergePortions, portionsForPrompt } from './portions.js';
import { mealResponse, rankMeals, goalDays, detectPatterns } from './patterns.js';

/* ================= Estado y almacenamiento ================= */

const KEY = 'glucoia.v1';
const KEY_CGM = 'glucoia.v1.cgm'; // el historial del sensor va aparte: es lo más pesado y cambia solo con lecturas nuevas
const blank = () => ({
  pin: '',
  settings: { ...DEFAULT_SETTINGS },
  accepted: false,
  ratioHistory: [], // [{ t, settings }]
  meals: [], // [{ id, t, name, items, carbs, prot, fat, fiber, kcal, thumb, source }]
  doses: [], // [{ id, t, units, kind: 'rapid'|'basal', note }]
  manualBg: [], // [{ id, t, v }]
  cgm: [], // [{ t, v }] historial acumulado del sensor
  exercise: null, // { pct, since, until }
  nightFlags: null, // { date, exercise, alcohol }
  nights: [], // pronóstico de cada noche y lo que pasó (modelo personal, learn.js)
  favorites: [], // comidas frecuentes { id, name, items, mult, absorption, thumb }
  portions: [], // tus porciones: correcciones a Claude { key, nombre, porcion, gramos, carbohidratos_g, t }
  reminders: { basal: { on: false, time: '22:00' }, sensor: { on: false, start: null, days: 14 }, custom: [] },
  reportName: '',
  alertPrefs: { low: 70, high: 250, lowOn: true, highOn: true, predictOn: true, lossOn: true, nightOn: true, nightHour: 23, bolusOn: true, weeklyOn: true, weeklyHour: 20, goalOn: true, goalPct: 70, patternsOn: true, dailyHour: 21 },
});

let db = load();
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw) return blank();
    const b = blank();
    const cgm = JSON.parse(localStorage.getItem(KEY_CGM) || 'null');
    if (Array.isArray(cgm)) raw.cgm = cgm;
    cgmSig = sigOf(raw.cgm);
    return { ...b, ...raw, settings: { ...b.settings, ...(raw.settings || {}) }, alertPrefs: { ...b.alertPrefs, ...(raw.alertPrefs || {}) } };
  } catch { return blank(); }
}
var cgmSig; // se fija en load(), que corre antes de esta línea
function sigOf(cgm) { return Array.isArray(cgm) && cgm.length ? `${cgm.length}|${cgm[0].t}|${cgm[cgm.length - 1].t}` : '0'; }
function save() {
  scheduleSync();
  scheduleBackup();
  const sig = sigOf(db.cgm);
  if (sig !== cgmSig) {
    try { localStorage.setItem(KEY_CGM, JSON.stringify(db.cgm)); cgmSig = sig; } catch { /* sin espacio: se reintenta en el próximo guardado */ }
  }
  const json = () => JSON.stringify({ ...db, cgm: undefined });
  try { localStorage.setItem(KEY, json()); }
  catch {
    // Si se llena, se quitan las miniaturas más antiguas.
    db.meals.slice(0, -30).forEach((m) => { m.thumb = null; });
    try { localStorage.setItem(KEY, json()); } catch { toast('No se pudo guardar en el teléfono.'); }
  }
}

const ui = { tab: 'diario', heroMode: 'glucosa', glucose: null, gError: '', loading: false, server: null, macroDay: null };
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Santiago'; } catch { return 'America/Santiago'; } })();
const uid = () => Math.random().toString(36).slice(2, 10);

/* ================= Utilidades ================= */

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 0) => (Number(n) || 0).toLocaleString('es-CL', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const hhmm = (t) => new Date(t).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
const isToday = (t) => new Date(t).toDateString() === new Date().toDateString();
const minsAgo = (t) => (Date.now() - new Date(t).getTime()) / 60000;
function ago(t) {
  const m = Math.round(minsAgo(t));
  if (m < 1) return 'recién';
  if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `hace ${h} h` : new Date(t).toLocaleDateString('es-CL');
}
function localInputValue(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function level(v) {
  if (v == null) return { cls: 'lvl-none', label: 'Sin datos' };
  if (v < 54) return { cls: 'lvl-low', label: 'Muy baja' };
  if (v < 70) return { cls: 'lvl-low', label: 'Baja' };
  if (v <= 180) return { cls: 'lvl-ok', label: 'En rango' };
  if (v <= 250) return { cls: 'lvl-high', label: 'Alta' };
  return { cls: 'lvl-vhigh', label: 'Muy alta' };
}
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ================= API ================= */

async function api(path, opts = {}) {
  const r = await fetch(path, {
    ...opts,
    headers: { 'content-type': 'application/json', 'x-app-pin': db.pin, ...(opts.headers || {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) { const e = new Error(body.error || 'PIN incorrecto.'); e.code = 401; throw e; }
  if (!r.ok) throw new Error(body.error || `Error ${r.status}`);
  return body;
}

/* ---------- Sincronización con el servidor (para notificaciones) ---------- */

let syncTimer;
function scheduleSync() {
  if (!db.pin || ui.server === false) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 2500);
}
async function syncNow() {
  if (!db.pin || ui.server === false) return;
  const H = 3600000; const now = Date.now();
  try {
    await api('/api/sync', {
      method: 'POST',
      body: JSON.stringify({
        settings: db.settings,
        doses: db.doses.filter((d) => now - new Date(d.t).getTime() < 48 * H),
        meals: db.meals.filter((m) => now - new Date(m.t).getTime() < 24 * H).map(({ id, t, carbs, absorption }) => ({ id, t, carbs, absorption })),
        exercise: db.exercise, flags: db.nightFlags, prefs: db.alertPrefs, tz: TZ,
        reminders: { ...db.reminders, basal: { ...db.reminders.basal, name: db.settings.basalName || '' } },
      }),
    });
    ui.server = true;
  } catch (e) {
    if (/Upstash|501/.test(e.message)) ui.server = false;
  }
}

/* ---------- Respaldo en la nube ---------- */

let backupTimer;
function scheduleBackup(delay = 60000) {
  if (!db.pin || ui.server === false) return;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(backupNow, delay);
}
function backupPayload() {
  const { pin, cgm, nightLog, ...rest } = db;
  const strip = (arr) => (arr || []).map(({ thumb, ...x }) => x);
  const data = { ...rest, meals: strip(db.meals), favorites: strip(db.favorites), v: 1 };
  // Si crece demasiado, se quitan los detalles por alimento de las comidas más antiguas.
  let raw = JSON.stringify(data);
  for (let cut = 200; raw.length > 850000 && cut < data.meals.length; cut += 200) {
    data.meals = data.meals.map((m, i) => (i < cut ? { ...m, items: [] } : m));
    raw = JSON.stringify(data);
  }
  return data;
}
async function backupNow({ quiet = true } = {}) {
  if (!db.pin || ui.server === false) return null;
  try {
    const r = await api('/api/backup', { method: 'POST', body: JSON.stringify({ data: backupPayload() }) });
    ui.backupMeta = r.meta;
    if (!quiet) toast('Respaldo guardado');
    return r.meta;
  } catch (e) {
    if (/Upstash|501/.test(e.message)) ui.server = false;
    if (!quiet) toast(e.message);
    return null;
  }
}
async function restoreBackup({ ask = true } = {}) {
  const r = await api('/api/backup');
  if (!r.data) { toast('No hay respaldo en la nube.'); return false; }
  const when = new Date(r.meta.savedAt).toLocaleString('es-CL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  if (ask && !confirm(`Respaldo del ${when}: ${r.meta.meals} comidas y ${r.meta.doses} dosis. ¿Reemplazar los datos de este teléfono por el respaldo?`)) return false;
  const b = blank();
  db = { ...b, ...r.data, pin: db.pin, cgm: db.cgm, settings: { ...b.settings, ...(r.data.settings || {}) }, alertPrefs: { ...b.alertPrefs, ...(r.data.alertPrefs || {}) } };
  save(); modelCache = null;
  toast('Datos restaurados');
  return true;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && backupTimer) { clearTimeout(backupTimer); backupNow(); } });

/* ---------- Bandeja de Siri ---------- */

async function pullInbox() {
  if (!db.pin || ui.server === false) return;
  try {
    const { items } = await api('/api/log', { method: 'POST', body: JSON.stringify({ action: 'inbox' }) });
    if (!items?.length) return;
    const have = new Set([...db.doses, ...db.meals, ...db.manualBg].map((x) => x.id));
    let added = 0;
    for (const it of items) {
      if (have.has(it.id)) continue;
      if (it.type === 'rapid' || it.type === 'basal') db.doses.push({ id: it.id, t: it.t, units: it.value, kind: it.type, note: 'Siri' });
      else if (it.type === 'bg') db.manualBg.push({ id: it.id, t: it.t, v: Math.round(it.value) });
      else if (it.type === 'carbs') db.meals.push({ id: it.id, t: it.t, name: 'Registrado con Siri', items: [{ nombre: 'Comida', porcion: '', gramos: 0, carbohidratos_g: it.value, fibra_g: 0, proteinas_g: 0, grasas_g: 0, kcal: Math.round(it.value * 4), indice_glucemico: 0 }], carbs: it.value, prot: 0, fat: 0, fiber: 0, kcal: Math.round(it.value * 4), ig: null, cg: 0, mult: 1, absorption: 'media', source: 'siri' });
      added++;
    }
    save();
    await api('/api/log', { method: 'POST', body: JSON.stringify({ action: 'ack', ids: items.map((x) => x.id) }) });
    if (added) { toast(`${added} registro${added === 1 ? '' : 's'} desde Siri`); if (!document.querySelector('.sheet')) render(); }
  } catch { /* sin servidor */ }
}

/** Lectura actual: la más reciente entre el sensor y las manuales. */
function currentBg() {
  const s = ui.glucose?.current ? { ...ui.glucose.current, source: 'FreeStyle Libre' } : null;
  const m = [...db.manualBg].sort((a, b) => b.t.localeCompare(a.t))[0];
  const mm = m ? { t: m.t, v: m.v, trend: null, arrow: '', trendLabel: '', source: 'Manual' } : null;
  if (s && mm) return new Date(mm.t) > new Date(s.t) ? mm : s;
  return s || mm;
}

/** Agrega lecturas nuevas; devuelve cuántas agregó. Solo compara con el tramo reciente, no con los 90 días. */
function mergeCgm(points) {
  const fresh = (points || []).filter((p) => p && p.t).sort((a, b) => a.t.localeCompare(b.t));
  if (!fresh.length) return 0;
  const minT = fresh[0].t;
  const seen = new Set();
  for (let i = db.cgm.length - 1; i >= 0 && db.cgm[i].t >= minT; i--) seen.add(db.cgm[i].t);
  const last = db.cgm.length ? db.cgm[db.cgm.length - 1].t : '';
  let added = 0; let outOfOrder = false;
  for (const p of fresh) {
    if (seen.has(p.t)) continue;
    if (p.t < last) outOfOrder = true;
    db.cgm.push({ t: p.t, v: p.v }); seen.add(p.t); added++;
  }
  if (outOfOrder) db.cgm.sort((a, b) => a.t.localeCompare(b.t));
  const cutoff = new Date(Date.now() - 90 * 86400000).toISOString();
  if (db.cgm.length && db.cgm[0].t < cutoff) { const i = db.cgm.findIndex((p) => p.t >= cutoff); db.cgm = i < 0 ? [] : db.cgm.slice(i); }
  return added;
}

/** Pide al servidor solo el historial que el teléfono aún no tiene. */
function sinceParam() {
  const last = db.cgm.length ? db.cgm[db.cgm.length - 1].t : null;
  return last || new Date(Date.now() - 90 * 86400000).toISOString();
}

async function refreshGlucose() {
  ui.loading = true; paintRefresh();
  let quiet = false;
  try {
    const g = await api(`/api/glucose?since=${encodeURIComponent(sinceParam())}`);
    const sameReading = ui.glucose?.current?.t && ui.glucose.current.t === g.current?.t && !ui.gError;
    ui.glucose = g; ui.gError = '';
    const added = mergeCgm([...(g.history || []), ...(g.stored || [])]);
    if (!added && sameReading) { quiet = true; return; } // nada nuevo: no se vuelve a dibujar
    updateNights();
    save();
  } catch (e) {
    if (e.code === 401) { db.pin = ''; save(); return renderLock('El PIN cambió. Ingrésalo de nuevo.'); }
    ui.gError = e.message;
  } finally {
    ui.loading = false;
    if (!quiet && !document.querySelector('.sheet')) render(); else paintRefresh();
  }
}
function paintRefresh() { const b = $('#refresh'); if (b) b.classList.toggle('spin', ui.loading); }

/* ================= Derivados ================= */

const exercisePct = () => (db.exercise && new Date(db.exercise.until) > new Date() ? db.exercise.pct : 0);
const iobNow = () => insulinOnBoard(db.doses, Date.now(), db.settings);
const hasRatios = () => validateSettings(db.settings).length === 0;
function todayTotals() {
  return dayTotals(db.meals.filter((m) => isToday(m.t)).map(withGlycemic));
}

/* ================= Render principal ================= */

const TABS = [
  ['diario', 'Diario', ICON.book],
  ['comidas', 'Comidas', ICON.utensils],
  ['analisis', 'Análisis', ICON.chart],
  ['insulina', 'Insulina', ICON.pen],
  ['ratios', 'Ratios', ICON.divide],
  ['ajustes', 'Ajustes', ICON.gear],
];

function render() {
  const root = $('#root');
  const screens = { diario: screenDiario, comidas: screenComidas, analisis: screenAnalisis, insulina: screenInsulina, ratios: screenRatios, ajustes: screenAjustes };
  root.innerHTML = screens[ui.tab]() + `
    <nav class="tabbar">${TABS.map(([k, l, i]) => `
      <button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}"><span class="pillicon">${i}</span>${l}</button>`).join('')}
    </nav>`;
  root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { ui.tab = b.dataset.tab; render(); window.scrollTo(0, 0); }));
  bind(root);
  if (ui.page) drawPage();
}

function head(title, sub, right = '') {
  return `<header class="head">${LOGO}<div class="head-title"><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${right}</header>`;
}

/* ---------- Diario ---------- */

function screenDiario() {
  const bg = currentBg();
  const lv = level(bg?.v);
  const tt = todayTotals();
  const iob = iobNow();
  const lastIns = [...db.doses].filter((d) => d.kind === 'rapid').sort((a, b) => b.t.localeCompare(a.t))[0];
  const ex = exercisePct();

  const hero = ui.heroMode === 'glucosa'
    ? `<div class="card" style="padding:14px 10px 6px"><div class="chart">${chartSvg()}</div></div>`
    : macrosBlock(tt);

  return `<main class="screen">
    ${head('Diario', hasRatios() ? 'Con ratio ingresado' : 'Sin ratio ingresado',
      `<button class="round-btn ${ui.loading ? 'spin' : ''}" id="refresh" aria-label="Actualizar">${ICON.refresh}</button>`)}

    <div class="g-row"><span class="g-label">Glucosa</span><span class="pill ${lv.cls}"><i class="dot"></i>${lv.label}</span></div>
    <div class="g-big ${lv.cls}">
      <span class="g-num">${bg ? bg.v : '—'}</span>
      <div class="g-side"><span class="g-unit">mg/dL</span>
        ${bg?.arrow ? `<span class="g-trend"><span class="arr ${lv.cls}">${bg.arrow}</span>${esc(bg.trendLabel.toLowerCase())}</span>` : ''}
      </div>
    </div>
    <div class="g-source">${bg ? `${esc(bg.source)} · ${ago(bg.t)}` : 'Esperando lectura…'}</div>
    ${ui.gError ? `<p class="error">${esc(ui.gError)}</p>` : ''}
    ${bg && bg.v < 70 ? `<div class="block-box" style="margin-top:12px">Glucosa baja. Sigue tu plan para hipoglucemia y vuelve a medir.</div>` : ''}
    ${ui.glucose?.mock ? '<p class="muted small">Datos simulados (modo de prueba).</p>' : ''}

    <div class="row-between" style="margin:18px 0 14px">
      <div class="seg"><button data-hero="glucosa" class="${ui.heroMode === 'glucosa' ? 'on' : ''}">Glucosa</button><button data-hero="macros" class="${ui.heroMode === 'macros' ? 'on' : ''}">Macros</button></div>
      <button class="link" data-tab="comidas">Ver comidas ${ICON.chevron}</button>
    </div>
    ${hero}

    <div class="stats-grid card">
      <div><div class="muted small">Insulina activa</div><div class="stat-big">${fmt(iob, 1)} <small style="font-size:15px">U</small></div></div>
      <div><div class="muted small">Última rápida</div><div class="stat-big" style="font-size:17px;padding-top:8px">${lastIns ? `${hhmm(lastIns.t)} · ${fmt(lastIns.units, 1)} U` : '—'}</div></div>
    </div>

    <div class="section-title"><h2>Hoy · ${timelineToday().length} registros</h2></div>
    <div class="card">${timelineHtml(timelineToday())}</div>

    ${nightCard()}
    ${weeklyCard()}

    <div class="section-title"><h2>Tus números</h2></div>
    ${numbersCard()}

    <div class="card">
      <div class="list-row">
        <span class="circ tint t-green">${ICON.run}</span>
        <div class="grow"><h3>Modo ejercicio</h3>${ex ? `<div class="muted small">Dosis −${ex}% hasta ${hhmm(db.exercise.until)}</div>` : ''}</div>
        <span class="tag ${ex ? 'on' : ''}"><i class="dot" style="width:8px;height:8px"></i>${ex ? 'Activo' : 'Inactivo'}</span>
      </div>
      <div class="chips" style="margin:14px 0 0">
        ${[25, 50, 75].map((p) => `<button class="chip ${ex === p ? 'on' : ''}" data-ex="${p}">−${p}%</button>`).join('')}
        ${ex ? '<button class="chip" data-ex="0">Apagar</button>' : ''}
      </div>
      <p class="muted small" style="margin:10px 0 0">Reduce la dosis de comida y corrección por 2 h. −25% actividad leve, −50% moderada, −75% intensa (Riddell 2017).</p>
    </div>
  </main>
  <div class="actions-bar">
    <button class="btn soft" data-act="glucosa">Registrar glucosa</button>
    <button class="btn dark" data-act="comida">${ICON.plus} Registrar comida</button>
  </div>`;
}

function macrosBlock(tt) {
  const tot = tt.carbs * 4 + tt.prot * 4 + tt.fat * 9 || 1;
  return `<div class="card">
    <div class="kcal"><b>${fmt(tt.kcal)} <small>kcal</small></b><span class="muted">Hoy · ${tt.n} comida${tt.n === 1 ? '' : 's'}</span></div>
    <div class="macro-bar">
      <span style="width:${(tt.carbs * 4 / tot) * 100}%;background:var(--carb)"></span>
      <span style="width:${(tt.prot * 4 / tot) * 100}%;background:var(--prot)"></span>
      <span style="width:${(tt.fat * 9 / tot) * 100}%;background:var(--fat)"></span>
    </div>
    <div class="macros">
      <div><span class="k"><i style="background:var(--carb)"></i>Carbohidratos</span><b>${fmt(tt.carbs)} <small>g</small></b></div>
      <div><span class="k"><i style="background:var(--prot)"></i>Proteínas</span><b>${fmt(tt.prot)} <small>g</small></b></div>
      <div><span class="k"><i style="background:var(--fat)"></i>Grasas</span><b>${fmt(tt.fat)} <small>g</small></b></div>
    </div>
    <p style="margin:14px 0 0"><span class="muted">Fibra</span> <b>${fmt(tt.fiber)} g</b> <span class="muted">· Carga glucémica</span> <b>${fmt(tt.cg)}</b>${tt.ig != null ? ` <span class="muted">· IG promedio</span> <b>${tt.ig}</b>` : ''}</p>
    <p class="muted small" style="margin:8px 0 0">Totales de tus registros de hoy. No son metas nutricionales.</p>
  </div>`;
}

function numbersCard() {
  const now = Date.now();
  const last24 = db.cgm.filter((p) => now - new Date(p.t).getTime() < 86400000);
  const mean24 = last24.length ? last24.reduce((a, p) => a + p.v, 0) / last24.length : null;
  const last14 = db.cgm.filter((p) => now - new Date(p.t).getTime() < 14 * 86400000);
  const last7 = db.cgm.filter((p) => now - new Date(p.t).getTime() < 7 * 86400000);
  const d7 = Math.min(7, daysWithData(last7));
  const d14 = Math.min(14, daysWithData(last14));
  const tirOk = d7 >= 7 && coverage(db.cgm, 7) >= 0.7;
  const gmiOk = d14 >= 14 && coverage(db.cgm, 14) >= 0.7;
  const tir = tirOk ? timeInRanges(last7) : null;
  const mean14 = last14.length ? last14.reduce((a, p) => a + p.v, 0) / last14.length : 0;

  return `<div class="card">
    ${tir ? `
      <div class="row-between"><div><div class="stat-big lvl-ok">${fmt(tir.inRange)}%</div><div class="muted small">En rango 70–180 · 7 días</div></div></div>
      <div class="tir-bar">
        <span style="width:${tir.vlow}%;background:#a11d1d"></span><span style="width:${tir.low}%;background:var(--low)"></span>
        <span style="width:${tir.inRange}%;background:var(--ok)"></span><span style="width:${tir.high}%;background:var(--high)"></span>
        <span style="width:${tir.vhigh}%;background:var(--vhigh)"></span>
      </div>
      <div class="muted small">Bajo 54: ${fmt(tir.vlow, 1)}% · 54–69: ${fmt(tir.low, 1)}% · 181–250: ${fmt(tir.high, 1)}% · &gt;250: ${fmt(tir.vhigh, 1)}%</div>`
    : `<div class="row-between"><div class="stat-big">—</div><div><b>En rango</b><div class="muted small">${d7} / 7 días</div></div></div>
       <div class="progress"><span style="width:${(d7 / 7) * 100}%"></span></div>`}
    <p style="margin:14px 0 4px"><span class="muted">Promedio</span> <b>${mean24 ? `${fmt(mean24)} mg/dL` : '—'}</b> <span class="muted">· 24 h</span></p>
    <p style="margin:0"><span class="muted">GMI</span> <b>${gmiOk ? `${fmt(gmi(mean14), 1)}%` : '—'}</b> <span class="muted">${gmiOk ? '· 14 días' : `· Calculando · ${d14}/14 días`}</span></p>
    <p class="muted small" style="margin:10px 0 0">El historial se guarda en este teléfono cada vez que abres la app (LibreLinkUp entrega solo las últimas 12 h).</p>
  </div>`;
}

function timelineToday() {
  const ev = [
    ...db.meals.filter((m) => isToday(m.t)).map((m) => ({ type: 'meal', t: m.t, id: m.id, what: m.name, amt: `${fmt(m.carbs)} <small>g</small>` })),
    ...db.doses.filter((d) => isToday(d.t)).map((d) => ({ type: 'ins', t: d.t, id: d.id, what: d.kind === 'basal' ? `Insulina basal${db.settings.basalName ? ` · ${esc(db.settings.basalName)}` : ''}` : 'Insulina rápida', amt: `${fmt(d.units, 1)} <small>U</small>` })),
    ...db.manualBg.filter((g) => isToday(g.t)).map((g) => ({ type: 'bg', t: g.t, id: g.id, what: 'Glucosa manual', amt: `${g.v} <small>mg/dL</small>` })),
  ];
  return ev.sort((a, b) => b.t.localeCompare(a.t));
}

function timelineHtml(ev, withDelete = false) {
  if (!ev.length) return '<p class="muted center" style="margin:6px 0">Aún no hay registros.</p>';
  const icon = { meal: ICON.utensils, ins: ICON.pen, bg: ICON.drop };
  const cls = { meal: '', ins: 'ins', bg: 'bg' };
  return `<ul class="timeline">${ev.map((e) => `
    <li class="tl"><span class="time">${hhmm(e.t)}</span><span class="ic ${cls[e.type]}">${icon[e.type]}</span>
      <span class="what">${esc(e.what)}</span>
      <span class="amt">${e.amt}${withDelete ? ` <button class="del" data-del="${e.type}:${e.id}" aria-label="Borrar">${ICON.x}</button>` : ''}</span></li>`).join('')}</ul>`;
}

function chartSvg() {
  const W = 340, H = 170, L = 28, R = 8, T = 8, B = 22;
  const now = Date.now(), from = now - 12 * 3600000;
  const pts = db.cgm.filter((p) => new Date(p.t).getTime() >= from);
  if (!pts.length) return '<p class="muted center">Sin datos del sensor todavía.</p>';
  const x = (t) => L + ((new Date(t).getTime() - from) / (now - from)) * (W - L - R);
  const y = (v) => T + (1 - (Math.min(Math.max(v, 40), 320) - 40) / 280) * (H - T - B);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const hours = [];
  for (let h = 0; h <= 12; h += 3) {
    const t = from + h * 3600000;
    hours.push(`<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="${T}" y2="${H - B}"/><text class="lbl" x="${x(t)}" y="${H - 6}" text-anchor="middle">${hhmm(t)}</text>`);
  }
  const meals = db.meals.filter((m) => new Date(m.t).getTime() >= from).map((m) => `<circle class="m-meal" cx="${x(m.t)}" cy="${H - B - 5}" r="4"/>`).join('');
  const ins = db.doses.filter((d) => d.kind === 'rapid' && new Date(d.t).getTime() >= from).map((d) => `<rect class="m-ins" x="${x(d.t) - 3}" y="${T + 2}" width="6" height="6" rx="1.5"/>`).join('');
  const last = pts[pts.length - 1];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Glucosa últimas 12 horas">
    <rect class="band" x="${L}" y="${y(180)}" width="${W - L - R}" height="${y(70) - y(180)}" rx="4"/>
    ${hours.join('')}
    ${[70, 180, 250].map((v) => `<text class="lbl" x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`).join('')}
    <path class="line" d="${path}"/>
    <circle cx="${x(last.t)}" cy="${y(last.v)}" r="5" fill="var(--navy)" stroke="#fff" stroke-width="2"/>
    ${meals}${ins}
  </svg>
  <div class="muted small" style="display:flex;gap:16px;justify-content:center;padding-top:4px">
    <span><svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="var(--carb)"/></svg> Comida</span>
    <span><svg width="10" height="10"><rect x="1" y="1" width="8" height="8" rx="2" fill="var(--navy)"/></svg> Insulina rápida</span>
  </div>`;
}

/* ---------- Comidas ---------- */

const dayOf = (t) => localParts(new Date(t).getTime(), TZ).date;
const todayStr = () => localParts(Date.now(), TZ).date;
function shiftDay(date, n) { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayLabel(date) {
  if (date === todayStr()) return 'Hoy';
  if (date === shiftDay(todayStr(), -1)) return 'Ayer';
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
const mealsOn = (date) => db.meals.filter((m) => dayOf(m.t) === date).map(withGlycemic).sort((a, b) => a.t.localeCompare(b.t));

const IG_CLS = { bajo: 'alta', medio: 'media', alto: 'baja' }; // reutiliza colores de .badge (verde/ámbar/rojo)
const CG_CLS = { baja: 'alta', media: 'media', alta: 'baja' };
function glyBadges(ig, cg, small = false) {
  const st = small ? 'style="font-size:11px;padding:3px 8px"' : '';
  const igc = igCategory(ig); const cgc = cgCategory(cg);
  return `${ig != null ? `<span class="badge ${IG_CLS[igc]}" ${st}>IG ${ig} · ${igc}</span>` : `<span class="badge" ${st} style="background:var(--card-soft);color:var(--muted)">IG sin dato</span>`}
    <span class="badge ${CG_CLS[cgc]}" ${st}>CG ${fmt(cg)} · ${cgc}</span>`;
}

function macroBar(pct) {
  return `<div class="macro-bar">
    <span style="width:${pct.carbs}%;background:var(--carb)"></span><span style="width:${pct.prot}%;background:var(--prot)"></span><span style="width:${pct.fat}%;background:var(--fat)"></span></div>`;
}

function weekChart() {
  const days = []; for (let i = 6; i >= 0; i--) days.push(shiftDay(todayStr(), -i));
  const tots = days.map((d) => ({ d, ...dayTotals(mealsOn(d)) }));
  const withData = tots.filter((t) => t.n);
  const W = 340, Hh = 150, L = 8, B = 30, T = 18;
  const max = Math.max(100, ...tots.map((t) => t.carbs));
  const bw = (W - L * 2) / 7;
  const bars = tots.map((t, i) => {
    const h = (t.carbs / max) * (Hh - T - B);
    const x = L + i * bw + bw * 0.2;
    const sel = t.d === ui.macroDay;
    return `<g data-day="${t.d}" style="cursor:pointer">
      <rect x="${L + i * bw}" y="0" width="${bw}" height="${Hh}" fill="transparent"/>
      <rect x="${x}" y="${Hh - B - h}" width="${bw * 0.6}" height="${Math.max(h, t.n ? 2 : 0)}" rx="5" fill="${sel ? 'var(--navy)' : 'var(--carb)'}"/>
      ${t.n ? `<text class="lbl" x="${x + bw * 0.3}" y="${Hh - B - h - 5}" text-anchor="middle">${t.carbs}</text>` : ''}
      <text class="lbl" x="${x + bw * 0.3}" y="${Hh - 12}" text-anchor="middle" style="${sel ? 'fill:var(--text);font-weight:800' : ''}">${new Date(`${t.d}T12:00:00Z`).toLocaleDateString('es-CL', { weekday: 'short', timeZone: 'UTC' }).slice(0, 2)}</text>
    </g>`;
  }).join('');
  const avg = (k) => (withData.length ? withData.reduce((a, t) => a + (t[k] || 0), 0) / withData.length : 0);
  return `<div class="card">
    <div class="row-between"><h3>Últimos 7 días</h3><span class="muted small">g de carbohidratos por día</span></div>
    <div class="chart" style="margin-top:6px"><svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Carbohidratos por día">${bars}</svg></div>
    ${withData.length ? `<table class="breakdown" style="margin-top:4px">
      <tr><td>Promedio diario (${withData.length} día${withData.length === 1 ? '' : 's'} con registros)</td><td></td></tr>
      <tr><td>Calorías</td><td>${fmt(avg('kcal'))} kcal</td></tr>
      <tr><td>Carbohidratos</td><td>${fmt(avg('carbs'))} g</td></tr>
      <tr><td>Proteínas</td><td>${fmt(avg('prot'))} g</td></tr>
      <tr><td>Grasas</td><td>${fmt(avg('fat'))} g</td></tr>
      <tr><td>Fibra</td><td>${fmt(avg('fiber'))} g</td></tr>
      <tr><td>Carga glucémica</td><td>${fmt(avg('cg'))}</td></tr>
    </table>` : '<p class="muted small" style="margin:6px 0 0">Aún no hay registros esta semana.</p>'}
  </div>`;
}

/* ---------- Subida por comida ---------- */

const GRADE = { verde: 'Subió poco', amarilla: 'Subida moderada', roja: 'Subió mucho' };
function mealRes(m) {
  if (!(Number(m.carbs) >= 5)) return null;
  return mealResponse(m, { cgm: db.cgm, meals: db.meals, doses: db.doses, now: Date.now() });
}
function sparkSvg(points, grade) {
  if (!points || points.length < 3) return '';
  const W = 120; const H = 34; const vs = points.map((p) => p.v);
  const lo = Math.min(70, ...vs) - 5; const hi = Math.max(180, ...vs) + 5;
  const x = (min) => ((min + 10) / 190) * W; const y = (v) => H - ((v - lo) / (hi - lo)) * H;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.min).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
    <rect x="0" y="${y(180).toFixed(1)}" width="${W}" height="${(y(70) - y(180)).toFixed(1)}" class="spark-band"/>
    <line x1="${x(120).toFixed(1)}" x2="${x(120).toFixed(1)}" y1="0" y2="${H}" class="spark-2h"/>
    <path d="${d}" class="spark-line g-${grade || 'none'}"/></svg>`;
}
function responseHtml(r) {
  if (!r) return '';
  if (r.pending) {
    return `<span class="resp"><span class="muted small">Midiendo tu respuesta · faltan ${r.minutesLeft >= 60 ? `${Math.floor(r.minutesLeft / 60)} h ${r.minutesLeft % 60} min` : `${r.minutesLeft} min`} para las 2 h${r.pre != null ? ` · antes ${r.pre}` : ''}</span></span>`;
  }
  const parts = [r.pre != null ? `Antes ${r.pre}` : null, r.at2 != null ? `2 h ${r.at2}` : null, r.at3 != null ? `3 h ${r.at3}` : null].filter(Boolean);
  return `<span class="resp">
    ${sparkSvg(r.points, r.grade)}
    <span class="small">${r.grade ? `<span class="grade g-${r.grade}"><i></i>${GRADE[r.grade]}${r.rise != null ? ` · +${r.rise}` : ''}</span>` : ''}
      <span class="muted" style="display:block">${parts.join(' · ')}${r.peak != null && r.peakMin != null ? ` · pico ${r.peak} a los ${r.peakMin} min` : ''}</span>
      ${r.low ? `<span class="lvl-low" style="display:block">Bajó a ${r.min4} en las 4 h siguientes</span>` : ''}
      ${r.stacked ? '<span class="muted" style="display:block">Hubo otra comida o insulina encima: la curva mezcla ambas.</span>' : ''}</span>
  </span>`;
}
function responseRankCard() {
  const since = Date.now() - 14 * 86400000;
  const rows = db.meals.filter((m) => new Date(m.t).getTime() >= since).map((m) => ({ m, res: mealRes(m) }));
  const { worst, count } = rankMeals(rows, 3);
  if (count < 3) return '';
  const li = (r) => `<li><span class="grade g-${r.res.grade}"><i></i></span><span class="grow">${esc(r.m.name)}<span class="muted small" style="display:block">${esc(dayLabel(dayOf(r.m.t)))} · ${fmt(r.m.carbs)} g carbos</span></span><b>+${r.res.rise}</b></li>`;
  return `<div class="card">
    <div class="row-between"><h3>Las comidas que más te subieron</h3><span class="muted small">14 días</span></div>
    <ul class="rank">${worst.map(li).join('')}</ul>
  </div>`;
}

/* ---------- Análisis ---------- */

// Lo pesado se calcula una vez por cambio de datos (lecturas, comidas, preferencias o día), no en cada dibujo.
const MEMO = new Map();
function memo(key, fn) {
  const p = db.alertPrefs;
  const lastMeal = db.meals.length ? db.meals[db.meals.length - 1].t : '';
  const sig = `${sigOf(db.cgm)}|${db.meals.length}|${lastMeal}|${db.doses.length}|${p.goalPct}|${p.goalOn}|${p.patternsOn}|${todayStr()}|${Math.floor(Date.now() / 600000)}`;
  const hit = MEMO.get(key);
  if (hit && hit.sig === sig) return hit.html;
  const html = fn();
  MEMO.set(key, { sig, html });
  return html;
}

const KIND_ICON = { baja: 'lvl-low', alta: 'lvl-high', comida: 'lvl-high', mejor: 'lvl-ok' };
function goalCard() {
  const goal = db.alertPrefs.goalPct || 70;
  const days = goalDays({ cgm: db.cgm, goal, days: 7, now: Date.now(), tz: TZ });
  const t = days[0];
  let streak = 0; for (const d of days) { if (d.met) streak++; else break; }
  return `<div class="card">
    <div class="row-between"><h3>Hoy en rango</h3><span class="muted small">Meta ${goal}%${streak >= 2 ? ` · racha ${streak} días` : ''}</span></div>
    ${t.enough ? `<div class="goal-num"><b class="${t.met ? 'lvl-ok' : ''}">${t.pct}%</b></div>
      <div class="goal-bar"><i style="width:${Math.min(100, t.pct ?? 0)}%" class="${t.met ? 'ok' : ''}"></i><span style="left:${goal}%"></span></div>`
      : '<p class="muted small" style="margin:8px 0 0">Todavía hay pocas lecturas de hoy.</p>'}
    <div class="goal-days">${days.slice().reverse().map((d) => `<div class="${d.met ? 'met' : d.met === false ? 'miss' : ''}"><i></i><span>${d.today ? 'Hoy' : new Date(`${d.date}T12:00:00Z`).toLocaleDateString('es-CL', { weekday: 'short', timeZone: 'UTC' }).slice(0, 2)}</span><small>${d.enough && d.pct != null ? `${d.pct}%` : '—'}</small></div>`).join('')}</div>
  </div>`;
}
function patternsCard() {
  const list = detectPatterns({ cgm: db.cgm, meals: db.meals, doses: db.doses, now: Date.now(), tz: TZ }).slice(0, 3);
  return `<div class="card">
    <h3 style="margin-bottom:6px">Patrones</h3>
    ${list.length ? `<ul class="pat">${list.map((x) => `<li><i class="${KIND_ICON[x.kind]}"></i><span>${esc(x.text)}</span></li>`).join('')}</ul>`
      : '<p class="muted small" style="margin:0">Sin patrones repetidos en los últimos 7 días.</p>'}
  </div>`;
}
function trendsHtml(r, { full = true } = {}) {
  const a = r.analysis || {};
  const list = (arr, n = 3) => (arr || []).slice(0, n).map((x) => `<li>${esc(typeof x === 'string' ? x : x.texto)}</li>`).join('');
  return `<div class="row-between"><h3>${esc(a.titulo || 'Tus tendencias')}</h3><span class="muted small">${new Date(r.generatedAt).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' })}</span></div>
    ${a.resumen ? `<p style="margin:6px 0 8px">${esc(a.resumen)}</p>` : ''}
    ${a.seguridad?.length ? `<div class="warn-box"><ul class="tr">${list(a.seguridad)}</ul></div>` : ''}
    ${a.hallazgos?.length ? `<div class="muted small tr-h">Lo que veo</div><ul class="tr">${list(a.hallazgos)}</ul>` : ''}
    ${a.tips?.length ? `<div class="muted small tr-h">Tips</div><ul class="tr">${list(a.tips)}</ul>` : ''}
    ${full && a.conversar_con_tu_medico?.length ? `<div class="muted small tr-h">Para tu médico</div><ul class="tr">${list(a.conversar_con_tu_medico)}</ul>` : ''}
    ${a.sinIA ? '<p class="muted small">Claude no respondió: estos son los números de la app.</p>' : ''}`;
}
function trendsCard() {
  if (ui.trends == null && ui.server !== false && !ui.trendsLoaded) {
    ui.trendsLoaded = true;
    api('/api/trends').then((r) => { ui.trends = r.history || []; if (ui.tab === 'analisis') render(); }).catch(() => { ui.trends = []; });
  }
  const h = ui.trends || [];
  return `<div class="card">
    ${h.length ? trendsHtml(h[0]) : '<h3 style="margin-bottom:4px">Analiza mis tendencias</h3><p class="muted small" style="margin:0 0 10px">Claude mira tus últimos días y te da hallazgos y tips. Nunca dosis ni comer menos.</p>'}
    ${ui.trendsLoading ? '<div class="loader"><i></i>Claude está mirando tus datos…</div>' : `<button class="btn ${h.length ? '' : 'dark '}block" data-act="tendencias" style="margin-top:10px">${h.length ? 'Analizar de nuevo' : 'Analizar ahora'}</button>`}
    ${h.length > 1 ? '<button class="link" data-act="tendencias-prev" style="margin-top:8px">Ver análisis anteriores</button>' : ''}
  </div>`;
}
async function runTrendsNow() {
  ui.trendsLoading = true; render();
  try {
    await backupNow();
    const r = await api('/api/trends', { method: 'POST' });
    ui.trends = [r, ...(ui.trends || [])].slice(0, 12);
  } catch (e) { toast(e.code === 401 ? 'PIN incorrecto.' : e.message); }
  finally { ui.trendsLoading = false; if (ui.tab === 'analisis') render(); }
}
function openTrendsHistory() {
  const h = (ui.trends || []).slice(1);
  openSheet(`<div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2>Análisis anteriores</h2><span></span></div>
    ${h.map((r) => `<div class="card">${trendsHtml(r)}</div>`).join('')}`, { full: true });
}
function screenAnalisis() {
  return `<main class="screen no-actions">
    ${head('Análisis')}
    ${memo('goal', goalCard)}
    ${trendsCard()}
    ${memo('patterns', patternsCard)}
    ${memo('rank', responseRankCard)}
    ${weeklyCard()}
  </main>`;
}

function screenComidas() {
  ui.macroDay ||= todayStr();
  const day = ui.macroDay;
  const meals = mealsOn(day);
  const t = dayTotals(meals);
  const isTodaySel = day === todayStr();
  return `<main class="screen no-actions">
    ${head('Comidas')}
    <div class="muted" style="font-size:15px;font-weight:600">Hoy</div>
    <div class="big-carbs"><b>${fmt(todayTotals().carbs)}</b><span>g de carbohidratos</span></div>
    <div class="muted" style="font-size:15px;font-weight:600;margin-bottom:24px">${todayTotals().n} comida${todayTotals().n === 1 ? '' : 's'}</div>

    <h2 style="margin-bottom:14px">Registrar comida</h2>
    <button class="hero-action" data-act="foto"><span class="ico">${ICON.camera}</span><span style="flex:1"><b>Foto con IA</b><span>Saca una foto a tu plato</span></span>${ICON.chevron}</button>
    <div class="tile-grid">
      <button class="tile" data-act="describir"><span class="circ tint t-violet">${ICON.pencil}</span><b>Describir con IA</b><span>Escribe lo que comiste</span></button>
      <button class="tile" data-act="barcode"><span class="circ tint t-amber">${ICON.scan}</span><b>Código de barras</b><span>Escanea el envase</span></button>
    </div>
    <button class="wide-tile" data-act="manual"><span class="circ tint t-teal" style="width:32px;height:32px;border-radius:10px;background:var(--card-soft);display:grid;place-items:center">${ICON.plusCircle}</span>
      <span style="flex:1"><b style="font-size:15px">Ya sé los carbos</b><br><span class="muted">Escribe los gramos</span></span>${ICON.chevron}</button>

    <div class="section-title"><h2>Frecuentes</h2>${(db.favorites || []).length ? `<button class="link" data-act="fav-edit">${ui.favEdit ? 'Listo' : 'Editar'}</button>` : ''}</div>
    ${(db.favorites || []).length ? `<div class="fav-row">${db.favorites.map((f) => { const t = mealTotals(f.items, f.mult || 1); return `
      <div class="fav"><button class="fav-btn" data-fav="${f.id}">
        ${f.thumb ? `<img src="${f.thumb}" alt="">` : `<span class="fav-ic">${ICON.utensils}</span>`}
        <b>${esc(f.name)}</b><span class="muted small">${t.carbs} g carbos${t.ig != null ? ` · IG ${t.ig}` : ''}</span></button>
        ${ui.favEdit ? `<button class="fav-del" data-favdel="${f.id}" aria-label="Quitar de frecuentes">${ICON.x}</button>` : ''}</div>`; }).join('')}</div>`
      : '<p class="muted small" style="margin:0 4px">Cuando registres una comida, marca «Guardar en comidas frecuentes» para repetirla con un toque.</p>'}

    <div class="section-title"><h2>Tus macros</h2></div>
    <div class="card">
      <div class="row-between" style="margin-bottom:6px">
        <button class="back-btn" data-dayshift="-1" aria-label="Día anterior" style="width:34px;height:34px">${ICON.back}</button>
        <h3 style="text-transform:capitalize;text-align:center;flex:1">${esc(dayLabel(day))}</h3>
        <button class="back-btn" data-dayshift="1" aria-label="Día siguiente" style="width:34px;height:34px;transform:scaleX(-1)" ${isTodaySel ? 'disabled' : ''}>${ICON.back}</button>
      </div>
      <div class="kcal"><b>${fmt(t.kcal)} <small>kcal</small></b><span class="muted">${t.n} comida${t.n === 1 ? '' : 's'}</span></div>
      ${macroBar(t.pct)}
      <div class="macros">
        <div><span class="k"><i style="background:var(--carb)"></i>Carbos</span><b>${fmt(t.carbs)} <small>g</small></b><span class="muted small">${t.pct.carbs}% kcal</span></div>
        <div><span class="k"><i style="background:var(--prot)"></i>Proteínas</span><b>${fmt(t.prot)} <small>g</small></b><span class="muted small">${t.pct.prot}% kcal</span></div>
        <div><span class="k"><i style="background:var(--fat)"></i>Grasas</span><b>${fmt(t.fat)} <small>g</small></b><span class="muted small">${t.pct.fat}% kcal</span></div>
      </div>
      <p style="margin:14px 0 6px"><span class="muted">Fibra</span> <b>${fmt(t.fiber)} g</b> <span class="muted">· Carga glucémica del día</span> <b>${fmt(t.cg)}</b>${t.ig != null ? ` <span class="muted">· IG promedio</span> <b>${t.ig}</b>` : ''}</p>
      ${meals.length ? `<ul class="timeline" style="margin-top:6px">${meals.map((m) => `
        <li class="tl" style="grid-template-columns:52px 46px 1fr auto;align-items:start">
          <span class="time" style="padding-top:12px">${hhmm(m.t)}</span>
          ${m.thumb ? `<img src="${m.thumb}" alt="" style="width:28px;height:28px;border-radius:50%;object-fit:cover">` : `<span class="ic">${ICON.utensils}</span>`}
          <span><span class="what">${esc(m.name)}</span>
            <span class="muted small" style="display:block;margin:2px 0 6px">C ${fmt(m.carbs)} · P ${fmt(m.prot)} · G ${fmt(m.fat)} g · ${fmt(m.kcal)} kcal</span>
            <span style="display:flex;gap:6px;flex-wrap:wrap">${glyBadges(m.ig, m.cg ?? 0, true)}</span>
            ${responseHtml(mealRes(m))}</span>
          <span class="amt" style="display:flex;flex-direction:column;gap:4px"><button class="del" data-del="meal:${m.id}" aria-label="Borrar">${ICON.x}</button>${m.items?.length ? `<button class="del" data-repeat="${m.id}" aria-label="Repetir comida">${ICON.refresh}</button>` : ''}</span>
        </li>`).join('')}</ul>` : '<p class="muted center" style="margin:10px 0 0">Sin comidas registradas este día.</p>'}
    </div>
    ${weekChart()}
    <p class="muted small" style="margin:4px 4px 0">Totales de tus registros, no metas nutricionales. IG bajo ≤ 55, medio 56–69, alto ≥ 70. Carga glucémica baja ≤ 10, media 11–19, alta ≥ 20.</p>
  </main>`;
}

/* ---------- Insulina ---------- */

const insState = { units: '', kind: 'rapid', when: null };

function screenInsulina() {
  const rapidName = INSULINS[db.settings.insulin]?.name.split(' (')[0] || 'Rápida';
  const doses = db.doses.slice().sort((a, b) => b.t.localeCompare(a.t)).slice(0, 20);
  const valid = Number(insState.units) > 0 && insState.kind;
  return `<main class="screen no-actions">
    ${head('Insulina', 'Registra la insulina que te pusiste.')}
    <div class="muted" style="font-weight:600;font-size:15px">Unidades</div>
    <div class="units-row">
      <label class="units-input"><input id="ins-units" type="number" inputmode="decimal" step="${db.settings.step}" min="0" max="100" placeholder="0" value="${esc(insState.units)}" style="width:${(String(insState.units || '0').length) + 0.4}ch"><span>U</span></label>
      <div class="stepper"><button data-step="-1" aria-label="Menos">−</button><button data-step="1" aria-label="Más">+</button></div>
    </div>
    <div class="chips"><button class="chip" data-add="1">+1 U</button><button class="chip" data-add="5">+5 U</button></div>

    <div class="card" style="border-radius:32px">
      <h3 class="muted" style="margin-bottom:12px">Tipo de insulina</h3>
      <div class="radio-cards">
        <button class="radio-card ${insState.kind === 'rapid' ? 'on' : ''}" data-kind="rapid"><span class="rb"></span><span><b>Rápida</b><span class="muted">${esc(rapidName)}</span></span></button>
        <button class="radio-card ${insState.kind === 'basal' ? 'on' : ''}" data-kind="basal"><span class="rb"></span><span><b>Basal</b><span class="muted">${esc(db.settings.basalName || 'Basal')}</span></span></button>
      </div>
      <button class="link" style="margin:16px 4px 0" data-tab="ratios">Cambiar insulina</button>
      <div class="when">${ICON.clock}<span class="when-label">Cuándo</span>
        <div class="grow"><input id="ins-when" type="datetime-local" value="${insState.when || localInputValue()}"></div></div>
      <p class="muted center">${valid ? '' : 'Elige el tipo y escribe las unidades.'}</p>
      <button class="btn dark block" id="ins-save" ${valid ? '' : 'disabled'}>Guardar</button>
    </div>

    <div class="section-title"><h2>Últimas dosis</h2></div>
    <div class="card">${doses.length ? timelineHtml(doses.map((d) => ({ type: 'ins', t: d.t, id: d.id, what: `${d.kind === 'basal' ? 'Basal' : 'Rápida'}${isToday(d.t) ? '' : ` · ${new Date(d.t).toLocaleDateString('es-CL')}`}${d.note ? ` · ${d.note}` : ''}`, amt: `${fmt(d.units, 1)} <small>U</small>` })), true) : '<p class="muted center">Sin dosis registradas.</p>'}</div>
  </main>`;
}

/* ---------- Ratios ---------- */

function screenRatios() {
  const s = db.settings;
  const since = db.ratioHistory.length ? new Date(db.ratioHistory[db.ratioHistory.length - 1].t) : null;
  const ins = INSULINS[s.insulin];
  return `<main class="screen no-actions">
    ${head('Tus ratios', '', `<button class="round-btn" data-act="fuentes" aria-label="Fuentes">${ICON.help}</button>`)}
    ${hasRatios() ? `
      <span class="pill" style="color:var(--green)">${ICON.steth} Con la indicación que ingresaste</span>
      ${since ? `<div class="muted" style="font-weight:600;font-size:15px;margin:10px 0 18px">Rige desde el ${since.toLocaleDateString('es-CL', { day: 'numeric', month: 'long' })}</div>` : ''}
      <div class="muted small" style="margin-top:16px">Tu ratio · todo el día</div>
      <div class="ratio-big"><b>${fmt(s.icr, 1)}</b><span>g por 1 U</span></div>`
    : `<div class="info-box" style="margin-bottom:16px">${ICON.info}<span>Ingresa la indicación que te dio tu médico para que la app pueda calcular dosis.</span></div>`}

    <div class="card" style="border-radius:32px;margin-top:18px">
      <h3 class="muted">Corrección e insulina</h3>
      <div class="kv"><span>Sensibilidad</span><span>${s.isf ? `<b>${fmt(s.isf)}</b> <small>mg/dL por 1 U</small>` : '—'}</span></div>
      <div class="kv"><span>Meta de glucosa</span><span><b>${fmt(s.target)}</b> <small>mg/dL</small></span></div>
      <div class="kv"><span>Insulina rápida</span><b>${esc(ins?.name.split(' (')[0] || '—')} · ${fmt(s.diaHours, 1)} h</b></div>
      <div class="kv"><span>Tu lápiz marca de a</span><span><b>${fmt(s.step, 1)}</b> <small>U</small></span></div>
      <div class="kv"><span>Máximo de rápida en 6 h</span><span><b>${fmt(s.maxRapid6h)}</b> <small>U</small></span></div>
      ${s.basalName ? `<div class="kv"><span>Basal</span><b>${esc(s.basalName)}</b></div>` : ''}
      <button class="btn block" style="margin-top:16px" data-act="editar-ratios">${hasRatios() ? 'Cambiar mi indicación' : 'Ingresar mi indicación'}</button>
      ${db.ratioHistory.length > 1 ? `<details style="margin-top:14px"><summary class="link" style="justify-content:center;width:100%">Ver historial de indicaciones</summary>
        ${db.ratioHistory.slice().reverse().map((h) => `<p class="small" style="margin:10px 0 0"><b>${new Date(h.t).toLocaleDateString('es-CL')}</b> · ratio ${fmt(h.settings.icr, 1)} g/U · sensibilidad ${fmt(h.settings.isf)} · meta ${fmt(h.settings.target)}</p>`).join('')}
      </details>` : ''}
    </div>

    <h3 class="muted" style="margin:22px 4px 12px">También</h3>
    <button class="wide-tile" data-act="fuentes"><span class="circ" style="width:32px;height:32px;border-radius:10px;background:var(--card-soft);display:grid;place-items:center">${ICON.clipboard}</span>
      <span style="flex:1"><b style="font-size:15px">Fuentes clínicas</b><br><span class="muted">En qué se basan los cálculos</span></span>${ICON.chevron}</button>
  </main>`;
}

/* ---------- Ajustes ---------- */

function screenAjustes() {
  const r = db.reminders;
  const remCount = (r.basal.on ? 1 : 0) + (r.sensor.on ? 1 : 0) + r.custom.length;
  const notifOn = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  const sensorOk = Boolean(ui.glucose?.current) && !ui.glucose?.mock;
  const bk = ui.backupMeta ? ago(ui.backupMeta.savedAt) : null;
  const dot = (ok) => `<i class="sdot ${ok ? 'on' : ''}"></i>`;
  const row = (key, icon, tint, label, value = '', extra = '') => `
    <button class="srow" data-page="${key}">
      <span class="tint ${tint}">${icon}</span>
      <span class="srow-label">${label}</span>
      <span class="srow-value">${value}</span>${extra}${ICON.chevron}
    </button>`;
  return `<main class="screen no-actions">
    ${head('Ajustes')}
    <div class="hero-card">
      ${LOGO.replace('class="logo"', 'class="logo logo-lg"')}
      <div style="flex:1;min-width:0">
        <b>GlucoIA</b>
        <div class="status-line">
          <span>${dot(sensorOk)}Sensor</span>
          <span>${dot(notifOn)}Alertas</span>
          <span>${dot(Boolean(ui.backupMeta))}Respaldo</span>
        </div>
      </div>
    </div>

    <div class="group-title">Alertas</div>
    <div class="group">
      ${row('notificaciones', ICON.bell, 't-rose', 'Notificaciones', notifOn ? 'Activadas' : 'Desactivadas')}
      ${row('recordatorios', ICON.clock, 't-amber', 'Recordatorios', remCount ? `${remCount} activo${remCount === 1 ? '' : 's'}` : 'Ninguno')}
    </div>

    <div class="group-title">Tus datos</div>
    <div class="group">
      ${row('porciones', ICON.utensils, 't-green', 'Tus porciones', (db.portions || []).length ? `${db.portions.length} guardada${db.portions.length === 1 ? '' : 's'}` : 'Ninguna')}
      ${row('informe', ICON.file, 't-indigo', 'Informe PDF', 'Para tu control')}
      ${row('respaldo', ICON.cloud, 't-sky', 'Respaldo y datos', bk || '—')}
    </div>

    <div class="group-title">En tu iPhone</div>
    <div class="group">
      ${row('widget', ICON.widget, 't-violet', 'Widget y Siri')}
    </div>

    <div class="group-title">GlucoIA</div>
    <div class="group">
      ${row('aviso', ICON.shield, 't-teal', 'Aviso de uso', db.accepted ? 'Aceptado' : '<span class="lvl-low">Pendiente</span>')}
      ${row('conexion', ICON.plug, 't-green', 'Conexión y PIN', sensorOk ? 'Conectado' : ui.glucose?.mock ? 'Prueba' : 'Sin datos')}
      ${row('fuentes', ICON.book, 't-slate', 'Fuentes clínicas')}
    </div>

    <p class="muted small center" style="margin-top:24px">GlucoIA 0.1 · estimaciones con Claude de Anthropic</p>
  </main>`;
}

/* ---------- Páginas de Ajustes ---------- */

const PAGES = {
  notificaciones: { title: 'Notificaciones', html: () => notifCard() },
  recordatorios: { title: 'Recordatorios', html: () => remindersCard() },
  informe: { title: 'Informe PDF', html: () => reportCard() },
  porciones: { title: 'Tus porciones', html: () => portionsCard() },
  respaldo: {
    title: 'Respaldo y datos',
    html: () => `${cloudCard()}
      <div class="card">
        <h3 style="margin-bottom:6px">Archivo</h3>
        <p class="muted small" style="margin:0 0 12px">Una copia en un archivo, por si quieres guardarla tú.</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <button class="btn" data-act="exportar">Exportar</button>
          <label class="btn" style="text-align:center">Importar<input type="file" id="import" accept="application/json" hidden></label>
        </div>
      </div>
      <button class="btn block danger" data-act="borrar" style="margin-top:6px">Borrar todos los datos del teléfono</button>`,
  },
  widget: { title: 'Widget y Siri', html: () => shortcutsCard() },
  aviso: {
    title: 'Aviso de uso',
    html: () => `<div class="card"><h3 style="margin-bottom:10px">Aviso</h3>
      <label class="check" style="margin:0"><input type="checkbox" id="accept" ${db.accepted ? 'checked' : ''}>
        <span>Entiendo que GlucoIA no es un dispositivo médico: los carbohidratos que estima Claude y las dosis que calcula son sugerencias que pueden equivocarse, y reviso cada dosis antes de ponérmela.</span></label></div>
      <p class="muted small" style="margin:4px 4px 0">La dosis sugerida solo aparece después de aceptar este aviso.</p>`,
  },
  conexion: {
    title: 'Conexión y PIN',
    html: () => `<div class="card"><h3 style="margin-bottom:6px">Sensor</h3>
      <p class="muted small" style="margin:0">${ui.glucose ? (ui.glucose.mock ? 'Modo de prueba (datos simulados).' : `FreeStyle Libre vía LibreLinkUp · última lectura ${ago(ui.glucose.current?.t || Date.now())}.`) : esc(ui.gError || 'Sin conexión con LibreLinkUp todavía.')}</p></div>
      <div class="card"><h3 style="margin-bottom:6px">PIN</h3>
      <p class="muted small" style="margin:0 0 12px">El PIN se configura en Vercel (APP_PIN). Si lo cambiaste allá, vuelve a ingresarlo aquí.</p>
      <button class="btn block" data-act="cambiar-pin">Ingresar PIN de nuevo</button></div>`,
  },
};

function portionsCard() {
  const list = db.portions || [];
  return `<div class="card">
    <p class="muted small" style="margin:0 0 ${list.length ? 12 : 0}px">Cuando corriges los gramos o los carbos de un alimento que estimó Claude, GlucoIA guarda tu porción y Claude la usa en tus próximas fotos y descripciones.</p>
    ${list.length ? `<ul class="plist">${list.map((p) => `<li>
      <div class="grow"><div class="nm">${esc(p.nombre)}</div><div class="muted small">${[esc(p.porcion), `${fmt(p.gramos)} g`, `${fmt(p.carbohidratos_g, 1)} g carbos`].filter(Boolean).join(' · ')}</div></div>
      <button class="rm" data-pordel="${esc(p.key)}" aria-label="Olvidar">${ICON.x}</button></li>`).join('')}</ul>` : ''}
  </div>
  ${list.length ? '' : '<p class="muted small" style="margin:4px">Todavía no hay porciones: aparecen aquí cuando corriges una estimación y guardas la comida.</p>'}`;
}

function openSettingsPage(key) {
  if (key === 'fuentes') return openSources();
  const pg = PAGES[key]; if (!pg) return;
  const { el } = openSheet(`
    <div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2>${pg.title}</h2><span></span></div>
    <div id="sp" class="settings-page"></div>`, { full: true, onClose: () => { ui.page = null; } });
  ui.page = { key, el };
  drawPage();
}
function drawPage() {
  if (!ui.page || !document.body.contains(ui.page.el)) { ui.page = null; return; }
  const box = ui.page.el.querySelector('#sp');
  const y = ui.page.el.scrollTop;
  box.innerHTML = PAGES[ui.page.key].html();
  // Si el primer título repite el de la página, se oculta.
  const h = box.querySelector('.card:first-child > h3:first-child');
  if (h && PAGES[ui.page.key].title.toLowerCase().slice(0, 6) === h.textContent.trim().toLowerCase().slice(0, 6)) h.remove();
  bind(box);
  ui.page.el.scrollTop = y;
}

/* ---------- Tu noche ---------- */

function prevDate(date) {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
let modelCache = null;
function personalModel() {
  if (!modelCache) modelCache = fitModel(db.nights);
  return modelCache;
}
/** Completa noches terminadas con el sensor y vuelve a ajustar el modelo. */
function updateNights() {
  let changed = false;
  db.nights = db.nights.map((r) => { const x = resolveNight(r, db.cgm); if (x !== r) changed = true; return x; });
  modelCache = null;
  return changed;
}
async function pullServerNights() {
  if (ui.server === false || !db.pin) return;
  try {
    const r = await api('/api/sync');
    if (Array.isArray(r.nights) && r.nights.length) { db.nights = mergeNights(r.nights, db.nights); updateNights(); save(); }
  } catch (e) { if (/Upstash|501/.test(e.message)) ui.server = false; /* sin servidor: se aprende con lo guardado en el teléfono */ }
}

function currentNight() {
  const now = Date.now();
  const today = localParts(now, TZ).date;
  const exToday = db.exercise && localParts(new Date(db.exercise.since || db.exercise.until).getTime(), TZ).date === today;
  const flags = db.nightFlags?.date === today ? db.nightFlags : {};
  return nightRisk({ bg: currentBg(), now, cgm: db.cgm, doses: db.doses, meals: db.meals, settings: db.settings, flags, exerciseModeToday: Boolean(exToday), tz: TZ, model: personalModel() });
}
const LEVEL_CLS = { bajo: 'lvl-ok', medio: 'lvl-high', alto: 'lvl-low', 'sin-datos': 'lvl-none' };
const LEVEL_LABEL = { bajo: 'Riesgo bajo', medio: 'Riesgo moderado', alto: 'Riesgo alto' };

/** Guarda el pronóstico de esta noche (una vez, desde la hora de Tu noche) para aprender en la mañana. */
function rememberNight(r) {
  const lp = localParts(Date.now(), TZ);
  if (r.level === 'sin-datos' || lp.hour < db.alertPrefs.nightHour) return;
  if (db.nights.some((n) => n.date === lp.date)) return;
  const bg = currentBg();
  db.nights.push(snapshot({ date: lp.date, t0: Date.now(), bg: bg.v, rulesPoints: r.rulesPoints, level: r.level, prob: r.prob, personal: r.personal }));
  db.nights = db.nights.slice(-180);
  modelCache = null;
  save();
}

function learningHtml(compact = false) {
  const m = personalModel();
  if (m.n < MIN_NIGHTS) {
    return `<div class="tag" style="margin-top:${compact ? 10 : 0}px">${ICON.cap} Aprendiendo de ti</div>
      ${compact ? '' : '<h3 style="margin:12px 0 4px;font-size:17px">Aprendiendo de ti</h3>'}
      <p class="muted" style="margin:8px 0 0">Llevas ${m.n} ${m.n === 1 ? 'noche' : 'noches'} con datos. ${MIN_NIGHTS - m.n === 1 ? 'Con 1 noche más' : `En ${MIN_NIGHTS - m.n} noches más`} se puede activar tu modelo personal.</p>
      <div class="progress"><span style="width:${(m.n / MIN_NIGHTS) * 100}%"></span></div>
      <div class="muted small" style="text-align:right">${m.n} / ${MIN_NIGHTS} noches</div>`;
  }
  const stats = `${m.hypoNights ? `Bajas detectadas: ${m.caught} de ${m.hypoNights}. ` : 'Aún no hay noches con bajas. '}Falsas alarmas de riesgo alto: ${m.falseHigh}.`;
  if (!m.active) {
    return `<div class="tag">${ICON.cap} Modelo personal en espera</div>
      <p class="muted" style="margin:8px 0 0">Con tus ${m.n} noches, la corrección personal todavía no predice mejor que las reglas (error medio ${m.maeRules} mg/dL). Sigue aprendiendo cada noche.</p>
      ${compact ? '' : `<p class="muted small" style="margin:8px 0 0">${stats}</p>`}`;
  }
  return `<div class="tag on">${ICON.cap} Modelo personal activo</div>
    <p class="muted" style="margin:8px 0 0">Aprendido de ${m.n} noches. Error medio del pronóstico: <b style="color:var(--text)">${m.maePersonal} mg/dL</b> (solo reglas: ${m.maeRules}).</p>
    ${compact ? '' : `<p class="muted small" style="margin:8px 0 0">${stats}</p>
    <p class="muted small" style="margin:6px 0 0">Tu patrón: a las 4 h la glucosa suele quedar ${fmtSigned(m.corr[3])} mg/dL y a las 8 h ${fmtSigned(m.corr[7])} mg/dL respecto del pronóstico de reglas.</p>`}`;
}
const fmtSigned = (x) => `${x > 0 ? '+' : ''}${fmt(x)}`;

function nightCard() {
  const lp = localParts(Date.now(), TZ);
  let body;
  if (lp.hour >= 5 && lp.hour < 13) {
    const last = nightSummary(db.cgm, lp.date, TZ);
    const rec = db.nights.find((n) => n.date === prevDate(lp.date));
    const pred = rec ? { label: LEVEL_LABEL[rec.level] || '', predMin: rec.pred ? Math.min(...rec.pred.filter((v) => v != null)) : null } : null;
    body = last
      ? `<div class="muted" style="font-weight:600;margin-top:10px">Anoche: mínimo <b style="color:var(--text)">${last.min} mg/dL</b> · ${last.below70 ? `<span class="lvl-low">${last.below70} min bajo 70</span>` : 'sin bajas'}</div>
         ${pred ? `<div class="muted small">Pronóstico de anoche: ${esc(pred.label.toLowerCase())}${pred.predMin ? ` (mínimo ${pred.predMin})` : ''}</div>` : ''}`
      : '<div class="muted" style="font-weight:600;margin-top:10px">Sin datos suficientes de anoche.</div>';
  } else if (lp.hour >= 21 || lp.hour < 5) {
    const r = currentNight();
    rememberNight(r);
    body = `<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span class="pill ${LEVEL_CLS[r.level]}"><i class="dot"></i>${esc(r.label)}</span>
      ${r.predMin ? `<span class="muted" style="font-weight:600">Mínimo pronosticado ${r.predMin} mg/dL</span>` : ''}</div>`;
  } else {
    body = `<div class="muted" style="font-weight:600;font-size:15px;margin-top:10px">Se calcula a las ${db.alertPrefs.nightHour}:00</div>`;
  }
  return `<button class="card wide-tile" data-act="noche" style="display:block;margin-top:14px">
    <div class="list-row"><span class="circ tint t-indigo">${ICON.moon}</span><h3 class="grow" style="font-size:17px">Tu noche</h3>${ICON.chevron}</div>${body}
    <div style="margin-top:12px">${learningHtml(true)}</div></button>`;
}

function forecastSvg(points) {
  if (!points?.length) return '';
  const W = 340, H = 150, L = 28, R = 8, T = 8, B = 22;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (v) => T + (1 - (Math.min(Math.max(v, 40), 300) - 40) / 260) * (H - T - B);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const ticks = [];
  for (let h = 0; h * 3600000 <= t1 - t0; h += 2) {
    const t = t0 + h * 3600000;
    const last = (t1 - t) < 3600000;
    ticks.push(`<text class="lbl" x="${x(t)}" y="${H - 6}" text-anchor="${h === 0 ? 'start' : last ? 'end' : 'middle'}">${hhmm(t)}</text>`);
  }
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Pronóstico de glucosa">
    <rect class="band" x="${L}" y="${y(180)}" width="${W - L - R}" height="${y(70) - y(180)}" rx="4"/>
    ${[70, 180].map((v) => `<text class="lbl" x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`).join('')}
    ${ticks.join('')}
    <path class="line" d="${d}" stroke-dasharray="6 5"/>
  </svg></div>`;
}

function openNightSheet() {
  const { el } = openSheet(`
    <div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2>Tu noche</h2><span></span></div>
    <div id="night"></div>`, { full: true });
  const box = el.querySelector('#night');
  const draw = () => {
    const r = currentNight();
    const today = localParts(Date.now(), TZ).date;
    const flags = db.nightFlags?.date === today ? db.nightFlags : {};
    const past = [];
    for (let i = 0, d = today; i < 7; i++) { const n = nightSummary(db.cgm, d, TZ); if (n) past.push(n); d = prevDate(d); }
    box.innerHTML = `
      <div class="card">
        <span class="pill ${LEVEL_CLS[r.level]}" style="font-size:15px"><i class="dot"></i>${esc(r.label)}</span>
        ${r.predMin ? `<div class="g-big" style="margin-top:14px;align-items:baseline"><span class="g-num" style="font-size:44px">${r.predMin}</span><span class="g-unit">mg/dL</span></div>
          <div class="muted" style="font-weight:600">Mínimo pronosticado${r.predMinAt ? ` · ${hhmm(r.predMinAt)}` : ''}</div>` : ''}
        ${r.personal ? `<div class="muted" style="font-weight:600;margin-top:4px">Probabilidad de bajar de 70: <b style="color:var(--text)">${Math.round(r.prob * 100)}%</b> · modelo personal</div>` : ''}
        ${r.advice ? `<p style="font-size:15px;margin:12px 0 0">${esc(r.advice)}</p>` : ''}
      </div>
      ${r.points?.length ? `<div class="card" style="padding:14px 10px 6px"><h3 style="margin:0 10px 6px">Pronóstico próximas 8 h</h3>${forecastSvg(r.points)}</div>` : ''}
      <div class="card"><h3 style="margin-bottom:8px">Por qué</h3>
        <ul style="margin:0;padding-left:20px;line-height:1.5">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div class="card">${learningHtml()}</div>
      <div class="card"><h3>Hoy</h3>
        <label class="check" style="margin-top:12px"><input type="checkbox" data-flag="exercise" ${flags.exercise ? 'checked' : ''}><span>Hice ejercicio (también cuenta si activaste el modo ejercicio)</span></label>
        <label class="check" style="margin:0"><input type="checkbox" data-flag="alcohol" ${flags.alcohol ? 'checked' : ''}><span>Tomé alcohol</span></label>
      </div>
      <div class="card"><h3 style="margin-bottom:6px">Tus últimas noches</h3>
        ${past.length ? past.map((n) => { const rec = db.nights.find((x) => x.date === prevDate(n.date)); return `<div class="kv" style="padding:12px 0;font-size:14px;display:block">
          <div class="row-between"><span>${new Date(`${n.date}T12:00:00Z`).toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
          <span>mín <b style="font-size:15px">${n.min}</b> ${n.below70 ? `<small class="lvl-low">· ${n.below70} min bajo 70</small>` : '<small>· sin bajas</small>'}</span></div>
          ${rec ? `<div class="muted small" style="margin-top:2px">Se había pronosticado: ${esc((LEVEL_LABEL[rec.level] || '').toLowerCase())}${rec.prob != null ? ` (${Math.round(rec.prob * 100)}%)` : ''}</div>` : ''}</div>`; }).join('')
          : '<p class="muted small" style="margin:0">Aún no hay noches completas guardadas.</p>'}
      </div>
      <p class="muted small" style="margin:6px 4px 0">Estimación con reglas y el modelo de insulina y carbohidratos de Loop, corregida con tus propias noches cuando el modelo personal está activo. No es un modelo validado clínicamente, no cambia el cálculo de dosis y no reemplaza las alarmas de tu sensor.</p>`;
    box.querySelectorAll('[data-flag]').forEach((c) => c.addEventListener('change', () => {
      const cur = db.nightFlags?.date === today ? db.nightFlags : { date: today };
      db.nightFlags = { ...cur, date: today, [c.dataset.flag]: c.checked };
      save(); draw();
    }));
  };
  draw();
}

/* ---------- Resumen semanal ---------- */

function weeklyCard() {
  return `<button class="card wide-tile" data-act="semana" style="display:flex;margin-top:10px">
    <span class="circ tint t-sky">${ICON.calendar}</span><span style="flex:1"><b>Tu semana</b><br><span class="muted small">Resumen de los domingos con Claude</span></span>${ICON.chevron}</button>`;
}

function openWeekly() {
  const { el } = openSheet(`
    <div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2>Tu semana</h2><span></span></div>
    <div id="wk"><div class="loader"><i></i>Cargando…</div></div>`, { full: true });
  const box = el.querySelector('#wk');
  const list = (arr) => (arr?.length ? `<ul style="margin:6px 0 0;padding-left:18px;line-height:1.5">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
  const delta = (a, b, unit = '', invert = false) => {
    if (a == null || b == null) return '';
    const d = Math.round((a - b) * 10) / 10; if (!d) return '<span class="muted small"> = </span>';
    const good = invert ? d < 0 : d > 0;
    return `<span class="small" style="color:${good ? 'var(--ok)' : 'var(--low)'}"> ${d > 0 ? '+' : ''}${fmt(d, 1)}${unit}</span>`;
  };
  const draw = (w) => {
    if (!w) {
      box.innerHTML = `<div class="card"><p class="muted" style="margin:0 0 12px">Todavía no hay un resumen. Llega cada domingo a las ${db.alertPrefs.weeklyHour || 20}:00, o puedes generarlo ahora.</p>
        <button class="btn dark block" id="wk-gen">Generar ahora</button></div>`;
    } else {
      const s = w.summary || {}; const n = w.numbers || {}; const p = w.previous || {};
      const slots = Object.entries(w.meals || {});
      box.innerHTML = `
        <p class="muted small" style="margin:0 4px 10px">Semana del ${esc(w.semana?.desde?.split('-').reverse().join('/') || '')} al ${esc(w.semana?.hasta?.split('-').reverse().join('/') || '')}${s.sinIA ? ' · sin Claude' : ''}</p>
        <div class="card"><h2 style="margin-bottom:6px">${esc(s.titulo || 'Tu semana')}</h2><p style="margin:0">${esc(s.como_estuviste || '')}</p></div>
        <div class="card"><div class="stats-grid">
          <div><div class="muted small">En rango</div><div class="stat-big">${n.tiempo_en_rango_pct != null ? fmt(n.tiempo_en_rango_pct, 1) : '—'}%${delta(n.tiempo_en_rango_pct, p.tiempo_en_rango_pct, ' pts')}</div></div>
          <div><div class="muted small">Bajo 70</div><div class="stat-big">${n.bajo_70_pct != null ? fmt(n.bajo_70_pct, 1) : '—'}%${delta(n.bajo_70_pct, p.bajo_70_pct, ' pts', true)}</div></div>
          <div><div class="muted small">Promedio</div><div class="stat-big">${n.promedio ?? '—'}<small> mg/dL</small></div></div>
          <div><div class="muted small">Variabilidad</div><div class="stat-big">${n.cv_pct != null ? fmt(n.cv_pct, 1) : '—'}%</div></div>
        </div></div>
        ${s.seguridad?.length ? `<div class="card" style="border-color:#f3c9c7"><h3 class="lvl-low">Primero lo importante</h3>${list(s.seguridad)}</div>` : ''}
        ${s.lo_que_funciono?.length ? `<div class="card"><h3>Lo que funcionó</h3>${list(s.lo_que_funciono)}</div>` : ''}
        ${s.patrones?.length ? `<div class="card"><h3>Patrones</h3>${s.patrones.map((x) => `<p style="margin:10px 0 0">${esc(x.texto)}<br><span class="muted small">${esc(x.evidencia)}</span></p>`).join('')}</div>` : ''}
        ${s.conversar_con_tu_medico?.length ? `<div class="card"><h3>Para conversar con tu médico</h3>${s.conversar_con_tu_medico.map((x) => `<p style="margin:10px 0 0">${esc(x.tema)}<br><span class="muted small">${esc(x.evidencia)}</span></p>`).join('')}
          <p class="muted small" style="margin:10px 0 0">GlucoIA no cambia tu indicación: cualquier ajuste de ratio, sensibilidad o basal lo define tu equipo tratante.</p></div>` : ''}
        ${s.para_esta_semana?.length ? `<div class="card"><h3>Para esta semana</h3>${list(s.para_esta_semana)}</div>` : ''}
        ${slots.length ? `<div class="card"><h3 style="margin-bottom:6px">Tus comidas</h3><table class="breakdown">
          <tr><td class="muted">Horario</td><td class="muted" style="text-align:right">Subida</td><td class="muted" style="text-align:right">A las 3 h</td><td class="muted" style="text-align:right">g/U</td></tr>
          ${slots.map(([k, v]) => `<tr><td style="text-transform:capitalize">${k} <span class="muted small">(${v.comidas})</span></td><td style="text-align:right">${v.subida_prom != null ? `+${v.subida_prom}` : '—'}</td><td style="text-align:right">${v.glucosa_3h_prom ?? '—'}</td><td>${v.ratio_efectivo_prom ?? '—'}</td></tr>`).join('')}
        </table><p class="muted small" style="margin:0">Promedios de las comidas con datos completos del sensor y sin otra comida en las 3 h siguientes.</p></div>` : ''}
        <button class="btn block" id="wk-gen">Volver a generar</button>
        <p class="muted small center" style="margin:10px 0 0">Cada resumen usa una consulta a Claude (≈ US$0,02).</p>`;
    }
    box.querySelector('#wk-gen')?.addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Generando…';
      try { draw(await api('/api/weekly', { method: 'POST' })); } catch (er) { toast(er.message); e.target.disabled = false; e.target.textContent = 'Generar ahora'; }
    });
  };
  api('/api/weekly').then(draw).catch((e) => { box.innerHTML = `<div class="card"><p class="error" style="margin:0">${esc(/Upstash|501/.test(e.message) ? 'El resumen semanal necesita Upstash conectado (ver README).' : e.message)}</p></div>`; });
}

/* ---------- Respaldo, widget y Siri (Ajustes) ---------- */

function cloudCard() {
  const m = ui.backupMeta;
  return `<div class="card">
    <h3 style="margin-bottom:6px">Respaldo en la nube</h3>
    <p class="muted small" style="margin:0 0 12px" id="bk-status">${m ? `Último respaldo: ${new Date(m.savedAt).toLocaleString('es-CL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} · ${m.meals} comidas, ${m.doses} dosis.` : 'Se respalda solo, un minuto después de cada cambio, en tu base de datos de Upstash.'}</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <button class="btn" data-act="backup-now">Respaldar ahora</button>
      <button class="btn" data-act="backup-restore">Restaurar</button>
    </div>
  </div>`;
}

function shortcutsCard() {
  const base = location.origin;
  return `<div class="card">
    <h3 style="margin-bottom:10px">Widget y Siri</h3>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <button class="btn dark" data-act="copy-widget">Copiar script</button>
      <button class="btn" data-act="copy-url">Copiar dirección</button>
    </div>
    <p class="muted small" style="margin:8px 0 0">Toca cada título para ver los pasos.</p>
    <details style="margin-top:12px"><summary class="link" style="font-size:15px">Widget en la pantalla de inicio o bloqueada</summary>
      <ol class="small" style="padding-left:18px;line-height:1.55;margin:10px 0 0">
        <li>Instala <b>Scriptable</b> desde el App Store (gratis).</li>
        <li>Toca <b>Copiar script</b>, abre Scriptable, toca + , pega y nómbralo <b>GlucoIA</b>.</li>
        <li>Ejecútalo una vez con ▶ e ingresa tu PIN (queda en el llavero del iPhone).</li>
        <li>Mantén presionada la pantalla de inicio → + → Scriptable → elige tamaño → toca el widget → Script: <b>GlucoIA</b>. En la pantalla bloqueada: mantén presionada → Personalizar → widgets → Scriptable.</li>
      </ol>
      <p class="muted small" style="margin:8px 0 0">iOS actualiza los widgets cada 5 a 15 minutos.</p>
    </details>
    <details style="margin-top:12px"><summary class="link" style="font-size:15px">«Oye Siri, mi glucosa»</summary>
      <ol class="small" style="padding-left:18px;line-height:1.55;margin:10px 0 0">
        <li>App <b>Atajos</b> → + → Agregar acción → <b>Obtener contenido de URL</b>.</li>
        <li>URL: <code>${esc(base)}/api/widget?format=text</code> → Mostrar más → Encabezados → Agregar nuevo encabezado: clave <code>x-app-pin</code>, valor tu PIN.</li>
        <li>Agrega <b>Leer texto</b>.</li>
        <li>Toca el nombre arriba y ponle <b>Mi glucosa</b>.</li>
        <li>Pruébalo tocando ▶ dentro de Atajos. Después: «Oye Siri, mi glucosa».</li>
      </ol>
    </details>
    <details style="margin-top:12px"><summary class="link" style="font-size:15px">«Oye Siri, registrar insulina»</summary>
      <ol class="small" style="padding-left:18px;line-height:1.55;margin:10px 0 0">
        <li>Atajos → + → <b>Pedir entrada</b> → Tipo: Número → Pregunta: ¿Cuántas unidades?</li>
        <li><b>Elegir del menú</b> con dos opciones: <b>Rápida</b> y <b>Basal</b>.</li>
        <li>Dentro de cada opción: <b>Obtener contenido de URL</b> → <code>${esc(base)}/api/log</code> → Método: POST → Encabezado <code>x-app-pin</code> con tu PIN → Cuerpo: JSON con <code>type</code> = <code>rapid</code> (o <code>basal</code>) y <code>value</code> = Entrada proporcionada (tipo Número).</li>
        <li>Después del menú: <b>Obtener valor del diccionario</b> → Clave <code>message</code> → <b>Leer texto</b>.</li>
        <li>Nombra el atajo <b>Registrar insulina</b>.</li>
      </ol>
      <p class="muted small" style="margin:8px 0 0">Igual puedes registrar glucosa (<code>bg</code>) o carbohidratos (<code>carbs</code>). Las dosis cuentan de inmediato para las alertas y aparecen en la app al abrirla.</p>
    </details>
  </div>`;
}

async function copyText(t, msg) {
  try { await navigator.clipboard.writeText(t); toast(msg); }
  catch { prompt('Copia este texto:', t); }
}

/* ---------- Notificaciones ---------- */

function b64ToU8(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

async function notifStatus() {
  const el = $('#notif-status'); if (!el) return;
  const on = $('#notif-on'); const test = $('#notif-test'); const off = $('#notif-off');
  if (!pushSupported()) {
    el.textContent = isStandalone() ? 'Este teléfono no permite notificaciones web (necesitas iOS 16.4 o superior).' : 'Para recibir notificaciones en el iPhone, primero agrega GlucoIA a tu pantalla de inicio desde Safari y ábrela desde ahí.';
    on.hidden = true; return;
  }
  let server = null;
  try { server = await api('/api/push'); ui.server = true; } catch (e) {
    el.textContent = /Upstash|501/.test(e.message) ? 'Falta conectar Upstash Redis en Vercel (ver README).' : e.message;
    on.hidden = true; return;
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  const active = sub && Notification.permission === 'granted';
  // El teléfono tiene suscripción pero el servidor la perdió (iOS la renueva a veces): se vuelve a registrar.
  if (active && server.subscriptions === 0) {
    try { await api('/api/push', { method: 'POST', body: JSON.stringify({ action: 'subscribe', subscription: sub.toJSON() }) }); server.subscriptions = 1; server.resubscribed = true; } catch { /* se muestra abajo */ }
  }
  const diag = $('#notif-diag'); if (diag) diag.innerHTML = serverDiagHtml(server, Boolean(active));
  on.hidden = Boolean(active); test.hidden = !active; off.hidden = !active;
  el.innerHTML = active
    ? `Activadas en este teléfono.${server.cron ? '' : ' <b>Falta programar el cron</b> (CRON_SECRET y cron-job.org, ver README): sin eso no llegan las alertas.'}`
    : Notification.permission === 'denied' ? 'Bloqueaste las notificaciones. Actívalas en Ajustes del iPhone → Notificaciones → GlucoIA.' : 'Desactivadas.';
}

/** Estado del servidor: si el cron corre, si lee el sensor, cuántos teléfonos reciben y la última «Tu noche». */
function serverDiagHtml(s, active) {
  const ok = (good, text) => `<li class="${good ? '' : 'bad'}"><i class="sdot ${good ? 'on' : ''}"></i><span>${text}</span></li>`;
  const rows = [];
  const cronMin = s.lastCron?.at ? minsAgo(s.lastCron.at) : null;
  if (!s.cron) rows.push(ok(false, 'Falta CRON_SECRET en Vercel: sin eso el servidor no revisa tu glucosa ni calcula Tu noche.'));
  else if (cronMin == null) rows.push(ok(false, 'El servidor todavía no se ha revisado nunca. Revisa en cron-job.org que el cronjob esté activo, cada 5 minutos, con la URL de /api/cron y tu clave.'));
  else if (cronMin > 15) rows.push(ok(false, `El servidor no se revisa ${cronMin > 1440 ? `desde el ${new Date(s.lastCron.at).toLocaleDateString('es-CL', { day: 'numeric', month: 'long' })}` : ago(s.lastCron.at)}. Revisa en cron-job.org que el cronjob siga activo (lo desactivan si falla varias veces seguidas).`));
  else rows.push(ok(true, `El servidor revisó tu glucosa ${ago(s.lastCron.at)}.`));
  if (s.lastCron?.sensorError) rows.push(ok(false, `El servidor no pudo leer el sensor: ${esc(s.lastCron.sensorError)}`));
  rows.push(ok(s.subscriptions > 0, s.subscriptions > 0 ? `${s.subscriptions} teléfono${s.subscriptions === 1 ? '' : 's'} recibe${s.subscriptions === 1 ? '' : 'n'} notificaciones${s.resubscribed ? ' (lo volví a registrar recién)' : ''}.` : active ? 'El servidor no tiene registrado este teléfono. Desactiva y vuelve a activar las notificaciones.' : 'Ningún teléfono recibe notificaciones.'));
  if (db.alertPrefs.nightOn) {
    const n = s.night;
    rows.push(ok(Boolean(n && n.level !== 'sin-datos'), n ? `Última Tu noche: ${dayLabel(n.date).toLowerCase()} a las ${hhmm(n.computedAt)}, ${esc(n.label.toLowerCase())}.` : 'Tu noche todavía no se ha calculado en el servidor.'));
  }
  return `<ul class="diag">${rows.join('')}</ul>`;
}

async function enableNotifications() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('No diste permiso para notificaciones.');
    const { publicKey } = await api('/api/push');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(publicKey) });
    await api('/api/push', { method: 'POST', body: JSON.stringify({ action: 'subscribe', subscription: sub.toJSON() }) });
    await syncNow();
    toast('Notificaciones activadas');
  } catch (e) { toast(e.message || 'No se pudieron activar.'); }
  notifStatus();
}
async function disableNotifications() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('/api/push', { method: 'POST', body: JSON.stringify({ action: 'unsubscribe', endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe();
  }
  toast('Notificaciones desactivadas'); notifStatus();
}

function notifCard() {
  const p = db.alertPrefs;
  const tog = (k, label, extra = '') => `<label class="check" style="margin:0 0 12px"><input type="checkbox" data-pref="${k}" ${p[k] ? 'checked' : ''}><span style="flex:1">${label}</span>${extra}</label>`;
  const num = (k, min, max) => `<input type="number" inputmode="numeric" data-prefnum="${k}" value="${p[k]}" min="${min}" max="${max}" class="input" style="width:84px;padding:6px 8px;text-align:center">`;
  return `<div class="card">
    <h3 style="margin-bottom:6px">Notificaciones</h3>
    <p class="muted small" id="notif-status" style="margin:0 0 10px">Revisando…</p>
    <div id="notif-diag" style="margin:0 0 14px"></div>
    <button class="btn dark block" id="notif-on" hidden>Activar notificaciones</button>
    <button class="btn block" id="notif-test" hidden>Enviar una prueba</button>
    <div style="margin-top:16px">
      <p class="small" style="margin:0 0 12px"><b>Muy baja (bajo 54):</b> siempre se avisa, cada 15 min.</p>
      ${tog('lowOn', 'Baja, bajo', num('low', 60, 90))}
      ${tog('predictOn', 'Baja prevista en los próximos 30 min')}
      ${tog('highOn', 'Alta, sobre', num('high', 160, 400))}
      ${tog('lossOn', 'Sin lecturas por más de 30 min')}
      ${tog('bolusOn', 'Aviso de bolo: comida sin dosis o subida sin comida ni dosis')}
      ${tog('weeklyOn', 'Resumen semanal los domingos a las 20:00')}
      ${tog('goalOn', 'Meta diaria: avisar si llego a', `<select data-prefnum="goalPct" class="input" style="width:84px;padding:6px 8px">${[50, 60, 70, 75, 80, 85, 90].map((v) => `<option value="${v}" ${p.goalPct === v ? 'selected' : ''}>${v}%</option>`).join('')}</select>`)}
      ${tog('patternsOn', 'Avisos de patrones (altas o bajas que se repiten)')}
      <label class="check" style="margin:0 0 12px"><span style="flex:1;padding-left:28px" class="muted">Meta y patrones a las</span><select data-prefnum="dailyHour" class="input" style="width:96px;padding:6px 8px">${[19, 20, 21, 22, 23].map((h) => `<option value="${h}" ${p.dailyHour === h ? 'selected' : ''}>${h}:00</option>`).join('')}</select></label>
      ${tog('nightOn', 'Tu noche a las', `<select data-prefnum="nightHour" class="input" style="width:96px;padding:6px 8px">${[21, 22, 23].map((h) => `<option value="${h}" ${p.nightHour === h ? 'selected' : ''}>${h}:00</option>`).join('')}</select>`)}
    </div>
    <button class="btn block danger" id="notif-off" hidden>Desactivar en este teléfono</button>
    <p class="muted small" style="margin:12px 0 0">Llegan con unos minutos de retraso y dependen de internet. No reemplazan las alarmas de la app LibreLink: mantenlas activadas.</p>
  </div>`;
}

/* ---------- Recordatorios ---------- */

const WEEK = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
function remindersCard() {
  const r = db.reminders;
  const start = r.sensor.start ? new Date(r.sensor.start) : null;
  const endStr = start ? new Date(start.getTime() + r.sensor.days * 86400000).toLocaleString('es-CL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  return `<div class="card">
    <h3 style="margin-bottom:6px">Recordatorios</h3>
    <p class="muted small" style="margin:0 0 14px">Llegan como notificación (necesitan las notificaciones activadas).</p>
    <label class="check" style="margin:0 0 8px"><input type="checkbox" data-rem="basal.on" ${r.basal.on ? 'checked' : ''}><span style="flex:1">Insulina basal${db.settings.basalName ? ` (${esc(db.settings.basalName)})` : ''} a las</span>
      <input type="time" data-remv="basal.time" value="${esc(r.basal.time)}" class="input" style="width:124px;padding:6px 8px"></label>
    <p class="muted small" style="margin:0 0 14px 36px">Si a esa hora no hay basal registrada en las últimas 20 h te avisa, y otra vez una hora después.</p>
    <label class="check" style="margin:0 0 8px"><input type="checkbox" data-rem="sensor.on" ${r.sensor.on ? 'checked' : ''}><span style="flex:1">Cambio de sensor cada</span>
      <select data-remv="sensor.days" class="input" style="width:96px;padding:6px 8px">${[14, 15].map((d) => `<option value="${d}" ${r.sensor.days === d ? 'selected' : ''}>${d} días</option>`).join('')}</select></label>
    <div style="margin:0 0 14px 36px">
      <label class="muted small" style="display:block;margin-bottom:4px">Lo pusiste el</label>
      <input type="datetime-local" data-remv="sensor.start" value="${start ? localInputValue(start) : ''}" class="input" style="padding:8px 10px">
      <p class="muted small" style="margin:6px 0 0">${start ? `Vence: ${esc(endStr)}. Te aviso el día antes a las 20:00 y 2 h antes.` : 'Si lo dejas vacío, se usa la fecha que informa LibreLinkUp.'}</p>
    </div>
    <h3 style="font-size:14px;margin:4px 0 8px">Otros</h3>
    ${r.custom.map((c) => `<div class="rem-row">
      <div style="flex:1"><b>${esc(c.text)}</b><div class="muted small">${esc(c.time)} · ${c.days?.length ? c.days.map((d) => WEEK[d]).join(' ') : 'todos los días'}</div></div>
      <button class="del" data-remdel="${c.id}" aria-label="Borrar recordatorio">${ICON.x}</button></div>`).join('')}
    <div class="rem-new">
      <input id="rem-text" class="input" maxlength="60" placeholder="ej. Cambiar aguja del lápiz">
      <div style="display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:8px;align-items:center"><input id="rem-time" type="time" value="09:00" class="input" style="margin:0">
        <button class="btn dark" id="rem-add">Agregar</button></div>
      <div class="week">${WEEK.map((w, i) => `<label><input type="checkbox" data-wd="${i}"><span>${w}</span></label>`).join('')}</div>
      <p class="muted small" style="margin:4px 0 0">Sin días marcados = todos los días.</p>
    </div>
  </div>`;
}

function wireReminders(root) {
  const setPath = (path, val) => { const [a, b] = path.split('.'); db.reminders[a] = { ...db.reminders[a], [b]: val }; save(); };
  root.querySelectorAll('[data-rem]').forEach((c) => c.addEventListener('change', () => { setPath(c.dataset.rem, c.checked); render(); }));
  root.querySelectorAll('[data-remv]').forEach((c) => c.addEventListener('change', () => {
    const k = c.dataset.remv;
    let v = c.value;
    if (k === 'sensor.days') v = Number(v);
    if (k === 'sensor.start') v = v ? new Date(v).toISOString() : null;
    setPath(k, v); render();
  }));
  root.querySelectorAll('[data-remdel]').forEach((b) => b.addEventListener('click', () => {
    db.reminders.custom = db.reminders.custom.filter((c) => c.id !== b.dataset.remdel); save(); render();
  }));
  root.querySelector('#rem-add')?.addEventListener('click', () => {
    const text = root.querySelector('#rem-text').value.trim();
    const time = root.querySelector('#rem-time').value;
    if (!text || !time) return toast('Escribe el recordatorio y su hora.');
    const days = [...root.querySelectorAll('[data-wd]')].filter((x) => x.checked).map((x) => Number(x.dataset.wd));
    db.reminders.custom.push({ id: uid(), text, time, days, on: true });
    save(); render(); toast('Recordatorio agregado');
  });
}

/* ---------- Informe PDF ---------- */

function reportCard() {
  return `<div class="card">
    <h3 style="margin-bottom:6px">Informe para tu control</h3>
    <p class="muted small" style="margin:0 0 14px">PDF con tiempo en rangos, perfil AGP, GMI, variabilidad, hipoglucemias, insulina, comidas y detalle por día. Se arma en tu teléfono.</p>
    <label class="field"><span>Nombre en el informe <small>opcional</small></span><input id="rep-name" class="input" maxlength="60" value="${esc(db.reportName || '')}"></label>
    <label class="field"><span>Período</span><select id="rep-days" class="input">${[7, 14, 30, 90].map((d) => `<option value="${d}" ${d === 14 ? 'selected' : ''}>Últimos ${d} días</option>`).join('')}</select></label>
    <button class="btn dark block" data-act="reporte" id="rep-btn">Generar PDF</button>
  </div>`;
}

async function makeReport() {
  const btn = $('#rep-btn');
  const days = Number($('#rep-days')?.value || 14);
  db.reportName = ($('#rep-name')?.value || '').trim(); save();
  if (btn) { btn.disabled = true; btn.textContent = 'Generando…'; }
  try {
    const rep = buildReport({ cgm: db.cgm, doses: db.doses, meals: db.meals, settings: db.settings, days, tz: TZ });
    if (!rep.readings) throw new Error('Aún no hay lecturas del sensor guardadas para ese período.');
    const { buildPdf } = await import('./pdf.js');
    const doc = await buildPdf(rep, { name: db.reportName, tz: TZ });
    const fname = `GlucoIA-informe-${new Date().toISOString().slice(0, 10)}.pdf`;
    const blob = doc.output('blob');
    const file = new File([blob], fname, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Informe de glucosa' }).catch(() => {});
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fname; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    if (rep.days > 14 && rep.sensorUse < 70) toast(`Ojo: el sensor tiene datos solo el ${rep.sensorUse}% del período.`);
  } catch (e) { toast(e.message || 'No se pudo generar el informe.'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Generar PDF'; } }
}

/* ================= Eventos ================= */

function bind(root) {
  root.querySelector('#refresh')?.addEventListener('click', refreshGlucose);
  root.querySelectorAll('[data-hero]').forEach((b) => b.addEventListener('click', () => { ui.heroMode = b.dataset.hero; render(); }));
  root.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    const p = Number(b.dataset.ex);
    db.exercise = p ? { pct: p, since: new Date().toISOString(), until: new Date(Date.now() + 2 * 3600000).toISOString() } : null;
    save(); render(); toast(p ? `Modo ejercicio −${p}% por 2 h` : 'Modo ejercicio apagado');
  }));
  root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const [type, id] = b.dataset.del.split(':');
    if (!confirm('¿Borrar este registro?')) return;
    if (type === 'meal') db.meals = db.meals.filter((m) => m.id !== id);
    if (type === 'ins') db.doses = db.doses.filter((d) => d.id !== id);
    if (type === 'bg') db.manualBg = db.manualBg.filter((g) => g.id !== id);
    save(); render();
  }));
  root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => action(b.dataset.act)));
  root.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => openSettingsPage(b.dataset.page)));
  root.querySelectorAll('[data-dayshift]').forEach((b) => b.addEventListener('click', () => {
    const next = shiftDay(ui.macroDay || todayStr(), Number(b.dataset.dayshift));
    if (next > todayStr()) return;
    ui.macroDay = next; render();
  }));
  root.querySelectorAll('[data-day]').forEach((g) => g.addEventListener('click', () => { ui.macroDay = g.dataset.day; render(); }));
  root.querySelectorAll('[data-fav]').forEach((b) => b.addEventListener('click', () => {
    const f = db.favorites.find((x) => x.id === b.dataset.fav); if (f) openMealFlow('fav', { ...f, isFav: false });
  }));
  root.querySelectorAll('[data-favdel]').forEach((b) => b.addEventListener('click', () => {
    db.favorites = db.favorites.filter((x) => x.id !== b.dataset.favdel); save(); render();
  }));
  root.querySelectorAll('[data-repeat]').forEach((b) => b.addEventListener('click', () => {
    const m = db.meals.find((x) => x.id === b.dataset.repeat);
    if (m) openMealFlow('fav', { name: m.name, items: m.items, mult: m.mult || 1, absorption: m.absorption });
  }));

  // Insulina
  const u = root.querySelector('#ins-units');
  if (u) {
    const setU = (v) => { insState.units = v > 0 ? String(Math.round(v * 10) / 10) : ''; render(); };
    u.addEventListener('input', () => { insState.units = u.value; u.style.width = `${(u.value.length || 1) + 0.4}ch`; const sv = root.querySelector('#ins-save'); sv.disabled = !(Number(u.value) > 0); });
    root.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => setU((Number(insState.units) || 0) + Number(b.dataset.step) * db.settings.step)));
    root.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => setU((Number(insState.units) || 0) + Number(b.dataset.add))));
    root.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => { insState.kind = b.dataset.kind; render(); }));
    root.querySelector('#ins-when').addEventListener('change', (e) => { insState.when = e.target.value; });
    root.querySelector('#ins-save').addEventListener('click', () => {
      const units = Number(insState.units);
      const t = new Date(root.querySelector('#ins-when').value || Date.now()).toISOString();
      if (!(units > 0 && units <= 100)) return toast('Unidades inválidas.');
      db.doses.push({ id: uid(), t, units, kind: insState.kind });
      save(); insState.units = ''; insState.when = null; render(); toast(`Guardado: ${fmt(units, 1)} U`);
    });
  }

  // Ajustes
  root.querySelector('#accept')?.addEventListener('change', (e) => { db.accepted = e.target.checked; save(); });
  root.querySelectorAll('[data-pordel]').forEach((b) => b.addEventListener('click', () => {
    db.portions = (db.portions || []).filter((p) => p.key !== b.dataset.pordel); save(); drawPage(); toast('Porción olvidada');
  }));
  if (root.querySelector('#rem-add')) wireReminders(root);
  if ((root.querySelector('#bk-status') || root.querySelector('[data-page="respaldo"]')) && ui.server !== false && !ui.backupMetaLoaded) {
    ui.backupMetaLoaded = true;
    api('/api/backup?meta=1').then((r) => { if (r.meta) { ui.backupMeta = r.meta; if (ui.tab === 'ajustes' && !document.querySelector('.sheet')) render(); } }).catch(() => {});
  }
  if (root.querySelector('#notif-status')) {
    notifStatus();
    root.querySelector('#notif-on').addEventListener('click', enableNotifications);
    root.querySelector('#notif-off').addEventListener('click', disableNotifications);
    root.querySelector('#notif-test').addEventListener('click', async () => {
      try { const r = await api('/api/push', { method: 'POST', body: JSON.stringify({ action: 'test' }) }); toast(r.sent ? 'Prueba enviada' : 'No hay teléfonos suscritos'); } catch (e) { toast(e.message); }
    });
    root.querySelectorAll('[data-pref]').forEach((c) => c.addEventListener('change', () => { db.alertPrefs[c.dataset.pref] = c.checked; save(); }));
    root.querySelectorAll('[data-prefnum]').forEach((c) => c.addEventListener('change', () => {
      const v = Number(c.value); const k = c.dataset.prefnum;
      const lim = { low: [60, 90], high: [160, 400], nightHour: [21, 23], goalPct: [50, 95], dailyHour: [19, 23] }[k];
      if (!(v >= lim[0] && v <= lim[1])) { c.value = db.alertPrefs[k]; return toast(`Usa un valor entre ${lim[0]} y ${lim[1]}.`); }
      db.alertPrefs[k] = v; save();
    }));
  }
  root.querySelector('#import')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || !Array.isArray(data.meals)) throw new Error();
      const pin = db.pin; db = { ...blank(), ...data, pin }; save(); render(); toast('Respaldo importado');
    } catch { toast('Archivo inválido.'); }
  });
}

function action(a) {
  switch (a) {
    case 'comida': case 'foto': return openMealFlow('foto');
    case 'describir': return openMealFlow('describir');
    case 'manual': return openMealFlow('manual');
    case 'barcode': return openMealFlow('barcode');
    case 'fav-edit': ui.favEdit = !ui.favEdit; return render();
    case 'reporte': return makeReport();
    case 'semana': return openWeekly();
    case 'tendencias': return runTrendsNow();
    case 'tendencias-prev': return openTrendsHistory();
    case 'backup-now': return backupNow({ quiet: false }).then(() => render());
    case 'backup-restore': return restoreBackup().then((ok) => ok && render()).catch((e) => toast(e.message));
    case 'copy-url': return copyText(location.origin, 'Dirección copiada');
    case 'copy-widget': return fetch('/widget/glucoia-widget.js').then((r) => r.text()).then((t) => copyText(t.replace('__BASE__', location.origin), 'Script copiado: pégalo en Scriptable')).catch(() => toast('No se pudo copiar.'));
    case 'glucosa': return openGlucoseSheet();
    case 'editar-ratios': return openRatiosSheet();
    case 'noche': return openNightSheet();
    case 'fuentes': return openSources();
    case 'cambiar-pin': db.pin = ''; save(); return renderLock();
    case 'exportar': {
      const { pin, ...data } = db;
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a2 = document.createElement('a');
      a2.href = URL.createObjectURL(blob); a2.download = `glucoia-${new Date().toISOString().slice(0, 10)}.json`; a2.click();
      return;
    }
    case 'borrar':
      if (confirm('¿Borrar todas tus comidas, dosis, lecturas e indicación de este teléfono? No se puede deshacer.')) {
        const pin = db.pin; db = blank(); db.pin = pin; save(); render(); toast('Datos borrados');
      }
  }
}

/* ================= Hojas ================= */

function openSheet(html, { full = false, onClose } = {}) {
  const layer = $('#sheet-layer');
  layer.innerHTML = `${full ? '' : '<div class="sheet-backdrop"></div>'}<div class="sheet ${full ? 'full' : ''}">${full ? '' : '<div class="grabber"></div>'}${html}</div>`;
  document.body.style.overflow = 'hidden';
  const close = () => { layer.innerHTML = ''; document.body.style.overflow = ''; onClose?.(); render(); };
  layer.querySelector('.sheet-backdrop')?.addEventListener('click', close);
  layer.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  return { el: layer.querySelector('.sheet'), close };
}

function openGlucoseSheet() {
  const { el, close } = openSheet(`
    <div class="sheet-head"><h2>Registrar glucosa</h2><button class="x-btn" data-close aria-label="Cerrar">${ICON.x}</button></div>
    <div style="display:flex;align-items:flex-end;gap:12px;margin-top:20px">
      <input id="bg-v" class="big-input" type="number" inputmode="numeric" min="20" max="600" placeholder="———" style="font-size:44px;font-weight:800;width:3.4ch;padding:0">
      <span class="g-unit" style="padding-bottom:12px">mg/dL</span></div>
    <div class="range-scale"><span class="lo"></span><span class="in"></span><span class="hi"></span></div>
    <div class="range-labels"><span style="left:12%">70</span><span style="left:55%">180</span></div>
    <div class="when">${ICON.clock}<span class="when-label">Cuándo</span><div class="grow"><input id="bg-t" type="datetime-local" value="${localInputValue()}"></div></div>
    <button class="btn dark block" id="bg-save">Guardar</button>`);
  setTimeout(() => el.querySelector('#bg-v').focus(), 300);
  el.querySelector('#bg-save').addEventListener('click', () => {
    const v = Math.round(Number(el.querySelector('#bg-v').value));
    if (!(v >= 20 && v <= 600)) return toast('Ingresa un valor entre 20 y 600 mg/dL.');
    db.manualBg.push({ id: uid(), t: new Date(el.querySelector('#bg-t').value || Date.now()).toISOString(), v });
    save(); close(); toast('Glucosa guardada');
  });
}

function openRatiosSheet() {
  const s = db.settings;
  const opt = (v, cur, label) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${label}</option>`;
  const { el, close } = openSheet(`
    <div class="sheet-head"><h2>Tu indicación</h2><button class="x-btn" data-close aria-label="Cerrar">${ICON.x}</button></div>
    <div class="info-box" style="margin-bottom:16px">${ICON.info}<span>Copia exactamente lo que te indicó tu médico. La app no ajusta estos valores sola.</span></div>
    <form id="rf">
      <label class="field"><span>Ratio de carbohidratos <small>g por 1 U</small></span><input name="icr" type="number" step="0.5" min="1" max="100" inputmode="decimal" value="${s.icr ?? ''}" required></label>
      <label class="field"><span>Sensibilidad <small>mg/dL que baja 1 U</small></span><input name="isf" type="number" step="1" min="5" max="400" inputmode="numeric" value="${s.isf ?? ''}" required></label>
      <label class="field"><span>Meta de glucosa <small>mg/dL</small></span><input name="target" type="number" step="1" min="80" max="180" inputmode="numeric" value="${s.target}" required></label>
      <label class="field"><span>Insulina rápida</span><select name="insulin">${Object.entries(INSULINS).map(([k, v]) => opt(k, s.insulin, v.name)).join('')}</select></label>
      <label class="field"><span>Duración de la insulina activa <small>horas (si tu médico no indicó otra, se usa una curva larga)</small></span><input name="diaHours" type="number" step="0.5" min="3" max="8" inputmode="decimal" value="${s.diaHours}" required></label>
      <label class="field"><span>Tu lápiz marca de a</span><select name="step">${opt(0.5, s.step, '0,5 U')}${opt(1, s.step, '1 U')}</select></label>
      <label class="field"><span>Máximo de rápida en 6 h <small>U</small></span><input name="maxRapid6h" type="number" step="1" min="1" max="100" inputmode="numeric" value="${s.maxRapid6h}" required></label>
      <label class="field"><span>Nombre de tu basal <small>opcional</small></span><input name="basalName" type="text" maxlength="30" value="${esc(s.basalName)}" placeholder="ej. Tresiba"></label>
      <p class="error" id="rf-err" hidden></p>
      <button class="btn dark block" type="submit">Guardar indicación</button>
    </form>`);
  el.querySelector('#rf').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const next = {
      ...s,
      icr: Number(f.get('icr')), isf: Number(f.get('isf')), target: Number(f.get('target')),
      insulin: f.get('insulin'), diaHours: Number(f.get('diaHours')), step: Number(f.get('step')),
      maxRapid6h: Number(f.get('maxRapid6h')), basalName: String(f.get('basalName') || '').trim(),
    };
    const errs = validateSettings(next);
    if (errs.length) { const er = el.querySelector('#rf-err'); er.textContent = errs.join(' '); er.hidden = false; return; }
    db.settings = next;
    db.ratioHistory.push({ t: new Date().toISOString(), settings: { icr: next.icr, isf: next.isf, target: next.target } });
    save(); close(); toast('Indicación guardada');
  });
}

function openSources() {
  openSheet(`
    <div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2>Fuentes clínicas</h2><span></span></div>
    <div class="src">${SOURCES_HTML}</div>`, { full: true });
}

/* ---------- Flujo de comida ---------- */

async function compressImage(file, max = 1280, quality = 0.82) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const full = c.toDataURL('image/jpeg', quality);
    const t = document.createElement('canvas');
    const ts = 120 / Math.max(c.width, c.height);
    t.width = Math.round(c.width * ts); t.height = Math.round(c.height * ts);
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    return { base64: full.split(',')[1], preview: full, thumb: t.toDataURL('image/jpeg', 0.7) };
  } finally { URL.revokeObjectURL(url); }
}

function openMealFlow(mode, preset = null) {
  const st = { mode, image: null, desc: '', est: null, orig: null, answers: [], mult: 1, accepted: false, loading: false, error: '', name: '', when: localInputValue(), fav: false };
  const TITLES = { foto: 'Foto con IA', describir: 'Describir con IA', manual: 'Ya sé los carbos', barcode: 'Código de barras', etiqueta: 'Etiqueta nutricional', fav: 'Comida frecuente' };
  const title = preset?.name || TITLES[mode];
  if (preset) {
    st.est = { items: JSON.parse(JSON.stringify(preset.items || [])), absorcion: preset.absorption || 'media' };
    st.name = preset.name || ''; st.mult = preset.mult || 1; st.fav = Boolean(preset.isFav);
  }
  let scanner = null;
  const stopScanner = () => { try { scanner?.reset(); } catch { /* nada */ } scanner = null; };
  const { el, close } = openSheet(`
    <div class="page-head"><button class="back-btn" data-close aria-label="Volver">${ICON.back}</button><h2 id="mf-title">${esc(title)}</h2><span></span></div>
    <div id="mf"></div>`, { full: true, onClose: () => stopScanner() });
  const box = el.querySelector('#mf');

  const totals = () => mealTotals(st.est?.items || [], st.mult);

  function draw() {
    if (st.drawing) return;
    // Quitar el foco primero: el blur dispara «change» (que actualiza el estado) antes de armar el HTML.
    st.drawing = true;
    if (box.contains(document.activeElement)) document.activeElement.blur();
    st.drawing = false;
    let html = '';
    if (mode === 'manual' && !st.est) {
      html = `<div class="card">
        <label class="field"><span>Qué comiste <small>opcional</small></span><input id="m-name" class="input" type="text" maxlength="60" placeholder="ej. Pan con palta" value="${esc(st.name)}"></label>
        <label class="field"><span>Carbohidratos <small>g</small></span><input id="m-carbs" class="input" type="number" inputmode="decimal" min="0" max="500" placeholder="0"></label>
        <div class="tile-grid" style="margin:0">
          <label class="field"><span>Proteínas <small>g, opcional</small></span><input id="m-prot" class="input" type="number" inputmode="decimal" min="0" max="300" placeholder="0"></label>
          <label class="field"><span>Grasas <small>g, opcional</small></span><input id="m-fat" class="input" type="number" inputmode="decimal" min="0" max="300" placeholder="0"></label>
        </div>
        <label class="field"><span>Índice glucémico <small>opcional, si lo conoces</small></span><input id="m-ig" class="input" type="number" inputmode="numeric" min="0" max="110" placeholder="—"></label>
        <button class="btn dark block" id="m-go">Continuar</button></div>`;
    } else if (mode === 'barcode' && !st.est) {
      html = barcodeHtml();
    } else if (!st.est) {
      const isPhoto = mode === 'foto' || mode === 'etiqueta';
      html = `<div class="card">
        ${mode === 'etiqueta' ? '<p class="muted small" style="margin:0 0 10px">Saca una foto a la tabla nutricional del envase. Claude usará exactamente sus valores.</p>' : ''}
        ${isPhoto ? `<label class="photo-box"><input id="ph" type="file" accept="image/*" capture="environment" hidden>
          ${st.image ? `<img src="${st.image.preview}" alt="Tu comida">` : `<span>${ICON.camera}Toca para sacar o elegir una foto</span>`}</label>` : ''}
        <label class="field"><span>${mode === 'etiqueta' ? 'Cuánto comiste <small>ej. 1 porción, 40 g, medio paquete</small>' : mode === 'foto' ? 'Detalles <small>opcional, mejora la estimación</small>' : 'Qué comiste'}</span>
          <textarea id="desc" rows="${isPhoto ? 2 : 4}" placeholder="${mode === 'etiqueta' ? '1 porción' : mode === 'foto' ? 'ej. el jugo era light, media porción de arroz' : 'ej. 1 marraqueta con palta y jamón, té con 1 cucharadita de azúcar'}">${esc(st.desc)}</textarea></label>
        ${st.loading ? '<div class="loader"><i></i>Claude está analizando tu comida…</div>'
          : `<button class="btn dark block" id="go" ${(isPhoto ? st.image : st.desc.trim()) ? '' : 'disabled'}>Analizar con Claude</button>`}
        ${st.error ? `<p class="error">${esc(st.error)}</p>` : ''}
      </div>`;
    } else {
      html = resultHtml() + (st.accepted ? bolusHtml() : '');
    }
    st.drawing = true;
    try {
      box.innerHTML = html;
      wire();
    } finally { st.drawing = false; }
  }

  function resultHtml() {
    const e = st.est; const t = totals();
    const isAi = mode !== 'manual';
    const fromAi = Boolean(e.confianza);
    return `<div class="card">
      ${st.image ? `<img src="${st.image.preview}" alt="" style="width:100%;max-height:200px;object-fit:cover;border-radius:18px;margin-bottom:12px">` : ''}
      <div class="row-between"><h2>${fromAi ? 'Estimación' : esc(st.name || 'Comida')}</h2>${fromAi ? `<span class="badge ${e.confianza}">Confianza ${e.confianza}</span>` : ''}</div>
      ${isAi ? `<ul class="items2">${e.items.map((it, i) => { const gl = itemGlycemic(it, st.mult); const dis = st.accepted ? 'disabled' : ''; const v = (x) => String(Math.round((Number(x) || 0) * 10) / 10); return `
        <li>
          <div class="row-between" style="align-items:flex-start">
            <div><div class="nm">${esc(it.nombre)}</div><div class="pt">${[esc(it.porcion), gl.ig != null ? `IG ${gl.ig} · CG ${fmt(gl.cg, 1)}` : '', `${fmt((Number(it.kcal) || 0) * st.mult)} kcal`].filter(Boolean).join(' · ')}</div></div>
            ${st.accepted ? '' : `<button class="rm" data-rm="${i}" aria-label="Quitar">${ICON.x}</button>`}
          </div>
          <div class="it-grid">
            <label><span>Gramos</span><input type="number" inputmode="decimal" min="0" step="5" data-i="${i}" data-f="gramos" value="${v(it.gramos)}" ${dis}></label>
            <label><span>Carbos</span><input type="number" inputmode="decimal" min="0" step="1" data-i="${i}" data-f="carbohidratos_g" value="${v(it.carbohidratos_g)}" ${dis}></label>
            <label><span>Proteínas</span><input type="number" inputmode="decimal" min="0" step="1" data-i="${i}" data-f="proteinas_g" value="${v(it.proteinas_g)}" ${dis}></label>
            <label><span>Grasas</span><input type="number" inputmode="decimal" min="0" step="1" data-i="${i}" data-f="grasas_g" value="${v(it.grasas_g)}" ${dis}></label>
          </div>
        </li>`; }).join('')}</ul>
        ${st.accepted ? '' : `<div class="muted small" style="font-weight:700;margin-top:6px">Porción comida (multiplica todo)</div>
        <div class="mult">${[0.5, 0.75, 1, 1.25, 1.5, 2].map((m) => `<button class="chip ${st.mult === m ? 'on' : ''}" data-mult="${m}">×${fmt(m, 2)}</button>`).join('')}</div>`}` : ''}
      <div class="macros" style="margin:10px 0">
        <div><span class="k"><i style="background:var(--carb)"></i>Carbos</span><b>${t.carbs} <small>g</small></b></div>
        <div><span class="k"><i style="background:var(--prot)"></i>Proteínas</span><b>${t.prot} <small>g</small></b></div>
        <div><span class="k"><i style="background:var(--fat)"></i>Grasas</span><b>${t.fat} <small>g</small></b></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 8px">${glyBadges(t.ig, t.cg)}</div>
      <p class="muted small" style="margin:4px 0">Fibra ${t.fiber} g · ${t.kcal} kcal${fromAi ? ` · IG de la comida ponderado por sus carbohidratos · Rango probable ${fmt(e.rango_carbohidratos_g.min * (t.carbs / (st.origCarbs || t.carbs || 1)))}–${fmt(e.rango_carbohidratos_g.max * (t.carbs / (st.origCarbs || t.carbs || 1)))} g · Absorción ${esc(e.absorcion)}` : ''}</p>
      ${fromAi ? `
        ${e.notas ? `<p class="small" style="margin:8px 0">${esc(e.notas)}</p>` : ''}
        ${!st.accepted && e.preguntas?.length ? `<div class="q"><b>Para afinar</b>
          ${e.preguntas.map((q, i) => `<label class="field ans"><span>${esc(q)}</span><input class="input" data-ans="${i}" maxlength="120" placeholder="Tu respuesta" value="${esc(st.answers[i] || '')}"></label>`).join('')}
          ${st.loading ? '<div class="loader"><i></i>Claude está recalculando…</div>' : '<button class="btn block" id="refine" style="margin-top:10px">Recalcular con mis respuestas</button>'}
          ${st.error ? `<p class="error">${esc(st.error)}</p>` : ''}</div>` : ''}
        ${e.confianza === 'baja' ? '<div class="warn-box">Confianza baja: revisa bien los carbohidratos antes de usarlos.</div>' : ''}
        <p class="muted small">La IA puede equivocarse en varios gramos por plato. Corrige lo que no calce.</p>` : ''}
      <label class="check" style="margin:12px 0 4px"><input type="checkbox" id="fav" ${st.fav ? 'checked' : ''}><span>Guardar en comidas frecuentes</span></label>
      ${st.fav ? `<input id="fav-name" class="input" maxlength="40" placeholder="Nombre (ej. Desayuno de siempre)" value="${esc(st.name || '')}" style="margin-bottom:8px">` : ''}
      ${st.accepted
        ? `<button class="link" id="unaccept">Editar alimentos</button>`
        : `<button class="btn dark block" id="accept-c" style="margin-top:10px">Usar ${t.carbs} g de carbohidratos</button>`}
    </div>`;
  }

  function bolusHtml() {
    const t = totals();
    if (!db.accepted) {
      return `<div class="card"><div class="info-box">${ICON.info}<span>Para ver la dosis sugerida, acepta el aviso en Ajustes.</span></div>
        <button class="btn block" style="margin-top:12px" id="save-meal">Guardar solo la comida</button></div>`;
    }
    if (!hasRatios()) {
      return `<div class="card"><div class="info-box">${ICON.info}<span>Ingresa tu indicación en Ratios para calcular la dosis.</span></div>
        <button class="btn block" style="margin-top:12px" id="save-meal">Guardar solo la comida</button></div>`;
    }
    const bg = currentBg();
    const iob = iobNow();
    const rapid6h = rapidInLast(db.doses, Date.now(), 6);
    const r = calcBolus({
      carbs: t.carbs, bg: bg?.v ?? null, bgAgeMin: bg ? minsAgo(bg.t) : 0, trend: bg?.trend ?? null,
      iob, rapid6h, exercisePct: exercisePct(), settings: db.settings,
    });
    st.bolus = r;
    if (r.blocked) {
      return `<div class="card"><h2 style="margin-bottom:12px">Dosis</h2><div class="block-box">${esc(r.reason)}</div>
        <button class="btn block" style="margin-top:12px" id="save-meal">Guardar solo la comida</button></div>`;
    }
    const s = db.settings;
    return `<div class="card">
      <h2>Dosis sugerida</h2>
      <div class="bolus-num"><b>${fmt(r.suggested, 1)}</b><span>U</span></div>
      <table class="breakdown">
        <tr><td>Comida · ${t.carbs} g ÷ ${fmt(s.icr, 1)}</td><td>${fmt(r.carbBolus, 2)} U</td></tr>
        <tr><td>Corrección · ${bg ? `${bg.v} mg/dL → meta ${s.target} ÷ ${s.isf}` : 'sin lectura'}</td><td>${r.correction >= 0 ? '+' : ''}${fmt(r.correction, 2)} U</td></tr>
        <tr><td>Insulina activa descontada</td><td>−${fmt(r.iobUsed, 2)} U</td></tr>
        ${r.exerciseCut ? `<tr><td>Modo ejercicio</td><td>−${fmt(r.exerciseCut, 2)} U</td></tr>` : ''}
        <tr><td>Redondeo hacia abajo a ${fmt(s.step, 1)} U</td><td>${fmt(r.suggested, 1)} U</td></tr>
      </table>
      <p class="muted small" style="margin:0 0 8px">Insulina activa ${fmt(Math.round(iob * 10) / 10, 1)} U · rápida en 6 h ${fmt(rapid6h, 1)} de ${s.maxRapid6h} U</p>
      ${r.warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join('')}
      <label class="field" style="margin-top:14px"><span>Unidades que te pondrás</span>
        <input id="dose-u" class="input" type="number" inputmode="decimal" min="0" max="${r.allowed6h}" step="${s.step}" value="${r.suggested}"></label>
      <div class="when" style="margin-top:0">${ICON.clock}<span class="when-label">Cuándo</span><div class="grow"><input id="meal-t" type="datetime-local" value="${st.when}"></div></div>
      <button class="btn dark block" id="save-both">Guardar comida y dosis</button>
      <button class="btn block" style="margin-top:10px" id="save-meal">Guardar solo la comida</button>
      <p class="muted small center" style="margin-bottom:0">Revisa la dosis antes de ponértela. Ante dudas, sigue tu plan o consulta a tu equipo.</p>
    </div>`;
  }

  /* ---------- Código de barras ---------- */
  function barcodeHtml() {
    const p = st.product;
    if (!p) {
      return `<div class="card">
        <div class="scan-box"><video id="bc-video" playsinline muted autoplay></video><div class="scan-line"></div></div>
        <p class="muted small center" id="bc-status" style="margin:10px 0">${esc(st.scanMsg || 'Apunta la cámara al código de barras del envase.')}</p>
        <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center">
          <input id="bc-code" class="input" inputmode="numeric" placeholder="O escribe el código" value="${esc(st.code || '')}" style="margin:0">
          <button class="btn dark" id="bc-find">Buscar</button>
        </div>
        ${st.loading ? '<div class="loader"><i></i>Buscando el producto…</div>' : ''}
        ${st.error ? `<p class="error">${esc(st.error)}</p><button class="btn block" id="bc-label" style="margin-top:8px">${ICON.camera} Sacar foto a la etiqueta</button>` : ''}
        <p class="muted small" style="margin:12px 0 0">Datos de Open Food Facts, base de datos abierta. Si el producto no está, puedes fotografiar su etiqueta.</p>
      </div>`;
    }
    const g = st.grams ?? p.servingG ?? 100;
    const f = g / 100;
    const c = p.per100;
    return `<div class="card">
      <h2 style="margin-bottom:4px">${esc(p.name)}</h2>
      <p class="muted small" style="margin:0 0 12px">Código ${esc(p.code)}${p.servingText ? ` · porción: ${esc(p.servingText)}` : ''}</p>
      <label class="field"><span>Cuánto comiste <small>gramos o ml</small></span>
        <input id="bc-grams" class="input" type="number" inputmode="decimal" min="1" max="2000" value="${Math.round(g)}"></label>
      ${p.servingG ? `<div class="mult" style="margin-top:-6px">${[0.5, 1, 2].map((m) => `<button class="chip" data-serv="${m}">${m === 1 ? '1 porción' : m === 0.5 ? '½ porción' : '2 porciones'}</button>`).join('')}</div>` : ''}
      <table class="breakdown">
        <tr><td>Carbohidratos</td><td>${fmt(c.carbs * f, 1)} g</td></tr>
        <tr><td>Proteínas</td><td>${fmt(c.prot * f, 1)} g</td></tr>
        <tr><td>Grasas</td><td>${fmt(c.fat * f, 1)} g</td></tr>
        <tr><td>Fibra</td><td>${fmt(c.fiber * f, 1)} g</td></tr>
        <tr><td>Calorías</td><td>${fmt(c.kcal * f)} kcal</td></tr>
        <tr><td>Índice glucémico</td><td>${p.ig != null ? `${p.ig} (estimado)` : 'sin dato'}</td></tr>
      </table>
      <button class="btn dark block" id="bc-add">Continuar</button>
      <button class="link" id="bc-again" style="margin-top:12px">Escanear otro producto</button>
    </div>`;
  }

  async function lookup(code) {
    stopScanner();
    st.code = code; st.loading = true; st.error = ''; draw();
    try {
      st.product = await api(`/api/food?code=${encodeURIComponent(code)}`);
      st.grams = null;
    } catch (e) { st.error = e.message; }
    finally { st.loading = false; draw(); }
  }

  async function startScanner() {
    const video = box.querySelector('#bc-video');
    if (!video || scanner) return;
    try {
      await loadScript('/vendor/zxing.min.js');
      const Z = window.ZXing;
      const hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
      scanner = new Z.BrowserMultiFormatReader(hints);
      await scanner.decodeFromConstraints({ video: { facingMode: 'environment' } }, video, (result) => {
        if (result && !st.loading && !st.product) { navigator.vibrate?.(60); lookup(result.getText()); }
      });
    } catch (e) {
      st.scanMsg = 'No se pudo abrir la cámara. Escribe el código a mano o permite la cámara en Ajustes del iPhone.';
      const s = box.querySelector('#bc-status'); if (s) s.textContent = st.scanMsg;
    }
  }

  function wireBarcode() {
    if (mode !== 'barcode' || st.est) return;
    if (!st.product && !st.loading && !st.error) startScanner();
    box.querySelector('#bc-find')?.addEventListener('click', () => {
      const code = box.querySelector('#bc-code').value.replace(/\D/g, '');
      if (code.length < 8) return toast('El código tiene al menos 8 dígitos.');
      lookup(code);
    });
    box.querySelector('#bc-label')?.addEventListener('click', () => {
      stopScanner(); mode = 'etiqueta'; st.error = '';
      el.querySelector('#mf-title').textContent = TITLES.etiqueta; draw();
      setTimeout(() => box.querySelector('#ph')?.click(), 300);
    });
    box.querySelector('#bc-again')?.addEventListener('click', () => { st.product = null; st.code = ''; draw(); });
    box.querySelector('#bc-grams')?.addEventListener('change', (e) => { st.grams = Math.max(1, Number(e.target.value) || 0); draw(); });
    box.querySelectorAll('[data-serv]').forEach((b) => b.addEventListener('click', () => { st.grams = st.product.servingG * Number(b.dataset.serv); draw(); }));
    box.querySelector('#bc-add')?.addEventListener('click', () => {
      const p = st.product; const g = st.grams ?? p.servingG ?? 100; const f = g / 100; const r1 = (x) => Math.round(x * 10) / 10;
      st.est = { absorcion: p.absorcion || 'media', items: [{
        nombre: p.name, porcion: `${Math.round(g)} g`, gramos: Math.round(g),
        carbohidratos_g: r1(p.per100.carbs * f), fibra_g: r1(p.per100.fiber * f), proteinas_g: r1(p.per100.prot * f),
        grasas_g: r1(p.per100.fat * f), kcal: Math.round(p.per100.kcal * f), indice_glucemico: p.ig ?? 0,
      }] };
      st.name = p.name; st.image = null;
      draw();
    });
  }

  function persistMeal() {
    const t = totals();
    if (st.orig && (mode === 'foto' || mode === 'describir')) {
      const learned = learnPortions(st.orig, st.est.items);
      if (learned.length) db.portions = mergePortions(db.portions || [], learned);
    }
    const tIso = new Date(box.querySelector('#meal-t')?.value || st.when || Date.now()).toISOString();
    const name = (st.name || '').trim() || st.est.items.map((i) => i.nombre).join(', ') || 'Comida';
    if (st.fav) {
      const favName = name.slice(0, 40);
      db.favorites = (db.favorites || []).filter((f) => f.name.toLowerCase() !== favName.toLowerCase());
      db.favorites.unshift({ id: uid(), name: favName, items: st.est.items, mult: st.mult, absorption: st.est.absorcion || 'media', thumb: st.image?.thumb || null });
      db.favorites = db.favorites.slice(0, 30);
    }
    db.meals.push({
      id: uid(), t: tIso, name, items: st.est.items, carbs: t.carbs, prot: t.prot, fat: t.fat, fiber: t.fiber, kcal: t.kcal, ig: t.ig, cg: t.cg,
      thumb: st.image?.thumb || null, source: mode, mult: st.mult, absorption: st.est.absorcion || 'media',
    });
    if (db.meals.length > 1000) db.meals = db.meals.slice(-1000);
    return tIso;
  }

  async function analyze({ answers = [] } = {}) {
    const prev = st.est;
    st.loading = true; st.error = ''; draw();
    try {
      const usePortions = mode === 'foto' || mode === 'describir';
      st.est = await api('/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          answers,
          previous: answers.length ? (prev?.items || []).map(({ nombre, porcion, gramos, carbohidratos_g }) => ({ nombre, porcion, gramos, carbohidratos_g })) : [],
          portions: usePortions ? portionsForPrompt(db.portions || []) : [],
          image: st.image?.base64 || null, mediaType: 'image/jpeg',
          description: mode === 'etiqueta'
            ? `La foto es la ETIQUETA NUTRICIONAL de un producto envasado (Chile). Lee el nombre del producto si aparece y usa exactamente los valores de la tabla (por 100 g o por porción; en Chile "hidratos de carbono disponibles" ya excluye la fibra). Devuelve un solo alimento con la cantidad que comí: ${st.desc.trim() || '1 porción'}.`
            : st.desc.trim(),
        }),
      });
      if (!st.est.items?.length) { st.error = st.est.notas || 'No se reconoció comida. Prueba con otra foto o descríbela.'; st.est = answers.length ? prev : null; }
      else {
        if (!answers.length) st.mult = 1;
        st.accepted = false; st.answers = [];
        st.origCarbs = mealTotals(st.est.items).carbs;
        st.orig = JSON.parse(JSON.stringify(st.est.items));
        if (answers.length) toast('Estimación actualizada');
      }
    } catch (e) {
      st.error = e.code === 401 ? 'PIN incorrecto.' : e.message;
      if (answers.length) st.est = prev;
    } finally { st.loading = false; draw(); }
  }

  function wire() {
    box.querySelector('#ph')?.addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { st.image = await compressImage(f); } catch { st.error = 'No se pudo leer la imagen.'; }
      draw();
    });
    const d = box.querySelector('#desc');
    d?.addEventListener('input', () => { st.desc = d.value; const g = box.querySelector('#go'); if (g) g.disabled = !(mode === 'foto' ? st.image : d.value.trim()); });
    box.querySelector('#go')?.addEventListener('click', analyze);
    box.querySelectorAll('[data-ans]').forEach((inp) => inp.addEventListener('input', () => { st.answers[Number(inp.dataset.ans)] = inp.value; }));
    box.querySelector('#refine')?.addEventListener('click', () => {
      const qs = st.est?.preguntas || [];
      const answers = qs.map((q, i) => ({ q, a: (st.answers[i] || '').trim() })).filter((x) => x.a);
      if (!answers.length) return toast('Responde al menos una pregunta.');
      analyze({ answers });
    });
    box.querySelector('#m-go')?.addEventListener('click', () => {
      const c = Number(box.querySelector('#m-carbs').value);
      if (!(c >= 0 && c <= 500) || box.querySelector('#m-carbs').value === '') return toast('Ingresa los gramos de carbohidratos.');
      st.name = box.querySelector('#m-name').value.trim();
      const pr = Math.max(0, Number(box.querySelector('#m-prot').value) || 0);
      const ft = Math.max(0, Number(box.querySelector('#m-fat').value) || 0);
      const ig = Math.min(110, Math.max(0, Number(box.querySelector('#m-ig').value) || 0));
      st.est = { items: [{ nombre: st.name || 'Comida', porcion: '', gramos: 0, carbohidratos_g: c, fibra_g: 0, proteinas_g: pr, grasas_g: ft, kcal: Math.round(c * 4 + pr * 4 + ft * 9), indice_glucemico: ig }] };
      st.accepted = true; draw();
    });
    box.querySelectorAll('[data-f]').forEach((inp) => inp.addEventListener('change', () => {
      const i = Number(inp.dataset.i); const f = inp.dataset.f; const val = Math.max(0, Number(inp.value) || 0);
      const it = st.est.items[i];
      if (f === 'gramos') st.est.items[i] = scaleItem(it, val);
      else {
        const kcalPer = { carbohidratos_g: 4, proteinas_g: 4, grasas_g: 9 }[f];
        const next = { ...it, [f]: val, kcal: Math.max(0, Math.round((Number(it.kcal) || 0) + (val - (Number(it[f]) || 0)) * kcalPer)) };
        if (f === 'carbohidratos_g') next.fibra_g = Math.min(Number(it.fibra_g) || 0, val);
        st.est.items[i] = next;
      }
      draw();
    }));
    box.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { st.est.items.splice(Number(b.dataset.rm), 1); draw(); }));
    box.querySelectorAll('[data-mult]').forEach((b) => b.addEventListener('click', () => { st.mult = Number(b.dataset.mult); draw(); }));
    box.querySelector('#accept-c')?.addEventListener('click', () => { st.accepted = true; draw(); box.querySelector('.bolus-num')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    box.querySelector('#unaccept')?.addEventListener('click', () => { st.accepted = false; if (mode === 'manual') st.est = null; draw(); });
    box.querySelector('#meal-t')?.addEventListener('change', (e) => { st.when = e.target.value; });
    box.querySelector('#fav')?.addEventListener('change', (e) => { st.fav = e.target.checked; draw(); });
    box.querySelector('#fav-name')?.addEventListener('input', (e) => { st.name = e.target.value; });
    wireBarcode();
    box.querySelector('#save-meal')?.addEventListener('click', () => { persistMeal(); save(); close(); toast('Comida guardada'); });
    box.querySelector('#save-both')?.addEventListener('click', () => {
      const units = Number(box.querySelector('#dose-u').value);
      if (!(units >= 0)) return toast('Unidades inválidas.');
      const allowed = st.bolus?.allowed6h ?? Infinity;
      if (units > allowed && !confirm(`${fmt(units, 1)} U supera tu máximo de rápida en 6 h (te quedan ${fmt(allowed, 1)} U). ¿Guardar igual?`)) return;
      const tIso = persistMeal();
      if (units > 0) db.doses.push({ id: uid(), t: tIso, units, kind: 'rapid', note: 'comida' });
      save(); close(); toast(units > 0 ? `Comida y ${fmt(units, 1)} U guardadas` : 'Comida guardada');
    });
  }

  draw();
  if (mode === 'foto' || mode === 'etiqueta') setTimeout(() => box.querySelector('#ph')?.click(), 350);
}

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('No se pudo cargar ' + src));
    document.head.appendChild(sc);
  });
}

/* ================= Bloqueo con PIN ================= */

/** En un teléfono nuevo (sin datos), ofrece traer el respaldo de la nube. */
async function offerRestore() {
  const empty = !db.meals.length && !db.doses.length && !(db.settings.icr > 0);
  if (!empty) return;
  try {
    const { meta } = await api('/api/backup?meta=1');
    if (meta) await restoreBackup();
  } catch { /* sin respaldo o sin Upstash */ }
}

function renderLock(msg = '') {
  $('#sheet-layer').innerHTML = '';
  $('#root').innerHTML = `<section class="lock"><div class="lock-card">${LOGO}
    <h1>GlucoIA</h1><p class="muted">Ingresa el PIN que configuraste en Vercel (APP_PIN).</p>
    <form id="pin-f"><input id="pin-i" class="input" type="password" inputmode="numeric" autocomplete="current-password" placeholder="PIN" required>
      <button class="btn dark block" type="submit">Entrar</button></form>
    <p class="error" id="pin-e" ${msg ? '' : 'hidden'}>${esc(msg)}</p></div></section>`;
  $('#pin-f').addEventListener('submit', async (e) => {
    e.preventDefault();
    db.pin = $('#pin-i').value.trim();
    const err = $('#pin-e');
    try {
      const g = await api(`/api/glucose?since=${encodeURIComponent(sinceParam())}`);
      ui.glucose = g; mergeCgm([...(g.history || []), ...(g.stored || [])]); save();
      await offerRestore();
      start(); pullInbox();
    } catch (ex) {
      if (ex.code === 401) { db.pin = ''; err.textContent = 'PIN incorrecto.'; err.hidden = false; return; }
      ui.gError = ex.message; save(); start(); // PIN correcto pero LibreLinkUp falló
    }
  });
}

/* ================= Inicio ================= */

let timer;
// Sin zoom: iOS ignora user-scalable en algunos casos, así que también se bloquean el pellizco y el doble toque.
function blockZoom() {
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  let lastTouch = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTouch < 300 && !e.target.closest('input, textarea, select')) e.preventDefault();
    lastTouch = now;
  }, { passive: false });
}

function start() {
  blockZoom();
  render();
  clearInterval(timer);
  timer = setInterval(() => { if (document.visibilityState === 'visible') refreshGlucose(); }, 60000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && db.pin) { refreshGlucose(); pullInbox(); } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

if (!db.pin) renderLock();
else {
  start(); refreshGlucose(); scheduleSync(); pullInbox(); pullServerNights().then(() => { if (!document.querySelector('.sheet')) render(); });
  const qp = new URLSearchParams(location.search);
  if (qp.has('noche')) { history.replaceState(null, '', '/'); openNightSheet(); }
  else if (qp.has('semana')) { history.replaceState(null, '', '/'); openWeekly(); }
  else if (qp.get('tab')) {
    ui.tab = qp.get('tab'); if (qp.get('kind') === 'basal') insState.kind = 'basal';
    history.replaceState(null, '', '/'); render();
  }
}
