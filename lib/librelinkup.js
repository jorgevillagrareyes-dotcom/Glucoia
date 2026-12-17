import { createHash } from 'node:crypto';
import { storeAvailable, getJSON, setJSON } from './store.js';

/**
 * Cliente mínimo para LibreLinkUp (API no oficial de Abbott, la misma que usa
 * la app LibreLinkUp). Requiere una cuenta de LibreLinkUp que "siga" tu sensor:
 * en la app FreeStyle LibreLink → Compartir → Conexiones de LibreLinkUp.
 */

const DEFAULT_BASE = 'https://api.libreview.io';

function headers(extra = {}) {
  return {
    'accept-encoding': 'gzip',
    'cache-control': 'no-cache',
    'content-type': 'application/json',
    product: 'llu.android',
    version: process.env.LIBRE_VERSION || '4.16.0',
    ...extra,
  };
}

function baseFor(region) {
  return region ? `https://api-${region}.libreview.io` : DEFAULT_BASE;
}

// Caché del token entre invocaciones "tibias" de la función.
let session = null; // { base, token, accountId, expires }

async function login(email, password, region) {
  let base = baseFor(region);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(`${base}/llu/auth/login`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ email, password }),
    });
    const body = await r.json().catch(() => ({}));
    if (body?.data?.redirect && body?.data?.region) {
      base = baseFor(body.data.region);
      continue;
    }
    if (body?.status === 2) throw new Error('LibreLinkUp: correo o contraseña incorrectos.');
    if (body?.status === 4) {
      throw new Error('LibreLinkUp pide aceptar términos nuevos: abre la app LibreLinkUp, acéptalos y vuelve a intentar.');
    }
    const token = body?.data?.authTicket?.token;
    const userId = body?.data?.user?.id;
    if (!r.ok || !token || !userId) {
      throw new Error(`LibreLinkUp: no se pudo iniciar sesión (HTTP ${r.status}).`);
    }
    const expiresSec = body.data.authTicket.expires || Math.floor(Date.now() / 1000) + 3600;
    return {
      base,
      token,
      accountId: createHash('sha256').update(userId).digest('hex'),
      expires: expiresSec * 1000,
    };
  }
  throw new Error('LibreLinkUp: demasiadas redirecciones de región.');
}

async function authed(path, s) {
  const r = await fetch(`${s.base}${path}`, {
    headers: headers({ authorization: `Bearer ${s.token}`, 'account-id': s.accountId }),
  });
  if (r.status === 401) {
    const e = new Error('unauthorized');
    e.code = 401;
    throw e;
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`LibreLinkUp: error HTTP ${r.status}.`);
  return body;
}

/** "12/16/2026 7:12:00 PM" (UTC, FactoryTimestamp) → Date */
export function parseLibreTimestamp(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(String(s || '').trim());
  if (!m) return null;
  let [, mo, d, y, h, mi, se, ap] = m;
  h = Number(h) % 12 + (ap === 'PM' ? 12 : 0);
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), h, Number(mi), Number(se)));
}

const TRENDS = {
  1: { key: 'falling_fast', arrow: '↓', label: 'Bajando rápido' },
  2: { key: 'falling', arrow: '↘', label: 'Bajando' },
  3: { key: 'stable', arrow: '→', label: 'Estable' },
  4: { key: 'rising', arrow: '↗', label: 'Subiendo' },
  5: { key: 'rising_fast', arrow: '↑', label: 'Subiendo rápido' },
};

function point(p) {
  const t = parseLibreTimestamp(p.FactoryTimestamp) || parseLibreTimestamp(p.Timestamp);
  return t ? { t: t.toISOString(), v: Number(p.ValueInMgPerDl) } : null;
}

export async function fetchGlucose({ email, password, region }) {
  // La sesión se guarda en Redis (si existe) para no iniciar sesión cada 5 min:
  // LibreLinkUp bloquea temporalmente las cuentas que inician sesión demasiado seguido.
  if (!session && storeAvailable()) session = await getJSON('llu-session').catch(() => null);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!session || session.expires - Date.now() < 60_000) {
      session = await login(email, password, region);
      if (storeAvailable()) {
        const ttl = Math.max(60, Math.floor((session.expires - Date.now()) / 1000));
        await setJSON('llu-session', session, ttl).catch(() => {});
      }
    }
    try {
      const conns = await authed('/llu/connections', session);
      const conn = conns?.data?.[0];
      if (!conn) throw new Error('Tu cuenta LibreLinkUp no sigue a ningún sensor. Agrégala desde FreeStyle LibreLink → Compartir.');
      const graph = await authed(`/llu/connections/${conn.patientId}/graph`, session);
      const c = graph?.data?.connection || conn;
      const gm = c.glucoseMeasurement || conn.glucoseMeasurement;
      const cur = gm ? point(gm) : null;
      const trend = TRENDS[gm?.TrendArrow] || null;
      const history = (graph?.data?.graphData || []).map(point).filter(Boolean);
      if (cur && !history.some((h) => h.t === cur.t)) history.push(cur);
      history.sort((a, b) => a.t.localeCompare(b.t));
      return {
        current: cur ? { ...cur, trend: trend?.key || null, arrow: trend?.arrow || '', trendLabel: trend?.label || '' } : null,
        history,
        targetLow: c.targetLow ?? 70,
        targetHigh: c.targetHigh ?? 180,
        sensorActive: Boolean(c.sensor),
        sensorActivated: c.sensor?.a ? Number(c.sensor.a) * 1000 : null,
      };
    } catch (e) {
      if (e.code === 401 && attempt === 0) {
        session = null;
        continue;
      }
      throw e;
    }
  }
  throw new Error('LibreLinkUp: sesión rechazada.');
}

/** Datos simulados para probar la app sin sensor (MOCK=1). */
export function mockGlucose(now = Date.now()) {
  const history = [];
  for (let i = 0; i <= 12 * 12; i++) {
    const t = now - (12 * 12 - i) * 5 * 60_000;
    const v = Math.round(125 + 45 * Math.sin(i / 14) + 20 * Math.sin(i / 5));
    history.push({ t: new Date(t).toISOString(), v });
  }
  const cur = history[history.length - 1];
  return {
    current: { ...cur, trend: 'rising', arrow: '↗', trendLabel: 'Subiendo' },
    history,
    targetLow: 70,
    targetHigh: 180,
    sensorActive: true,
    mock: true,
  };
}
