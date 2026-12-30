# GlucoIA

App personal (web instalable en el iPhone) inspirada en SmartGluco:

- **Glucosa en vivo** de tu FreeStyle Libre vía LibreLinkUp, con flecha de tendencia y gráfico de 12 h.
- **Carbohidratos y macros con Claude**: foto del plato o descripción → alimentos, gramos, carbos, proteínas, grasas, fibra, kcal, rango y nivel de confianza. Puedes corregir gramos o macros de cada alimento. Siempre revisas y aceptas los carbos antes de usarlos. Si Claude pregunta algo para afinar (¿el jugo era light?), lo respondes ahí mismo y recalcula conservando tus correcciones.
- **Tus porciones**: cuando corriges los gramos o los carbos de un alimento, GlucoIA lo recuerda y Claude usa esa porción en las próximas fotos y descripciones (Ajustes → Tus porciones, donde también puedes olvidarlas).
- **Índice y carga glucémica**: IG por alimento (referencia: tablas internacionales 2021), IG de la comida ponderado por carbohidratos disponibles y carga glucémica (IG × carbos disponibles ÷ 100).
- **Contabilidad de macros**: totales por día con navegación entre días, % de calorías por macronutriente, fibra, carga glucémica e IG promedio del día, gráfico de los últimos 7 días y promedios diarios.
- **Calculadora de dosis** con tu ratio, sensibilidad y meta, descontando la insulina activa (modelo exponencial de Loop), con tope de rápida en 6 h, modo ejercicio y bloqueo con glucosa bajo 70.
- **Subida por comida**: cada comida muestra tu glucosa antes, a las 2 h y a las 3 h, el pico y una curva pequeña, con un color (verde: subió menos de 50 y ≤ 180 a las 2 h; roja: > 180 a las 2 h o subió ≥ 80). En Comidas, «Cómo te sientan tus comidas» lista las que más y menos te subieron en 14 días. Se marca cuando otra comida o insulina se mezcla en la curva.
- **Registro** de comidas, insulina rápida y basal, y glucosa manual. Tiempo en rango (7 días) y GMI (14 días) a medida que se acumulan datos.
- **Tu noche**: a las 23:00 proyecta tu glucosa de las próximas 8 h (insulina activa, carbohidratos por absorber y tendencia) y suma factores de riesgo de baja nocturna. En la mañana compara con lo que pasó.
- **Notificaciones push** en el iPhone: muy baja (<54, siempre), baja, baja prevista en 30 min, alta, sin lecturas y el resultado de Tu noche.
- **Código de barras**: escanea el envase con la cámara (o escribe el código); los datos vienen de [Open Food Facts](https://world.openfoodfacts.org) y Claude estima el IG. Si el producto no está, foto de la etiqueta nutricional y Claude la lee.
- **Comidas frecuentes**: guarda una comida y repítela con un toque; también puedes repetir cualquier comida del historial.
- **Aviso de bolo**: notificación si registras una comida (≥ 15 g) y a los 20 min no hay insulina rápida anotada, o si la glucosa sube ≥ 50 mg/dL en una hora sobre 180 sin comida ni dosis registradas.
- **Recordatorios**: insulina basal (avisa a la hora y otra vez 1 h después si no está registrada), cambio de sensor (día antes a las 20:00 y 2 h antes) y recordatorios propios por día de la semana.
- **Informe PDF** para tus controles: tiempo en rangos con metas del consenso, GMI, variabilidad, uso del sensor, perfil AGP, hipoglucemias, insulina, alimentación, indicación y detalle por día. Se arma en el teléfono y se comparte desde el menú de iOS.
- **Análisis** (pestaña): meta diaria de tiempo en rango con los últimos 7 días, patrones que se repiten (altas o bajas en un horario, comidas que te suben mucho, tu mejor día), «Cómo te sientan tus comidas», el resumen semanal y **Analiza mis tendencias**: Claude mira tus últimos 7 a 14 días y te da hallazgos y tips (nunca dosis ni comer menos; ≈ US$0,02 por análisis). Guarda tus últimos 12 análisis.
- **Meta y patrones por notificación**: a la hora elegida (21:00 por defecto) te avisa si lograste tu meta del día y de patrones nuevos (cada uno como máximo una vez por semana).
- **Resumen semanal** (domingo 20:00): la app calcula tiempo en rango, bajas, respuesta a cada horario de comida (subida, glucosa a las 3 h, g/U efectivos) y correcciones; Claude lo explica y marca qué conversar con tu médico. Nunca propone ratios ni dosis nuevas. ≈ US$0,02 por semana.
- **Respaldo en la nube**: tus comidas, dosis, indicación, frecuentes y noches se respaldan solos en Upstash; en un teléfono nuevo la app ofrece restaurarlos al ingresar el PIN.
- **Widget** de Scriptable para la pantalla de inicio y la bloqueada (`public/widget/glucoia-widget.js`, se copia desde Ajustes).
- **Siri / Atajos**: «Oye Siri, mi glucosa» (`GET /api/widget`, campo `text`) y «Oye Siri, registrar insulina» (`POST /api/log` con `{"type":"rapid"|"basal"|"carbs"|"bg","value":N}` y header `x-app-pin`). Instrucciones paso a paso en Ajustes → Widget y Siri.
- **Fuentes clínicas** dentro de la app.

> GlucoIA no es un dispositivo médico. Las estimaciones y dosis son sugerencias: revisa cada dosis y usa los parámetros que te indicó tu equipo tratante.

## Cómo funciona

```
iPhone (PWA)  ──PIN──▶  Vercel /api/glucose  ──▶  LibreLinkUp (Abbott)
              ──PIN──▶  Vercel /api/analyze  ──▶  Claude (API de Anthropic)
              ──PIN──▶  Vercel /api/sync     ──▶  Upstash Redis (indicación, dosis y comidas 48 h, preferencias)
cron-job.org  ─cada 5 min─▶  /api/cron  ──▶  LibreLinkUp → pronóstico → alertas → Web Push al iPhone
```

Tus claves (LibreLinkUp y Anthropic) viven solo en las variables de entorno de Vercel, nunca en el teléfono. Las comidas, dosis e indicación se guardan en el teléfono (localStorage); exporta un respaldo desde Ajustes.

## Puesta en marcha (≈10 min)

1. **Compartir tu sensor con LibreLinkUp.** En la app FreeStyle LibreLink: Menú → Compartir → Conexiones de LibreLinkUp → invita a un correo. Instala LibreLinkUp, crea la cuenta con ese correo y acepta la invitación (si ya usas LibreLinkUp, sirve esa cuenta).
2. **API key de Claude.** En [console.anthropic.com](https://console.anthropic.com) crea una API key y carga saldo. Se cobra por uso, aparte de tu suscripción a Claude (cada foto cuesta del orden de un centavo de dólar).
3. **Desplegar en Vercel.** En [vercel.com](https://vercel.com) → Add New → Project → importa `jorgevillagrareyes-dotcom/glucoia`. Framework: *Other*. Sin build command.
4. **Variables de entorno** (Settings → Environment Variables):

   | Variable | Valor |
   |---|---|
   | `APP_PIN` | Un PIN largo que solo tú sepas |
   | `ANTHROPIC_API_KEY` | Tu key `sk-ant-…` |
   | `LIBRE_EMAIL` | Correo de la cuenta LibreLinkUp |
   | `LIBRE_PASSWORD` | Contraseña de LibreLinkUp |
   | `ANTHROPIC_MODEL` | Opcional (por defecto `claude-sonnet-5-5`) |
   | `LIBRE_REGION` | Opcional; la app detecta la región sola |

   Luego **Redeploy**.
5. **Instalar en el iPhone.** Abre la URL de Vercel en Safari → Compartir → *Agregar a pantalla de inicio*. Entra con tu PIN, ve a **Ratios** e ingresa tu indicación, y acepta el aviso en **Ajustes**.

## Notificaciones y Tu noche (opcional, ≈10 min más)

Las alertas necesitan dos piezas gratis: una base de datos pequeña y un servicio que despierte la app cada 5 minutos.

1. **Base de datos.** En Vercel → tu proyecto → Storage → *Create Database* → **Upstash for Redis** (plan gratis) → conéctala al proyecto. Crea sola las variables `KV_REST_API_URL` y `KV_REST_API_TOKEN`.
2. **Clave del cron.** Agrega la variable `CRON_SECRET` con un texto largo al azar y haz **Redeploy**.
3. **Programador.** En [cron-job.org](https://cron-job.org) (gratis) crea un cronjob:
   - URL: `https://TU-APP.vercel.app/api/cron?key=TU_CRON_SECRET`
   - Cada 5 minutos.
4. **En el iPhone** (iOS 16.4 o superior, con la app agregada a la pantalla de inicio): Ajustes → *Activar notificaciones* → permitir → *Enviar una prueba*.

En Ajustes → Notificaciones verás el estado del servidor: cuándo corrió el cron por última vez, si pudo leer el sensor, cuántos teléfonos reciben avisos y cuándo se calculó la última Tu noche. Si el teléfono tiene notificaciones pero el servidor perdió la suscripción, la app la vuelve a registrar sola.

Las claves de notificación (VAPID) se generan solas la primera vez y quedan guardadas en Redis. Si prefieres fijarlas, define `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT` (`mailto:tu@correo`).

Con Redis conectado, el servidor además guarda 14 días de lecturas del sensor, así que el tiempo en rango, el GMI y "Tus últimas noches" se completan aunque no abras la app.

> Las notificaciones pueden atrasarse algunos minutos y dependen de internet. **No reemplazan las alarmas de la app LibreLink ni de tu lector**: mantenlas activadas.

### Cómo se calcula Tu noche

`public/js/forecast.js` (el mismo código corre en el teléfono y en el servidor):

- **Pronóstico** al estilo Loop: glucosa actual + inercia de los últimos 20 min (se apaga en 30 min) − sensibilidad × insulina rápida por actuar + (sensibilidad ÷ ratio) × carbohidratos por absorber. Una comida con bolo se absorbe con la curva de la insulina (un bolo exacto queda neutro); sin bolo, absorción lineal de 2, 3 o 4 h según lo que estimó Claude.
- **Sin lectura del sensor** a la hora de Tu noche: el cron reintenta cada 5 minutos durante esa hora y, si a los :50 sigue sin lectura, avisa que no se pudo calcular (antes no llegaba nada).
- **Riesgo**: alto si el mínimo pronosticado baja de 70, moderado si baja de 90, y sube un nivel por cada factor: ejercicio ese día, alcohol, baja en las últimas 24 h, acostarse bajo 120, insulina rápida tardía con ≥1 U activa, o bajas en ≥2 de las últimas noches.
- **Modelo personal** (`public/js/learn.js`): cada noche guarda el pronóstico de reglas hora por hora (1–8 h); en la mañana lo compara con el sensor. Corrección por hora = promedio de tus errores encogido hacia 0 (4 noches virtuales); dispersión por hora con un prior de 15 + 7·h mg/dL; probabilidad de baja = P(glucosa < 70) en la hora más baja, suponiendo error normal. Se activa con ≥ 7 noches **solo si** en validación leave-one-out tiene menor error absoluto medio que las reglas. Aprende solo de tus datos y nunca toca el cálculo de dosis.
- No es un modelo validado clínicamente (SmartGluco usa un modelo entrenado con REPLACE-BG).

## Probar sin sensor ni API key

```bash
MOCK=1 STORE=memory APP_PIN=1234 CRON_SECRET=prueba npm run dev   # http://localhost:3000, PIN 1234
curl "localhost:3000/api/cron?key=prueba"                          # simula una pasada del cron
npm test        # calculadora, IOB, pronóstico, Tu noche, alertas y parser de LibreLinkUp
```

## Estructura

```
api/glucose.js        LibreLinkUp → glucosa actual + 12 h
api/analyze.js        Foto/descripción → Claude → JSON nutricional
api/sync.js           Teléfono → Redis (indicación, dosis, comidas, preferencias)
api/push.js           Suscripción Web Push, clave pública, prueba
api/cron.js           Cada 5 min: sensor → historial → alertas, aviso de bolo, recordatorios → Tu noche
api/food.js           Código de barras → Open Food Facts + IG estimado por Claude
api/backup.js         Respaldo en la nube
api/weekly.js         Resumen semanal (GET último, POST generar)
api/trends.js         Analiza mis tendencias (GET historial, POST analizar)
lib/trends.js         Datos, prompt seguro y resultado de tendencias
api/log.js            Registro rápido desde Siri / Atajos
api/widget.js         Datos compactos para widget y Siri
lib/weekly.js         Datos de la semana y prompt seguro para Claude
public/js/patterns.js Respuesta a comidas y correcciones
lib/alerts.js         Qué alerta mandar y cada cuánto repetirla
lib/store.js, lib/push.js   Upstash Redis (REST) y envío Web Push
public/js/forecast.js Pronóstico de glucosa y riesgo nocturno
public/js/learn.js    Modelo personal de Tu noche (aprende de tus noches)
public/js/nutri.js    IG, carga glucémica y totales de macros
public/js/portions.js Tus porciones: aprende tus correcciones a Claude
public/js/report.js   Métricas del informe (TIR, GMI, CV, AGP, hipoglucemias)
public/js/pdf.js      Informe PDF con jsPDF
lib/reminders.js      Recordatorios de basal, sensor y propios
public/vendor/        ZXing (Apache-2.0) y jsPDF (MIT)
lib/librelinkup.js    Cliente LibreLinkUp (login, región, Account-Id, gráfico)
lib/nutrition.js      Prompt y esquema de Claude (tool use)
lib/claude.js         Llamada a Claude con herramienta estricta (tool_choice auto, compatible con Sonnet 5.5)
lib/auth.js           Verificación del PIN
public/js/bolus.js    Calculadora de dosis, insulina activa, TIR, GMI (sin DOM, testeado)
public/js/app.js      Interfaz: Diario, Comidas, Insulina, Ratios, Ajustes
test/                 node --test
```

## Notas

- LibreLinkUp no tiene API pública: GlucoIA usa la misma interfaz que la app oficial. Si Abbott la cambia puede dejar de funcionar (a veces basta subir `LIBRE_VERSION`). Si pide aceptar términos nuevos, ábrelos en la app LibreLinkUp.
- LibreLinkUp entrega solo las últimas ~12 h; el historial para tiempo en rango y GMI se acumula en el teléfono cada vez que abres la app.
- La insulina activa solo considera las dosis registradas en GlucoIA.
- El servidor guarda 90 días de lecturas (cada 5 min los últimos 14 días, cada 15 min el resto); el teléfono descarga solo lo nuevo.
- En etiquetas chilenas, "hidratos de carbono disponibles" ya excluye la fibra.
