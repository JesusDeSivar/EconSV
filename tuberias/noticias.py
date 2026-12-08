#!/usr/bin/env python3
"""El resumen de noticias de cada mañana, en cinco categorías.

    python tuberias/noticias.py                       trae los feeds y actualiza el lago
    python tuberias/noticias.py --seco                los trae y muestra el reparto, sin escribir
    python tuberias/noticias.py --sin-red             no lee ningún feed: vuelve a pasar la base por el catálogo
                                                      (después de cambiar una lista, un peso o un tema)
    python tuberias/noticias.py excel                 escribe el Excel de la última edición
    python tuberias/noticias.py excel --edicion 2026-11-12 --destino resumen.xlsx
    python tuberias/noticias.py pendientes --destino p.csv   las notas nacionales que el modelo aún no puntuó
    python tuberias/noticias.py puntuar s.csv --modelo M     guarda sus puntajes (id,puntaje,sección) y vuelve
                                                             a priorizar la base

Las fuentes y las palabras están en catalogo/noticias_fuentes.toml. De cada nota se guarda solo lo que
su medio publica en su feed —titular, extracto, fecha y enlace—, nunca el texto completo.

  lago/plata/noticias.csv            todas las notas de los últimos `conservar_dias`, una por fila
  lago/oro/noticias/AAAA-MM-DD.csv   la edición de cada día: lo publicado de las 7:00 del día anterior
                                     a las 7:00 de ese día (hora de El Salvador), ordenado por categoría
  lago/plata/noticias_modelo.csv     el puntaje (0 a 100) y la sección (F, N o X) que el modelo dio a cada
                                     nota nacional, con el criterio de catalogo/noticias_criterio.md

Tres columnas dicen la prioridad de cada nota, y se recalculan enteras en cada corrida (dependen del
catálogo, de las otras notas de su edición y del calendario del BCR, no de cuándo entró la nota):

  puntaje   cuánto merece estar entre las elegidas de su subsección (palabras, peso del medio, dato del
            BCR recién publicado; en la nota nacional que el modelo leyó, su puntaje de 0 a 100); 0 o
            menos si repite una historia que ya trae un medio de más peso
  tema      en las dos subsecciones nacionales, su tema («Deuda pública», «Sector externo»…)
  orden     su lugar en la subsección: 1 es la primera. El sitio y la hoja de Google ordenan por aquí

Una noticia es contexto, nunca la fuente de una cifra.
"""
import argparse
import collections
import csv
import datetime as dt
import email.utils
import hashlib
import html
import io
import json
import math
import re
import sys
import time
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rutas  # noqa: E402

SV = ZoneInfo("America/El_Salvador")
CATEGORIAS = ["Internacional – EUA", "Internacional – LATAM", "Internacional – Resto del mundo",
              "El Salvador – Nacionales", "El Salvador – Fiscales"]
NACIONALES = ("El Salvador – Nacionales", "El Salvador – Fiscales")
# Las columnas son un contrato con quien lee el lago desde fuera: las nuevas van al final.
COLUMNAS = ["id", "edicion", "fecha_hora", "categoria", "fuente", "titular", "resumen", "url", "idioma", "puntaje",
            "tema", "orden"]
COL_EDICION = ["fecha_hora", "categoria", "fuente", "titular", "resumen", "url", "puntaje", "tema", "orden"]
VIA_GOOGLE = " (vía Google News)"
MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre",
         "noviembre", "diciembre"]
ATOM = "{http://www.w3.org/2005/Atom}"
RSS1 = "{http://purl.org/rss/1.0/}"
DC = "{http://purl.org/dc/elements/1.1/}"
CONTENT = "{http://purl.org/rss/1.0/modules/content/}"

_CFG = None


def cfg():
    global _CFG
    if _CFG is None:
        _CFG = rutas.catalogo("noticias_fuentes")
    return _CFG


LARGO_RESUMEN = 300


# ------------------------------------------------------------------ palabras
def plano(x):
    x = unicodedata.normalize("NFD", (x or "").lower())
    return "".join(c for c in x if unicodedata.category(c) != "Mn")


_REGEX = {}


CIFRA = r"\$\s?\d[\d.,]*|\d[\d.,]*\s(?:mil\s|millones\sde\s)?dolares"     # «$cifra»: un monto en dólares


def _patron(terminos):
    """La expresión que encuentra cualquiera de los términos, por palabra entera. Un * vale por el resto
    de la palabra, también en medio del término: «obra* publica*» encuentra «obras públicas»."""
    partes = [r"\w*".join(re.escape(x) for x in t.split("*")) for t in map(plano, terminos) if t != "$cifra"]
    patron = r"(?<![\w])(?:" + "|".join(partes) + r")(?![\w])"
    return re.compile(patron + "|" + CIFRA if "$cifra" in terminos else patron)


def _regex(lista):
    if lista not in _REGEX:
        _REGEX[lista] = _patron(cfg()["palabras"][lista])
    return _REGEX[lista]


def cuenta(lista, texto):
    return len(_regex(lista).findall(plano(texto)))


def cumple(exige, texto):
    """¿La nota trae lo que se le exige? `exige` nombra una lista de [palabras] (trae alguna) o una de
    las [reglas] (cumple alguna de sus vías, y una vía, con palabras de todas sus listas); si son
    varios nombres, todos."""
    if not isinstance(exige, str):
        return all(cumple(e, texto) for e in exige)
    vias = cfg().get("reglas", {}).get(exige)
    if vias is None:
        return cuenta(exige, texto) > 0
    return any(all(cuenta(lista, texto) for lista in via) for via in vias)


def menciona_sv(texto):
    return cuenta("el_salvador", texto) > 0


def sin_figuras(texto):
    """El texto, ya sin mayúsculas ni tildes, y sin los giros en que una palabra fiscal no lo es («una
    deuda con la justicia», «déficit de lluvias»)."""
    return _regex("figurado").sub(" ", plano(texto))


# ------------------------------------------------------------------ medios
def medio_de(fuente):
    """El medio que publica, llegue por su feed o por Google News."""
    return fuente[:-len(VIA_GOOGLE)] if fuente.endswith(VIA_GOOGLE) else fuente


def fuera(fuente):
    """¿Es un medio de los que no entran ([medios] fuera)?"""
    if "·fuera" not in _REGEX:
        _REGEX["·fuera"] = _patron(cfg()["medios"]["fuera"])
    return bool(_REGEX["·fuera"].search(plano(fuente)))


def peso_de(fuente, categoria):
    """Lo que pesa un medio en lo nacional o en lo internacional; 0 es «otra fuente»."""
    return cfg()["pesos"]["nacional" if categoria in NACIONALES else "internacional"].get(medio_de(fuente), 0)


def cripto_ajena(texto):
    """Una nota de una criptomoneda que no interesa: nombra otra y no al bitcoin, una moneda estable o
    una casa de cambio."""
    return cuenta("cripto_otras", texto) > 0 and cuenta("cripto_si", texto) == 0


# ------------------------------------------------------------------ categoría, puntaje y tema
def al_inicio(lista, titular, palabras=4):
    """¿Una palabra de la lista está entre las primeras del titular, como su sujeto?"""
    return cuenta(lista, " ".join(re.findall(r"\S+", titular)[:palabras])) > 0


def _de_aqui(texto, titular):
    """En un medio salvadoreño, ¿la nota es del país? Lo es si no nombra otra región, o si la nombra pero
    habla de algo de aquí (la cooperación alemana, el MOP, una alcaldía, Centroamérica), o si el combustible
    o el petróleo es el sujeto del titular («El petróleo sube…»): abre «Económicas». «ONU denuncia que
    carestía de combustibles…» no lo es: el dueño la puso en lo internacional. Quien financia no cuenta como
    región cuando pone dinero: «la Unión Europea financiará…», «crédito del Fondo OPEP» son de aquí."""
    regiones = _regex("financiador").sub(" ", texto) if cumple(["financiador", "financiamiento"], texto) else texto
    if cuenta("ancla_sv", texto) or not any(cuenta(r, regiones) for r in ("eua", "latam", "resto")):
        return True
    return al_inicio("combustibles", titular)


def es_fiscal(texto, titular):
    """¿Una nota salvadoreña es «Fiscales»? La regla `fiscales`, y manda el titular: si solo se cumple
    contando el extracto, no basta una única palabra de la lista `fiscal` («…ingresos tributarios»)."""
    if cumple("fiscales", titular):
        return True
    otras = [v for v in cfg()["reglas"]["fiscales"] if v != ["fiscal"]]
    return any(all(cuenta(lista, texto) for lista in v) for v in otras) or cuenta("fiscal", texto) >= 2


def clasificar(texto, defecto, titular=None):
    """La categoría de una nota por sus palabras; `defecto` es la de su fuente."""
    texto, titular = sin_figuras(texto), sin_figuras(texto if titular is None else titular)
    if menciona_sv(texto) or (defecto.startswith("El Salvador") and _de_aqui(texto, titular)):
        # «Fiscales» lo dicen las palabras de la nota, no la sección de donde vino
        return "El Salvador – Fiscales" if es_fiscal(texto, titular) else "El Salvador – Nacionales"
    if cumple("precio_btc", titular):
        return "El Salvador – Nacionales"       # el precio del bitcoin va en lo nacional, venga de donde venga
    n = {"Internacional – EUA": cuenta("eua", texto), "Internacional – LATAM": cuenta("latam", texto),
         "Internacional – Resto del mundo": cuenta("resto", texto)}
    mejor = max(n.values())
    if mejor == 0:
        return defecto if defecto.startswith("Internacional") else "Internacional – Resto del mundo"
    ganan = [c for c, v in n.items() if v == mejor]
    return defecto if defecto in ganan else ganan[0]


def puntaje(n, publicado=None):
    """Cuánto merece una nota estar entre las elegidas de su subsección: 2 por cada palabra preferida de
    su categoría en el titular y 1 en el extracto, menos 3 por cada palabra de las que se evitan. En
    Fiscales, las palabras de inversión pública (quién la financia, quién la ejecuta) suman aparte: 3 y 1.
    Una nota nacional que recoge un dato que el BCR acaba de publicar (`publicado`, de `publicaciones()`)
    suma el bono. Si con eso queda en positivo, suma el peso de su medio; la de un medio sin peso («otra
    fuente») vale la mitad. No compara categorías entre sí."""
    g = cfg().get("gusto", {}).get(n["categoria"])
    if not g:
        return 0
    titular, resumen = sin_figuras(n["titular"]), sin_figuras(n["resumen"])
    p = 2 * cuenta(g["prefiere"], titular) + cuenta(g["prefiere"], resumen)
    if n["categoria"] == "El Salvador – Fiscales":
        # un proyecto de inversión pública (quién lo financia, quién lo ejecuta) es lo que más se busca
        for lista in ("financiador", "ejecutor"):
            p += 3 * cuenta(lista, titular) + cuenta(lista, resumen)
    p -= 3 * cuenta(g["evita"], n["titular"] + " " + n["resumen"])
    nacional = n["categoria"] in NACIONALES
    servicio = cfg()["gusto_listas"]["titular_de_servicio_nacional" if nacional else "titular_de_servicio"]
    if plano(n["titular"]).lstrip("«\"'“ ").startswith(tuple(plano(x) for x in servicio)):
        p -= 3
    if nacional and publicado and dato_reciente(n, publicado):
        p += cfg()["general"]["bono_dato_bcr"]
    if nacional and cuenta("cita_bcr", titular + " " + resumen):
        p += cfg()["general"]["bono_bcr"]            # un dato oficial: en sus reportes va con su gráfica
    if p <= 0:
        return p                         # el peso del medio no rescata a la que no trae nada
    peso = peso_de(n["fuente"], n["categoria"])
    return p + peso if peso else (p + 1) // 2      # «otra fuente» pesa tan poco que entra solo si falta


def publicaciones(filas=None):
    """{serie: fechas} de lo que el BCR anunció en su calendario (lago/plata/calendario.csv)."""
    if filas is None:
        p = rutas.PLATA / "calendario.csv"
        if not p.exists():
            return {}
        with open(p, encoding="utf-8", newline="") as fh:
            filas = list(csv.DictReader(fh))
    out = {}
    for r in filas:
        if r["origen"] == "bcr":
            out.setdefault(r["serie"], set()).add(dt.date.fromisoformat(r["fecha_esperada"]))
    return out


def dato_reciente(n, publicado):
    """¿La nota recoge una serie que el BCR publicó en los días previos a su edición?"""
    dia = dt.date.fromisoformat(n["edicion"])
    desde = dia - dt.timedelta(days=cfg()["general"]["dias_dato_bcr"])
    texto = plano(n["titular"] + " " + n["resumen"])
    for i, d in enumerate(cfg().get("dato_bcr", [])):
        if any(desde <= f <= dia for s in d["series"] for f in publicado.get(s, ())):
            if f"·dato{i}" not in _REGEX:
                _REGEX[f"·dato{i}"] = _patron(d["palabras"])
            if _REGEX[f"·dato{i}"].search(texto):
                return True
    return False


_TEMAS = {}


def temas_de(categoria):
    if categoria not in _TEMAS:
        _TEMAS[categoria] = [t for t in cfg().get("tema", []) if t["categoria"] == categoria]
    return _TEMAS[categoria]


def tema(n):
    """(lugar, nombre) del tema de una nota en su subsección; (0, "") si su categoría no tiene temas.
    Gana el tema con más palabras suyas en la nota (el titular vale doble); si empatan, el que va
    antes; sin ninguna, el tema `resto`. Un tema con `regla` se queda la nota si el titular la cumple."""
    ts = temas_de(n["categoria"])
    if not ts:
        return 0, ""
    titular, resumen = sin_figuras(n["titular"]), sin_figuras(n["resumen"])
    mejor, puntos = None, 0
    for i, t in enumerate(ts):
        if t.get("regla") and cumple(t["regla"], titular):
            return i, t["nombre"]
        if t.get("al_inicio") and al_inicio(t["al_inicio"], n["titular"]):
            return i, t["nombre"]
        if t.get("palabras"):
            p = 2 * cuenta(t["palabras"], titular) + cuenta(t["palabras"], resumen)
            if p > puntos:
                mejor, puntos = i, p
    if mejor is None:
        mejor = next(i for i, t in enumerate(ts) if t.get("resto"))
    return mejor, ts[mejor]["nombre"]


# ------------------------------------------------------------------ una historia, una nota
VACIAS = frozenset("""que con por los las del una uno unos unas sus son fue han hay mas muy sin ser the and
    para como tras entre sobre desde hasta este esta estos estas pero porque segun ante mientras donde
    cuando tiene tienen sera seran sido estan esto menos nuevo nueva nuevos nuevas ano anos dice dijo
    salvador""".split())


def fichas(titular):
    """Lo que dice de qué trata un titular: sus palabras de tres letras o más, recortadas a cinco para que
    «aporte» y «aportar» sean la misma, y sus cifras."""
    return frozenset(w if w[0].isdigit() else w[:5]
                     for w in re.findall(r"[a-z0-9]+(?:[.,][0-9]+)*", plano(titular))
                     if (len(w) >= 3 or w[0].isdigit()) and w not in VACIAS)


def rareza(notas):
    """Cuánto dice cada palabra de un titular: poco si está en muchos («wall», «stree», «millo»), mucho si
    está en pocos («860», «union»). Se cuenta sobre los titulares que se van a comparar; el 50 suaviza
    para que con pocas notas todas pesen casi igual."""
    df = collections.Counter()
    for n in notas:
        df.update(fichas(n["titular"]))
    total = len(notas) + 50
    return lambda w: math.log(total / (df[w] + 1))


def repetida(hoy, antes, peso=None):
    """¿La nota de hoy cuenta otra vez una historia de una edición anterior? Si comparten una cifra («14 %»,
    «$860»), basta el umbral de siempre; si no, tienen que coincidir en la parte `repeticion_sin_cifra`. Así
    el petróleo de cada día («sube», «cae», con su precio) no pasa por repetido."""
    if any(w[0].isdigit() and not re.fullmatch(r"(19|20)\d\d", w) for w in hoy & antes):   # un año no es una cifra
        return misma_historia(hoy, antes, peso)
    comunes = hoy & antes
    if len(comunes) < 3:
        return False
    peso = peso or (lambda w: 1.0)
    suma = lambda fs: sum(peso(w) for w in fs)
    return suma(comunes) >= cfg()["general"]["repeticion_sin_cifra"] * min(suma(hoy), suma(antes))


def etapa(titular):
    """En qué etapa está lo que cuenta un titular ([general] etapas: se pide, se dictamina, se aprueba, se
    firma, se ejecuta); None si no nombra ninguna. Pedir y dictaminar mandan sobre lo que se pide («Gobierno
    pide ratificar…» es un pedido); si no, vale la etapa más avanzada que nombra («Firman el préstamo
    aprobado» es una firma)."""
    t = sin_figuras(titular)
    hay = [i for i, lista in enumerate(cfg()["general"].get("etapas", [])) if cuenta(lista, t)]
    if not hay:
        return None
    return hay[0] if hay[0] < 2 else hay[-1]


def avanza(hoy, antes):
    """¿La historia avanzó de una nota a otra? Las dos nombran una etapa y la de hoy es posterior."""
    return hoy is not None and antes is not None and hoy > antes


def ya_salio(n, antes, peso=None):
    """¿La nota nacional repite una historia que ya fue principal (`antes`: (edición, fichas, peso del medio,
    etapa) de cada una)? Vuelve si la trae un medio que pesa más que el que la dio, o si avanzó de etapa."""
    hoy = etapa(n["titular"])
    mio = peso_de(n["fuente"], n["categoria"])
    return any(repetida(n["_f"], f, peso) and mio <= p and not avanza(hoy, e) for _, f, p, e in antes)


def misma_historia(a, b, peso=None):
    """Dos juegos de fichas son la misma historia si comparten al menos tres y lo que comparten es la
    parte `misma_historia` de lo que dice el titular más corto, con cada palabra pesada por su rareza
    (`peso`, de `rareza()`; sin él, todas pesan igual)."""
    comunes = a & b
    if len(comunes) < 3:
        return False
    peso = peso or (lambda w: 1.0)
    suma = lambda fs: sum(peso(w) for w in fs)
    return suma(comunes) >= cfg()["general"]["misma_historia"] * min(suma(a), suma(b))


def sujetos(titular, conocidos=frozenset()):
    """Los nombres propios de un titular —empresas y personas: «Nvidia», «Huang», «Toyota»—, sin siglas y
    sin lugares ni nombres comunes ([sujetos] comunes). La primera palabra va con mayúscula aunque no sea
    un nombre, y en un titular escrito a la inglesa van todas: esas cuentan solo si están entre los
    `conocidos`, los nombres que otros titulares de la misma subsección dan sin duda."""
    comunes = _comunes()
    limpia = lambda w: plano(w).strip(".'’-")
    palabras = re.findall(r"[^\W\d_][\w&.'’-]*", titular)
    nombre = lambda w: w[0].isupper() and any(c.islower() for c in w) and len(w) >= 3 and limpia(w) not in comunes
    largas = [w for w in palabras[1:] if len(w) >= 4 and limpia(w) not in comunes]
    a_la_inglesa = len(largas) >= 3 and sum(w[0].isupper() for w in largas) > 0.6 * len(largas)
    seguros = frozenset() if a_la_inglesa else frozenset(limpia(w) for w in palabras[1:] if nombre(w))
    return seguros | (frozenset(limpia(w) for w in palabras if nombre(w)) & conocidos)


_COMUNES = None


def _comunes():
    global _COMUNES
    if _COMUNES is None:
        _COMUNES = frozenset(plano(w) for w in cfg()["sujetos"]["comunes"])
    return _COMUNES


def del_modelo(n, modelo):
    """Lo que el modelo dijo de una nota nacional (de `lago/plata/noticias_modelo.csv`): (puntaje, sección),
    o None si no la puntuó. Una nota de un medio salvadoreño que las palabras dejaron en lo internacional
    pasa a lo nacional si el modelo le da sección; si dice que no entra («X»), se queda donde estaba."""
    m = (modelo or {}).get(n["id"])
    if not m or (n["categoria"] not in NACIONALES and m["seccion"] == "X"):
        return None
    return int(m["puntaje"]), m["seccion"]


def priorizar(notas, publicado=None, modelo=None):
    """Pone en cada nota su `puntaje`, su `tema` y su `orden` dentro de (edición, categoría).

    El puntaje sale de las reglas del catálogo (`puntaje()`) o, en la nota nacional que el modelo ya leyó
    (`modelo`, {id: fila de noticias_modelo.csv}), del modelo: su puntaje de 0 a 100 y su sección, que
    manda sobre la de las palabras; la que el modelo deja fuera («X») queda con puntaje 0.

    Principales son las notas que traen algo de lo que se busca (puntaje sobre 0) y cuentan una historia
    por primera vez:
      · de varias notas con la misma historia en una edición, queda la del medio que más pesa;
      · en lo nacional, la historia que ya fue principal en una de las `repeticion_ediciones` ediciones
        anteriores no vuelve («ya salió»), salvo que la traiga un medio que pesa más que todos los que ya la
        dieron, o que avance de etapa (`etapa()`: se pidió y ahora se aprueba);
      · en lo internacional, de un mismo sujeto (una empresa, una persona) no más de `por_sujeto` notas;
      · de medios sin peso, no más de `otras_por_subseccion`, y de un tema, no más de su `maximo`.
    Van primero, por tema y dentro del tema por puntaje; la segunda de un tema pierde `paso_mismo_tema`
    puntos y la tercera el doble, para que las de más puntaje cubran todos los temas. Las demás bajan al
    final con puntaje 0 o menos, y nadie las elige sin mirarlas: en cada subsección, las de puntaje sobre 0
    son las principales y van juntas arriba. Las ediciones se recorren de la más vieja a la más nueva,
    porque lo que fue principal ayer decide qué es repetido hoy."""
    g_ = cfg()["general"]
    peso = rareza(notas)
    por_edicion = {}
    for n in notas:
        m = del_modelo(n, modelo)
        if m is None:
            n["puntaje"] = puntaje(n, publicado)
        elif m[1] == "X":
            n["puntaje"] = 0                                     # el modelo la deja fuera del reporte
        else:
            n["categoria"] = "El Salvador – Fiscales" if m[1] == "F" else "El Salvador – Nacionales"
            n["puntaje"] = max(m[0], 1)
        n["_tema"], n["tema"] = tema(n)
        n["_f"] = fichas(n["titular"])
        por_edicion.setdefault(n["edicion"], []).append(n)
    reciente = lambda n: [-ord(c) for c in n["fecha_hora"]]
    bajan = {n["id"] for n in notas if n["puntaje"] <= 0}        # la que no trae nada de lo que se busca
    salieron = []                                                # (edición, fichas, peso, etapa) de las principales nacionales
    for edicion in sorted(por_edicion):
        dia = dt.date.fromisoformat(edicion)
        antes = [s for s in salieron if 0 < (dia - s[0]).days <= g_["repeticion_ediciones"]]
        ambitos, grupos = {}, {}
        for n in por_edicion[edicion]:
            ambitos.setdefault(n["categoria"] in NACIONALES, []).append(n)
            grupos.setdefault(n["categoria"], []).append(n)
        for nacional, g in ambitos.items():      # la misma historia en otro medio, esté en la subsección que esté
            cabezas = []
            for n in sorted(g, key=lambda n: (n["id"] in bajan, -peso_de(n["fuente"], n["categoria"]), -n["puntaje"],
                                              reciente(n), n["id"])):
                if n["id"] in bajan:
                    continue
                if nacional and ya_salio(n, antes, peso):
                    bajan.add(n["id"])                           # ya salió en una edición anterior
                elif any(misma_historia(n["_f"], c, peso) for c in cabezas):
                    bajan.add(n["id"])
                else:
                    cabezas.append(n["_f"])
        for categoria, g in grupos.items():
            mejores = sorted((n for n in g if n["id"] not in bajan), key=lambda n: (-n["puntaje"], reciente(n), n["id"]))
            otras = [n for n in mejores if peso_de(n["fuente"], categoria) == 0]   # de otras fuentes, solo unas pocas
            bajan.update(n["id"] for n in otras[g_["otras_por_subseccion"]:])
            if categoria not in NACIONALES:                      # de un mismo sujeto, no más de `por_sujeto`
                conocidos = frozenset().union(*(sujetos(n["titular"]) for n in g))
                cuantas = collections.Counter()
                for n in mejores:
                    if n["id"] in bajan:
                        continue
                    s_ = sujetos(n["titular"], conocidos)
                    if any(cuantas[x] >= g_["por_sujeto"] for x in s_):
                        bajan.add(n["id"])
                    else:
                        cuantas.update(s_)
            for i, t in enumerate(temas_de(categoria)):
                suyas = [n for n in mejores if n["_tema"] == i and n["id"] not in bajan]
                if t.get("maximo"):                              # de un tema, no más de su máximo
                    bajan.update(n["id"] for n in suyas[t["maximo"]:])
                    suyas = suyas[:t["maximo"]]
                for k, n in enumerate(suyas):                    # y cada nota más del mismo tema vale menos
                    n["_puesto"] = k
            clave = lambda n: (n["id"] in bajan, n["_tema"], n.get("_puesto", 0), -n["puntaje"], reciente(n), n["id"])
            for lugar, n in enumerate(sorted(g, key=clave), 1):
                n["orden"] = lugar
            for n in g:
                if n["id"] in bajan:
                    n["puntaje"] = min(n["puntaje"], 0)
                elif n["puntaje"] > 0:                           # nunca por debajo de 1: sigue siendo principal
                    n["puntaje"] = max(n["puntaje"] - g_["paso_mismo_tema"] * n.get("_puesto", 0), 1)
                    if categoria in NACIONALES:
                        salieron.append((dia, n["_f"], peso_de(n["fuente"], categoria), etapa(n["titular"])))
    for n in notas:
        n.pop("_puesto", None)
        del n["_tema"], n["_f"]
    return notas


# ------------------------------------------------------------------ texto
def sin_html(x):
    x = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", x or "", flags=re.I)
    x = re.sub(r"<[^>]+>", " ", x)
    return re.sub(r"\s+", " ", html.unescape(html.unescape(x)).replace("\xa0", " ")).strip()


def extracto(x, titular=""):
    x = sin_html(x)
    x = re.sub(r"\s*(La entrada|The post) .{0,200}(se publicó primero en|appeared first on).*$", "", x)
    x = re.sub(r"\s*\[(?:…|\.\.\.|&hellip;)\]\s*$", "…", x)
    if plano(x) == plano(titular):
        return ""
    if len(x) <= LARGO_RESUMEN:
        return x
    corte = x[:LARGO_RESUMEN - 1]
    corte = corte[:corte.rfind(" ")] if " " in corte[-40:] else corte
    return corte.rstrip(" ,;:.") + "…"


def url_limpia(u):
    p = urllib.parse.urlsplit((u or "").strip())
    q = [(k, v) for k, v in urllib.parse.parse_qsl(p.query) if not k.lower().startswith(("utm_", "fbclid", "gclid"))]
    return urllib.parse.urlunsplit((p.scheme, p.netloc, p.path, urllib.parse.urlencode(q), ""))


def fecha_de(x):
    """Una fecha de feed (RFC 822 o ISO 8601) → datetime con zona; None si no se entiende."""
    x = (x or "").strip()
    if not x:
        return None
    try:
        d = email.utils.parsedate_to_datetime(x)
    except (TypeError, ValueError):
        try:
            d = dt.datetime.fromisoformat(x.replace("Z", "+00:00"))
        except ValueError:
            return None
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


def edicion_de(momento):
    """El día de la edición a la que pertenece una nota publicada en `momento` (hora de El Salvador)."""
    corte = cfg()["general"]["hora_de_corte"]
    return (momento.date() + dt.timedelta(days=1 if momento.hour >= corte else 0)).isoformat()


# ------------------------------------------------------------------ red
class Red:
    def __init__(self):
        import requests
        self.s = requests.Session()
        self.s.headers["User-Agent"] = cfg()["general"]["agente"]
        self.pausa, self.ultimo = cfg()["general"]["pausa"], 0.0

    def get(self, url):
        import requests
        for intento in range(2):
            # Google News corta con 503 a quien pide seguido: sus búsquedas van más espaciadas
            pausa = self.pausa * (5 if "news.google.com" in url else 1) * (intento + 1)
            espera = pausa - (time.monotonic() - self.ultimo)
            if espera > 0:
                time.sleep(espera)
            self.ultimo = time.monotonic()
            try:
                r = self.s.get(url, timeout=40)
                if r.status_code == 200:
                    return r
                falla = f"HTTP {r.status_code}"
                if r.status_code < 500 and r.status_code != 429:
                    break
            except requests.RequestException as e:
                falla = type(e).__name__
        raise IOError(falla)


def _txt(nodo, *nombres):
    for n in nombres:
        x = nodo.find(n)
        if x is not None and (x.text or "").strip():
            return x.text.strip()
    return ""


def leer_rss(f, red):
    """Notas crudas de un feed RSS 2.0, RSS 1.0 (RDF) o Atom."""
    raiz = ET.fromstring(red.get(f["url"]).content)
    items = raiz.findall(".//item") or raiz.findall(f".//{RSS1}item") or raiz.findall(f".//{ATOM}entry")
    for it in items:
        enlace = _txt(it, "link", f"{RSS1}link")
        if not enlace:
            for l in it.findall(f"{ATOM}link"):
                if l.get("rel", "alternate") == "alternate":
                    enlace = l.get("href", "")
        fuente = it.find("source")
        yield {"titular": sin_html(_txt(it, "title", f"{RSS1}title", f"{ATOM}title")),
               "url": enlace,
               "fecha": fecha_de(_txt(it, "pubDate", f"{DC}date", f"{ATOM}published", f"{ATOM}updated")),
               "resumen": _txt(it, "description", f"{RSS1}description", f"{ATOM}summary", f"{CONTENT}encoded"),
               "medio": (fuente.text or "").strip() if fuente is not None else ""}


def leer_wp(f, red, desde):
    base = f["url"].rstrip("/") + "/wp-json/wp/v2"
    q = {"per_page": 50, "orderby": "date", "order": "desc", "after": desde.strftime("%Y-%m-%dT%H:%M:%S"),
         "_fields": "id,date_gmt,link,title,excerpt"}
    if f.get("secciones"):
        r = red.get(f"{base}/categories?" + urllib.parse.urlencode(
            {"slug": ",".join(f["secciones"]), "_fields": "id,slug", "per_page": 100}))
        ids = [str(c["id"]) for c in r.json()]
        if len(ids) != len(f["secciones"]):
            raise IOError(f"el sitio ya no tiene las secciones {f['secciones']}")
        q["categories"] = ",".join(ids)
    r = red.get(f"{base}/posts?" + urllib.parse.urlencode(q))
    if "json" not in (r.headers.get("Content-Type") or ""):
        raise IOError("la API no respondió JSON")
    for it in r.json():
        yield {"titular": sin_html(it["title"]["rendered"]), "url": it["link"],
               "fecha": fecha_de(it["date_gmt"] + "+00:00"), "resumen": it.get("excerpt", {}).get("rendered", ""),
               "medio": ""}


def fecha_elmundo(x):
    """«jueves 12, noviembre 2026 - 5:47 p. m.» → datetime en hora de El Salvador; None si no se entiende."""
    m = re.search(r"(\d{1,2}),\s*([a-záéíóú]+)\s+(\d{4})\s*-\s*(\d{1,2}):(\d{2})\s*([ap])", plano(x))
    if not m or m.group(2) not in MESES:
        return None
    hora = int(m.group(4)) % 12 + (12 if m.group(6) == "p" else 0)
    return dt.datetime(int(m.group(3)), MESES.index(m.group(2)) + 1, int(m.group(1)), hora, int(m.group(5)), tzinfo=SV)


def portada_elmundo(pagina):
    """Las notas que lista una sección de diario.elmundo.sv: (url, titular, fecha). El titular sale del
    texto del enlace, no de su atributo `title`: el medio escribe ahí las comillas sin escapar
    (title="… una "agenda pragmática" cuando…"), y el atributo se corta en la primera."""
    out = []
    for art in re.findall(r"<article[\s\S]*?</article>", pagina):
        m = re.search(r'class="article-title">\s*<a\s+href="([^"]+)"[^>]*>([\s\S]*?)</a>', art)
        d = re.search(r'class="article-date">\s*([^<]+?)\s*<', art)
        if m:
            out.append((m.group(1), sin_html(m.group(2)), fecha_elmundo(d.group(1)) if d else None))
    return out


def meta(pagina, nombre):
    """El contenido de una etiqueta <meta> de la cabecera de una página."""
    m = (re.search(r'<meta[^>]+(?:property|name)="' + re.escape(nombre) + r'"[^>]+content="([^"]*)"', pagina)
         or re.search(r'<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="' + re.escape(nombre) + '"', pagina))
    return html.unescape(m.group(1)).strip() if m else ""


def leer_elmundo(f, red, desde, conocidas):
    """Diario El Mundo no tiene feed: se lee la portada de la sección (título, fecha y enlace) y, de
    cada nota que el lago no tiene, su página, solo por el extracto y la fecha que el propio medio
    publica en sus etiquetas <meta>. El texto de la nota no se lee ni se guarda."""
    for pag in range(1, f.get("paginas", 2) + 1):
        lista = portada_elmundo(red.get(f["url"] + (f"?page={pag}" if pag > 1 else "")).text)
        if not lista:
            if pag == 1:
                raise IOError("la portada no lista notas: cambió su forma")
            return
        for url, titular, fecha in lista:
            if fecha is None or fecha < desde:
                continue
            if hashlib.sha1(url_limpia(url).encode("utf-8")).hexdigest()[:12] in conocidas:
                continue
            nota = red.get(url).text
            yield {"titular": titular, "url": url, "fecha": fecha_de(meta(nota, "article:published_time")) or fecha,
                   "resumen": meta(nota, "og:description") or meta(nota, "description"), "medio": ""}
        if all(fecha is not None and fecha < desde for _, _, fecha in lista):
            return


def notas_de(f, red, ahora, conocidas=frozenset()):
    """Las notas de una fuente dentro de la ventana, ya limpias y clasificadas. `conocidas` son los id
    que el lago ya tiene: sirve para no volver a pedir la página de una nota ya guardada."""
    desde = ahora - dt.timedelta(days=cfg()["general"]["dias"])
    if f["metodo"] == "wp_api":
        crudas = leer_wp(f, red, desde.astimezone(dt.timezone.utc))
    elif f["metodo"] == "elmundo":
        crudas = leer_elmundo(f, red, desde, conocidas)
    else:
        crudas = leer_rss(f, red)
    out = []
    for c in crudas:
        if not c["titular"] or not c["url"] or c["fecha"] is None:
            continue
        momento = c["fecha"].astimezone(SV)
        if momento < desde or momento > ahora + dt.timedelta(hours=1):
            continue
        titular, fuente, resumen = c["titular"], f["nombre"], extracto(c["resumen"], c["titular"])
        if f["metodo"] == "gnews":
            # Google News escribe «Titular - Medio» y no da extracto propio del medio
            medio = c["medio"] or titular.rpartition(" - ")[2]
            if medio and titular.endswith(" - " + medio):
                titular = titular[:-len(medio) - 3].strip()
            fuente, resumen = f.get("medio") or (medio + VIA_GOOGLE if medio else "Google News"), ""
        texto = titular + " " + resumen
        if fuera(fuente) or cripto_ajena(texto):
            continue
        if f.get("filtro") and not cuenta("economia", texto):
            continue
        if f.get("exige") and not cumple(f["exige"], texto):
            continue
        url = c["url"] if f["metodo"] == "gnews" else url_limpia(c["url"])
        out.append({"id": hashlib.sha1(url.encode("utf-8")).hexdigest()[:12], "edicion": edicion_de(momento),
                    "fecha_hora": momento.strftime("%Y-%m-%dT%H:%M"), "categoria": clasificar(texto, f["categoria"], titular),
                    "fuente": fuente, "titular": titular, "resumen": resumen, "url": url,
                    "idioma": f.get("idioma", "es")})
        if len(out) >= f.get("maximo", 200):
            break
    return out


# ------------------------------------------------------------------ el lago
def leer_plata():
    p = rutas.PLATA / "noticias.csv"
    if not p.exists():
        return []
    with open(p, encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


# ------------------------------------------------------------------ el modelo
# Cada mañana la sesión programada de Claude lee las notas nacionales que nadie ha puntuado
# (`pendientes`), les da un puntaje de 0 a 100 y una sección con el criterio de
# catalogo/noticias_criterio.md, y los guarda (`puntuar`). Se puntúa cada nota una vez; el puntaje queda
# en lago/plata/noticias_modelo.csv y `priorizar` lo usa en cada corrida. Sin él vale el de las reglas.
COL_MODELO = ["id", "edicion", "puntaje", "seccion", "modelo", "fecha"]
COL_PENDIENTES = ["id", "edicion", "fecha_hora", "fuente", "titular", "resumen", "dato_bcr"]
SECCIONES = {"F", "N", "X"}


def leer_modelo():
    p = rutas.PLATA / "noticias_modelo.csv"
    if not p.exists():
        return {}
    with open(p, encoding="utf-8", newline="") as fh:
        return {r["id"]: r for r in csv.DictReader(fh)}


def medios_nacionales():
    """Los medios de las fuentes salvadoreñas del catálogo: de ellos, el modelo lee también lo que las
    palabras dejaron en lo internacional."""
    return {f.get("medio") or f["nombre"] for f in cfg()["fuente"]
            if f["categoria"].startswith("El Salvador") and (f.get("medio") or f["nombre"]) != "Google News"}


def pendientes(notas, modelo, desde):
    """Las notas de las ediciones desde `desde` que el modelo todavía no puntuó: las nacionales y las de un
    medio salvadoreño. `notas` vienen de `al_dia`, con la categoría de las palabras."""
    medios = medios_nacionales()
    return [n for n in notas if n["edicion"] >= desde and n["id"] not in modelo
            and (n["categoria"] in NACIONALES or medio_de(n["fuente"]) in medios)]


def leer_puntajes(texto, validos):
    """Las líneas «id,puntaje,sección» que escribió el modelo → ({id: (puntaje, sección)}, [errores]).
    Se saltan el encabezado, las líneas vacías y las cercas de código; un id que no está en `validos`, un
    puntaje fuera de 0–100 o una sección que no es F, N o X es un error."""
    out, errores = {}, []
    for k, linea in enumerate(texto.splitlines(), 1):
        linea = linea.strip().lstrip("\ufeff")
        if not linea or linea.startswith("```") or linea.lower().replace(" ", "").startswith("id,"):
            continue
        partes = [x.strip() for x in linea.split(",")]
        if len(partes) != 3:
            errores.append(f"línea {k}: no es «id,puntaje,sección»: {linea[:60]}")
        elif partes[0] not in validos:
            errores.append(f"línea {k}: {partes[0]} no es una nota pendiente")
        elif not re.fullmatch(r"\d{1,3}", partes[1]) or int(partes[1]) > 100:
            errores.append(f"línea {k}: puntaje {partes[1]!r} fuera de 0–100")
        elif partes[2].upper() not in SECCIONES:
            errores.append(f"línea {k}: sección {partes[2]!r} no es F, N ni X")
        else:
            out[partes[0]] = (int(partes[1]), partes[2].upper())
    return out, errores


def _desde(ahora, dias):
    return edicion_de(ahora - dt.timedelta(days=dias))


def cmd_pendientes(destino=None, desde=None, ahora=None):
    """Escribe las notas pendientes de puntuar (o las muestra) y dice cuántas son."""
    ahora = ahora or dt.datetime.now(SV)
    desde = desde or _desde(ahora, cfg()["general"]["dias_modelo"])
    notas = al_dia(leer_plata())
    publicado = publicaciones()
    filas = sorted(pendientes(notas, leer_modelo(), desde), key=lambda n: (n["edicion"], n["fecha_hora"], n["id"]))
    for n in filas:
        n["dato_bcr"] = "sí" if dato_reciente(n, publicado) else ""
    texto = texto_csv(COL_PENDIENTES, filas)
    if destino:
        Path(destino).write_text(texto, encoding="utf-8", newline="")
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdout.write(texto)
    print(f"noticias: {len(filas)} notas pendientes de puntuar, ediciones desde {desde}", file=sys.stderr)
    return 0


def cmd_puntuar(archivo, nombre_modelo, desde=None, ahora=None):
    """Guarda en lago/plata/noticias_modelo.csv los puntajes del modelo y vuelve a priorizar la base. Si
    alguna línea está mal no se guarda nada: el modelo tiene que volver a escribirla."""
    ahora = ahora or dt.datetime.now(SV)
    desde = desde or _desde(ahora, cfg()["general"]["dias_modelo"])
    notas = al_dia(leer_plata())
    modelo = leer_modelo()
    validos = {n["id"]: n for n in pendientes(notas, modelo, desde)}
    nuevos, errores = leer_puntajes(Path(archivo).read_text(encoding="utf-8"), validos)
    if errores:
        print("noticias: no se guardó ningún puntaje:\n  " + "\n  ".join(errores[:20]), file=sys.stderr)
        return 1
    if not nuevos:
        print("noticias: el archivo no trae puntajes", file=sys.stderr)
        return 1
    fecha = ahora.strftime("%Y-%m-%dT%H:%M")
    for i, (p, s) in nuevos.items():
        modelo[i] = {"id": i, "edicion": validos[i]["edicion"], "puntaje": p, "seccion": s, "modelo": nombre_modelo,
                     "fecha": fecha}
    base = {n["id"] for n in notas}
    filas = sorted((r for r in modelo.values() if r["id"] in base), key=lambda r: (r["edicion"], r["id"]))
    (rutas.PLATA / "noticias_modelo.csv").write_text(texto_csv(COL_MODELO, filas), encoding="utf-8", newline="")
    faltan = len(validos) - len(nuevos)
    cuenta_s = collections.Counter(s for _, s in nuevos.values())
    print(f"noticias: {len(nuevos)} notas puntuadas por {nombre_modelo} (F {cuenta_s['F']}, N {cuenta_s['N']}, "
          f"X {cuenta_s['X']})" + (f"; {faltan} quedan sin puntaje y valen las reglas" if faltan else ""))
    return traer(sin_red=True, ahora=ahora)


def _salio_de(n, f):
    """¿Esta nota guardada salió de esa fuente? Se sabe por su dirección, donde va la sección del diario."""
    if f["metodo"] == "elmundo":
        return n["url"].startswith(f["url"].rstrip("/") + "/")
    if f["metodo"] == "wp_api":
        return n["url"].startswith(f["url"]) and any(f"/{s}/" in n["url"] for s in f.get("secciones", []))
    return False


def al_dia(notas):
    """La base, puesta al día con el catálogo de hoy: se va la nota de un medio que ya no entra, la de
    una criptomoneda que no interesa y la que su sección ya no admitiría (su `exige`), y cada una vuelve
    a repartirse en su categoría. Así una regla que se afina vale también para lo ya guardado, igual que
    el puntaje. De una nota cuya fuente no se reconoce por la dirección, la categoría que tiene hace de
    categoría de la fuente: sin cambios en las listas, queda donde estaba."""
    con_seccion = [f for f in cfg()["fuente"] if f["metodo"] in ("elmundo", "wp_api")]
    out = []
    for n in notas:
        texto = n["titular"] + " " + n["resumen"]
        if fuera(n["fuente"]) or cripto_ajena(texto):
            continue
        f = next((f for f in con_seccion if _salio_de(n, f)), None)
        if f and f.get("exige") and not cumple(f["exige"], texto):
            continue
        n["categoria"] = clasificar(texto, f["categoria"] if f else n["categoria"], n["titular"])
        out.append(n)
    return out


def clave_titular(n):
    return re.sub(r"[^a-z0-9]+", "", plano(n["titular"]))[:90]


def orden_edicion(n):
    """Dentro de una edición: por categoría y, en cada una, por su `orden` (una base anterior a esa
    columna se ordena por puntaje)."""
    return (CATEGORIAS.index(n["categoria"]), int(n.get("orden") or 10 ** 6), -int(n.get("puntaje") or 0),
            [-ord(c) for c in n["fecha_hora"]])


def orden(n):
    return (n["edicion"],) + orden_edicion(n) + (n["id"],)


def texto_csv(cols, filas):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=cols, lineterminator="\n", extrasaction="ignore")
    w.writeheader()
    w.writerows(filas)
    return buf.getvalue()


def escribir_ediciones(notas, ahora):
    """lago/oro/noticias/<día>.csv de cada edición ya cerrada; las viejas se retiran."""
    carpeta = rutas.ORO / "noticias"
    carpeta.mkdir(parents=True, exist_ok=True)
    cerrada = edicion_de(ahora - dt.timedelta(days=1))          # la última cuyo corte ya pasó
    por = {}
    for n in notas:
        if n["edicion"] <= cerrada:
            por.setdefault(n["edicion"], []).append(n)
    for ed, filas in por.items():
        filas.sort(key=orden_edicion)
        texto = texto_csv(COL_EDICION, filas)
        p = carpeta / f"{ed}.csv"
        if not p.exists() or p.read_text(encoding="utf-8") != texto:
            p.write_text(texto, encoding="utf-8", newline="")
    for p in carpeta.glob("*.csv"):
        if p.stem not in por:
            p.unlink()
    return cerrada, por


def traer(seco=False, ahora=None, sin_red=False):
    global LARGO_RESUMEN
    LARGO_RESUMEN = cfg()["general"]["largo_resumen"]
    ahora = ahora or dt.datetime.now(SV)
    limite = (ahora.date() - dt.timedelta(days=cfg()["general"]["conservar_dias"])).isoformat()
    previas = al_dia([n for n in leer_plata() if n["edicion"] >= limite])
    red, nuevas, estado = None if sin_red else Red(), [], []
    for f in [] if sin_red else cfg()["fuente"]:
        try:
            ns = notas_de(f, red, ahora, frozenset(n["id"] for n in previas))
            nuevas += ns
            estado.append((f["clave"], len(ns), ""))
        except (IOError, ET.ParseError, KeyError, ValueError) as e:
            estado.append((f["clave"], 0, f"{'opcional, ' if f.get('opcional') else ''}no respondió: {e}"))
    for clave, n, falla in estado:
        print(f"  {clave:<20} {n:>4} notas{'  — ' + falla if falla else ''}")
    if not nuevas and not sin_red:
        print("noticias: ninguna fuente entregó notas")
        return 1
    ids = {n["id"] for n in previas}
    titulares = {(n["edicion"], clave_titular(n)) for n in previas}
    agregadas = []
    for n in nuevas:                                   # el orden del catálogo decide cuál queda de dos iguales
        k = clave_titular(n)
        if n["id"] in ids or any((e, k) in titulares for e in _vecinas(n["edicion"])):
            continue
        ids.add(n["id"])
        titulares.add((n["edicion"], k))
        agregadas.append(n)
    todas = priorizar(previas + agregadas, publicaciones(), leer_modelo())   # puntaje, tema y orden, de nuevo para todas
    todas.sort(key=orden)
    por_cat = {c: sum(1 for n in agregadas if n["categoria"] == c) for c in CATEGORIAS}
    print(f"noticias: {len(agregadas)} nuevas de {len(nuevas)} leídas — " + " · ".join(f"{c}: {v}" for c, v in por_cat.items()))
    fallidas = [c for c, _, falla in estado if falla and "opcional" not in falla]
    if seco:
        for c in CATEGORIAS:
            print(f"\n{c}")
            for n in sorted((n for n in agregadas if n["categoria"] == c), key=orden)[:10]:
                print(f"   {n['puntaje']:>3}  {n['edicion'][5:]} {n['orden']:>3}  {n['tema'][:16]:<16} {medio_de(n['fuente'])[:20]:<20} {n['titular'][:80]}")
        return 0
    rutas.PLATA.mkdir(parents=True, exist_ok=True)
    (rutas.PLATA / "noticias.csv").write_text(texto_csv(COLUMNAS, todas), encoding="utf-8", newline="")
    cerrada, por = escribir_ediciones(todas, ahora)
    print(f"  lago/plata/noticias.csv: {len(todas)} notas; última edición cerrada, {cerrada}: {len(por.get(cerrada, []))} notas")
    if len(fallidas) > len(cfg()["fuente"]) // 2:
        print(f"noticias: fallaron {len(fallidas)} fuentes: {', '.join(fallidas)}")
        return 1
    return 0


def _vecinas(ed):
    d = dt.date.fromisoformat(ed)
    return [(d + dt.timedelta(days=k)).isoformat() for k in (-1, 0, 1)]


# ------------------------------------------------------------------ Excel
def excel(notas, destino, titulo):
    """Un libro con la hoja «Todas» y una por categoría."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    wb = Workbook()
    cab = ["Fecha y hora", "Categoría", "Fuente", "Titular", "Resumen", "Enlace", "Tema"]
    anchos = [17, 30, 28, 70, 90, 50, 28]
    hojas = [("Todas", notas)] + [(c.replace(" – ", " - ")[:31], [n for n in notas if n["categoria"] == c]) for c in CATEGORIAS]
    for i, (nombre, filas) in enumerate(hojas):
        ws = wb.active if i == 0 else wb.create_sheet()
        ws.title = nombre
        ws.append([titulo])
        ws["A1"].font = Font(bold=True, size=13)
        ws.append(cab)
        for c in ws[2]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="1F3A5F")
        for n in filas:
            ws.append([n["fecha_hora"].replace("T", " "), n["categoria"], n["fuente"], n["titular"], n["resumen"], n["url"],
                       n.get("tema") or ""])
            celda = ws.cell(row=ws.max_row, column=6)
            celda.hyperlink, celda.font = n["url"], Font(color="1155CC", underline="single")
            for col in (4, 5):
                ws.cell(row=ws.max_row, column=col).alignment = Alignment(wrap_text=True, vertical="top")
        for j, a in enumerate(anchos):
            ws.column_dimensions["ABCDEFG"[j]].width = a
        ws.freeze_panes = "A3"
        ws.auto_filter.ref = f"A2:G{max(ws.max_row, 2)}"
    Path(destino).parent.mkdir(parents=True, exist_ok=True)
    wb.save(destino)


def ediciones():
    por = {}
    for n in leer_plata():
        por.setdefault(n["edicion"], []).append(n)
    for filas in por.values():
        filas.sort(key=orden_edicion)
    return por


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("orden", nargs="?", choices=["excel", "pendientes", "puntuar"])
    ap.add_argument("archivo", nargs="?", help="puntuar: el archivo con las líneas id,puntaje,sección")
    ap.add_argument("--seco", action="store_true")
    ap.add_argument("--sin-red", action="store_true")
    ap.add_argument("--edicion")
    ap.add_argument("--destino")
    ap.add_argument("--desde", help="pendientes y puntuar: la primera edición (por omisión, las de los últimos `dias_modelo`)")
    ap.add_argument("--modelo", help="puntuar: el modelo que puntuó, como se anota en noticias_modelo.csv")
    a = ap.parse_args()
    if a.orden == "pendientes":
        sys.exit(cmd_pendientes(a.destino, a.desde))
    if a.orden == "puntuar":
        if not a.archivo or not a.modelo:
            ap.error("puntuar pide el archivo y --modelo")
        sys.exit(cmd_puntuar(a.archivo, a.modelo, a.desde))
    if a.orden == "excel":
        por = ediciones()
        cerradas = sorted(p.stem for p in (rutas.ORO / "noticias").glob("*.csv"))
        ed = a.edicion or (cerradas[-1] if cerradas else max(por))
        if ed not in por:
            raise SystemExit(f"no hay edición {ed}; están {', '.join(sorted(por)[-5:])}")
        destino = a.destino or f"noticias_{ed}.xlsx"
        excel(por[ed], destino, f"Resumen de noticias · edición del {ed}")
        print(f"  {destino}: {len(por[ed])} notas")
        return
    sys.exit(traer(seco=a.seco, sin_red=a.sin_red))


if __name__ == "__main__":
    main()
