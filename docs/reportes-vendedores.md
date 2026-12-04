# Reportes de vendedores

Reporte diario y panel para los vendedores que atienden por WhatsApp Business en su celular y no usan ParrotCRM. Se publica en **https://stroitsurfaces.com/reportes-vendedores/** (fuera de buscadores por `robots.txt` y `X-Robots-Tag`).

## Qué hace

- **Reporte del día**: cada mañana el vendedor captura lo del día anterior (el formulario ya trae ayer; el lunes trae el sábado): conversaciones atendidas, cotizaciones enviadas, ventas cerradas, monto vendido, notas y clientes para recontactar (nombre, teléfono, fecha de recontacto y nota). Hay un reporte por vendedor y día: si vuelve a guardar el mismo día, se actualiza. No se pueden reportar días futuros.
- **Panel**: totales por año y mes (conversaciones, cotizaciones, ventas, % de cierre y monto), resumen por semana y la lista de días, con Abrir y Eliminar.
- **Recontactos**: pendientes agrupados en Atrasados, Hoy y Próximos, con botón de WhatsApp al cliente, cambio de fecha y Hecho. "+ Nuevo recontacto" agrega uno al momento, sin esperar al reporte.
- **Sin reporte de ayer** (admin, en Recontactos): quién con contraseña activa no ha capturado el día anterior.
- Tip para capturar en un minuto sin conectar WhatsApp: usar etiquetas de WhatsApp Business (Nuevo, Cotizado, Vendido, Recontactar) durante el día y contarlas en la mañana.
- **Permisos**: cada vendedor entra con su usuario y solo ve y cambia lo suyo. El administrador (usuario `admin`) ve todo, filtra por vendedor, captura por cualquiera, descarga CSV y administra vendedores.
- **Avisos de hoy** (solo admin, en Recontactos): por vendedor, un mensaje corto con sus recontactos de hoy y atrasados, listo para mandarse con "Enviar por WhatsApp" (enlace wa.me a su número) o "Copiar".

## Configuración en Cloudflare (una sola vez)

1. **Base de datos**: Storage & Databases → D1 SQL Database → Create → nombre `reportes-vendedores`.
2. **Enlace**: Workers & Pages → stroit → Settings → Bindings → Add → D1 database → Variable name `REPORTES_DB` → `reportes-vendedores` → Save (Production).
3. **Secrets**: Settings → Variables and Secrets → Add, tipo Secret, en Production:
   - `REPORTES_ADMIN_PASSWORD`: contraseña del administrador. Sin ella la ruta responde "no configurado".
   - `REPORTES_API_TOKEN`: una cadena larga al azar, para leer los datos desde fuera (Claude). Opcional.
4. Deployments → Retry deployment del último de Production.

Las tablas se crean solas y Raquel, Paola y Gerardo ya aparecen como vendedores, sin contraseña. Entra como `admin`, ve a **Vendedores**, ponle contraseña y WhatsApp a cada uno y pásales su usuario (`raquel`, `paola`, `gerardo`). Un vendedor sin contraseña no puede entrar. Desactivar a alguien le cierra el acceso sin borrar sus reportes. Cambiar su contraseña cierra sus sesiones; cambiar la del admin cierra todas.

Las sesiones duran 30 días.

## Lectura para reportes (Claude, hojas de cálculo)

`GET /reportes-vendedores/api/export` es de solo lectura y acepta el token:

```
curl -H "Authorization: Bearer $REPORTES_API_TOKEN" \
  "https://stroitsurfaces.com/reportes-vendedores/api/export?desde=2026-12-01&hasta=2026-12-31"
```

- Parámetros: `desde`, `hasta` (fechas del día reportado), `vendedor` (usuario), `formato` (`json` por defecto, `csv` para reportes, `csv-pendientes` para recontactos).
- El JSON trae `reportes` (del periodo) y `pendientes` (todos, con su estado).
- Sin token, también funciona con la sesión del admin (los enlaces "Descargar CSV" del panel).

## Avisos automáticos de recontacto (fase 2)

Hoy los avisos se mandan con un toque desde Recontactos → Avisos de hoy. Para que salgan solos cada mañana hay dos caminos:

- **ParrotCRM**: su plan Enterprise menciona "API integrations" y tiene un servidor MCP para Claude. Si permite enviar mensajes de WhatsApp, una tarea programada de Claude puede leer `api/export` con el token y mandarle a cada vendedor su lista desde el número de ParrotCRM. Como es WhatsApp Business API, fuera de la ventana de 24 horas necesita una plantilla aprobada por Meta (por ejemplo: "Hola {{1}}, hoy tienes {{2}} recontactos pendientes: {{3}}").
- **WhatsApp Cloud API directa** (Meta): mismo mensaje con plantilla, desde un Worker con cron. Requiere un número registrado en la API; el número que ya usa ParrotCRM no se puede registrar en dos proveedores a la vez.

## Archivos

- `public/reportes-vendedores/`: página (`index.html`, `assets/app.js`, `assets/app.css`, `assets/favicon.svg`).
- `functions/reportes-vendedores/_middleware.js`: acceso con usuario y contraseña, cookie firmada, token de lectura.
- `functions/reportes-vendedores/api/[[ruta]].js`: API (reportes, recontactos, avisos, vendedores, exportación).
- `lib/reportes-vendedores.js`: esquema de la D1 y contraseñas (PBKDF2). Está fuera de `functions/` para no volverse ruta.

Para probarlo localmente: un `.dev.vars` en la raíz con `REPORTES_ADMIN_PASSWORD=...` y `REPORTES_API_TOKEN=...`, y luego `npx wrangler pages dev public --d1 REPORTES_DB=local`.
