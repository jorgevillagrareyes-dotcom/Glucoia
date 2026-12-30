import { timingSafeEqual } from 'node:crypto';
import { storeAvailable, getJSON, setJSON } from '../lib/store.js';
import { readSensor, storeHistory } from '../lib/glucose-source.js';
import { decideAlerts, decideBolusAlerts, nightStep, DEFAULT_PREFS } from '../lib/alerts.js';
import { dueReminders } from '../lib/reminders.js';
import { runWeekly } from '../lib/weekly.js';
import { dailyNotice } from '../public/js/patterns.js';

export const config = { maxDuration: 60 };
import { sendToAll } from '../lib/push.js';
import { forecast, nightRisk, localParts } from '../public/js/forecast.js';
import { snapshot, resolveNight, fitModel } from '../public/js/learn.js';

/**
 * Lo llama un programador externo (cron-job.org) cada 5 minutos:
 *   GET https://TU-APP.vercel.app/api/cron?key=CRON_SECRET
 * Lee el sensor, guarda el historial, decide alertas y a la hora elegida calcula «Tu noche».
 */
function authorized(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) return false;
  const url = new URL(req.url, 'http://x');
  const given = url.searchParams.get('key') || String(req.headers.authorization || '').replace(/^Bearer /, '');
  const a = Buffer.from(given); const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ error: 'No autorizado.' });
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis.' });
  const now = Date.now();
  const state = await getJSON('state', {});
  const prefs = { ...DEFAULT_PREFS, ...(state.prefs || {}) };
  const tz = state.tz || 'America/Santiago';
  const report = { alerts: [], night: null };

  let g = null;
  try { g = await readSensor(); } catch (e) { report.sensorError = e.message; }
  const cgm = (await storeHistory(g ? [...g.history, ...(g.current ? [g.current] : [])] : []).catch(() => null)) || [];
  const current = g?.current || (cgm.length ? cgm[cgm.length - 1] : null);

  // Alertas
  if (current) {
    const settings = state.settings || {};
    const f = forecast({ bg: current.v, now: new Date(current.t).getTime(), cgm, doses: state.doses || [], meals: state.meals || [], settings, horizonMin: 30, stepMin: 5 });
    const predMin30 = f.min ? f.min.v : null;
    const last = await getJSON('alert-last', {});
    // Un episodio nuevo vuelve a avisar de inmediato.
    if (current.v >= prefs.low + 10) { delete last.low; delete last.urgent; }
    if (predMin30 != null && predMin30 >= prefs.low + 10) delete last.predicted;
    if (current.v <= prefs.high - 20) delete last.high;
    if ((now - new Date(current.t).getTime()) / 60000 <= 30) delete last.loss;
    const alerts = decideAlerts({ now, current, predMin30, trendArrow: g?.current?.arrow || '', prefs, last });
    for (const a of alerts) {
      await sendToAll({ title: a.title, body: a.body, tag: a.type, renotify: true, requireInteraction: a.urgency === 'high' }, { urgency: a.urgency, ttl: 900 });
      last[a.type] = now;
      report.alerts.push(a.type);
    }
    // Aviso de bolo: comida sin dosis o subida sin comida ni dosis.
    const sentMeals = await getJSON('bolus-sent', []);
    const ba = decideBolusAlerts({ now, current, cgm, doses: state.doses || [], meals: state.meals || [], prefs, last, sentMeals });
    for (const a of ba) {
      await sendToAll({ title: a.title, body: a.body, tag: a.type, url: '/?tab=insulina' }, { urgency: 'normal', ttl: 1800 });
      if (a.mealId) sentMeals.push(a.mealId); else last[a.type] = now;
      report.alerts.push(a.type);
    }
    if (ba.some((a) => a.mealId)) await setJSON('bolus-sent', sentMeals.slice(-50));
    await setJSON('alert-last', last);
  }

  // Recordatorios: basal, sensor y personalizados.
  const sent = await getJSON('reminders-sent', {});
  const due = dueReminders({ now, tz, reminders: state.reminders || {}, doses: state.doses || [], sensorActivated: g?.sensorActivated || null, sent });
  for (const r of due) {
    await sendToAll({ title: r.title, body: r.body, tag: r.key, url: r.url || '/' }, { urgency: 'normal', ttl: 3600 });
    sent[r.key] = now;
    report.alerts.push('reminder');
  }
  if (due.length) {
    for (const k of Object.keys(sent)) if (now - sent[k] > 3 * 86400000) delete sent[k];
    await setJSON('reminders-sent', sent);
  }

  // Modelo personal: completa las noches que ya terminaron con lo que marcó el sensor.
  let nights = await getJSON('nights', []);
  let changed = false;
  nights = nights.map((r) => { const x = resolveNight(r, cgm, now); if (x !== r) changed = true; return x; });
  let model = fitModel(nights);
  if (changed) { await setJSON('nights', nights); await setJSON('night-model', model); }
  report.model = { n: model.n, active: model.active };

  // Tu noche
  const lp = localParts(now, tz);
  if (prefs.nightOn && lp.hour === Number(prefs.nightHour)) {
    const sentFor = await getJSON('night-sent', null);
    if (sentFor !== lp.date) {
      const today = lp.date;
      const exToday = state.exercise && localParts(new Date(state.exercise.since || state.exercise.until).getTime(), tz).date === today;
      const flags = state.flags && state.flags.date === today ? state.flags : {};
      const r = nightRisk({ bg: current, now, cgm, doses: state.doses || [], meals: state.meals || [], settings: state.settings || {}, flags, exerciseModeToday: Boolean(exToday), tz, model });
      const { points, rulesPoints, ...summary } = r;
      const step = nightStep({ level: r.level, minute: lp.minute });
      if (step === 'wait') {
        // Sin lectura reciente: se vuelve a intentar en la próxima pasada (antes la noche quedaba marcada y no llegaba nada).
        report.night = 'esperando lectura';
      } else {
        if (step === 'send' && !nights.some((n) => n.date === today)) {
          nights.push(snapshot({ date: today, t0: now, bg: current.v, rulesPoints, level: r.level, prob: r.prob, personal: r.personal }));
          await setJSON('nights', nights.slice(-180));
        }
        await setJSON('night-last', { ...summary, date: today, computedAt: new Date(now).toISOString() });
        await setJSON('night-sent', today);
        const push = step === 'send'
          ? { title: `Tu noche: ${r.label.toLowerCase()}`, body: `${r.advice}${r.predMin ? ` Mínimo pronosticado: ${r.predMin} mg/dL.` : ''}` }
          : { title: 'Tu noche: sin lectura del sensor', body: 'No pude calcular tu noche porque no llega una lectura reciente de LibreLinkUp. Revisa la app LibreLinkUp y mantén activadas las alarmas de tu sensor.' };
        const sentPush = await sendToAll({ ...push, tag: 'night' }, { urgency: r.level === 'alto' ? 'high' : 'normal', ttl: 3600 });
        report.night = r.level;
        report.nightPush = sentPush.sent;
      }
    }
  }

  // Tu día: meta diaria en rango lograda y patrones nuevos, a la hora elegida (21:00 por defecto).
  if ((prefs.goalOn || prefs.patternsOn) && lp.hour === Number(prefs.dailyHour)) {
    const sentDay = await getJSON('daily-sent', null);
    if (sentDay !== lp.date) {
      await setJSON('daily-sent', lp.date);
      const backup = await getJSON('backup', null);
      const sentPatterns = await getJSON('patterns-sent', {});
      const d = dailyNotice({ cgm, meals: backup?.meals || state.meals || [], doses: backup?.doses || state.doses || [], now, tz, prefs, sent: sentPatterns });
      if (d.lines.length) {
        await sendToAll({ title: d.lines[0].startsWith('Lograste') ? 'Meta del día lograda' : 'Un patrón en tu glucosa', body: d.lines.join(' '), tag: 'daily', url: '/?tab=analisis' }, { urgency: 'normal', ttl: 3 * 3600 });
        for (const k of d.keys) sentPatterns[k] = now;
        for (const k of Object.keys(sentPatterns)) if (now - sentPatterns[k] > 30 * 86400000) delete sentPatterns[k];
        await setJSON('patterns-sent', sentPatterns);
      }
      report.daily = d.lines.length ? d.lines : 'nada que avisar';
    }
  }

  // Resumen semanal: domingo a la hora elegida (20:00 por defecto).
  const weekday = new Date(`${lp.date}T12:00:00Z`).getUTCDay();
  if (prefs.weeklyOn && weekday === 0 && lp.hour === Number(prefs.weeklyHour)) {
    const sentWeek = await getJSON('weekly-sent', null);
    if (sentWeek !== lp.date) {
      await setJSON('weekly-sent', lp.date);
      const w = await runWeekly({ now }).catch((e) => ({ error: e.message }));
      if (w?.summary) await sendToAll({ title: w.summary.titulo || 'Tu semana', body: w.summary.notificacion || '', tag: 'weekly', url: '/?semana=1' }, { urgency: 'normal', ttl: 6 * 3600 });
      report.weekly = w?.error ? `error: ${w.error}` : 'enviado';
    }
  }

  // Para el diagnóstico en Ajustes → Notificaciones.
  await setJSON('cron-last', { at: new Date(now).toISOString(), glucoseAt: current?.t || null, sensorError: report.sensorError || null, night: report.night }).catch(() => {});
  res.status(200).json({ ok: true, glucose: current?.v ?? null, ...report });
}
