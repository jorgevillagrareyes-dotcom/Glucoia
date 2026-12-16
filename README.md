# GlucoIA

App personal (web instalable en el iPhone) inspirada en SmartGluco:

- **Glucosa en vivo** de tu FreeStyle Libre vía LibreLinkUp, con flecha de tendencia y gráfico de 12 h.
- **Carbohidratos y macros con Claude**: foto del plato o descripción → alimentos, gramos, carbos, proteínas, grasas, fibra, kcal, rango y nivel de confianza. Siempre revisas y aceptas los carbos antes de usarlos.
- **Calculadora de dosis** con tu ratio, sensibilidad y meta, descontando la insulina activa (modelo exponencial de Loop), con tope de rápida en 6 h, modo ejercicio y bloqueo con glucosa bajo 70.
- **Registro** de comidas, insulina rápida y basal, y glucosa manual. Tiempo en rango (7 días) y GMI (14 días) a medida que se acumulan datos.
- **Fuentes clínicas** dentro de la app.

> GlucoIA no es un dispositivo médico. Las estimaciones y dosis son sugerencias: revisa cada dosis y usa los parámetros que te indicó tu equipo tratante.

## Cómo funciona

```
iPhone (PWA)  ──PIN──▶  Vercel /api/glucose  ──▶  LibreLinkUp (Abbott)
              ──PIN──▶  Vercel /api/analyze  ──▶  Claude (API de Anthropic)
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

## Probar sin sensor ni API key

```bash
MOCK=1 APP_PIN=1234 npm run dev     # http://localhost:3000, PIN 1234
npm test                            # tests de la calculadora, IOB, métricas y parser de LibreLinkUp
```

## Estructura

```
api/glucose.js        LibreLinkUp → glucosa actual + 12 h
api/analyze.js        Foto/descripción → Claude → JSON nutricional
lib/librelinkup.js    Cliente LibreLinkUp (login, región, Account-Id, gráfico)
lib/nutrition.js      Prompt y esquema de Claude (tool use)
lib/auth.js           Verificación del PIN
public/js/bolus.js    Calculadora de dosis, insulina activa, TIR, GMI (sin DOM, testeado)
public/js/app.js      Interfaz: Diario, Comidas, Insulina, Ratios, Ajustes
test/                 node --test
```

## Notas

- LibreLinkUp no tiene API pública: GlucoIA usa la misma interfaz que la app oficial. Si Abbott la cambia puede dejar de funcionar (a veces basta subir `LIBRE_VERSION`). Si pide aceptar términos nuevos, ábrelos en la app LibreLinkUp.
- LibreLinkUp entrega solo las últimas ~12 h; el historial para tiempo en rango y GMI se acumula en el teléfono cada vez que abres la app.
- La insulina activa solo considera las dosis registradas en GlucoIA.
