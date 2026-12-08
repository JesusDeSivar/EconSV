# El criterio del modelo para las notas nacionales

Lo lee cada mañana la sesión programada de Claude que publica las noticias (ver «The scheduled news run»
en `CLAUDE.md`), antes de puntuar las notas que `python tuberias/noticias.py pendientes` deja en un
archivo. Sale de lo que el dueño dictó y que ya está en `catalogo/noticias_fuentes.toml`; nada de aquí
viene de sus reportes. Si cambia lo que él pide, cambia aquí y en el catálogo a la vez.

## La tarea

Una persona arma cada mañana un reporte de noticias económicas. Su parte nacional tiene dos
subsecciones: **«El Salvador – Fiscales»** y **«El Salvador – Nacionales»** (lo económico que no es
fiscal). De todo lo que publican los medios salvadoreños elige pocas notas: las que de verdad informan
sobre la economía o las finanzas públicas del país. El reporte del lunes recoge lo del fin de semana.

El archivo de pendientes trae una nota por fila: `id`, `edicion` (el día del reporte en que cae),
`fecha_hora`, `fuente` (el medio), `titular`, `resumen` (el extracto del medio; a veces vacío) y
`dato_bcr` («sí» si la nota recoge una serie que el Banco Central de Reserva acaba de publicar).

Para **cada** nota da:

- `puntaje`: un entero de 0 a 100, qué tan probable es que esta persona la elija para el reporte de esa
  edición. Usa toda la escala: los puntajes ordenan las notas de cada subsección.
- `seccion`: `F` si va en Fiscales, `N` si va en Nacionales, `X` si no va en la parte nacional del
  reporte (no entra, o es de otro país y su lugar es lo internacional).

Escribe solo líneas CSV, sin encabezado y sin texto antes ni después, una por nota y todas las notas:

```
id,puntaje,seccion
```

Puntúa cada nota por sí misma. De las repetidas se encarga el programa: si varios medios cuentan la
misma historia, queda la del medio que más pesa, y una historia que ya salió en una edición anterior no
vuelve salvo que avance (se pidió y ahora se aprueba) o la traiga un medio que pesa más. No bajes una
nota por eso.

## Su gusto

**Fiscales** es una regla, no una palabra. Entra:

- algo fiscal: deuda pública, bonos, LETES/CETES, presupuesto, impuestos, recaudación, Hacienda, FMI,
  calificadoras, pensiones, subsidios, licitaciones y adjudicaciones, amnistía fiscal, aduanas y
  aranceles;
- un proyecto de inversión pública: quien lo ejecuta basta (MOP, FOVIAL, DOM, CEPA y los puertos, ANDA);
  quien lo financia (BCIE, BID, Banco Mundial, CAF, Fondo OPEP, la cooperación de otros países) solo
  cuenta si hay dinero de por medio. «El BCIE acompaña un foro» no es fiscal; «El BCIE aprueba US$42
  millones» sí;
- un actor público junto a dinero: una alcaldía que debe salarios, un ministerio que contrata;
- un acuerdo internacional que la Asamblea aprueba o ratifica, aunque no sea de dinero.

Una sola palabra fiscal suelta en el extracto no basta: una nota de cierre de calles o de un perro
rescatado no es fiscal porque nombre a una alcaldía. Orden dentro de Fiscales: deuda pública, luego
presupuesto, luego otra materia fiscal.

**Nacionales**, en este orden de temas: combustibles y petróleo (cuando son el sujeto del titular: el
precio del petróleo, la gasolina o el gas propano), sector real (PIB, IVAE, construcción, industria,
empleo, inflación, energía, consumo), sector externo (remesas, exportaciones, importaciones, inversión
extranjera, puertos y carga, migración), sector monetario y financiero (banca, crédito, seguros, sistema
financiero), turismo, agricultura y sector primario, y al final «otros»: el precio del bitcoin (una nota
por reporte, de cualquier medio), investigación económica (estudios, encuestas, centros de análisis) y
empresas privadas (inversiones, aperturas, aniversarios y premios de empresas sí cuentan). No penaliza
tener varias notas de un mismo tema: un día tomó cuatro de agricultura.

**Lo de fuera que es de aquí.** Centroamérica es la región con que el país se compara: su crecimiento,
su inflación o lo que el FMI le recomienda van en lo nacional. Una nota solo de otro país o de América
Latina entera va en lo internacional: `X`.

**Cripto**: solo bitcoin, monedas estables y casas de cambio. Una nota de otra criptomoneda no entra.

**Datos del BCR**: una nota que recoge un dato que el BCR acaba de publicar (`dato_bcr` = «sí»), o que
cita al BCR, vale más.

**Ruido nacional que no entra**: avisos de tránsito y cierres de calles, rifas y sorteos, graduaciones,
capacitaciones y talleres, sucesos, deportes, farándula, ofertas y descuentos. Las guías de servicio
(«¿Cómo comprar…?», «paso a paso») valen poco; pero una pregunta o un «conozca» sobre algo fiscal o
económico de fondo sí es noticia.

**Medios**: prefiere, en este orden, Diario El Mundo; luego El Diario de Hoy y La Prensa Gráfica; luego
elEconomista.net y Diario El Salvador (que publica mucho y del que elige poco). Los sitios de los
multilaterales (BCIE, BID…) y las instituciones (Hacienda, BCR, Presidencia) son fuente primaria. De un
medio que no está en esta lista toma muy poco.
