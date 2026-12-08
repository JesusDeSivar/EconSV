# CLAUDE.md

Guidance for Claude Code when working in this repository. The README (Spanish) explains what the
project is and how it is laid out; this file holds what an agent needs that the README does not say.

## This repository is public

Everything committed here is visible to anyone. So:

- **Nothing from a private repository comes in here** — no code, no data files, no analysis, no
  graphic identity. The owner allowed exactly two things to be carried over from his private fiscal
  repo: the addresses of public sources, and the bronce/plata/oro idea. Do not widen that.
- **News is headline, excerpt and link only**, as each outlet publishes them in its own feed. Never
  store or republish article text. `largo_resumen` caps the excerpt; `verificar.py` enforces it.
- **No secrets, no personal data.** Requests to outside services use a generic User-Agent; do not put
  the owner's name, e-mail or the repo name in headers or URLs.

## Rules that hold for every figure

- **One account.** Every figure is the BCR's or is computed only from BCR figures. Do not add a second
  publisher into a calculation; if a second source is ever added, it gets its own files and its own
  charts, and the site says which is which.
- **Edit the scripts, never the CSVs.** `lago/bronce/` is what the publisher served; `plata` is rebuilt
  from bronce by `plata.py`, `oro` from plata by `oro.py`. `--check` on each says whether it is stale.
- **The gate must pass** (`python tuberias/verificar.py`) before anything is committed to `lago/`.
  A failing identity is information: look at the periods it names before touching the tolerance.
  Two published misprints in the reserves table are pinned in `FIJADAS`; if the BCR fixes them the
  gate will say so, and the pin is removed.
- **A series that arrives with fewer figures than before is not written.** `--aceptar-menos` exists
  for the case where the BCR really rebuilt a table; use it only after looking.
- **Variable ids are the keys.** `catalogo/indicadores.toml` names each variable by its portal id plus
  the label it must carry (`rotulo`); `oro.py` fails if the label no longer matches.

## How the BCR portal is read (`tuberias/bcr.py`)

Learned the hard way on 2026-11-12; re-check before changing the reader.

- `estadisticas.bcr.gob.sv` is a Livewire v2 app. GET the series page (cookie, CSRF token, the
  component's `wire:initial-data`), then POST to `/livewire/message/vista-serie` with the component
  state and the updates. No browser is needed.
- A series comes in one of two shapes. **`grafica`**: the server returns `graficaPredefinida` (one
  array per variable) and `fechas_unicas`; select every variable with `filtroVariables` +
  `filtrarVariablesGraficasPredefinidas`, then set the range and call `filtrar`. **`tabla`** (IPC, ISI,
  IPP): no chart data; set `vars` and the range, call `filtrar`, read the HTML table.
- In `grafica` shape **the HTML table is scrambled**: its cells run period by period, in arbitrary
  order inside each period, not row by row. It is only good as a cross-check (same multiset of figures
  per period), and to tell an empty cell (`''`) from a real zero — the chart sends 0 for both.
  Sentinels in the chart: −3000000 = ND, −6000000 = C (confidential).
- The server answers **500/502 to large responses**: ask by windows of years (4 for monthly, 10 for
  quarterly) and by batches of 30 variables. It also answers 500 to some ranges depending on what the
  same page asked before; `Consulta` retries once on a fresh page.
- Period fields: `nInicio`/`nFin` take unpadded numbers (`"1"`, not `"01"`) for quarterly series.
- The release calendar is a plain JSON API: `/api/calendario-api?lang=es&start=&end=`. The BCR
  announces one title per family of tables (see the comment in `catalogo/series.toml`).
- `www.bcr.gob.sv` (the news feed) sits behind a firewall that sometimes answers «Request Rejected»
  with HTTP 200. That source is optional.

## Where the BCR can be read from

**GitHub-hosted runners get HTTP 403 from `estadisticas.bcr.gob.sv`** — the calendar API and every
series page (two `alcance.yml` runs, 2026-11-12). Claude Code cloud sessions get 200. So the BCR chain
cannot run on `ubuntu-latest`: `datos.yml` only schedules itself when the repo variable `RUNNER_DATOS`
names a self-hosted runner, and otherwise the chain (`python tuberias/actualizar.py`) is run from a
machine that reaches the portal and pushed. Do not route around the block with proxies or disguised
headers. News feeds answer GitHub's runners normally. Run `alcance.yml` before assuming this changed.

## The scheduled BCR update (a Claude Code cloud task)

Because GitHub's runners are blocked, the owner chose on 2026-11-12 to fetch the BCR from a scheduled
Claude Code cloud task: every day at 16:10 El Salvador time a fresh session runs the chain. He
explicitly authorised that task to push **data commits under `lago/`** to `main` — that and nothing
else. If you are that session:

1. Start from the tip of `main`: `git fetch origin main && git checkout -B datos-bcr origin/main`.
2. Check write access once, before the work: `git push --dry-run origin HEAD:main` changes nothing and
   says whether this session may push. Quote its answer in the summary. On 2026-11-13 the task's
   sessions started with no repository attached (they clone because the repo is public), so a refusal
   here means the owner still has to give the task access to the repository.
3. `python -m pip install -r requirements.txt` (not bare `pip`: in that environment `pip` installs for
   another Python than `python`), then `python tuberias/actualizar.py` (on Sundays
   `python tuberias/actualizar.py --todo`, which refetches all 18 series to catch revisions).
4. Read its exit code. **0**: everything due arrived and the gate passed. **2**: the gate passed but
   the calendar or a series did not answer — keep what did arrive and say which did not. **Anything
   else**: the gate failed — commit nothing, and report the failing check.
5. If the gate passed and `git status --short lago` shows changes: `git add lago`,
   `git commit -m "Datos del BCR: <series that changed>"`, `git pull --rebase origin main`,
   `git push origin HEAD:main`. If nothing changed, push nothing. GitHub publishes the site when
   `lago/` changes on `main`.
6. In that run never edit code, catalogue, tests or workflows; never use `--aceptar-menos`; never
   work around a block or a 403. If the reader needs a fix because the BCR changed its portal, stop and
   say what broke and where — the owner decides.
7. End with a short summary in Spanish: what the dry-run answered, what was due, what arrived (series and period), how many
   revisions were logged in `lago/plata/revisiones.csv`, and what is still pending.

## What reads the gold layer from outside

`lago/oro/indicadores.csv` and `lago/oro/indicadores_catalogo.csv` are read straight from `main`
(through raw.githubusercontent.com) by two Apps Scripts that people keep pasted in their own Google
projects: `integraciones/google_sheets/EconSV.gs` and `integraciones/gmail/Resumen.gs`. So the column
names of those two files, of `lago/plata/calendario.csv` and of `lago/oro/noticias/<day>.csv` are a
contract: add columns at the end if you must, never rename or reorder them without changing both
scripts and saying so. `node pruebas/prueba_sheets.js` and `node pruebas/prueba_gmail.js` run them
against the lake in the repo with strict stand-ins for Google. Text that comes from outside (headlines,
names) must land in columns set to plain text before writing, so nothing fetched can run as a formula.

The Gmail script (the morning email at 7:15, the «Hoy» web app, a button that leaves the report as a
Gmail draft) also names keys: `CIFRAS` maps each BCR series to the indicator, line and view of its
card on the site's front page (`portada = true`), and `NOMBRES` names each calendar series. If the
catalogue renames one, `prueba_gmail.js` says which. Like the site, it takes the notes' order from
`puntaje` and `orden` and does not re-derive it. It logs which notes the draft proposed and which the
owner kept to a sheet in the owner's own Drive: that log never comes into this repository.

## The news taste: which notes enter, and in what order

The owner dictated this on 2026-11-13 and then sent the news he chose for his reports of 13, 16, 17 and
18 November; where the two disagree, the catalogue follows what he chose. It lives in
`catalogo/noticias_fuentes.toml`, and his headlines are pinned in `pruebas/test_noticias.py`
(`SusReportes`). Change the catalogue against those tests, never around them. To measure a change, his
picks of those days can be compared with what the system would mark (top `puntaje` in each subsection
between 9:00 of one report and 9:00 of the next): on 2026-11-19 it went from 20 to 32 of his 52 national
notes.

- **Sources.** `[medios] fuera` is his list of outlets that never enter, whatever feed brings them
  (most came through Google News). `[pesos]`: abroad, Bloomberg Línea first (his words); at home, what he
  actually picks — Diario El Mundo, then El Diario de Hoy and La Prensa Gráfica, then elEconomista.net
  and Diario El Salvador, which publishes the most and he uses the least. An
  outlet not in `[pesos]` is «otra fuente»: only `otras_por_subseccion` of its notes stay among the
  main ones of a subsection, so a new outlet turning up in Google News cannot fill it.
- **Crypto.** Bitcoin, stablecoins and exchanges only; a note about another coin is dropped. The
  bitcoin *price* goes to «El Salvador – Nacionales» from any source, one per edition.
- **Fiscales is a rule, not a word.** `fiscales` in `[reglas]`: something fiscal, a public-investment
  project, a public actor next to money, or an international agreement being approved.
  For investment, whoever executes it counts alone (`ejecutor`: MOP, FOVIAL, DOM, the ports and CEPA,
  ANDA), but whoever funds it
  (`financiador`: BCIE, BID, cooperations) only next to money (`financiamiento`) — «el BCIE acompaña un
  foro» is not fiscal, «el BCIE aprueba US$42 millones» is.
  The headline rules: one loose fiscal word in the excerpt is not enough. One word alone lets in road
  closures and rescued dogs; too strict a rule throws out what he does include — his 11 November
  report carried the visa-exemption agreement with Kuwait under Fiscales.
- **Order inside the two national subsections** (`[[tema]]`, in file order). Fiscales: public debt,
  budget, other fiscal matters. Nacionales: fuel and oil (when it is the subject of the headline — he
  dictated it first in Fiscales, but his reports open Económicas with it), real sector, external sector,
  monetary and financial, tourism, agriculture, then «otros» — bitcoin price, economic research, private
  companies. A note that picks up a series the BCR has just released (`[[dato_bcr]]`, read from the
  calendar) or simply cites the BCR gets a bonus. There is no penalty for several notes of one theme:
  on 13 November he took four on agriculture.
- **One story, one note.** The same story in several outlets counts once, in the heaviest outlet.
  Headlines are compared word by word with each word weighted by how rare it is in the base («wall
  street» is in a hundred headlines, «$860 millones» in two). At home, a story that was a main note in
  one of the previous `repeticion_ediciones` editions does not come back; without a shared figure they
  must overlap more (`repeticion_sin_cifra`), so the daily oil price is not a repeat. It does come back
  when a heavier outlet than every one that already ran it carries it, or when it advances a stage
  (`etapas`: asked, reported out of committee, approved, signed, carried out — «ingresa a la Asamblea un
  préstamo» and then «diputados aprueban el préstamo» are two stories). Abroad, one
  company or person gets at most `por_sujeto` main notes (the 18 November US section was eight Nvidia).
- **What is from here though it names another country.** In a Salvadoran outlet (`ancla_sv`): Central
  America (the region the country is compared with), remittances (they come from the US), places of the
  country the outlet does not tag with «El Salvador», and a funder putting money in («la Unión Europea
  financiará…», «crédito del Fondo OPEP»: the funder's name is not a region). A note about one other
  country or about Latin America as a whole stays international.
- **Other sources weigh little.** An outlet with no weight scores half and only `otras_por_subseccion`
  of its notes stay main. The multilaterals' own sites (BCIE, BID…) weigh 1: they are the primary source.
- **National noise** (`evita_nacional`, national categories only): traffic notices, raffles,
  graduations, trainings. Not company anniversaries or prizes, and not headlines that ask a question or
  say «conozca»: he picked «Geocimtec celebra 25 años», «Opamss reconoce…» and «Conozca plazos… de la
  amnistía fiscal». Only how-to guides are penalised as service notes at home.

`noticias.priorizar` turns all of that into three columns, recomputed for the whole base on every run
(so a rule change reaches the editions already stored; look at what `noticias.al_dia` would drop before
committing): `puntaje` says which notes deserve to be picked (0 or less: a repeated story, an extra
note from another source, or nothing of what is sought), `tema` names the theme, and `orden` is the
note's place in its subsection — main notes first, theme by theme. The site and the Sheets script sort
by `orden`; nothing else should re-derive the order. `tema` and `orden` were added at the end of the
news files, as the column contract requires.

**The model pass (since 2026-12-08).** Keyword rules read words, not notes. On 2026-12-08 Claude models
scoring blind from his stated taste (no picks shown) put clearly more of his national picks at the top
of each subsection than the rules did, out of sample (20 Nov–7 Dec). So the 7:05 task, which is already
a Claude session and needs no API key, also scores the national notes: `noticias.py pendientes` lists
the national notes, and those of Salvadoran outlets the words filed abroad, of the last `dias_modelo`
editions that have no score yet; the session scores each one against `catalogo/noticias_criterio.md`
(0–100 and a section: F, N, or X for «not in the national part»), and `noticias.py puntuar` checks
the lines, stores them in `lago/plata/noticias_modelo.csv` (one row per note, kept as long as the note)
and re-prioritises the base. In `priorizar` a stored score replaces the rules' `puntaje` and its section
replaces the words' category; X leaves a national note with puntaje 0 and an international one where the
words put it. Everything structural stays the code's: one story one note, the repetition rule, other
sources, `maximo`, themes and `orden`. A note without a score keeps the rules, so a day the task does not
run, or the GitHub fallback, still publishes. `noticias_criterio.md` repeats the catalogue in prose:
change both together, and never put his picks in it. The scores are public data like the rest of the
lake; his reports are not (see «This repository is public»).

elEconomista.net and laprensagrafica.com answer automated readers with an AWS WAF challenge (HTTP 202,
empty body) and a closed robots.txt. That is a block and is not worked around: their headlines come
through Google News `site:` searches, headline and link only.

## The scheduled news run (a Claude Code cloud task)

Because GitHub fires `noticias.yml` 5 to 9 hours late, the task «EconSV: noticias 7:05 AM» (created
2026-11-19, approved in the plan of 2026-11-13) publishes the edition at 7:05 El Salvador time: it runs
`python tuberias/noticias.py`, scores the pending national notes (the model pass above: `pendientes`,
its own reading against `catalogo/noticias_criterio.md`, `puntuar --modelo <its model id>`), runs
`verificar.py` and pushes only `lago/plata/noticias.csv`, `lago/plata/noticias_modelo.csv` and
`lago/oro/noticias/`. If `puntuar` refuses the lines it says which; the session fixes them and tries
again, and if it cannot, the edition goes out with the rules. Its prompt is self-contained. Like the BCR
task, it can only push if the owner has attached the repository to it. The GitHub slots remain as a
fallback and end at once when the day's edition is already there; they do not score.

## Schedules

GitHub cron is UTC and El Salvador is UTC−6 all year (no daylight saving): 7:07 AM = `7 13 * * *`.
**GitHub does not keep the hour of a cron.** On 2026-11-13 the 7:15 news run never fired, and the only
scheduled run this repository had seen (`datos.yml`) arrived 4 h 26 min late. So `noticias.yml` has
four slots (7:07, 7:37, 8:17, 10:17) and a first step that ends the run when the day's edition is
already stored; a manual dispatch always runs. If the morning edition is missing, look at Actions for
a `schedule` run before looking for a bug: there may be none. Claude scheduled tasks do fire on time.
Scheduled workflows only run from the default branch. A push made with `GITHUB_TOKEN` does not trigger
other workflows, which is why `datos.yml` and `noticias.yml` call `pages.yml` directly.

## The site

`sitio/` is static, with no external libraries or requests: `app.js` draws SVG itself. Colours live in
`estilo.css` as roles (light and dark); the JS writes no hex. A time chart carries one or two lines;
more categories than that is a `ranking`. Every chart has a table view and a CSV, a tooltip that also
works from the keyboard, and data strings enter the DOM with `textContent`. After changing the site,
run `python tuberias/sitio.py`, serve `sitio/` and look at it in a browser at desktop and phone width,
in both colour schemes, before calling it done. `sitio/datos/` is built, not committed.

**Pages must publish from «GitHub Actions», not «Deploy from a branch».** On 2026-11-13 the setting was
on the branch: every push to `main` (the news bot's included) started GitHub's own «pages build and
deployment» next to `pages.yml`, it finished last, and the public site showed the README rendered by
Jekyll instead of the dashboard. If the site shows the README, that is the cause: the owner changes
Settings → Pages → Source, and until then running `pages.yml` by hand (Actions → Sitio) puts the
dashboard back until the next push. After any push to `main`, look at the live site, not only at the run.

## Git

Develop on a branch and open a pull request only when asked. The news workflow commits to `main` as
`github-actions[bot]` every morning and the scheduled BCR task pushes there in the afternoon, so
`git pull --rebase` before pushing to `main`.

## Open checks for the next development session

Left on 2026-12-08, when the model pass went live. This is for a development session, not for the
scheduled tasks: they follow their own prompts. Delete each item once it is settled.

1. **The next few mornings.** The first scored run (2026-12-08) went through: 111 notes of three
   editions scored at the first try, gate 21 of 21, pushed. From now on each run should score only
   that day's new notes (a few dozen), not the whole window again. If a day's run did not score, its
   edition went out with the rules: see why in its log. The owner judges the order against his own reports; his picks never come into this repository.
2. **Open idea: an «international» section.** Today `X` means «not in the national part», and a note
   the words filed as national stays national with puntaje 0 (a World Bank global-poverty note from a
   Salvadoran outlet ends under Fiscales' «Más notas»). A fourth code, I, could move it abroad. Careful:
   the gate fails if a note that names El Salvador lands in an international category.
3. **The Gmail app has not run inside Google yet** (2026-12-08: built and tested only with
   `prueba_gmail.js` and a browser). Once the owner installs it, check that the 7:15 email arrives
   once, that «Crear borrador en Gmail» leaves a draft that Gmail renders well, and that the private
   sheet fills.
4. **Running the gate on Windows.** `verificar.py` decodes its child processes with the locale code
   page and crashes on UTF-8 output unless run with `PYTHONUTF8=1`; it also needs `requests` and, in a
   fresh virtualenv, `tzdata`. GitHub's Linux runners and the cloud tasks are not affected.
