export const SOURCES_HTML = `
<p>Estas son las guías y trabajos en que se apoyan los cálculos, rangos y textos de GlucoIA. Son trabajos de otros equipos: no son mediciones del desempeño de esta app.</p>
<div class="info-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
<span>La app hace cuentas y muestra información con tus datos; no reemplaza a tu médico ni a tu equipo de salud. Cualquier cambio en tu tratamiento, convérsalo con tu médico.</span></div>

<h3>Tiempo en rango: consenso internacional 2019</h3>
<p>Define el rango de 70 a 180 mg/dL y las bandas bajo 54, 54–69, 181–250 y sobre 250 mg/dL. La app muestra el tiempo en rango solo con 7 días de datos y el sensor activo al menos el 70% del tiempo.</p>
<p class="ref">Battelino T, Danne T, Bergenstal RM, et al. Clinical targets for continuous glucose monitoring data interpretation: recommendations from the international consensus on time in range. Diabetes Care. 2019;42(8):1593–1603.</p>
<hr>

<h3>Niveles de hipoglucemia</h3>
<p>Nivel 1 bajo 70 mg/dL y nivel 2 bajo 54 mg/dL. Con glucosa bajo 70 la calculadora no sugiere dosis y te pide tratar la hipoglucemia primero.</p>
<p class="ref">International Hypoglycaemia Study Group. Glucose concentrations of less than 3.0 mmol/L (54 mg/dL) should be reported in clinical trials. Diabetes Care. 2017;40(1):155–157.</p>
<hr>

<h3>GMI: Bergenstal 2018</h3>
<p>Fórmula con que la app estima tu HbA1c a partir del promedio del sensor (3,31 + 0,02392 × promedio en mg/dL). Solo aparece con 14 días de datos y al menos 70% de cobertura, y no reemplaza tu HbA1c de laboratorio.</p>
<p class="ref">Bergenstal RM, Beck RW, Close KL, et al. Glucose Management Indicator (GMI): a new term for estimating A1C from continuous glucose monitoring. Diabetes Care. 2018;41(11):2275–2280.</p>
<hr>

<h3>Índice y carga glucémica</h3>
<p>Claude estima el índice glucémico (IG, glucosa = 100) de cada alimento tomando como referencia las tablas internacionales, considerando la preparación. El IG de la comida es el promedio de sus alimentos ponderado por los carbohidratos disponibles (carbohidratos menos fibra), y la carga glucémica es IG × carbohidratos disponibles ÷ 100. IG bajo ≤ 55, medio 56–69, alto ≥ 70; carga glucémica baja ≤ 10, media 11–19, alta ≥ 20. Son estimaciones: el IG real cambia según la variedad, la cocción y lo que comes junto.</p>
<p class="ref">Atkinson FS, Brand-Miller JC, Foster-Powell K, Buyken AE, Goletzke J. International tables of glycemic index and glycemic load values 2021: a systematic review. Am J Clin Nutr. 2021;114(5):1625–1632.</p>
<hr>

<h3>Insulina activa: la curva de tu insulina</h3>
<p>La calculadora descuenta la insulina rápida que sigue activa usando el modelo exponencial de insulina de Loop (el mismo de OpenAPS), con pico de 75 min para lispro, aspart y glulisina, y de 55 min para Fiasp y Lyumjev. La duración por defecto es larga (6 h) para no contar de menos la insulina que queda; usa la que te indique tu médico. Con insulina regular (cristalina) la app no calcula. Solo cuenta las dosis que registras aquí.</p>
<p class="ref">LoopKit. Exponential insulin model (D. Maksimovic, 2017). github.com/LoopKit/Loop</p>
<p class="ref">Fichas de producto de Humalog, Admelog, NovoRapid, Apidra, Fiasp y Lyumjev.</p>
<hr>

<h3>Foto de la comida: cuánto se equivoca</h3>
<p>Claude estima los carbohidratos mirando la foto y tu descripción, y puede errar varios gramos por plato, sobre todo con salsas, frituras o porciones escondidas. Contar a ojo también tiene error. Por eso siempre revisas y aceptas los carbohidratos antes de usarlos, y la app muestra un rango y su nivel de confianza.</p>
<p class="ref">Brazeau AS, Mircescu H, Desjardins K, et al. Carbohydrate counting accuracy and blood glucose variability in adults with type 1 diabetes. Diabetes Res Clin Pract. 2013;99(1):19–23.</p>
<hr>

<h3>Ejercicio en diabetes tipo 1: Riddell 2017</h3>
<p>Base del modo ejercicio: reducir la dosis de la comida previa según intensidad y duración de la actividad (aprox. −25% leve, −50% moderada, −75% intensa). Mientras está activo, la app baja la dosis calculada (comida y corrección) en el porcentaje que eliges.</p>
<p class="ref">Riddell MC, Gallen IW, Smart CE, et al. Exercise management in type 1 diabetes: a consensus statement. Lancet Diabetes Endocrinol. 2017;5(5):377–390.</p>
<hr>

<h3>Tu noche: cómo se calcula</h3>
<p>A la hora que elijas (23:00 por defecto) la app proyecta tu glucosa de las próximas 8 h con el mismo modelo de Loop: la insulina rápida que aún está activa, los carbohidratos que faltan por absorberse y la tendencia de los últimos 20 minutos. La basal se asume bien ajustada. Al mínimo pronosticado le suma factores conocidos de hipoglucemia nocturna: ejercicio ese día, alcohol, una baja en las últimas 24 h, acostarse bajo 120 mg/dL, insulina rápida reciente y bajas en tus noches anteriores.</p>
<p><b>Modelo personal.</b> Cada noche se guarda el pronóstico hora por hora y en la mañana se compara con lo que marcó tu sensor. Con esos errores la app aprende tu patrón nocturno (por ejemplo, si tiendes a bajar de madrugada) y cuánto varía, y con eso corrige el pronóstico y calcula la probabilidad de bajar de 70. Con pocas noches la corrección se acerca a cero, y solo se activa desde 7 noches si, probando cada noche con un modelo que no la vio, se equivoca menos que las reglas. Aprende solo de tus datos y no cambia el cálculo de dosis.</p>
<p>A diferencia de SmartGluco, que usa un modelo entrenado con datos del estudio REPLACE-BG, GlucoIA no ha sido validada clínicamente.</p>
<p class="ref">Riddell MC, et al. Lancet Diabetes Endocrinol. 2017;5(5):377–390 (ejercicio). International Hypoglycaemia Study Group. Diabetes Care. 2017;40(1):155–157 (niveles de hipoglucemia). LoopKit, modelo exponencial de insulina.</p>
<hr>

<h3>Notificaciones</h3>
<p>Un servicio externo consulta el sensor cada 5 minutos y la app te avisa si estás bajo 54 (siempre), bajo tu límite, si el pronóstico baja de tu límite en 30 minutos, si estás sobre tu límite alto o si no llegan lecturas. Pueden atrasarse varios minutos y dependen de internet: no reemplazan las alarmas de la app LibreLink ni de tu lector.</p>
<hr>

<h3>ADA: Standards of Care in Diabetes</h3>
<p>Referencia general de la atención de la diabetes; respalda el uso del monitoreo continuo y del tiempo en rango.</p>
<p class="ref">American Diabetes Association Professional Practice Committee. Standards of Care in Diabetes (edición anual). Diabetes Care, suplemento 1.</p>
<hr>

<h3>Conexión con el sensor</h3>
<p>La glucosa llega desde LibreLinkUp, el servicio de Abbott para compartir lecturas del FreeStyle Libre. GlucoIA usa la misma interfaz que la app LibreLinkUp; no es un producto de Abbott ni está respaldado por Abbott, y puede dejar de funcionar si Abbott la cambia. Ante cualquier duda, confía en tu lector o en la app oficial.</p>
`;
