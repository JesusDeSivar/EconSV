# EconSV en Gmail: el resumen de la mañana

Un proyecto de Google Apps Script, solo para ti, que convierte la edición de cada mañana en tres
cosas:

- **Un correo hacia las 7:15** (hora de El Salvador). Trae lo que publicó el BCR desde el correo
  anterior, lo que viene en su calendario y las primeras notas de tu reporte. Incluye el enlace a la
  página.
- **La página «Hoy»**, una aplicación web que solo abre tu cuenta. Muestra cada dato nuevo del BCR en
  una tarjeta con su gráfica y lo que dicen las noticias, y debajo el borrador de tu reporte. Ese
  borrador lleva las notas de mayor puntaje de cada sección, en el orden de la edición. Desmarcas las
  que no van y marcas las que faltan.
- **«Crear borrador en Gmail»**. El reporte, con las notas que dejaste marcadas, queda como borrador
  en tu Gmail para que lo revises y lo envíes tú. El script nunca envía el reporte por su cuenta.

Cada vez que creas un borrador, el script anota en una hoja de cálculo de tu Drive,
**«EconSV — mis elecciones»**, qué notas propuso y cuáles dejaste. Esa hoja es tuya: nada de ella
vuelve a este repositorio, que es público.

El script **lee** los CSV públicos del lago (rama `main`, a través de raw.githubusercontent.com) y
**escribe** solo en tu Gmail y en esa hoja. No necesita claves.

## Instalarlo (una vez, unos cinco minutos)

1. Abre [script.google.com](https://script.google.com) y crea un **proyecto nuevo**. Ponle un nombre,
   por ejemplo «EconSV · Hoy».
2. **El manifiesto.** Entra a *Configuración del proyecto* (el engranaje) y marca *Mostrar el archivo
   de manifiesto «appsscript.json» en el editor*. Vuelve al editor y reemplaza el contenido de
   `appsscript.json` por el de [`appsscript.json`](appsscript.json). Así quedan:
   - la zona horaria de El Salvador;
   - el servicio avanzado de Gmail, que es el que crea borradores;
   - la aplicación web, que solo abres tú;
   - los permisos, en el mínimo que el script necesita.
3. **El código.** Reemplaza lo que haya en `Código.gs` por el contenido completo de
   [`Resumen.gs`](Resumen.gs). Puedes renombrar el archivo a `Resumen`.
4. **La página.** Crea un archivo HTML con *+ → HTML* y nómbralo exactamente `Pagina`, sin tilde y sin
   `.html`, porque el script lo busca por ese nombre. Pega el contenido de [`Pagina.html`](Pagina.html)
   y guarda.
5. **Los permisos y el correo diario.** En la lista de funciones de arriba elige `instalar` y pulsa
   *Ejecutar*. Google te pedirá permiso. Como el script es tuyo y Google no lo ha revisado, verás
   «Google no ha verificado esta aplicación»: entra a *Configuración avanzada → Ir a (nombre del
   proyecto) → Permitir*. Desde ese momento el correo sale todos los días.
6. **La página.** Entra a *Implementar → Nueva implementación*, elige el tipo *Aplicación web* y
   configúrala así:
   - *Ejecutar como*: **Yo**.
   - *Quién tiene acceso*: **Solo yo**.

   Copia la URL que termina en `/exec` y guárdala en tus favoritos. Es la misma que trae cada correo.
7. Opcional: ejecuta `probarCorreo` para recibir ahora mismo el correo de hoy.

### Cuando el script cambie en el repositorio

Pega otra vez los archivos que cambiaron. Luego entra a *Implementar → Gestionar implementaciones*,
pulsa el lápiz, elige *Versión: nueva* e *Implementar*. La URL `/exec` sirve la versión implementada,
no la que está en el editor, así que sin este paso la página sigue igual. La URL no cambia. El correo,
en cambio, corre siempre el código guardado.

## Los permisos que pide, y para qué

| Permiso | Para qué |
|---|---|
| Conectarse a un servicio externo | Leer los CSV del lago en GitHub. |
| Enviar correo como tú | El correo de la mañana, de ti para ti. |
| Administrar borradores y enviar correos (Gmail) | Crear el borrador del reporte. El script no lee tu bandeja de entrada ni envía el reporte. |
| Administrar disparadores | El correo diario y sus reintentos. |
| Ver y editar hojas de cálculo | Crear «EconSV — mis elecciones» y anotar en ella. El permiso alcanza a todas tus hojas, porque Google no ofrece uno más estrecho para crear una. El script solo abre la que creó, cuyo identificador guarda. |
| Ver tu dirección de correo | Saber a quién mandar el correo y abrir tu carpeta de borradores. |

## Qué hace cada mañana

- El disparador corre `enviarResumen` entre las 7:00 y las 7:30. Apps Script no da el minuto exacto.
  La edición de noticias sale a las 7:05.
- Si la edición del día todavía no está, lo vuelve a intentar cada 15 minutos. Desde las 10:45 envía
  igual con la última edición que haya y lo dice en el correo.
- **«Lo que publicó el BCR»** compara el lago con una foto que el script guarda en cada correo. Así
  muestra solo lo que llegó desde el correo anterior, aunque hayas pasado días sin abrirlo. El primer
  correo no tiene foto: muestra lo que el calendario da por publicado en los últimos cuatro días.
- Cada cifra es del BCR o se calcula solo con cifras del BCR, como en el sitio. «Máximo desde…» y
  «Lo que más sube» salen de las mismas series.

## Lo que puedes ajustar

**Propiedades del script** (*Configuración del proyecto → Propiedades del script*), todas opcionales:

| Propiedad | Qué hace |
|---|---|
| `DESTINATARIOS_CORREO` | A quién va el correo de la mañana. Si está vacía, va a ti. |
| `DESTINATARIOS_REPORTE` | El «Para» del borrador del reporte. Si está vacía, lo llenas en Gmail. |
| `URL_APP` | El enlace de la página en el correo, si el script no lo encuentra solo. |

El script usa además `enviado`, `vistos`, `novedades`, `REGISTRO_ID` y `REGISTRO_URL` para llevar la
cuenta. No hace falta tocarlas. Si borras `vistos`, el próximo correo vuelve a empezar como el primero.

**Al principio de `Resumen.gs`**, en `CONFIG`, puedes cambiar:

- la hora del correo (`HORA_CORREO`, `MINUTO_CORREO`);
- cuántas notas de cada sección propone el borrador (`SECCIONES`);
- cuántas notas de cada sección van en el correo (`EN_EL_CORREO`);
- el asunto del reporte (`ASUNTO_REPORTE`).

Si cambias la hora, ejecuta `instalar` otra vez. Para dejar de recibir el correo, ejecuta
`desinstalar`. La página sigue funcionando.

## La hoja «EconSV — mis elecciones»

Cada borrador que creas agrega una fila por cada nota que el borrador propuso o que tú marcaste:

- el momento, la edición y la sección;
- el orden y el puntaje de la nota en la edición;
- si la nota iba propuesta y si la elegiste;
- el medio, el titular y el enlace.

Con el tiempo, esa hoja dice en qué acierta el orden de EconSV y en qué no. Para eso es: para que
alguien la lea y ajuste el criterio. Los titulares y enlaces se escriben en celdas de texto, así que
nada de lo que llega de fuera puede ejecutarse como fórmula.

## Probarlo sin Google

`node pruebas/prueba_gmail.js` corre el script con el lago del repositorio y con dobles mínimos de
Gmail, MailApp, SpreadsheetApp y los demás servicios. Comprueba:

- la foto de lo nuevo;
- el envío una sola vez al día y los reintentos;
- qué notas propone el borrador y en qué orden;
- que un titular hostil no entre como HTML a la página, al correo ni al borrador;
- que los encabezados MIME del borrador sean válidos;
- que la hoja privada solo reciba texto en las columnas de texto;
- que cada indicador y serie que el script nombra exista en el lago.

Con `PAGINA_SALIDA=/ruta/pagina.html` guarda además la página armada, para verla en un navegador.
La prueba no cubre lo que solo Google puede probar: los permisos, las cuotas y cómo pinta Gmail el
correo.
