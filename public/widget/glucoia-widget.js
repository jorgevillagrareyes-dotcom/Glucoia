// GlucoIA · widget para Scriptable (https://scriptable.app)
// Pantalla de inicio (pequeño y mediano) y pantalla bloqueada.
// La primera vez ejecútalo dentro de Scriptable para guardar tu PIN en el llavero del iPhone.

const BASE = "__BASE__";
const KEY = "glucoia-pin";

const C = {
  bg: Color.dynamic(new Color("#ffffff"), new Color("#111a22")),
  text: Color.dynamic(new Color("#16212b"), new Color("#f2f5f7")),
  muted: Color.dynamic(new Color("#6b7680"), new Color("#9aa6af")),
  ok: new Color("#0f766e"), high: new Color("#b7791f"), vhigh: new Color("#c2410c"), low: new Color("#d03a3a"),
};
const colorFor = (v) => (v < 70 ? C.low : v <= 180 ? C.ok : v <= 250 ? C.high : C.vhigh);

async function getPin() {
  if (Keychain.contains(KEY)) return Keychain.get(KEY);
  if (config.runsInWidget || config.runsInAccessoryWidget) return null;
  const a = new Alert();
  a.title = "GlucoIA";
  a.message = "Ingresa tu PIN (el APP_PIN de Vercel). Se guarda solo en el llavero de este iPhone.";
  a.addSecureTextField("PIN");
  a.addAction("Guardar");
  a.addCancelAction("Cancelar");
  if ((await a.presentAlert()) === -1) return null;
  const pin = a.textFieldValue(0).trim();
  if (pin) Keychain.set(KEY, pin);
  return pin || null;
}

async function load(pin) {
  const r = new Request(`${BASE}/api/widget`);
  r.headers = { "x-app-pin": pin };
  r.timeoutInterval = 10;
  return r.loadJSON();
}

function sparkImage(values, w, h, color) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  if (values.length < 2) return ctx.getImage();
  const lo = Math.min(55, ...values), hi = Math.max(200, ...values);
  const y = (v) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  ctx.setFillColor(new Color("#0f766e", 0.12));
  ctx.fillRect(new Rect(0, y(180), w, y(70) - y(180)));
  const p = new Path();
  values.forEach((v, i) => { const pt = new Point((i / (values.length - 1)) * w, y(v)); i ? p.addLine(pt) : p.move(pt); });
  ctx.addPath(p);
  ctx.setStrokeColor(color);
  ctx.setLineWidth(2);
  ctx.strokePath();
  return ctx.getImage();
}

// "hace X min" que el propio iOS mantiene al día aunque el widget no se haya refrescado.
function liveAgo(stack, iso, size, color) {
  const d = stack.addDate(new Date(iso));
  d.applyRelativeStyle();
  d.font = Font.regularRoundedSystemFont(size);
  d.textColor = color;
  d.lineLimit = 1;
  return d;
}

function text(stack, s, size, color, weight = "regular") {
  const t = stack.addText(s);
  t.font = weight === "bold" ? Font.boldRoundedSystemFont(size) : weight === "semibold" ? Font.semiboldRoundedSystemFont(size) : Font.regularRoundedSystemFont(size);
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.6;
  return t;
}

async function build() {
  const fam = config.widgetFamily || "small";
  const w = new ListWidget();
  w.url = BASE;
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // iOS decide cuándo (normalmente cada 5–15 min)
  const pin = await getPin();
  let d = null; let err = null;
  if (!pin) err = "Abre el script en Scriptable para ingresar tu PIN";
  else { try { d = await load(pin); if (!d.ok) err = d.text || d.error || "Sin datos"; } catch (e) { err = "Sin conexión"; } }

  const ago = d ? (d.minutes < 1 ? "recién" : `hace ${d.minutes} min`) : "";
  const iob = d && d.iob ? ` · ${String(d.iob).replace(".", ",")} U activas` : "";

  if (fam === "accessoryInline") {
    text(w, err ? "GlucoIA: sin datos" : `${d.v} ${d.arrow}  ${ago}`, 12, Color.white());
    return w;
  }
  if (fam === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const s = w.addStack(); s.layoutVertically(); s.centerAlignContent();
    text(s, err ? "—" : String(d.v), 18, Color.white(), "bold").centerAlignText();
    text(s, err ? "" : d.arrow, 12, Color.white()).centerAlignText();
    return w;
  }
  if (fam === "accessoryRectangular") {
    const s = w.addStack(); s.layoutVertically();
    if (err) { text(s, "GlucoIA", 13, Color.white(), "semibold"); text(s, err, 11, Color.white()); return w; }
    const r = s.addStack(); r.centerAlignContent();
    text(r, `${d.v}`, 24, Color.white(), "bold"); r.addSpacer(4);
    text(r, `${d.arrow} mg/dL`, 13, Color.white());
    const line = s.addStack(); line.centerAlignContent();
    liveAgo(line, d.t, 11, Color.white());
    if (iob) text(line, iob, 11, Color.white());
    return w;
  }

  w.backgroundColor = C.bg;
  w.setPadding(14, 14, 12, 14);
  if (err) {
    text(w, "GlucoIA", 13, C.muted, "semibold"); w.addSpacer(6);
    const e = w.addText(err); e.font = Font.regularRoundedSystemFont(12); e.textColor = C.text;
    return w;
  }
  const col = colorFor(d.v);
  const main = w.addStack();
  const left = main.addStack(); left.layoutVertically();
  text(left, d.level.toUpperCase(), 10, col, "semibold");
  const row = left.addStack(); row.bottomAlignContent();
  text(row, String(d.v), fam === "small" ? 40 : 44, C.text, "bold"); row.addSpacer(4);
  text(row, d.arrow, 22, col, "semibold");
  const meta = left.addStack(); meta.centerAlignContent();
  text(meta, "mg/dL · ", 11, C.muted);
  liveAgo(meta, d.t, 11, C.muted);
  if (fam !== "small") {
    main.addSpacer(12);
    const right = main.addStack(); right.layoutVertically();
    right.addSpacer(4);
    const img = right.addImage(sparkImage(d.spark || [], 150, 56, col)); img.imageSize = new Size(150, 56);
    right.addSpacer(4);
    if (d.iob) text(right, `Insulina activa ${String(d.iob).replace(".", ",")} U`, 11, C.muted);
  } else {
    w.addSpacer();
    const img = w.addImage(sparkImage(d.spark || [], 130, 28, col)); img.imageSize = new Size(130, 28);
  }
  return w;
}

const widget = await build();
if (config.runsInWidget || config.runsInAccessoryWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
