#!/usr/bin/env node
/* Corre integraciones/gmail/Resumen.gs fuera de Google, con el lago que está en el repositorio.
 *
 *     node pruebas/prueba_gmail.js
 *     PAGINA_SALIDA=/ruta/pagina.html node pruebas/prueba_gmail.js   # además guarda la página armada
 *
 * UrlFetchApp lee lago/ del disco; Gmail, MailApp, SpreadsheetApp, ScriptApp, HtmlService y los demás
 * son dobles mínimos que anotan lo que se les pide. El doble de la hoja es estricto como el de
 * prueba_sheets.js: un texto que Sheets convertiría solo (fecha, número, fórmula) tiene que caer en una
 * columna puesta antes en formato de texto. Lo que esto NO prueba es Google: permisos, cuotas, cómo
 * pinta Gmail el correo.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const assert = require("assert");

const RAIZ = path.join(__dirname, "..");
const CARPETA = path.join(RAIZ, "integraciones", "gmail");
const FUENTE = fs.readFileSync(path.join(CARPETA, "Resumen.gs"), "utf8");
const ORIGEN = "https://raw.githubusercontent.com/JesusDeSivar/EconSV/main/lago/";

function parseCsv(texto) {
  const filas = [];
  let fila = [], celda = "", comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { celda += '"'; i++; } else if (c === '"') comillas = false; else celda += c;
    } else if (c === '"') comillas = true;
    else if (c === ",") { fila.push(celda); celda = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && texto[i + 1] === "\n") i++;
      fila.push(celda); filas.push(fila); fila = []; celda = "";
    } else celda += c;
  }
  if (celda !== "" || fila.length) { fila.push(celda); filas.push(fila); }
  return filas;
}
const objetos = (m) => m.slice(1).map((f) => Object.fromEntries(m[0].map((c, i) => [c, f[i]])));
const csvLinea = (xs) => xs.map((x) => (/[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x)).join(",");

function entorno(opciones) {
  opciones = opciones || {};
  const props = {}, cache = {}, correos = [], borradores = [], disparadores = [], libros = [];
  const falsos = opciones.falsos || {};
  let reloj = opciones.ahora;
  const RIESGO = /^[=+\-@]|^\d{4}-\d{1,2}(-\d{1,2})?([ T]\d{1,2}:\d{2})?$|^-?\d+([.,]\d+)?$/;

  function Hoja(nombre) {
    const h = { nombre, filas: [], texto: {}, fijas: 0 };
    h.setName = (n) => { h.nombre = n; return h; };
    h.setFrozenRows = (n) => { h.fijas = n; };
    h.getLastRow = () => h.filas.length;
    h.getRange = (f, c, nf, nc) => ({
      setNumberFormat: (fmt) => { for (let i = 0; i < nf; i++) for (let j = 0; j < nc; j++) if (fmt === "@") h.texto[(f + i) + ":" + (c + j)] = true; },
      setValues: (vals) => {
        assert.strictEqual(vals.length, nf, h.nombre + ": setValues con otro número de filas");
        vals.forEach((fila, i) => {
          assert.strictEqual(fila.length, nc, h.nombre + ": setValues con otro número de columnas");
          fila.forEach((v, j) => {
            assert(v !== undefined && !(typeof v === "number" && isNaN(v)), h.nombre + ": valor vacío o NaN");
            if (typeof v === "string" && RIESGO.test(v)) {
              assert(h.texto[(f + i) + ":" + (c + j)], `${h.nombre}: «${v}» en la fila ${f + i}, columna ${c + j}, sin formato de texto`);
            }
          });
          h.filas[f + i - 1] = fila.slice();
        });
      },
    });
    return h;
  }
  function Libro(nombre) {
    const id = "libro" + (libros.length + 1);
    const hojas = [Hoja("Hoja 1")];
    const l = { nombre, id, hojas, getId: () => id, getUrl: () => "https://docs.google.com/spreadsheets/d/" + id,
      getSheets: () => hojas, getSheetByName: (n) => hojas.find((x) => x.nombre === n) || null };
    libros.push(l);
    return l;
  }
  function Disparador(funcion, como) {
    return { funcion, como, getHandlerFunction: () => funcion };
  }

  const ctx = {
    console,
    UrlFetchApp: {
      fetch: (url) => {
        assert(url.startsWith(ORIGEN), "pide fuera del lago: " + url);
        const ruta = url.slice(ORIGEN.length);
        let texto = null;
        if (Object.prototype.hasOwnProperty.call(falsos, ruta)) texto = falsos[ruta];
        else if (fs.existsSync(path.join(RAIZ, "lago", ruta))) texto = fs.readFileSync(path.join(RAIZ, "lago", ruta), "utf8");
        return { getResponseCode: () => (texto == null ? 404 : 200), getContentText: () => texto || "" };
      },
    },
    Utilities: {
      parseCsv,
      formatDate: (d, zona, fmt) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit",
          day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
        if (fmt === "yyyy-MM-dd") return p.year + "-" + p.month + "-" + p.day;
        if (fmt === "HH:mm") return p.hour + ":" + p.minute;
        throw new Error("formatDate: formato sin doble: " + fmt);
      },
      base64Encode: (s) => Buffer.from(s, "utf8").toString("base64"),
      base64EncodeWebSafe: (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      getUuid: () => crypto.randomUUID(),
      Charset: { UTF_8: "UTF-8" },
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { assert(typeof v === "string" && v.length <= 9000, "propiedad muy larga: " + k); props[k] = v; },
      deleteProperty: (k) => { delete props[k]; },
    }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cache ? cache[k] : null),
      put: (k, v) => { assert(v.length <= 100000, "la caché guarda hasta 100 KB"); cache[k] = v; },
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    MailApp: { sendEmail: (m) => {
      assert(m.to && m.subject && m.htmlBody && m.body, "sendEmail sin destinatario, asunto o cuerpo");
      correos.push(m);
    } },
    Session: { getEffectiveUser: () => ({ getEmail: () => "yo@example.com" }) },
    Gmail: { Users: { Drafts: { create: (recurso, usuario) => {
      assert.strictEqual(usuario, "me");
      assert(recurso.message && typeof recurso.message.raw === "string");
      borradores.push(recurso.message.raw);
      return { id: "r" + borradores.length, message: { id: "m" + borradores.length } };
    } } } },
    SpreadsheetApp: {
      create: (n) => Libro(n),
      openById: (id) => { const l = libros.find((x) => x.id === id); if (!l) throw new Error("no existe"); return l; },
    },
    ScriptApp: {
      newTrigger: (funcion) => {
        const como = {};
        const b = {
          timeBased: () => b, atHour: (x) => { como.hora = x; return b; }, nearMinute: (x) => { como.minuto = x; return b; },
          everyDays: (x) => { como.dias = x; return b; }, inTimezone: (x) => { como.zona = x; return b; },
          after: (ms) => { como.despues = ms; return b; },
          create: () => { const t = Disparador(funcion, como); disparadores.push(t); return t; },
        };
        return b;
      },
      getProjectTriggers: () => disparadores.slice(),
      deleteTrigger: (t) => { const i = disparadores.indexOf(t); if (i >= 0) disparadores.splice(i, 1); },
      getService: () => ({ getUrl: () => "https://script.google.com/macros/s/PRUEBA/exec" }),
    },
    HtmlService: {
      createTemplateFromFile: (nombre) => {
        const t = {};
        t.evaluate = () => {
          const crudo = fs.readFileSync(path.join(CARPETA, nombre + ".html"), "utf8");
          assert.strictEqual(crudo.split("<?!= datos ?>").length, 2, "la plantilla lleva un solo <?!= datos ?>");
          return salida(crudo.replace("<?!= datos ?>", () => t.datos));
        };
        return t;
      },
      createHtmlOutput: (html) => salida(html),
    },
  };
  function salida(html) {
    const o = { html, setTitle: (x) => { o.titulo = x; return o; }, addMetaTag: () => o, getContent: () => html };
    return o;
  }
  vm.createContext(ctx);
  vm.runInContext(FUENTE, ctx, { filename: "Resumen.gs" });
  ctx.ahora_ = () => reloj;
  // las `const` de arriba del script no quedan en el objeto global del vm: se leen evaluándolas allí
  const val = (expr) => vm.runInContext(expr, ctx);
  return { ctx, val, props, cache, correos, borradores, disparadores, libros, reloj: (d) => { reloj = d; } };
}

// ------------------------------------------------------------------ el lago de hoy

const ediciones = fs.readdirSync(path.join(RAIZ, "lago", "oro", "noticias")).filter((f) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f)).sort();
assert(ediciones.length, "el lago no tiene ediciones");
const EDICION = ediciones[ediciones.length - 1].slice(0, 10);
const masUno = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const aLas = (iso, hhmm) => new Date(iso + "T" + hhmm + ":00-06:00");          // hora de El Salvador
const catalogo = objetos(parseCsv(fs.readFileSync(path.join(RAIZ, "lago", "oro", "indicadores_catalogo.csv"), "utf8")));
const largas = objetos(parseCsv(fs.readFileSync(path.join(RAIZ, "lago", "oro", "indicadores.csv"), "utf8")));
const notasEd = objetos(parseCsv(fs.readFileSync(path.join(RAIZ, "lago", "oro", "noticias", EDICION + ".csv"), "utf8")));
const fotoActual = () => {
  const f = {};
  catalogo.forEach((r) => { const k = r.serie_bcr + "|" + r.frecuencia; if (r.serie_bcr && r.hasta && (!f[k] || r.hasta > f[k])) f[k] = r.hasta; });
  return f;
};
const ultimo = (ind, linea, vista) => largas.filter((r) => r.indicador === ind && r.linea === linea && r.vista === vista)
  .sort((a, b) => (a.periodo < b.periodo ? -1 : 1)).pop();
// los objetos que salen del vm tienen otros prototipos: se comparan por valor
const iguales = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
let pruebas = 0;
const prueba = (nombre, f) => { f(); pruebas++; console.log("  ok  " + nombre); };

// ------------------------------------------------------------------ pruebas

prueba("lo nuevo del BCR sale de comparar con la foto del último correo", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const foto = fotoActual();
  foto["ipc|M"] = "2000-01"; foto["reservas|M"] = "2000-01";
  e.props.vistos = JSON.stringify(foto);
  const m = e.ctx.modelo_(false);
  iguales(m.cifras.map((c) => c.nombre), ["Inflación al consumidor", "Reservas internacionales netas"]);
  const ipc = ultimo("inflacion", "IPC general", "var_anual"), res = ultimo("reservas", "Reservas internacionales netas", "nivel");
  assert.strictEqual(m.cifras[0].cifra, Number(ipc.valor).toFixed(2) + " %");
  assert.strictEqual(m.cifras[1].cifra, "US$ " + Math.round(Number(res.valor)).toLocaleString("en-US") + " M");
  assert.strictEqual(m.cifras[0].serie.length, 13);
  assert(/^(▲|▼) [\d.]+ pp frente a /.test(m.cifras[0].delta), m.cifras[0].delta);
  assert(/en un año$/.test(m.cifras[1].delta) && /^[+−]US\$ /.test(m.cifras[1].delta2), m.cifras[1].delta + " / " + m.cifras[1].delta2);
  assert(m.titular.startsWith("Inflación al consumidor: "), m.titular);
  assert.strictEqual(e.props.vistos, JSON.stringify(foto), "sin `fijar`, la foto no se toca");
});

prueba("sin foto todavía, vale lo que el calendario da por publicado en los últimos cuatro días", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const cal = objetos(parseCsv(fs.readFileSync(path.join(RAIZ, "lago", "plata", "calendario.csv"), "utf8")));
  const desde = masUno(EDICION, -4);
  const esperadas = new Set(cal.filter((c) => c.en_lago === "si" && c.fecha_esperada >= desde && c.fecha_esperada <= EDICION).map((c) => c.serie));
  const m = e.ctx.modelo_(false);
  const nombres = e.val("CIFRAS").filter((c) => c.series.some((s) => esperadas.has(s))).map((c) => c.nombre);
  iguales(m.cifras.map((c) => c.nombre), nombres);
});

prueba("«máximo desde» y «mínimo desde» solo cuando pasaron los períodos del umbral", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const meses = Array.from({ length: 15 }, (_, i) => (2020 + Math.floor(i / 12)) + "-" + String(i % 12 + 1).padStart(2, "0"));
  const v = [5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 4.5];
  assert.strictEqual(e.ctx.extremo_(meses, v, 12), "Máximo desde enero de 2020");
  assert.strictEqual(e.ctx.extremo_(meses, v.slice(0, 14).concat([6]), 12), "Máximo de la serie, que empieza en enero de 2020");
  assert.strictEqual(e.ctx.extremo_(meses, v.map((x) => -x), 12), "Mínimo desde enero de 2020");
  assert.strictEqual(e.ctx.extremo_(meses.slice(0, 3), [5, 1, 4.5], 12), "");
  assert.strictEqual(e.ctx.extremo_(["2024-T1", "2024-T2", "2024-T3", "2024-T4", "2025-T1", "2025-T2"], [9, 1, 2, 3, 2, 8], 4),
    "Máximo desde el primer trimestre de 2024");
});

prueba("el borrador propone las de más puntaje y las pone en el orden de la edición", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const m = e.ctx.modelo_(false);
  assert.strictEqual(m.edicion, EDICION);
  assert.strictEqual(m.totalNotas, notasEd.filter((n) => /^https?:\/\//.test(n.url)).length);
  e.val("CONFIG").SECCIONES.forEach(([nombre, cupo]) => {
    const s = m.secciones.find((x) => x.nombre === nombre);
    const principales = notasEd.filter((n) => n.categoria === nombre && Number(n.puntaje) > 0);
    if (!s) { assert.strictEqual(notasEd.filter((n) => n.categoria === nombre).length, 0, nombre); return; }
    const prop = s.notas.filter((n) => n.propuesta), resto = s.notas.filter((n) => !n.propuesta);
    assert.strictEqual(prop.length, Math.min(cupo, principales.length), nombre);
    assert.strictEqual(s.notas.length, notasEd.filter((n) => n.categoria === nombre).length, nombre);
    iguales(s.notas.map((n) => n.propuesta), prop.map(() => true).concat(resto.map(() => false)), nombre + ": propuestas primero");
    [prop, resto].forEach((xs) => xs.forEach((n, i) => i && assert(xs[i - 1].orden <= n.orden, nombre + ": fuera de orden")));
    const piso = Math.min(...prop.map((n) => n.puntaje));
    resto.filter((n) => n.puntaje > 0).forEach((n) => assert(n.puntaje <= piso, nombre + ": quedó fuera una de más puntaje"));
  });
  assert.strictEqual(m.propuestas, m.secciones.reduce((a, s) => a + s.notas.filter((n) => n.propuesta).length, 0));
});

prueba("la página lleva el modelo sin que ningún texto pueda cerrar el <script>", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const html = e.ctx.doGet().getContent();
  const m = /const D = (.*);\n/.exec(html);
  assert(m, "la página no trae el modelo");
  const D = JSON.parse(m[1]);
  assert.strictEqual(D.edicion, EDICION);
  assert(!/[<>&]/.test(m[1]), "el modelo va con <, > y & escapados");
  assert.strictEqual(html.split("</script>").length - 1, 1, "un solo </script>");
  if (process.env.PAGINA_SALIDA) fs.writeFileSync(process.env.PAGINA_SALIDA, html);
});

const HOSTIL = "2031-01-15";
const cabecera = "fecha_hora,categoria,fuente,titular,resumen,url,puntaje,tema,orden";
const ediHostil = [cabecera,
  csvLinea([HOSTIL + "T05:00", "El Salvador – Nacionales", '=HYPERLINK("http://x")', "</script><img src=x onerror=alert(1)> y la inflación sube", "", "https://medio.example/nota-1", "80", "Sector real", "1"]),
  csvLinea([HOSTIL + "T05:10", "El Salvador – Nacionales", "Medio", "Nota con enlace peligroso", "", "javascript:alert(1)", "70", "Sector real", "2"]),
  csvLinea([HOSTIL + "T05:20", "El Salvador – Fiscales", "Medio", "Presupuesto «2031»", "", "https://medio.example/nota-3", "50", "Presupuesto", "1"]),
].join("\n") + "\n";

prueba("un titular hostil no entra como HTML a la página, al correo ni al borrador", () => {
  const e = entorno({ ahora: aLas(HOSTIL, "07:15"), falsos: { ["oro/noticias/" + HOSTIL + ".csv"]: ediHostil } });
  const m = e.ctx.modelo_(false);
  const todas = m.secciones.flatMap((s) => s.notas);
  assert(!todas.some((n) => /javascript:/i.test(n.url)), "un enlace javascript: no pasa");
  assert.strictEqual(todas.length, 2);
  const html = e.ctx.doGet().getContent();
  assert(!html.includes("<img src=x"), "la página no trae la etiqueta");
  const correo = e.ctx.correo_(m, "https://script.google.com/macros/s/PRUEBA/exec");
  assert(!correo.html.includes("<img src=x") && correo.html.includes("&lt;img src=x"), "el correo la escapa");
  const r = e.ctx.crearBorrador({ edicion: HOSTIL, urls: ["https://medio.example/nota-1", "javascript:alert(1)"] });
  assert.strictEqual(r.notas, 1);
  const mime = Buffer.from(e.borradores[0].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const partes = [...mime.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
    .map((x) => Buffer.from(x[1].replace(/\r\n/g, ""), "base64").toString("utf8"));
  assert.strictEqual(partes.length, 2, "texto y HTML");
  assert(partes[1].includes("&lt;/script&gt;&lt;img") && !partes[1].includes("<img"), "el HTML del borrador la escapa");
  const hoja = e.libros[0].hojas[0];
  assert.strictEqual(hoja.filas[1][7], '=HYPERLINK("http://x")', "el medio se escribe tal cual, como texto");
});

prueba("el correo de la mañana sale una vez, con lo nuevo del BCR, y deja la foto para mañana", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const r = e.ctx.enviarResumen();
  assert(/^enviado: /.test(r), r);
  assert.strictEqual(e.correos.length, 1);
  const c = e.correos[0];
  assert.strictEqual(c.to, "yo@example.com");
  assert(c.subject.includes("tu borrador del") || c.subject.startsWith("Tu borrador del"), c.subject);
  assert(c.htmlBody.includes("https://script.google.com/macros/s/PRUEBA/exec"), "lleva el enlace a la página");
  assert(!/[\r\n]/.test(c.subject));
  assert.strictEqual(e.props.enviado, EDICION);
  iguales(JSON.parse(e.props.vistos), fotoActual());
  assert.strictEqual(JSON.parse(e.props.novedades).fecha, EDICION);
  e.ctx.enviarResumen();
  assert.strictEqual(e.correos.length, 1, "no sale dos veces el mismo día");
  const m = e.ctx.modelo_(false);
  iguales(m.cifras.map((x) => x.nombre), JSON.parse(e.props.novedades).series.length
    ? e.val("CIFRAS").filter((x) => x.series.some((s) => JSON.parse(e.props.novedades).series.includes(s))).map((x) => x.nombre) : [],
    "después del correo, la página dice lo mismo que el correo");
});

prueba("si la edición del día no ha salido, reintenta; a las 10:45 sale con la última que haya", () => {
  const dia = masUno(EDICION, 1);
  const e = entorno({ ahora: aLas(dia, "07:15") });
  assert(/reintenta/.test(e.ctx.enviarResumen()));
  assert(/reintenta/.test(e.ctx.reintentarResumen()));
  assert.strictEqual(e.correos.length, 0);
  assert.strictEqual(e.disparadores.filter((t) => t.funcion === "reintentarResumen").length, 1, "un solo reintento pendiente");
  e.reloj(aLas(dia, "11:00"));
  e.ctx.reintentarResumen();
  assert.strictEqual(e.correos.length, 1);
  assert(e.correos[0].htmlBody.includes("La edición de hoy no salió a tiempo"));
  assert(e.correos[0].subject.includes("(edición del "), e.correos[0].subject);
  assert.strictEqual(e.disparadores.filter((t) => t.funcion === "reintentarResumen").length, 0);
});

prueba("instalar deja un solo disparador diario, a las 7:15 de El Salvador", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  e.ctx.instalar(); e.ctx.instalar();
  const d = e.disparadores.filter((t) => t.funcion === "enviarResumen");
  assert.strictEqual(d.length, 1);
  iguales(d[0].como, { hora: 7, minuto: 15, dias: 1, zona: "America/El_Salvador" });
  e.ctx.desinstalar();
  assert.strictEqual(e.disparadores.length, 0);
});

prueba("crearBorrador arma el reporte con lo marcado, en Gmail, y lo anota en la hoja privada", () => {
  const e = entorno({ ahora: aLas(EDICION, "09:00") });
  const m = e.ctx.modelo_(false);
  const nac = m.secciones[0];
  const prop = nac.notas.filter((n) => n.propuesta), otra = nac.notas.find((n) => !n.propuesta);
  const urls = [prop[0].url, prop[1].url].concat(otra ? [otra.url] : []).concat(["https://evil.example/x"]);
  e.props.DESTINATARIOS_REPORTE = "jefa@example.com\r\nBcc: espia@example.com";
  const r = e.ctx.crearBorrador({ edicion: EDICION, urls });
  assert.strictEqual(r.notas, urls.length - 1, "el enlace que no está en la edición no entra");
  assert(/^https:\/\/mail\.google\.com\/mail\/u\/yo%40example\.com\/#drafts$/.test(r.gmail), r.gmail);
  assert.strictEqual(e.borradores.length, 1);
  const mime = Buffer.from(e.borradores[0].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const cabeza = mime.split("\r\n\r\n")[0];
  assert(/^To: jefa@example\.com Bcc: espia@example\.com$/m.test(cabeza), "el «Para» va en una sola línea");
  assert(!/^Bcc:/m.test(cabeza), "no se cuela otro encabezado");
  mime.split("\r\n").forEach((l) => assert(l.length <= 998, "línea MIME de más de 998 caracteres"));
  const asunto = [...cabeza.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g)].map((x) => Buffer.from(x[1], "base64").toString("utf8")).join("");
  assert.strictEqual(asunto, "Resumen de noticias económicas · " + e.ctx.fechaLarga_(EDICION));
  cabeza.match(/=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/g).forEach((w) => assert(w.length <= 75, "palabra codificada de más de 75"));
  const html = [...mime.matchAll(/text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
    .map((x) => Buffer.from(x[1].replace(/\r\n/g, ""), "base64").toString("utf8"))[0];
  urls.slice(0, -1).forEach((u) => assert(html.includes(e.ctx.esc_(u)), "falta " + u));
  assert(!html.includes("evil.example"));
  const hoja = e.libros[0].hojas[0];
  assert.strictEqual(hoja.nombre, "Elecciones");
  const anotadas = hoja.filas.slice(1);
  const esperadas = m.secciones.flatMap((s) => s.notas).filter((n) => n.propuesta || urls.includes(n.url));
  assert.strictEqual(anotadas.length, esperadas.length, "una fila por nota propuesta o elegida");
  assert.strictEqual(anotadas.filter((f) => f[6] === "sí").length, urls.length - 1);
  assert.strictEqual(e.props.REGISTRO_URL, r.registro);
  e.ctx.crearBorrador({ edicion: EDICION, urls: [prop[0].url] });
  assert.strictEqual(e.libros.length, 1, "la segunda vez usa la misma hoja");
  assert.throws(() => e.ctx.crearBorrador({ edicion: EDICION, urls: ["https://evil.example/x"] }), /ninguna nota/);
  assert.throws(() => e.ctx.crearBorrador({ edicion: "../../x", urls: [prop[0].url] }), /edición no válida/);
});

prueba("cada cifra y cada serie del calendario existen en el lago (si el catálogo cambia, esto avisa)", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  const leer = (r) => objetos(parseCsv(fs.readFileSync(path.join(RAIZ, "lago", r), "utf8")));
  const catalogo = leer("oro/indicadores_catalogo.csv");
  const series = new Set(leer("plata/calendario.csv").map((f) => f.serie));
  const indicadores = new Set(catalogo.map((f) => f.indicador));
  const nombres = e.val("NOMBRES");
  e.val("CIFRAS").forEach((c) => {
    assert.ok(catalogo.some((f) => f.indicador === c.indicador && f.vista === c.vista && (!c.linea || f.linea === c.linea)),
      c.nombre + ": no hay " + [c.indicador, c.linea, c.vista].filter(Boolean).join(" / ") + " en el catálogo");
    if (c.ranking) assert.ok(indicadores.has(c.ranking), c.nombre + ": no existe el indicador " + c.ranking);
    c.series.forEach((s) => assert.ok(series.has(s), c.nombre + ": la serie " + s + " no está en el calendario"));
  });
  series.forEach((s) => assert.ok(nombres[s], "la serie " + s + " del calendario no tiene nombre en NOMBRES"));
});

prueba("textos: «y» pasa a «e», cifras con separador de miles y signo menos", () => {
  const e = entorno({ ahora: aLas(EDICION, "07:15") });
  assert.strictEqual(e.ctx.lista_(["remesas", "inflación al productor"]), "remesas e inflación al productor");
  assert.strictEqual(e.ctx.lista_(["PIB trimestral", "balanza de pagos", "hielo"]), "PIB trimestral, balanza de pagos y hielo");
  assert.strictEqual(e.ctx.num_(-12816.54, 0), "−12,817");
  assert.strictEqual(e.ctx.num_(-0.04, 1), "0.0");
  assert.strictEqual(e.ctx.cifra_(4983.44, "nivel", "Millones de US$", 1), "US$ 4,983 M");
  assert.strictEqual(e.ctx.cifra_(213.95, "suma_anual", "Millones de US$, suma de 4 trimestres", 1), "US$ 214.0 M");
  assert.strictEqual(e.ctx.frente_("2025-12", "2026-01"), "frente a diciembre de 2025");
  assert.strictEqual(e.ctx.frente_("2026-T1", "2026-T2"), "frente al primer trimestre");
  assert.strictEqual(e.ctx.fechaLarga_("2026-12-08"), "martes 8 de diciembre de 2026");
  assert.strictEqual(e.ctx.cuando_("2026-12-09", "2026-12-08"), "mañana");
  assert.strictEqual(e.ctx.cuando_("2026-12-23", "2026-12-08"), "mié 23 dic");
  assert.strictEqual(e.ctx.jsonParaScript_({ t: "</script>\u2028&" }), '{"t":"\\u003c/script\\u003e\\u2028\\u0026"}');
});

console.log(`prueba_gmail: ${pruebas} pruebas pasan (edición ${EDICION})`);
