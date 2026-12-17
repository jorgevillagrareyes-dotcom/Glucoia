/**
 * Arma el informe PDF en el teléfono con jsPDF (sin enviar tus datos a ningún servidor).
 * Las fuentes estándar de PDF no tienen ≤ ≥ →, por eso se usan <= >= y palabras.
 */
import { TARGETS } from './report.js';
import { INSULINS } from './bolus.js';

const C = {
  navy: [18, 40, 58], muted: [91, 107, 119], line: [227, 231, 230], green: [11, 107, 83], band: [214, 241, 232],
  vlow: [161, 29, 29], low: [208, 58, 58], ok: [11, 107, 83], high: [217, 140, 20], vhigh: [194, 65, 12],
  p95: [205, 228, 240], p75: [120, 170, 200],
};

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar ' + src));
    document.head.appendChild(s);
  });
}

const f1 = (x) => (x == null ? '—' : String(Math.round(x * 10) / 10).replace('.', ','));
const f0 = (x) => (x == null ? '—' : Math.round(x).toLocaleString('es-CL'));
const dstr = (t) => new Date(t).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
const shortDate = (date) => { const [y, m, d] = date.split('-'); return `${d}/${m}`; };

export async function buildPdf(rep, { name = '', tz = 'America/Santiago' } = {}) {
  await loadScript('/vendor/jspdf.umd.min.js');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210; const M = 14;
  const color = (c, kind = 'text') => (kind === 'text' ? doc.setTextColor(...c) : kind === 'fill' ? doc.setFillColor(...c) : doc.setDrawColor(...c));
  const text = (s, x, y, { size = 10, bold = false, c = C.navy, align = 'left' } = {}) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); color(c); doc.text(String(s), x, y, { align });
  };
  const hr = (y) => { color(C.line, 'draw'); doc.setLineWidth(0.3); doc.line(M, y, W - M, y); };
  const section = (title, y) => { text(title, M, y, { size: 12, bold: true }); return y + 6; };

  // Encabezado
  color(C.navy, 'fill'); doc.rect(0, 0, W, 26, 'F');
  text('Informe de glucosa', M, 12, { size: 18, bold: true, c: [255, 255, 255] });
  text(`${name ? `${name} · ` : ''}${rep.days} días: ${dstr(rep.from)} al ${dstr(rep.to - 1)}`, M, 19.5, { size: 10, c: [220, 230, 236] });
  text(`GlucoIA · FreeStyle Libre vía LibreLinkUp · generado el ${dstr(Date.now())}`, W - M, 19.5, { size: 8, c: [190, 205, 214], align: 'right' });

  let y = 36;
  // Tiempo en rangos (barra apilada)
  y = section('Tiempo en rangos', y);
  const r = rep.ranges;
  const segs = [
    ['Muy alto (> 250)', r.vhigh, C.vhigh, TARGETS.vhigh], ['Alto (181-250)', r.high, C.high, TARGETS.high],
    ['En rango (70-180)', r.inRange, C.ok, TARGETS.inRange], ['Bajo (54-69)', r.low, C.low, TARGETS.low], ['Muy bajo (< 54)', r.vlow, C.vlow, TARGETS.vlow],
  ];
  const bx = M; const by = y; const bw = 14; const bh = 62;
  let cy = by;
  for (const [, v, c] of segs) { const h = ((v || 0) / 100) * bh; if (h > 0) { color(c, 'fill'); doc.rect(bx, cy, bw, h, 'F'); cy += h; } }
  segs.forEach(([label, v, c, target], i) => {
    const ly = by + 6 + i * 12.5;
    color(c, 'fill'); doc.circle(bx + bw + 5, ly - 1.2, 1.4, 'F');
    text(`${f1(v)}%`, bx + bw + 9, ly, { size: 12, bold: true });
    text(label, bx + bw + 27, ly, { size: 9 });
    text(`meta ${target.replace('>', 'más de').replace('<', 'menos de')}`, bx + bw + 27, ly + 4, { size: 7.5, c: C.muted });
  });

  // Métricas
  const mx = 118; let my = by + 2;
  const metric = (label, value, sub) => {
    text(label, mx, my, { size: 9, c: C.muted }); text(value, W - M, my, { size: 12, bold: true, align: 'right' });
    if (sub) text(sub, W - M, my + 4, { size: 7.5, c: C.muted, align: 'right' });
    my += sub ? 11.5 : 8.5;
  };
  metric('Glucosa promedio', rep.mean ? `${rep.mean} mg/dL` : '—');
  metric('GMI (HbA1c estimada)', rep.gmi && rep.gmiValid ? `${f1(rep.gmi)}%` : '—', rep.gmiValid ? null : 'requiere 14 días y 70% de uso');
  metric('Coeficiente de variación', rep.cv != null ? `${f1(rep.cv)}%` : '—', 'meta 36% o menos');
  metric('Desviación estándar', rep.sd != null ? `${rep.sd} mg/dL` : '—');
  metric('Uso del sensor', `${rep.sensorUse}%`, 'meta 70% o más');
  metric('Hipoglucemias (15 min o más bajo 70)', `${rep.hypos.count}`, `${rep.hypos.night} entre 00:00 y 06:00`);

  y = by + bh + 10; hr(y - 4);

  // Perfil AGP
  y = section('Perfil ambulatorio de glucosa (AGP)', y);
  text('Mediana, rango 25-75% y 5-95% por hora del día, considerando todos los días del período.', M, y, { size: 8, c: C.muted });
  y += 4;
  const gx = M + 10; const gw = W - M * 2 - 10; const gy = y; const gh = 62;
  const X = (h) => gx + (h / 24) * gw;
  const Y = (v) => gy + gh - ((Math.min(Math.max(v, 40), 350) - 40) / 310) * gh;
  color(C.band, 'fill'); doc.rect(gx, Y(180), gw, Y(70) - Y(180), 'F');
  color(C.line, 'draw'); doc.setLineWidth(0.2);
  for (const v of [54, 70, 180, 250, 350]) { doc.line(gx, Y(v), gx + gw, Y(v)); text(String(v), gx - 2, Y(v) + 1, { size: 7, c: C.muted, align: 'right' }); }
  for (let h = 0; h <= 24; h += 3) text(`${String(h % 24).padStart(2, '0')}:00`, X(h), gy + gh + 4, { size: 7, c: C.muted, align: 'center' });
  const pts = rep.agp.map((a) => ({ ...a, x: X(a.h + 0.5) })).filter((a) => a.p50 != null);
  const band = (lo, hi, c) => {
    if (pts.length < 2) return;
    color(c, 'fill');
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]; const b = pts[i + 1];
      if (b.h - a.h !== 1) continue;
      doc.triangle(a.x, Y(a[hi]), b.x, Y(b[hi]), b.x, Y(b[lo]), 'F');
      doc.triangle(a.x, Y(a[hi]), b.x, Y(b[lo]), a.x, Y(a[lo]), 'F');
    }
  };
  band('p5', 'p95', C.p95); band('p25', 'p75', C.p75);
  color(C.navy, 'draw'); doc.setLineWidth(0.7);
  for (let i = 0; i < pts.length - 1; i++) if (pts[i + 1].h - pts[i].h === 1) doc.line(pts[i].x, Y(pts[i].p50), pts[i + 1].x, Y(pts[i + 1].p50));
  if (!pts.length) text('Sin datos suficientes del sensor.', gx + gw / 2, gy + gh / 2, { size: 10, c: C.muted, align: 'center' });
  y = gy + gh + 12; hr(y - 4);

  // Insulina y alimentación
  y = section('Insulina y alimentación (promedio por día con registros)', y);
  const col = (items, x) => { let yy = y; for (const [k, v] of items) { text(k, x, yy, { size: 9, c: C.muted }); text(v, x + 84, yy, { size: 10, bold: true, align: 'right' }); yy += 6; } return yy; };
  const f = rep.food; const ins = rep.insulin;
  const y1 = col([
    ['Insulina rápida', ins.rapidPerDay != null ? `${f1(ins.rapidPerDay)} U` : '—'],
    ['Insulina basal', ins.basalPerDay != null ? `${f1(ins.basalPerDay)} U` : '—'],
    ['Días con dosis registradas', `${ins.daysLogged} de ${rep.days}`],
    ['Carbohidratos', f.carbsPerDay != null ? `${f0(f.carbsPerDay)} g` : '—'],
    ['Calorías', f.kcalPerDay != null ? `${f0(f.kcalPerDay)} kcal` : '—'],
  ], M);
  const y2 = col([
    ['Proteínas / grasas', f.protPerDay != null ? `${f.protPerDay} g / ${f.fatPerDay} g` : '—'],
    ['Fibra', f.fiberPerDay != null ? `${f.fiberPerDay} g` : '—'],
    ['Distribución C / P / G', f.daysLogged ? `${f.pct.carbs}% / ${f.pct.prot}% / ${f.pct.fat}%` : '—'],
    ['IG promedio / carga glucémica', f.daysLogged ? `${f.ig ?? '—'} / ${f.cgPerDay ?? '—'}` : '—'],
    ['Días con comidas registradas', `${f.daysLogged} de ${rep.days}`],
  ], 112);
  y = Math.max(y1, y2) + 4; hr(y - 4);

  // Indicación
  const s = rep.settings || {};
  y = section('Indicación ingresada', y);
  text(s.icr ? `Ratio ${f1(s.icr)} g/U · sensibilidad ${f0(s.isf)} mg/dL por U · meta ${f0(s.target)} mg/dL · ${(INSULINS[s.insulin]?.name || '').split(' (')[0]} (${f1(s.diaHours)} h)${s.basalName ? ` · basal ${s.basalName}` : ''}` : 'Sin indicación ingresada.', M, y, { size: 9 });

  // Página 2: detalle diario
  doc.addPage();
  y = 18; y = section('Detalle por día', y);
  const cols = [['Fecha', M], ['Promedio', 42], ['En rango', 64], ['Mín', 86], ['Máx', 102], ['Carbos', 122], ['kcal', 142], ['Rápida', 162], ['Basal', W - M]];
  cols.forEach(([h, x], i) => text(h, x, y, { size: 8.5, bold: true, c: C.muted, align: i === 0 ? 'left' : 'right' }));
  y += 2; hr(y); y += 5;
  for (const d of [...rep.daily].reverse()) {
    if (y > 270) { doc.addPage(); y = 18; }
    const row = [shortDate(d.date), d.mean ?? '—', d.tir != null ? `${d.tir}%` : '—', d.min ?? '—', d.max ?? '—', d.meals ? `${d.carbs} g` : '—', d.meals ? f0(d.kcal) : '—', d.rapid ? `${f1(d.rapid)} U` : '—', d.basal ? `${f1(d.basal)} U` : '—'];
    row.forEach((v, i) => text(v, cols[i][1], y, { size: 9, align: i === 0 ? 'left' : 'right', c: i === 3 && d.min != null && d.min < 70 ? C.low : C.navy }));
    y += 6;
  }

  if (rep.hypos.episodes.length) {
    y += 4; if (y > 250) { doc.addPage(); y = 18; }
    y = section('Últimas hipoglucemias', y);
    for (const e of [...rep.hypos.episodes].reverse()) {
      const t = new Date(e.start);
      text(`${t.toLocaleDateString('es-CL', { timeZone: tz })} ${t.toLocaleTimeString('es-CL', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false })} · mínimo ${e.min} mg/dL · ${e.minutes} min`, M, y, { size: 9 });
      y += 5.5; if (y > 280) { doc.addPage(); y = 18; }
    }
  }

  // Pie en todas las páginas
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    text('Datos del sensor FreeStyle Libre obtenidos vía LibreLinkUp y registros de GlucoIA. Metas según el consenso internacional de tiempo en rango (Battelino 2019).', M, 289, { size: 6.5, c: C.muted });
    text('GlucoIA no es un dispositivo médico. Página ' + i + ' de ' + pages, W - M, 293, { size: 6.5, c: C.muted, align: 'right' });
  }
  return doc;
}
