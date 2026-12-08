/**
 * EconSV → Gmail. El resumen de la mañana como aplicación web de Apps Script, solo para ti.
 *
 *   · La página «Hoy» (doGet): lo que publicó el BCR desde el último resumen, lo que viene en su
 *     calendario y el borrador de tu reporte con las notas de la edición del día.
 *   · El correo de la mañana (enviarResumen): sale cada día hacia las 7:15 de El Salvador, cuando ya
 *     está la edición de las 7:05; si aún no está, lo vuelve a intentar cada 15 minutos.
 *   · «Crear borrador en Gmail» (crearBorrador): arma tu reporte con las notas que dejaste marcadas y
 *     lo deja como borrador en tu Gmail, para que lo revises y lo envíes tú.
 *   · Tus elecciones (qué notas propuso el borrador y cuáles dejaste) se anotan en una hoja de cálculo
 *     de tu Drive, «EconSV — mis elecciones». Son tuyas: nada de eso vuelve al repositorio público.
 *
 * Instalación: integraciones/gmail/README.md. Este script solo LEE los CSV públicos del lago de
 * github.com/JesusDeSivar/EconSV (rama main) y ESCRIBE en tu Gmail y en esa hoja. Las cifras son del
 * Banco Central de Reserva de El Salvador; las noticias, titular y enlace de cada medio.
 */

const CONFIG = {
  ORIGEN: "https://raw.githubusercontent.com/JesusDeSivar/EconSV/main/lago/",
  SITIO: "https://jesusdesivar.github.io/EconSV/",
  ZONA: "America/El_Salvador",
  HORA_CORREO: 7,                  // el correo sale hacia las 7:15 (Apps Script lo corre ±15 minutos)
  MINUTO_CORREO: 15,
  REINTENTO_MINUTOS: 15,           // si la edición del día no ha salido, se vuelve a intentar
  ULTIMO_REINTENTO: "10:45",       // y desde esta hora el correo sale con la última edición que haya
  // las secciones del reporte, en su orden, y cuántas notas propone el borrador en cada una
  SECCIONES: [
    ["El Salvador – Nacionales", 7],
    ["El Salvador – Fiscales", 5],
    ["Internacional – EUA", 3],
    ["Internacional – LATAM", 3],
    ["Internacional – Resto del mundo", 1],
  ],
  // cuántas notas del borrador van en el correo de la mañana, por sección (las demás, en la página)
  EN_EL_CORREO: { "El Salvador – Nacionales": 3, "El Salvador – Fiscales": 2, "Internacional – EUA": 1 },
  ASUNTO_REPORTE: "Resumen de noticias económicas · {fecha}",
  REGISTRO: "EconSV — mis elecciones",
  CACHE_SEGUNDOS: 600,
};

// Propiedades del script que puedes poner (Configuración del proyecto → Propiedades del script):
//   DESTINATARIOS_CORREO   a quién va el correo de la mañana (por defecto, a ti)
//   DESTINATARIOS_REPORTE  el «Para» del borrador del reporte (por defecto, vacío: lo llenas en Gmail)
//   URL_APP                el enlace de la página, si el correo no lo encuentra solo

/**
 * Cada serie del BCR, resumida en una cifra: la de la tarjeta de la portada del sitio (`portada = true`
 * en catalogo/indicadores.toml, con su primera vista), más la inflación subyacente, que el BCR publica
 * en otro día. `noticias` dice qué titulares de la edición citan ese dato.
 */
const CIFRAS = [
  { series: ["ipc"], indicador: "inflacion", linea: "IPC general", vista: "var_anual", decimales: 2,
    nombre: "Inflación al consumidor", corto: "Inflación", ranking: "ipc_divisiones", rankingTxt: "Lo que más sube",
    noticias: /inflaci[oó]n|\bIPC\b/i },
  { series: ["isi"], indicador: "inflacion", linea: "Subyacente (ISI)", vista: "var_anual", decimales: 2,
    nombre: "Inflación subyacente", corto: "Subyacente", noticias: /subyacente/i },
  { series: ["ipp"], indicador: "ipp", linea: "IPP general", vista: "var_anual", decimales: 2,
    nombre: "Inflación al productor", corto: "IPP", noticias: /productor|\bIPP\b/i },
  { series: ["ivae", "ivae_sa"], indicador: "ivae", linea: "Serie original", vista: "var_anual", decimales: 1,
    nombre: "Actividad económica (IVAE)", corto: "IVAE", ranking: "ivae_sectores", rankingTxt: "Lo que más crece",
    noticias: /\bIVAE\b|actividad econ[oó]mica/i },
  { series: ["pib_trimestral_volumen", "pib_trimestral_volumen_sa", "pib_trimestral"], indicador: "pib_real_trimestral",
    linea: "Serie original", vista: "var_anual", decimales: 1, nombre: "PIB real trimestral", corto: "PIB",
    noticias: /\bPIB\b|producto interno/i },
  { series: ["pib_anual_volumen", "pib_anual"], indicador: "pib_real_anual", vista: "var_anual", decimales: 1,
    nombre: "PIB real anual", corto: "PIB anual", noticias: /\bPIB\b|producto interno/i },
  { series: ["remesas"], indicador: "remesas", vista: "suma_anual", nombre: "Remesas familiares", corto: "Remesas",
    noticias: /remesas/i },
  { series: ["balanza_comercial"], indicador: "balanza_comercial", vista: "suma_anual",
    nombre: "Balanza comercial de mercancías", corto: "Balanza comercial",
    noticias: /exportaci|importaci|balanza comercial|d[eé]ficit comercial/i },
  { series: ["reservas"], indicador: "reservas", vista: "nivel", nombre: "Reservas internacionales netas", corto: "Reservas",
    noticias: /reservas internacionales|reservas de El Salvador|reservas del BCR/i },
  { series: ["ied", "ied_ciiu"], indicador: "ied", vista: "suma_anual", nombre: "Inversión extranjera directa", corto: "IED",
    noticias: /inversi[oó]n extranjera|\bIED\b/i },
  { series: ["pii"], indicador: "pii", vista: "pct_pib", nombre: "Posición de inversión internacional neta", corto: "PII",
    noticias: /posici[oó]n de inversi[oó]n/i },
  { series: ["balanza_pagos"], indicador: "viajes", vista: "suma_anual", nombre: "Ingresos por viajes", corto: "Viajes",
    noticias: /turis/i },
];

/** Cómo se nombra cada serie del calendario en «Lo que viene». */
const NOMBRES = {
  pib_anual: "PIB anual", pib_anual_volumen: "PIB anual", pib_trimestral: "PIB trimestral",
  pib_trimestral_volumen: "PIB trimestral", pib_trimestral_volumen_sa: "PIB trimestral", ivae: "IVAE", ivae_sa: "IVAE",
  otros_indicadores: "otros indicadores de producción", ipc: "inflación al consumidor", isi: "inflación subyacente",
  ipp: "inflación al productor", remesas: "remesas", balanza_comercial: "comercio exterior",
  reservas: "reservas internacionales", balanza_pagos: "balanza de pagos", pii: "posición de inversión internacional",
  ied: "inversión extranjera directa", ied_ciiu: "inversión extranjera directa",
};

const NACIONALES = ["El Salvador – Nacionales", "El Salvador – Fiscales"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre",
  "noviembre", "diciembre"];
const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const DIAS_CORTOS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const ORDINALES = ["primer", "segundo", "tercer", "cuarto"];

// ------------------------------------------------------------------ lo que se llama desde fuera

/** La página. Apps Script la sirve dentro de un marco propio; sus enlaces abren en otra pestaña. */
function doGet() {
  let modelo;
  try {
    modelo = modeloCacheado_();
  } catch (e) {
    return HtmlService.createHtmlOutput("<p style=\"font-family:system-ui,sans-serif;padding:24px\">EconSV no pudo leer el lago: " +
      esc_(e.message) + "</p>").setTitle("EconSV · Hoy");
  }
  const t = HtmlService.createTemplateFromFile("Pagina");
  t.datos = jsonParaScript_(modelo);
  return t.evaluate()
    .setTitle("EconSV · Hoy")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/**
 * Lo llama el botón «Crear borrador en Gmail». `pedido`: {edicion, urls}. Las notas se buscan otra vez
 * en el lago por su enlace: de la página solo se toma qué enlaces quedaron marcados, nunca un texto.
 */
function crearBorrador(pedido) {
  const edicion = String((pedido && pedido.edicion) || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(edicion)) throw new Error("edición no válida");
  const pedidas = {};
  ((pedido && pedido.urls) || []).forEach(function (u) { pedidas[String(u)] = true; });
  const secciones = borrador_(notasDe_(edicion) || []);
  const elegidas = [];
  secciones.forEach(function (s) {
    s.notas.forEach(function (n) { if (pedidas[n.url]) elegidas.push(n); });
  });
  if (!elegidas.length) throw new Error("no quedó ninguna nota marcada");
  const reporte = reporte_(secciones, pedidas, edicion);
  const para = limpiaEncabezado_(propiedad_("DESTINATARIOS_REPORTE"));
  borradorGmail_(para, reporte.asunto, reporte.html, reporte.texto);
  let registro = "";
  try { registro = registrar_(edicion, secciones, pedidas); } catch (e) { registro = ""; }
  return { notas: elegidas.length, gmail: enlaceGmail_(), registro: registro };
}

/** El correo de la mañana. Lo corre el disparador diario que pone `instalar`. */
function enviarResumen() {
  const cerrojo = LockService.getScriptLock();
  if (!cerrojo.tryLock(30000)) return "otro envío en curso";
  try {
    const hoy = fechaSV_(ahora_());
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty("enviado") === hoy) return "ya salió el de hoy";
    const deHoy = notasDe_(hoy);
    if (!deHoy && horaSV_(ahora_()) < CONFIG.ULTIMO_REINTENTO) {
      programarReintento_();
      return "la edición de hoy aún no está: se reintenta en " + CONFIG.REINTENTO_MINUTOS + " minutos";
    }
    const modelo = modelo_(true);
    const correo = correo_(modelo, urlApp_());
    MailApp.sendEmail({
      to: limpiaEncabezado_(propiedad_("DESTINATARIOS_CORREO")) || Session.getEffectiveUser().getEmail(),
      subject: correo.asunto, htmlBody: correo.html, body: correo.texto, name: "EconSV",
    });
    props.setProperty("enviado", hoy);
    quitarDisparadores_("reintentarResumen");
    guardarCache_(modelo);
    return "enviado: " + correo.asunto;
  } finally {
    cerrojo.releaseLock();
  }
}

function reintentarResumen() {
  quitarDisparadores_("reintentarResumen");
  return enviarResumen();
}

/** Ejecútalo una vez (pide los permisos): programa el correo de la mañana. */
function instalar() {
  quitarDisparadores_("enviarResumen");
  quitarDisparadores_("reintentarResumen");
  ScriptApp.newTrigger("enviarResumen").timeBased().atHour(CONFIG.HORA_CORREO).nearMinute(CONFIG.MINUTO_CORREO)
    .everyDays(1).inTimezone(CONFIG.ZONA).create();
  return "Listo: el resumen sale cada día hacia las " + CONFIG.HORA_CORREO + ":" + CONFIG.MINUTO_CORREO + " (El Salvador).";
}

/** Deja de enviar el correo de la mañana (la página sigue funcionando). */
function desinstalar() {
  quitarDisparadores_("enviarResumen");
  quitarDisparadores_("reintentarResumen");
  return "Listo: ya no sale el correo de la mañana.";
}

/** Para probar desde el editor: envía el correo de hoy aunque ya haya salido. */
function probarCorreo() {
  PropertiesService.getScriptProperties().deleteProperty("enviado");
  return enviarResumen();
}

// ------------------------------------------------------------------ el modelo: todo lo que muestran la página y el correo

function modeloCacheado_() {
  const hoy = fechaSV_(ahora_());
  const cache = CacheService.getScriptCache();
  const guardado = cache.get("modelo:" + hoy);
  if (guardado) return JSON.parse(guardado);
  const modelo = modelo_(false);
  guardarCache_(modelo);
  return modelo;
}

function guardarCache_(modelo) {
  const texto = JSON.stringify(modelo);
  if (texto.length < 95000) CacheService.getScriptCache().put("modelo:" + modelo.hoy, texto, CONFIG.CACHE_SEGUNDOS);
}

/** `fijar`: el correo de la mañana guarda lo que dio por nuevo, para que la página diga lo mismo. */
function modelo_(fijar) {
  const hoy = fechaSV_(ahora_());
  const catalogo = objetos_(traerCsv_("oro/indicadores_catalogo.csv") || []);
  const largas = objetos_(traerCsv_("oro/indicadores.csv") || []);
  const calendario = objetos_(traerCsv_("plata/calendario.csv") || []);
  let edicion = hoy, notas = notasDe_(hoy);
  for (let atras = 1; !notas && atras <= 4; atras++) {
    edicion = sumaDias_(hoy, -atras);
    notas = notasDe_(edicion);
  }
  notas = notas || [];
  const nuevas = novedades_(catalogo, calendario, hoy, fijar);
  const cifras = tarjetas_(nuevas, catalogo, largas, notas);
  const secciones = borrador_(notas);
  const propuestas = secciones.reduce(function (a, s) { return a + s.propuestas; }, 0);
  return {
    hoy: hoy,
    fechaLarga: fechaLarga_(hoy),
    edicion: edicion,
    edicionDeHoy: edicion === hoy,
    edicionLarga: fechaLarga_(edicion),
    titular: titular_(cifras, hoy, notas.length),
    cifras: cifras,
    proximas: proximas_(calendario, hoy),
    secciones: secciones,
    totalNotas: notas.length,
    propuestas: propuestas,
    sitio: CONFIG.SITIO,
    registro: propiedad_("REGISTRO_URL"),
  };
}

/**
 * Qué series del BCR trajeron un período nuevo. Se compara el último período de cada serie con el que
 * tenía cuando salió el correo anterior; la primera vez, sin esa foto, vale lo que el calendario da por
 * publicado en los últimos cuatro días.
 */
function novedades_(catalogo, calendario, hoy, fijar) {
  const props = PropertiesService.getScriptProperties();
  const ahora = {};
  catalogo.forEach(function (r) {
    if (!r.serie_bcr || !r.hasta) return;
    const k = r.serie_bcr + "|" + r.frecuencia;        // un período se compara solo con los de su frecuencia
    if (!ahora[k] || r.hasta > ahora[k]) ahora[k] = r.hasta;
  });
  const foto = leerJson_(props.getProperty("vistos"));
  const nuevas = {};
  if (foto) {
    Object.keys(ahora).forEach(function (k) { if (!foto[k] || ahora[k] > foto[k]) nuevas[k.split("|")[0]] = true; });
  } else {
    const desde = sumaDias_(hoy, -4);
    calendario.forEach(function (c) {
      if (c.en_lago === "si" && c.fecha_esperada >= desde && c.fecha_esperada <= hoy) nuevas[c.serie] = true;
    });
  }
  const fijadas = leerJson_(props.getProperty("novedades"));
  if (fijadas && fijadas.fecha === hoy) fijadas.series.forEach(function (s) { nuevas[s] = true; });
  const lista = Object.keys(nuevas);
  if (fijar) {
    props.setProperty("vistos", JSON.stringify(ahora));
    props.setProperty("novedades", JSON.stringify({ fecha: hoy, series: lista }));
  }
  return lista;
}

/** Una tarjeta por cifra que cambió, en el orden de CIFRAS. */
function tarjetas_(nuevas, catalogo, largas, notas) {
  const hay = {};
  nuevas.forEach(function (s) { hay[s] = true; });
  const porClave = {};
  largas.forEach(function (r) {
    const k = r.indicador + "|" + r.linea + "|" + r.vista;
    (porClave[k] = porClave[k] || []).push(r);
  });
  const salen = [];
  CIFRAS.forEach(function (c) {
    if (!c.series.some(function (s) { return hay[s]; })) return;
    const fila = catalogo.filter(function (r) {
      return r.indicador === c.indicador && r.vista === c.vista && (!c.linea || r.linea === c.linea);
    })[0];
    if (!fila) return;
    const datos = (porClave[fila.indicador + "|" + fila.linea + "|" + fila.vista] || [])
      .sort(function (a, b) { return a.periodo < b.periodo ? -1 : a.periodo > b.periodo ? 1 : 0; });
    if (datos.length < 2) return;
    const t = tarjeta_(c, fila, datos, catalogo, notas);
    if (t) salen.push(t);
  });
  return salen;
}

function tarjeta_(c, fila, datos, catalogo, notas) {
  const p = datos.map(function (r) { return r.periodo; });
  const v = datos.map(function (r) { return Number(r.valor); });
  const n = v.length - 1;
  const f = fila.frecuencia;
  const tasa = /^var_|^pct_pib$/.test(c.vista);
  const dec = c.decimales != null ? c.decimales : 1;
  const per = periodo_(p[n]);
  const t = {
    nombre: c.nombre, corto: c.corto, periodo: per.largo, periodoBreve: per.breve,
    cifra: cifra_(v[n], c.vista, fila.unidad, dec), contexto: contexto_(c.vista, f),
    delta: "", delta2: "", frase: "", ranking: "", noticias: [],
  };
  if (tasa) {
    const dif = v[n] - v[n - 1];
    t.delta = flecha_(dif) + num_(Math.abs(dif), dec) + " pp " + frente_(p[n - 1], p[n]);
  } else {
    const antes = periodoAnterior_(p[n]);
    const j = p.indexOf(antes);
    if (j >= 0 && v[j] > 0 && v[n] > 0) t.delta = flecha_(v[n] - v[j]) + num_(Math.abs((v[n] / v[j] - 1) * 100), 1) + " % en un año";
    if (c.vista === "nivel" && /US\$/.test(fila.unidad)) {
      const d = v[n] - v[n - 1];
      t.delta2 = (d >= 0 ? "+" : "−") + "US$ " + num_(Math.abs(d), Math.abs(d) >= 100 ? 0 : 1) + " M " + frente_(p[n - 1], p[n]);
    }
  }
  const umbral = f === "M" ? 12 : f === "T" ? 4 : 3;
  const e = extremo_(p, v, umbral);
  if (e) t.frase = e + ".";
  if (c.ranking) {
    const r = catalogo.filter(function (x) { return x.indicador === c.ranking && x.vista === "var_anual" && x.hasta === p[n]; })
      .map(function (x) { return { linea: x.linea, v: Number(x.ultimo_valor) }; })
      .sort(function (a, b) { return b.v - a.v; }).slice(0, 2).filter(function (x) { return x.v > 0; });
    if (r.length) {
      t.ranking = c.rankingTxt + ": " + r.map(function (x) {
        return x.linea.charAt(0).toLowerCase() + x.linea.slice(1) + " (" + num_(x.v, 1) + " %)";
      }).reduce(function (a, b, i) { return i ? a + " " + yE_(b) + " " + b : b; }, "") + ".";
    }
  }
  const k = Math.min(v.length, f === "M" ? 13 : f === "T" ? 9 : 10);
  t.serie = v.slice(-k);
  t.desde = periodo_(p[n - k + 1]).corto + ": " + cifra_(v[n - k + 1], c.vista, fila.unidad, dec);
  t.hasta = per.corto + ": " + t.cifra;
  t.aria = c.nombre + ": de " + t.desde + " a " + t.hasta;
  const vistos = {};
  t.noticias = notas.filter(function (x) { return NACIONALES.indexOf(x.categoria) >= 0 && c.noticias.test(x.titular); })
    .sort(function (a, b) { return b.puntaje - a.puntaje || a.orden - b.orden; })
    .filter(function (x) { if (vistos[x.fuente]) return false; vistos[x.fuente] = true; return true; })
    .slice(0, 3).map(function (x) { return { fuente: x.fuente, titular: x.titular, url: x.url }; });
  return t;
}

/**
 * «Máximo desde mayo de 2023»: el último valor comparado con los anteriores. Solo se dice si pasaron al
 * menos `umbral` períodos desde uno igual o mayor (o menor, si bajó); si nunca lo hubo, «de la serie».
 */
function extremo_(p, v, umbral) {
  const n = v.length - 1;
  if (n < umbral || v[n] === v[n - 1]) return "";
  const sube = v[n] > v[n - 1];
  for (let j = n - 1; j >= 0; j--) {
    if (sube ? v[j] >= v[n] : v[j] <= v[n]) {
      return n - j >= umbral ? (sube ? "Máximo" : "Mínimo") + " desde " + periodo_(p[j]).articulo : "";
    }
  }
  return (sube ? "Máximo" : "Mínimo") + " de la serie, que empieza en " + periodo_(p[0]).articulo;
}

function titular_(cifras, hoy, total) {
  if (cifras.length) {
    const c = cifras[0];
    return c.nombre + ": " + c.cifra + " en " + c.periodoBreve + (c.frase ? ", " + minuscula_(c.frase).replace(/\.$/, "") : "");
  }
  return "Sin cifras nuevas del BCR; " + total + " notas en la edición";
}

/** «Lo que viene»: las próximas fechas del calendario del BCR (y lo que ya se atrasó, primero). */
function proximas_(calendario, hoy) {
  const desde = sumaDias_(hoy, -10);
  const fechas = {};
  calendario.forEach(function (c, i) {
    if (c.en_lago === "si" || !c.fecha_esperada || c.fecha_esperada < desde) return;
    const g = fechas[c.fecha_esperada] = fechas[c.fecha_esperada] || { fecha: c.fecha_esperada, periodos: {}, estimada: false };
    const q = g.periodos[c.periodo] = g.periodos[c.periodo] || { periodo: c.periodo, nombres: [], primero: i };
    const nombre = NOMBRES[c.serie] || c.nombre;
    if (q.nombres.indexOf(nombre) < 0) q.nombres.push(nombre);
    if (c.origen === "rezago") g.estimada = true;
  });
  return Object.keys(fechas).sort().slice(0, 3).map(function (k) {
    const g = fechas[k];
    const partes = Object.keys(g.periodos).map(function (p) { return g.periodos[p]; })
      .sort(function (a, b) { return a.primero - b.primero; })
      .map(function (q) { return lista_(q.nombres) + " " + periodo_(q.periodo).de; });
    const texto = partes.join("; ");
    return {
      cuando: cuando_(k, hoy), atrasada: k < hoy, estimada: g.estimada,
      texto: texto.charAt(0).toUpperCase() + texto.slice(1),
    };
  });
}

/**
 * El borrador: en cada sección, las notas principales (puntaje sobre 0) de más puntaje, hasta las que
 * pide CONFIG.SECCIONES, puestas en el orden de la edición (`orden`). Las demás quedan debajo, sin
 * marcar, en el mismo orden. El puntaje y el orden son los del lago: aquí no se recalcula nada.
 */
function borrador_(notas) {
  return CONFIG.SECCIONES.map(function (par) {
    const suyas = notas.filter(function (n) { return n.categoria === par[0]; })
      .sort(function (a, b) { return a.orden - b.orden; });
    const elegidas = {};
    suyas.filter(function (n) { return n.puntaje > 0; })
      .sort(function (a, b) { return b.puntaje - a.puntaje || a.orden - b.orden; })
      .slice(0, par[1]).forEach(function (n) { elegidas[n.url] = true; });
    const notasS = suyas.map(function (n) {
      return { titular: n.titular, fuente: n.fuente, url: n.url, hora: horaNota_(n.fecha_hora), puntaje: n.puntaje,
        orden: n.orden, propuesta: !!elegidas[n.url] };
    });
    return {
      nombre: par[0],
      notas: notasS.filter(function (n) { return n.propuesta; }).concat(notasS.filter(function (n) { return !n.propuesta; })),
      propuestas: Object.keys(elegidas).length,
    };
  }).filter(function (s) { return s.notas.length; });
}

/** Las notas de una edición; null si esa edición no está en el lago. */
function notasDe_(edicion) {
  const m = traerCsv_("oro/noticias/" + edicion + ".csv");
  if (!m) return null;
  return objetos_(m).map(function (r) {
    return { categoria: r.categoria, fuente: r.fuente, titular: r.titular, url: urlSegura_(r.url),
      fecha_hora: r.fecha_hora, puntaje: Number(r.puntaje) || 0, orden: Number(r.orden) || 9999 };
  }).filter(function (n) { return n.titular && n.url; });
}

// ------------------------------------------------------------------ el correo de la mañana y el reporte

function correo_(m, url) {
  const asunto = (m.cifras.length
    ? m.cifras.slice(0, 2).map(function (c, i) { return (i ? minuscula_(c.corto) : c.corto) + " " + c.cifra; }).join(", ") +
      " · tu borrador del "
    : "Tu borrador del ") + diaCorto_(m.hoy) + (m.edicionDeHoy ? "" : " (edición del " + diaCorto_(m.edicion) + ")");
  const h = [], txt = [];
  const P = 'style="margin:0 0 16px;font-size:15px;line-height:1.45;color:#0b0b0b"';
  h.push('<div style="max-width:560px;margin:0 auto;font-family:system-ui,-apple-system,\'Segoe UI\',Roboto,Arial,sans-serif;color:#0b0b0b">');
  if (!m.edicionDeHoy) {
    h.push('<p ' + P + '><strong>La edición de hoy no salió a tiempo.</strong> Este borrador es de la del ' + esc_(m.edicionLarga) + ".</p>");
    txt.push("La edición de hoy no salió a tiempo. Este borrador es de la del " + m.edicionLarga + ".", "");
  }
  if (m.cifras.length) {
    h.push("<p " + P + ">Buenos días. Esto llegó del BCR desde el último resumen:</p>");
    h.push('<div style="border:1px solid #e1e0d9;border-radius:10px;margin:0 0 16px">');
    txt.push("Buenos días. Esto llegó del BCR desde el último resumen:");
    m.cifras.forEach(function (c, i) {
      const sub = [c.delta, minuscula_(c.frase.replace(/\.$/, ""))].filter(String).join(" · ");
      h.push('<div style="padding:12px 14px;' + (i ? "border-top:1px solid #e1e0d9" : "") + '">' +
        '<div style="font-size:14px;color:#52514e">' + esc_(c.nombre) + ", " + esc_(c.periodo) + "</div>" +
        '<div style="font-size:22px;font-weight:700">' + esc_(c.cifra) + ' <span style="font-size:14px;font-weight:400;color:#52514e">' +
        esc_(c.contexto) + "</span></div>" +
        (sub ? '<div style="font-size:13px;color:#52514e">' + esc_(sub) + "</div>" : "") + "</div>");
      txt.push("· " + c.nombre + ", " + c.periodo + ": " + [c.cifra, c.contexto].filter(String).join(" ") + (sub ? " (" + sub + ")" : ""));
    });
    h.push("</div>");
    txt.push("");
  } else {
    h.push("<p " + P + ">Buenos días. No llegaron cifras nuevas del BCR desde el último resumen.</p>");
    txt.push("Buenos días. No llegaron cifras nuevas del BCR desde el último resumen.", "");
  }
  if (m.proximas.length) {
    const q = m.proximas[0];
    h.push('<p style="margin:0 0 20px;padding:12px 14px;background:#f2f2ee;border-radius:10px;font-size:14px;line-height:1.45">' +
      "<strong>Lo que viene, " + esc_(q.cuando) + ":</strong> " + esc_(minuscula_(q.texto)) + ".</p>");
    txt.push("Lo que viene, " + q.cuando + ": " + minuscula_(q.texto) + ".", "");
  }
  h.push('<h2 style="margin:0 0 12px;font-size:17px">Tu borrador: ' + m.propuestas + " notas</h2>");
  txt.push("Tu borrador: " + m.propuestas + " notas", "");
  let mostradas = 0;
  m.secciones.forEach(function (s) {
    const k = CONFIG.EN_EL_CORREO[s.nombre] || 0;
    const van = s.notas.filter(function (n) { return n.propuesta; }).slice(0, k);
    if (!van.length) return;
    h.push('<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.04em;color:#52514e">' + esc_(s.nombre.toUpperCase()) + "</p>");
    txt.push(s.nombre.toUpperCase());
    van.forEach(function (n) {
      h.push('<p style="margin:0 0 8px;font-size:15px;line-height:1.4"><a href="' + esc_(n.url) + '" style="color:#184f95;font-weight:600;text-decoration:none">' +
        esc_(n.titular) + '</a> <span style="color:#6b6a66;font-size:13px">' + esc_(n.fuente) + "</span></p>");
      txt.push("· " + n.titular + " (" + n.fuente + ")", "  " + n.url);
      mostradas++;
    });
    h.push('<div style="height:8px"></div>');
    txt.push("");
  });
  if (m.propuestas > mostradas) {
    h.push('<p style="margin:0 0 20px;font-size:14px;color:#52514e">Y ' + (m.propuestas - mostradas) + " notas más en el borrador.</p>");
    txt.push("Y " + (m.propuestas - mostradas) + " notas más en el borrador.");
  }
  if (url) {
    h.push('<p style="margin:0 0 20px"><a href="' + esc_(url) + '" style="display:inline-block;padding:13px 22px;background:#1c5cab;color:#ffffff;border-radius:10px;font-weight:600;text-decoration:none">Revisar el borrador</a></p>');
    txt.push("Revisar el borrador: " + url);
  }
  h.push('<p style="margin:0;font-size:13px;color:#6b6a66">' + m.totalNotas + " notas en la edición del " + esc_(m.edicionLarga) +
    ". Cifras del Banco Central de Reserva; titulares y enlaces de cada medio.</p></div>");
  txt.push("", m.totalNotas + " notas en la edición del " + m.edicionLarga + ".");
  return { asunto: asunto, html: h.join(""), texto: txt.join("\n") };
}

/** El reporte: las notas marcadas de cada sección, en su orden, con titular, medio y enlace. */
function reporte_(secciones, pedidas, edicion) {
  const asunto = CONFIG.ASUNTO_REPORTE.replace("{fecha}", fechaLarga_(edicion));
  const h = ['<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.45;color:#111111">'], txt = [];
  secciones.forEach(function (s) {
    const van = s.notas.filter(function (n) { return pedidas[n.url]; })
      .sort(function (a, b) { return a.orden - b.orden; });
    if (!van.length) return;
    h.push('<p style="margin:16px 0 6px"><strong>' + esc_(s.nombre) + "</strong></p><ul style=\"margin:0;padding-left:20px\">");
    txt.push(s.nombre.toUpperCase());
    van.forEach(function (n) {
      h.push('<li style="margin:0 0 6px"><a href="' + esc_(n.url) + '">' + esc_(n.titular) + "</a> (" + esc_(n.fuente) + ")</li>");
      txt.push("• " + n.titular + " (" + n.fuente + ")", "  " + n.url);
    });
    h.push("</ul>");
    txt.push("");
  });
  h.push("</div>");
  return { asunto: asunto, html: h.join(""), texto: txt.join("\n").trim() };
}

/** Un borrador en Gmail (servicio avanzado de Gmail: pide solo permiso para redactar). */
function borradorGmail_(para, asunto, html, texto) {
  const limite = "econsv-" + Utilities.getUuid();
  const parte = function (tipo, cuerpo) {
    return ["--" + limite, "Content-Type: " + tipo + "; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
      base64Lineas_(cuerpo)].join("\r\n");
  };
  const cabeza = (para ? ["To: " + para] : []).concat(["Subject: " + encabezadoMime_(asunto), "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + limite + '"']);
  const mime = cabeza.join("\r\n") + "\r\n\r\n" + parte("text/plain", texto) + "\r\n" + parte("text/html", html) +
    "\r\n--" + limite + "--\r\n";
  return Gmail.Users.Drafts.create({ message: { raw: Utilities.base64EncodeWebSafe(mime, Utilities.Charset.UTF_8) } }, "me");
}

function base64Lineas_(texto) {
  return Utilities.base64Encode(texto, Utilities.Charset.UTF_8).replace(/(.{76})/g, "$1\r\n").replace(/\r\n$/, "");
}

/** Un asunto con acentos, en palabras codificadas de RFC 2047 que no pasan de 75 caracteres. */
function encabezadoMime_(texto) {
  const trozos = [];
  for (let i = 0; i < texto.length; i += 30) trozos.push(texto.slice(i, i + 30));
  return trozos.map(function (t) { return "=?UTF-8?B?" + Utilities.base64Encode(t, Utilities.Charset.UTF_8) + "?="; }).join("\r\n ");
}

function enlaceGmail_() {
  let quien = "";
  try { quien = Session.getEffectiveUser().getEmail(); } catch (e) { quien = ""; }
  return "https://mail.google.com/mail/u/" + (quien ? encodeURIComponent(quien) : "0") + "/#drafts";
}

/**
 * Anota en tu hoja privada qué notas propuso el borrador y cuáles dejaste marcadas. Las columnas de
 * texto se ponen en formato de texto ANTES de escribir: lo que viene de fuera se escribe, no se ejecuta.
 */
function registrar_(edicion, secciones, pedidas) {
  const props = PropertiesService.getScriptProperties();
  let libro = null;
  const id = props.getProperty("REGISTRO_ID");
  if (id) { try { libro = SpreadsheetApp.openById(id); } catch (e) { libro = null; } }
  if (!libro) {
    libro = SpreadsheetApp.create(CONFIG.REGISTRO);
    props.setProperty("REGISTRO_ID", libro.getId());
    props.setProperty("REGISTRO_URL", libro.getUrl());
    const h = libro.getSheets()[0].setName("Elecciones");
    h.getRange(1, 1, 1, 10).setValues([["Momento", "Edición", "Sección", "Orden", "Puntaje", "Propuesta", "Elegida", "Medio",
      "Titular", "Enlace"]]);
    h.setFrozenRows(1);
  }
  const hoja = libro.getSheetByName("Elecciones") || libro.getSheets()[0];
  const cuando = ahora_();
  const filas = [];
  secciones.forEach(function (s) {
    s.notas.forEach(function (n) {
      if (!n.propuesta && !pedidas[n.url]) return;
      filas.push([cuando, edicion, s.nombre, n.orden, n.puntaje, n.propuesta ? "sí" : "no", pedidas[n.url] ? "sí" : "no",
        n.fuente, n.titular, n.url]);
    });
  });
  if (filas.length) {
    const desde = hoja.getLastRow() + 1;
    [2, 3, 6, 7, 8, 9, 10].forEach(function (col) { hoja.getRange(desde, col, filas.length, 1).setNumberFormat("@"); });
    hoja.getRange(desde, 1, filas.length, 10).setValues(filas);
  }
  return libro.getUrl();
}

// ------------------------------------------------------------------ cifras, fechas y textos

function cifra_(v, vista, unidad, dec) {
  if (/^var_/.test(vista)) return num_(v, dec) + " %";
  if (vista === "pct_pib") return num_(v, 1) + " % del PIB";
  if (/US\$/.test(unidad || "")) return "US$ " + num_(v, Math.abs(v) >= 1000 ? 0 : 1) + " M";
  return num_(v, 1);
}

function contexto_(vista, f) {
  if (vista === "var_anual") return "anual";
  if (vista === "var_periodo") return f === "M" ? "mensual" : "trimestral";
  if (vista === "suma_anual") return f === "M" ? "en 12 meses" : "en 4 trimestres";
  return "";
}

/** 4983.44 → «4,983»; −12816.5 → «−12,817». Redondea la mitad hacia arriba, como el sitio: 213.95 → 214.0. */
function num_(v, dec) {
  const corrido = Math.round(Number(Math.abs(v) + "e" + dec));
  const s = (isNaN(corrido) ? Math.abs(v).toFixed(dec) : (corrido / Math.pow(10, dec)).toFixed(dec)).split(".");
  s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (v < 0 && Number(s.join(".")) !== 0 ? "−" : "") + s.join(".");
}

function flecha_(d) { return d >= 0 ? "▲ " : "▼ "; }

/** «2026-11», «2026-T3» o «2026» → sus formas escritas («articulo»: la que va tras «desde» o «en»). */
function periodo_(p) {
  let m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) {
    const mes = MESES[Number(m[2]) - 1];
    return { largo: mes + " de " + m[1], articulo: mes + " de " + m[1], breve: mes, corto: MESES_CORTOS[Number(m[2]) - 1] + " " + m[1],
      de: "de " + mes, anio: m[1], nombre: mes };
  }
  m = /^(\d{4})-T(\d)$/.exec(p);
  if (m) {
    const t = ORDINALES[Number(m[2]) - 1] + " trimestre";
    return { largo: t + " de " + m[1], articulo: "el " + t + " de " + m[1], breve: "el " + t, corto: "T" + m[2] + " " + m[1],
      de: "del " + t, anio: m[1], nombre: t };
  }
  return { largo: String(p), articulo: String(p), breve: String(p), corto: String(p), de: "de " + p, anio: String(p),
    nombre: String(p) };
}

/** «frente a octubre», «frente a diciembre de 2025», «frente al segundo trimestre», «frente a 2024». */
function frente_(antes, ahora) {
  const a = periodo_(antes), b = periodo_(ahora);
  if (/-T\d$/.test(antes)) return "frente al " + a.nombre + (a.anio !== b.anio ? " de " + a.anio : "");
  if (/^\d{4}$/.test(antes)) return "frente a " + antes;
  return "frente a " + a.nombre + (a.anio !== b.anio ? " de " + a.anio : "");
}

function periodoAnterior_(p) {
  return String(Number(p.slice(0, 4)) - 1) + p.slice(4);
}

/** «a, b y c»; «y» pasa a «e» delante de una palabra que suena a «i» («e inversión»). */
function lista_(xs) {
  if (xs.length < 2) return xs.join("");
  const ultimo = xs[xs.length - 1];
  return xs.slice(0, -1).join(", ") + " " + yE_(ultimo) + " " + ultimo;
}

function yE_(siguiente) { return /^h?i(?![aeiouáéíóú])/i.test(siguiente) ? "e" : "y"; }

function minuscula_(s) {
  return /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function ahora_() { return new Date(); }

function fechaSV_(d) { return Utilities.formatDate(d, CONFIG.ZONA, "yyyy-MM-dd"); }

function horaSV_(d) { return Utilities.formatDate(d, CONFIG.ZONA, "HH:mm"); }

function partesFecha_(iso) {
  const p = iso.split("-").map(Number);
  return { y: p[0], m: p[1], d: p[2], dow: new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() };
}

function sumaDias_(iso, n) {
  const f = partesFecha_(iso);
  const d = new Date(Date.UTC(f.y, f.m - 1, f.d + n));
  return d.getUTCFullYear() + "-" + ("0" + (d.getUTCMonth() + 1)).slice(-2) + "-" + ("0" + d.getUTCDate()).slice(-2);
}

/** «martes 8 de diciembre de 2026». */
function fechaLarga_(iso) {
  const f = partesFecha_(iso);
  return DIAS[f.dow] + " " + f.d + " de " + MESES[f.m - 1] + " de " + f.y;
}

/** «martes 8». */
function diaCorto_(iso) {
  const f = partesFecha_(iso);
  return DIAS[f.dow] + " " + f.d;
}

/** «hoy», «mañana» o «mié 9 dic». */
function cuando_(iso, hoy) {
  if (iso === hoy) return "hoy";
  if (iso === sumaDias_(hoy, 1)) return "mañana";
  const f = partesFecha_(iso);
  return DIAS_CORTOS[f.dow] + " " + f.d + " " + MESES_CORTOS[f.m - 1];
}

/** «2026-12-08T05:05» → «8 dic 5:05». */
function horaNota_(fh) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(fh || "");
  return m ? Number(m[3]) + " " + MESES_CORTOS[Number(m[2]) - 1] + " " + Number(m[4]) + ":" + m[5] : "";
}

// ------------------------------------------------------------------ leer del lago, y lo demás

/** Un CSV del lago como matriz; null si no existe (404). Cualquier otra respuesta es un error. */
function traerCsv_(ruta) {
  const r = UrlFetchApp.fetch(CONFIG.ORIGEN + ruta, { muteHttpExceptions: true });
  const codigo = r.getResponseCode();
  if (codigo === 404) return null;
  if (codigo !== 200) throw new Error("lago/" + ruta + " respondió HTTP " + codigo);
  const m = Utilities.parseCsv(r.getContentText("UTF-8").replace(/^\uFEFF/, ""));
  return m && m.length > 1 ? m : null;
}

/** Matriz con encabezado → objetos (por nombre de columna: una columna nueva al final no estorba). */
function objetos_(matriz) {
  if (!matriz.length) return [];
  const cab = matriz[0];
  return matriz.slice(1).filter(function (f) { return f.length === cab.length; }).map(function (f) {
    const o = {};
    cab.forEach(function (c, i) { o[c] = f[i]; });
    return o;
  });
}

/** Solo enlaces http(s): un «javascript:» u otro esquema no llega a la página ni al correo. */
function urlSegura_(u) {
  const s = String(u || "").trim();
  return /^https?:\/\/[^\s"<>]+$/i.test(s) ? s : "";
}

function esc_(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** El modelo dentro de un <script>: ningún texto de fuera puede cerrar la etiqueta. */
function jsonParaScript_(o) {
  return JSON.stringify(o).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Un encabezado de correo sin saltos de línea (nadie mete otro encabezado por ahí). */
function limpiaEncabezado_(s) { return String(s || "").replace(/[\r\n]+/g, " ").trim(); }

function propiedad_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ""; }

function leerJson_(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch (e) { return null; }
}

function urlApp_() {
  const fija = propiedad_("URL_APP");
  if (fija) return fija;
  try { return ScriptApp.getService().getUrl() || ""; } catch (e) { return ""; }
}

function programarReintento_() {
  quitarDisparadores_("reintentarResumen");
  ScriptApp.newTrigger("reintentarResumen").timeBased().after(CONFIG.REINTENTO_MINUTOS * 60 * 1000).create();
}

function quitarDisparadores_(funcion) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === funcion) ScriptApp.deleteTrigger(t);
  });
}
