# Reportes de vendedores

App interna para los vendedores que atienden por WhatsApp Business en su celular y no usan ParrotCRM (Raquel, Paola, Gerardo). Se publica en **https://stroitsurfaces.com/reportes-vendedores/**, fuera de buscadores (`robots.txt` y `X-Robots-Tag`), y se puede instalar como app en el celular o la compu.

## Cómo se usa

1. **Subir chats** (todos los días): cada vendedor exporta de WhatsApp los chats de los clientes que tuvieron movimiento (Exportar chat → Sin archivos), los guarda en una carpeta del día y los sube todos juntos. Acepta `.zip` y `.txt`, varios a la vez, y en la compu una carpeta completa. Si un chat ya se había subido, se junta con lo anterior y solo cuenta lo nuevo.
2. **Claude lee cada chat nuevo** y pone la etapa del embudo, un resumen, lo que le interesa al cliente, y la fecha de recontacto. Hay dos formas:
   - **Con el plan de Claude de Luis (la que se usa):** al subir, el chat queda marcado `por_analizar`. Una tarea programada de Claude revisa tres veces al día, 11:47, 16:47 y 20:47 de lunes a sábado (CDMX), y solo con chats nuevos o cambiados (si no hay, termina sin gastar), con un subagente Sonnet para gastar poco del plan, lee `GET api/por-analizar` con el token, decide etapa/resumen/recontacto y escribe los mensajes sugeridos pedidos, y los guarda con `POST api/analisis` (`{ resultados: [{ id, etapa, fecha_etapa, resumen, interes, recontactar_el, monto_venta, mensaje_sugerido? }] }`). Un cliente nuevo queda en **Por revisar** (fuera de los avisos y de Hoy) hasta esa revisión, que le pone fecha de recontacto; un cliente ya revisado que vuelve a escribir al final pasa a hoy mientras tanto. Un simple acuse del cliente ("va", "ok", "gracias") no cuenta como pendiente para hoy. Si las fechas del export son ambiguas (12/3/26), se elige el orden día/mes o mes/día que no queda en el futuro y queda más cerca de hoy.
   - **`ANTHROPIC_API_KEY` (opcional, se cobra aparte):** solo para que el mensaje sugerido salga al momento con `claude-opus-5-5` (unos US$0.05 cada uno). Sin ella, el mensaje pedido se escribe en la revisión diaria. (`analizar()` en lib/reportes-chats.js queda disponible si algún día se quiere analizar al subir.)
3. **Clientes**: por fecha de recontacto (Atrasados, Hoy, Próximos) o por etapa. Cada cliente tiene botón de WhatsApp, cambio de fecha, Hecho, la etapa (se puede corregir a mano) y "Chat", con los últimos mensajes y el botón "Sugerir mensaje": solo entonces Claude escribe el siguiente mensaje (corto, sin asteriscos; se le puede dar una indicación), en la siguiente ronda o al momento si hay llave de API, para Copiar o Enviar por WhatsApp. Al subir mensajes nuevos de ese chat, el sugerido anterior se borra. "+ Nuevo cliente" agrega uno sin chat.
4. **Panel**: por año y mes, con conversaciones, cotizaciones, ventas, % de cierre y monto, el embudo, el resumen por semana y la lista de días. Los números del día salen solos de los chats:
   - Conversaciones: clientes a los que el vendedor les escribió ese día.
   - Cotizaciones y ventas: clientes que entraron a Cotizado o Vendido ese día (según la fecha del mensaje).
   - Monto: lo que Claude encontró en el chat al cerrarse la venta.
   "Corregir un día a mano" permite ajustar un día; desde ese momento ese día ya no se recalcula.
5. **Avisos**: cada mañana (9:00, lunes a sábado) a cada vendedor le llega una notificación con sus recontactos de hoy y atrasados, y un recordatorio si no subió chats ayer. Al admin le llega el resumen. Se activan en "Subir chats" → Activar (en iPhone, primero Compartir → Agregar a inicio y abrir desde ahí).

Etapas (`ETAPAS` en `lib/reportes-vendedores.js`): Nuevo contacto, Perfilado, Cotizado, Negociación, Vendido y Perdido. Vendido y Perdido marcan el recontacto como hecho. Si el vendedor corrige la etapa a mano, Claude la respeta salvo que el chat avance a una etapa posterior. Perdido a mano pide el motivo.

Quién es el vendedor en cada chat: "Tú/You", los nombres con que ya apareció antes, o el nombre que se repite en varios chats del mismo lote. El cliente se toma del nombre del archivo ("Chat de WhatsApp con Ana.zip") o del otro participante.

## Permisos

Cada vendedor entra con su usuario (`raquel`, `paola`, `gerardo`) y solo ve y cambia lo suyo; el servidor lo fuerza. El administrador (usuario `admin`) ve todo, filtra por vendedor, sube chats por cualquiera, descarga CSV y administra vendedores en la pestaña **Vendedores** (contraseña, WhatsApp, activo). Las sesiones duran 30 días.

## Configuración en Cloudflare (una sola vez)

1. **Base de datos**: Storage & Databases → D1 → Create → `reportes-vendedores`. Luego Workers & Pages → stroit → Settings → Bindings → Add → D1 database → `REPORTES_DB` → `reportes-vendedores` (Production).
2. **Chats**: R2 Object Storage → Create bucket → `reportes-vendedores-chats` (privado, sin dominio público; no usar el bucket público de catálogos). Bindings → Add → R2 bucket → `REPORTES_R2` → ese bucket (Production).
3. **Secrets** (Settings → Variables and Secrets, tipo Secret, Production):
   - `REPORTES_ADMIN_PASSWORD`: contraseña del admin. Obligatoria.
   - `REPORTES_API_TOKEN`: cadena larga al azar, para las rondas de Claude, los reportes y los avisos.
   - `ANTHROPIC_API_KEY`: opcional. Solo para que los mensajes sugeridos salgan al instante (se cobra aparte del plan).
4. Deployments → Retry deployment del último de Production.

Y en GitHub (para los avisos de la mañana): Settings → Secrets and variables → Actions → New repository secret → `REPORTES_API_TOKEN` con el mismo valor. El workflow `.github/workflows/avisos-reportes.yml` llama a `api/notificar` a las 15:00 UTC; también se puede correr a mano desde Actions.

Las tablas se crean solas y Raquel, Paola y Gerardo ya aparecen como vendedores, sin contraseña. Las claves de los avisos (VAPID) se generan solas y se guardan en la D1.

## Lectura para reportes (Claude, hojas de cálculo)

```
curl -H "Authorization: Bearer $REPORTES_API_TOKEN" \
  "https://stroitsurfaces.com/reportes-vendedores/api/export?desde=2026-12-01&hasta=2026-12-31"
```

- Parámetros: `desde`, `hasta` (día del reporte), `vendedor` (usuario), `formato` (`json`, `csv` para reportes diarios, `csv-pendientes` para clientes).
- El JSON trae `reportes` del periodo y `pendientes`: todos los clientes con etapa, resumen, interés, mensaje sugerido, monto y último mensaje.

## Archivos

- `public/reportes-vendedores/`: la app (`index.html`, `assets/app.js`, `assets/chats.js` que lee los zip/txt en el navegador, `assets/app.css`, `sw.js` y `manifest.webmanifest` para instalarla y recibir avisos).
- `functions/reportes-vendedores/_middleware.js`: acceso con usuario y contraseña; `api/export` y `api/notificar` aceptan el token.
- `functions/reportes-vendedores/api/[[ruta]].js`: API (chats, clientes, reportes, avisos, vendedores, exportación).
- `lib/reportes-vendedores.js`: esquema de la D1, etapas y contraseñas (PBKDF2).
- `lib/reportes-chats.js`: junta chats, actividad por día, análisis con Claude y reportes automáticos.
- `lib/webpush.js`: avisos push (aes128gcm + VAPID) con WebCrypto.

Para probarlo localmente: `.dev.vars` en la raíz con `REPORTES_ADMIN_PASSWORD`, `REPORTES_API_TOKEN` y opcionalmente `ANTHROPIC_API_KEY`, y luego `npx wrangler pages dev public --d1 REPORTES_DB=local --r2 REPORTES_R2=local`.
