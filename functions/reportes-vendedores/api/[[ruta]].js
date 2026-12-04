// API de reportes diarios de vendedores. La sesión la valida _middleware.js y deja
// el usuario en data.usuario = { id, nombre, admin }. Un vendedor solo ve y cambia lo suyo.
//
//   GET    api/yo                                   → { id, nombre, admin, vendedores? }
//   GET    api/reportes?anio=&mes=&vendedor=        → { reportes, totales, porVendedor, anios }
//   GET    api/reporte?fecha=YYYY-MM-DD&vendedor=   → { reporte, pendientes } (o reporte null)
//   PUT    api/reporte { fecha, conversaciones, cotizaciones, ventas, monto, notas, pendientes:[...], vendedor? }
//   DELETE api/reporte?id=                          → borra el reporte y sus recontactos
//   GET    api/pendientes?estado=pendiente|hecho|todos&vendedor=  → { pendientes, hoy }
//   POST   api/pendiente { cliente, telefono, fecha, nota, vendedor? } → recontacto suelto (sin reporte)
//   PATCH  api/pendiente { id, estado?, fecha?, nota?, etapa? }  (etapa a mano: queda fija; Perdido pide nota)
//   DELETE api/pendiente?id=                       → borra el cliente y su chat
//   POST   api/chat { nombre, mensajes:[{t,de,yo,texto}], vendedor?, alias? }  → junta el chat exportado y lo analiza
//   GET    api/chat?pendiente=&ultimos=            → { cliente, mensajes }
//   POST   api/push { endpoint, keys: { p256dh, auth } }  → activa los avisos en este equipo
//   DELETE api/push { endpoint }
//   POST   api/push-prueba                         → manda un aviso de prueba a mis equipos
//   POST   api/notificar   (admin o token)         → avisos del día: recontactos de cada vendedor y resumen al admin
//   GET    api/avisos                    (admin)    → { avisos: [...], sinReporte: [...] }
//   GET    api/vendedores                (admin)    → { vendedores }
//   PUT    api/vendedor { id?, nombre, telefono, password?, activo } (admin)
//   GET    api/export?desde=&hasta=&vendedor=&formato=json|csv  (admin o token REPORTES_API_TOKEN, solo lectura)

import { hashPassword, ETAPAS } from '../../../lib/reportes-vendedores.js';
import { clavesVapid, enviarPush } from '../../../lib/webpush.js';
import { normalizarNombre, limpiarMensajes, juntar, leerChat, guardarChat, porDia, huella, sugerirMensaje, transcripcion, recalcularReportes } from '../../../lib/reportes-chats.js';

const ETAPA = Object.fromEntries(ETAPAS.map((e) => [e.id, e]));
const DIAS_REPORTE = 60; // los chats recalculan reportes de hasta 60 días atrás

const ZONA = 'America/Mexico_City';
const MAX_PENDIENTES = 60;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function cuerpo(request) {
  try { return await request.json(); } catch { return {}; }
}

const texto = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const textoLargo = (v, max = 3000) => String(v ?? '').trim().slice(0, max);
const entero = (v) => Math.max(0, Math.min(1e6, Math.round(Number(v) || 0)));
const monto = (v) => Math.max(0, Math.min(1e10, Math.round((Number(v) || 0) * 100) / 100));
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s + 'T00:00:00Z'));
// Número completo solo con dígitos; quita el "1" de celular de México (521XXXXXXXXXX → 52XXXXXXXXXX)
const telCompleto = (v) => {
  const d = String(v ?? '').replace(/\D/g, '');
  return /^521\d{10}$/.test(d) ? '52' + d.slice(3) : d;
};
const telefono = (v) => String(v ?? '').replace(/[^\d+]/g, '').slice(0, 20);

function hoyMx() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// Cualquier día → el lunes de su semana.
function lunes(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const dia = (d.getUTCDay() + 6) % 7; // lunes = 0
  d.setUTCDate(d.getUTCDate() - dia);
  return d.toISOString().slice(0, 10);
}

function sumarDias(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Día hábil anterior (lunes a sábado): el reporte se captura a la mañana siguiente
function diaAnterior(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  do d.setUTCDate(d.getUTCDate() - 1); while (d.getUTCDay() === 0);
  return d.toISOString().slice(0, 10);
}

function fechaCorta(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MESES[m - 1].slice(0, 3)}`;
}

// Para WhatsApp: número mexicano de 10 dígitos → 52XXXXXXXXXX
function telWa(t) {
  const d = String(t || '').replace(/\D/g, '');
  if (d.length === 10) return '52' + d;
  return d;
}

// Vendedor sobre el que actúa la petición: el propio, o el que elija el admin
function vendedorDe(usuario, pedido) {
  if (!usuario.admin) return usuario.id;
  return texto(pedido, 40).toLowerCase() || null;
}

async function existeVendedor(db, id) {
  return !!(await db.prepare('SELECT 1 FROM usuarios WHERE id = ?1').bind(id).first());
}

// ---------- reportes ----------

async function listarReportes(db, usuario, q) {
  const anio = Number(q.get('anio')) || null;
  const mes = Number(q.get('mes')) || null;
  const vendedor = vendedorDe(usuario, q.get('vendedor'));
  const where = [], args = [];
  if (anio) { args.push(anio); where.push(`r.anio = ?${args.length}`); }
  if (mes) { args.push(mes); where.push(`r.mes = ?${args.length}`); }
  if (vendedor) { args.push(vendedor); where.push(`r.vendedor = ?${args.length}`); }
  const sqlWhere = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const { results: reportes } = await db
    .prepare(
      `SELECT r.*, u.nombre AS vendedor_nombre,
        (SELECT COUNT(*) FROM pendientes p WHERE p.reporte = r.id) AS recontactos
       FROM reportes r LEFT JOIN usuarios u ON u.id = r.vendedor ${sqlWhere}
       ORDER BY r.fecha DESC, u.nombre LIMIT 1000`
    )
    .bind(...args)
    .all();

  const totales = { reportes: 0, conversaciones: 0, cotizaciones: 0, ventas: 0, monto: 0 };
  const por = {};
  const semanas = {};
  for (const r of reportes) {
    const w = (semanas[r.semana] ||= { semana: r.semana, dias: 0, conversaciones: 0, cotizaciones: 0, ventas: 0, monto: 0 });
    for (const k of ['conversaciones', 'cotizaciones', 'ventas', 'monto']) w[k] += r[k];
    w.dias++;
    for (const k of ['conversaciones', 'cotizaciones', 'ventas', 'monto']) totales[k] += r[k];
    totales.reportes++;
    const v = (por[r.vendedor] ||= { vendedor: r.vendedor, nombre: r.vendedor_nombre || r.vendedor, reportes: 0, conversaciones: 0, cotizaciones: 0, ventas: 0, monto: 0 });
    for (const k of ['conversaciones', 'cotizaciones', 'ventas', 'monto']) v[k] += r[k];
    v.reportes++;
  }

  // Años con datos, para el selector del panel
  const aniosArgs = usuario.admin ? [] : [usuario.id];
  const { results: anios } = await db
    .prepare(`SELECT DISTINCT anio FROM reportes ${usuario.admin ? '' : 'WHERE vendedor = ?1'} ORDER BY anio DESC`)
    .bind(...aniosArgs)
    .all();

  // Embudo: clientes registrados en el periodo (hora de México), por su etapa actual
  const eArgs = [], eWhere = [];
  const creadoMx = "datetime(p.creado, '-6 hours')";
  if (anio) { eArgs.push(String(anio)); eWhere.push(`strftime('%Y', ${creadoMx}) = ?${eArgs.length}`); }
  if (mes) { eArgs.push(String(mes).padStart(2, '0')); eWhere.push(`strftime('%m', ${creadoMx}) = ?${eArgs.length}`); }
  if (vendedor) { eArgs.push(vendedor); eWhere.push(`p.vendedor = ?${eArgs.length}`); }
  const { results: porEtapa } = await db
    .prepare(`SELECT p.etapa, COUNT(*) AS n FROM pendientes p ${eWhere.length ? 'WHERE ' + eWhere.join(' AND ') : ''} GROUP BY p.etapa`)
    .bind(...eArgs)
    .all();
  const embudo = ETAPAS.map((e) => ({ etapa: e.id, nombre: e.nombre, n: (porEtapa.find((x) => x.etapa === e.id) || {}).n || 0 }));

  return json({
    reportes,
    embudo,
    totales,
    porVendedor: Object.values(por).sort((a, b) => b.monto - a.monto),
    porSemana: Object.values(semanas).sort((a, b) => (a.semana < b.semana ? 1 : -1)),
    anios: anios.map((a) => a.anio),
  });
}

async function leerReporte(db, usuario, q) {
  const fecha = q.get('fecha');
  const vendedor = vendedorDe(usuario, q.get('vendedor'));
  if (!esFecha(fecha) || !vendedor) return json({ error: 'datos_invalidos' }, 400);
  const reporte = await db.prepare('SELECT * FROM reportes WHERE vendedor = ?1 AND fecha = ?2').bind(vendedor, fecha).first();
  if (!reporte) return json({ reporte: null, pendientes: [] });
  const { results } = await db.prepare('SELECT * FROM pendientes WHERE reporte = ?1 ORDER BY fecha, id').bind(reporte.id).all();
  return json({ reporte, pendientes: results });
}

async function guardarReporte(db, usuario, b) {
  const vendedor = vendedorDe(usuario, b.vendedor);
  if (!vendedor || !(await existeVendedor(db, vendedor))) return json({ error: 'vendedor_invalido', mensaje: 'Elige un vendedor.' }, 400);
  if (!esFecha(b.fecha)) return json({ error: 'fecha_invalida', mensaje: 'Elige el día.' }, 400);
  const fecha = b.fecha;
  if (fecha > hoyMx()) return json({ error: 'fecha_futura', mensaje: 'No se puede reportar un día que no ha pasado.' }, 400);
  const semana = lunes(fecha);
  const [anio, mes] = fecha.split('-').map(Number);
  const ahora = new Date().toISOString();

  const lista = Array.isArray(b.pendientes) ? b.pendientes : [];
  if (lista.length > MAX_PENDIENTES) return json({ error: 'demasiados', mensaje: `Máximo ${MAX_PENDIENTES} recontactos por día.` }, 400);
  const pendientes = [];
  for (const p of lista) {
    const cliente = texto(p.cliente, 120);
    if (!cliente) continue;
    if (!esFecha(p.fecha)) return json({ error: 'fecha_invalida', mensaje: `Falta la fecha de recontacto de ${cliente}.` }, 400);
    pendientes.push({ id: Number(p.id) || null, cliente, telefono: telefono(p.telefono), fecha: p.fecha, nota: texto(p.nota, 500) });
  }

  const fila = await db
    .prepare(
      `INSERT INTO reportes (vendedor, fecha, semana, anio, mes, conversaciones, cotizaciones, ventas, monto, notas, manual, creado, actualizado)
       VALUES (?1, ?11, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10)
       ON CONFLICT (vendedor, fecha) DO UPDATE SET manual = 1, semana = excluded.semana, anio = excluded.anio, mes = excluded.mes, conversaciones = excluded.conversaciones,
         cotizaciones = excluded.cotizaciones, ventas = excluded.ventas, monto = excluded.monto,
         notas = excluded.notas, actualizado = excluded.actualizado
       RETURNING id`
    )
    .bind(vendedor, semana, anio, mes, entero(b.conversaciones), entero(b.cotizaciones), entero(b.ventas), monto(b.monto), textoLargo(b.notas), ahora, fecha)
    .first();
  const reporteId = fila.id;

  // Recontactos de este reporte: se actualizan los que siguen, se agregan los nuevos y se quitan los borrados
  const { results: previos } = await db.prepare('SELECT id FROM pendientes WHERE reporte = ?1').bind(reporteId).all();
  const previosIds = new Set(previos.map((p) => p.id));
  const siguen = new Set();
  const ops = [];
  for (const p of pendientes) {
    if (p.id && previosIds.has(p.id)) {
      siguen.add(p.id);
      ops.push(
        db.prepare('UPDATE pendientes SET cliente = ?1, telefono = ?2, fecha = ?3, nota = ?4, actualizado = ?5 WHERE id = ?6')
          .bind(p.cliente, p.telefono, p.fecha, p.nota, ahora, p.id)
      );
    } else {
      ops.push(
        db.prepare("INSERT INTO pendientes (vendedor, reporte, cliente, telefono, fecha, nota, estado, creado, actualizado) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pendiente', ?7, ?7)")
          .bind(vendedor, reporteId, p.cliente, p.telefono, p.fecha, p.nota, ahora)
      );
    }
  }
  // Quitar una fila borra al cliente solo si sigue como Nuevo y sin chat; si ya avanzó, se conserva sin el reporte
  for (const id of previosIds) {
    if (siguen.has(id)) continue;
    ops.push(db.prepare("DELETE FROM pendientes WHERE id = ?1 AND etapa = 'nuevo' AND chat_nombre IS NULL").bind(id));
    ops.push(db.prepare('UPDATE pendientes SET reporte = NULL WHERE id = ?1').bind(id));
  }
  if (ops.length) await db.batch(ops);

  return leerReporte(db, usuario, new URLSearchParams({ fecha, vendedor }));
}

async function borrarReporte(db, usuario, q) {
  const id = Number(q.get('id'));
  const r = await db.prepare('SELECT vendedor FROM reportes WHERE id = ?1').bind(id).first();
  if (!r) return json({ error: 'no_existe' }, 404);
  if (!usuario.admin && r.vendedor !== usuario.id) return json({ error: 'sin_permiso' }, 403);
  // Los clientes del reporte se conservan (siguen en el embudo), solo se desligan
  await db.batch([
    db.prepare('UPDATE pendientes SET reporte = NULL WHERE reporte = ?1').bind(id),
    db.prepare('DELETE FROM reportes WHERE id = ?1').bind(id),
  ]);
  return json({ ok: true });
}

// ---------- recontactos ----------

async function listarPendientes(db, usuario, q) {
  const estado = ['pendiente', 'hecho', 'todos'].includes(q.get('estado')) ? q.get('estado') : 'pendiente';
  const vendedor = vendedorDe(usuario, q.get('vendedor'));
  const etapa = ETAPA[q.get('etapa')] ? q.get('etapa') : null;
  const where = [], args = [];
  if (etapa) { args.push(etapa); where.push(`p.etapa = ?${args.length}`); }
  if (estado !== 'todos') { args.push(estado); where.push(`p.estado = ?${args.length}`); }
  if (vendedor) { args.push(vendedor); where.push(`p.vendedor = ?${args.length}`); }
  const { results } = await db
    .prepare(
      `SELECT p.*, u.nombre AS vendedor_nombre,
              COALESCE((SELECT MIN(a.fecha) FROM actividad a WHERE a.pendiente = p.id), substr(datetime(p.creado, '-6 hours'), 1, 10)) AS llegada
       FROM pendientes p LEFT JOIN usuarios u ON u.id = p.vendedor
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${estado === 'hecho' ? 'p.actualizado DESC' : 'p.fecha, p.id'} LIMIT 1000`
    )
    .bind(...args)
    .all();
  return json({ pendientes: results, hoy: hoyMx() });
}

async function nuevoPendiente(db, usuario, b) {
  const vendedor = vendedorDe(usuario, b.vendedor);
  if (!vendedor || !(await existeVendedor(db, vendedor))) return json({ error: 'vendedor_invalido', mensaje: 'Elige un vendedor.' }, 400);
  const cliente = texto(b.cliente, 120);
  if (!cliente) return json({ error: 'cliente', mensaje: 'Escribe el nombre del cliente.' }, 400);
  if (!esFecha(b.fecha)) return json({ error: 'fecha_invalida', mensaje: 'Elige la fecha de recontacto.' }, 400);
  const ahora = new Date().toISOString();
  const fila = await db
    .prepare("INSERT INTO pendientes (vendedor, reporte, cliente, telefono, fecha, nota, estado, creado, actualizado) VALUES (?1, NULL, ?2, ?3, ?4, ?5, 'pendiente', ?6, ?6) RETURNING id")
    .bind(vendedor, cliente, telefono(b.telefono), b.fecha, texto(b.nota, 500), ahora)
    .first();
  return json({ ok: true, id: fila.id });
}

async function cambiarPendiente(db, env, usuario, b) {
  const id = Number(b.id);
  const p = await db.prepare('SELECT vendedor, nota, etapa FROM pendientes WHERE id = ?1').bind(id).first();
  if (!p) return json({ error: 'no_existe' }, 404);
  if (!usuario.admin && p.vendedor !== usuario.id) return json({ error: 'sin_permiso' }, 403);
  const sets = [], args = [];
  let logEtapa = null;
  if (b.etapa !== undefined) {
    const e = ETAPA[b.etapa];
    if (!e) return json({ error: 'etapa_invalida' }, 400);
    if (e.motivo && !texto(b.nota ?? '', 500)) return json({ error: 'falta_motivo', mensaje: `Escribe por qué quedó en ${e.nombre}.` }, 400);
    args.push(e.id); sets.push(`etapa = ?${args.length}`, 'etapa_fija = 1');
    logEtapa = e.id;
    if (e.cierra && b.estado === undefined) b.estado = 'hecho';
    if (!e.cierra && ETAPA[p.etapa]?.cierra && b.estado === undefined) b.estado = 'pendiente'; // se reabre
  }
  if (b.estado !== undefined) {
    if (!['pendiente', 'hecho'].includes(b.estado)) return json({ error: 'estado_invalido' }, 400);
    args.push(b.estado); sets.push(`estado = ?${args.length}`);
  }
  if (b.fecha !== undefined) {
    if (!esFecha(b.fecha)) return json({ error: 'fecha_invalida' }, 400);
    args.push(b.fecha); sets.push(`fecha = ?${args.length}`);
  }
  if (b.nota !== undefined) { args.push(texto(b.nota, 500)); sets.push(`nota = ?${args.length}`); }
  // Nombre y teléfono visibles; el nombre del chat (para juntar subidas) no cambia
  if (b.cliente !== undefined) {
    const nombre = texto(b.cliente, 120);
    if (!nombre) return json({ error: 'nombre', mensaje: 'Escribe el nombre del cliente.' }, 400);
    args.push(nombre); sets.push(`cliente = ?${args.length}`);
  }
  if (b.telefono !== undefined) { args.push(telefono(b.telefono)); sets.push(`telefono = ?${args.length}`); }
  if (!sets.length) return json({ error: 'sin_cambios' }, 400);
  args.push(new Date().toISOString()); sets.push(`actualizado = ?${args.length}`);
  args.push(id);
  await db.prepare(`UPDATE pendientes SET ${sets.join(', ')} WHERE id = ?${args.length}`).bind(...args).run();
  if (logEtapa) {
    const hoy = hoyMx();
    await db
      .prepare("INSERT INTO etapas_log (pendiente, vendedor, etapa, fecha, origen, creado) VALUES (?1, ?2, ?3, ?4, 'manual', ?5) ON CONFLICT (pendiente, etapa) DO NOTHING")
      .bind(id, p.vendedor, logEtapa, hoy, new Date().toISOString())
      .run();
    await recalcularReportes(db, p.vendedor, [hoy], lunes);
  }
  return json({ ok: true });
}

// Aplica la etapa, el resumen y el recontacto que propone Claude. Devuelve la fecha de la etapa si se registró.
async function aplicarAnalisis(db, p, analisis, { hoy, ahora, ultimo }) {
  const clienteHabloAlFinal = ultimo && !ultimo.yo;
  const actual = ETAPA[p.etapa] || ETAPA.nuevo;
  const propuesta = ETAPA[analisis.etapa];
  if (!propuesta) return null;
  // Una etapa puesta a mano se respeta, salvo que el chat ya avanzó más allá
  const aplicar = !p.etapa_fija || propuesta.orden > actual.orden;
  const sets = ['resumen = ?1', 'interes = ?2', 'analizado = ?3', 'por_analizar = 0'];
  const args = [texto(analisis.resumen, 400), texto(analisis.interes, 120), ahora];
  if (aplicar && propuesta.id !== p.etapa) {
    args.push(propuesta.id); sets.push(`etapa = ?${args.length}`, 'etapa_fija = 0');
  }
  const etapaFinal = aplicar ? propuesta : actual;
  if (etapaFinal.cierra) {
    sets.push("estado = 'hecho'");
  } else {
    sets.push("estado = 'pendiente'");
    const fecha = esFecha(analisis.recontactar_el) ? analisis.recontactar_el : clienteHabloAlFinal ? hoy : null;
    if (fecha) { args.push(fecha); sets.push(`fecha = ?${args.length}`); }
  }
  if (typeof analisis.monto_venta === 'number' && analisis.monto_venta > 0) {
    args.push(monto(analisis.monto_venta)); sets.push(`monto = ?${args.length}`);
  }
  args.push(p.id);
  await db.prepare(`UPDATE pendientes SET ${sets.join(', ')} WHERE id = ?${args.length}`).bind(...args).run();
  if (aplicar && propuesta.id !== 'nuevo') {
    const fechaEtapa = esFecha(analisis.fecha_etapa) && analisis.fecha_etapa <= hoy ? analisis.fecha_etapa : (ultimo ? ultimo.t.slice(0, 10) : hoy);
    await db
      .prepare("INSERT INTO etapas_log (pendiente, vendedor, etapa, fecha, origen, creado) VALUES (?1, ?2, ?3, ?4, 'claude', ?5) ON CONFLICT (pendiente, etapa) DO NOTHING")
      .bind(p.id, p.vendedor, propuesta.id, fechaEtapa, ahora)
      .run();
    return fechaEtapa;
  }
  return null;
}

// ---------- gráficas de efectividad ----------
// Por cliente: cuándo llegó (primer día con mensajes), si siguió la conversación
// (llegó a Perfilado o más) y si cerró (Vendido, con su fecha y monto).
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

async function estadisticas(db, usuario, q) {
  const vendedor = vendedorDe(usuario, q.get('vendedor'));
  const porMes = q.get('agrupar') === 'mes';
  const hoy = hoyMx();
  const anio = Number(q.get('anio')) || Number(hoy.slice(0, 4));

  // Periodos: últimas 12 semanas, o los 12 meses del año elegido
  const periodos = [];
  if (porMes) {
    for (let m = 1; m <= 12; m++) {
      const id = `${anio}-${String(m).padStart(2, '0')}`;
      periodos.push({ id, etiqueta: MESES_CORTOS[m - 1], desde: `${id}-01`, hasta: `${id}-31` });
    }
  } else {
    const base = new Date(lunes(hoy) + 'T00:00:00Z');
    for (let i = 11; i >= 0; i--) {
      const d = new Date(base); d.setUTCDate(d.getUTCDate() - 7 * i);
      const fin = new Date(d); fin.setUTCDate(fin.getUTCDate() + 6);
      const id = d.toISOString().slice(0, 10);
      periodos.push({ id, etiqueta: `${d.getUTCDate()} ${MESES_CORTOS[d.getUTCMonth()]}`, desde: id, hasta: fin.toISOString().slice(0, 10) });
    }
  }
  const desde = periodos[0].desde, hasta = periodos[periodos.length - 1].hasta;
  const clave = (f) => (porMes ? f.slice(0, 7) : lunes(f));

  const args = [desde, hasta];
  let filtro = '';
  if (vendedor) { args.push(vendedor); filtro = `AND x.vendedor = ?${args.length}`; }
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT p.id, p.vendedor, p.etapa, p.monto,
           COALESCE((SELECT MIN(a.fecha) FROM actividad a WHERE a.pendiente = p.id), substr(p.creado, 1, 10)) AS llegada,
           (p.etapa IN ('perfilado','cotizado','negociacion','vendido') OR EXISTS (SELECT 1 FROM etapas_log l WHERE l.pendiente = p.id
             AND l.etapa IN ('perfilado','cotizado','negociacion','vendido'))) AS bueno,
           (SELECT l.fecha FROM etapas_log l WHERE l.pendiente = p.id AND l.etapa = 'vendido') AS fecha_venta,
           substr(COALESCE(p.ultimo_mensaje, p.actualizado), 1, 10) AS ultimo
         FROM pendientes p
       ) x WHERE ((x.llegada BETWEEN ?1 AND ?2) OR (x.etapa = 'vendido' AND COALESCE(x.fecha_venta, x.ultimo) BETWEEN ?1 AND ?2)) ${filtro}`
    )
    .bind(...args)
    .all();

  const filas = Object.fromEntries(periodos.map((p) => [p.id, { ...p, llegaron: 0, siguieron: 0, cerraron: 0, ventas: 0, monto: 0 }]));
  const tot = { llegaron: 0, siguieron: 0, cerraron: 0, ventas: 0, monto: 0 };
  const porV = {};
  const deV = (v) => (porV[v] ||= { vendedor: v, llegaron: 0, siguieron: 0, cerraron: 0, ventas: 0, monto: 0 });
  for (const r of results) {
    // Embudo por fecha de llegada: de los que llegaron en ese periodo, cuántos siguieron y cuántos cerraron
    if (r.llegada >= desde && r.llegada <= hasta) {
      const f = filas[clave(r.llegada)];
      if (f) {
        const v = deV(r.vendedor);
        f.llegaron++; tot.llegaron++; v.llegaron++;
        if (r.bueno) { f.siguieron++; tot.siguieron++; v.siguieron++; }
        if (r.etapa === 'vendido') { f.cerraron++; tot.cerraron++; v.cerraron++; }
      }
    }
    // Montos por fecha de venta
    if (r.etapa === 'vendido') {
      const fv = r.fecha_venta || r.ultimo;
      const f = fv >= desde && fv <= hasta && filas[clave(fv)];
      if (f) {
        const m = Number(r.monto) || 0, v = deV(r.vendedor);
        f.ventas++; f.monto += m; tot.ventas++; tot.monto += m; v.ventas++; v.monto += m;
      }
    }
  }
  let porVendedor = [];
  if (usuario.admin && !vendedor) {
    const { results: us } = await db.prepare('SELECT id, nombre FROM usuarios ORDER BY nombre').all();
    porVendedor = us.filter((u) => porV[u.id]).map((u) => ({ ...porV[u.id], nombre: u.nombre }));
  }
  return json({ agrupar: porMes ? 'mes' : 'semana', anio, desde, hasta, totales: tot, porVendedor, periodos: periodos.map((p) => filas[p.id]) });
}

// ---------- rondas programadas (Claude con el plan de Luis) ----------

// Lo que falta: chats con mensajes nuevos sin analizar y mensajes sugeridos pedidos
async function porAnalizar(db, env, q) {
  const limite = Math.min(100, Math.max(1, Number(q.get('limite')) || 40));
  const { results } = await db
    .prepare(
      `SELECT p.*, u.nombre AS vendedor_nombre FROM pendientes p JOIN usuarios u ON u.id = p.vendedor
       WHERE (p.por_analizar = 1 OR p.pide_mensaje = 1) AND p.vendedor NOT LIKE 'demo-%' AND p.demo = 0 ORDER BY p.pide_mensaje DESC, p.ultimo_mensaje DESC LIMIT ?1`
    )
    .bind(limite)
    .all();
  const total = await db.prepare("SELECT SUM(por_analizar = 1) AS chats, SUM(pide_mensaje = 1) AS mensajes FROM pendientes WHERE vendedor NOT LIKE 'demo-%' AND demo = 0").first();
  const clientes = [];
  for (const p of results) {
    const mensajes = await leerChat(env.REPORTES_R2, p.vendedor, p.id);
    clientes.push({
      id: p.id,
      vendedor: p.vendedor_nombre,
      cliente: p.cliente,
      analizar: !!p.por_analizar,
      pide_mensaje: !!p.pide_mensaje,
      indicacion: p.pide_indicacion || '',
      antes: { etapa: p.etapa, etapa_fija: !!p.etapa_fija, resumen: p.resumen || '', interes: p.interes || '', recontactar_el: p.fecha },
      // Para gastar poco del plan: un cliente ya revisado lleva su resumen en "antes" y solo lo más reciente del chat
      chat: transcripcion(mensajes, p.analizado ? 6000 : 12000),
    });
  }
  return json({
    hoy: hoyMx(),
    etapas: ETAPAS.map((e) => e.id),
    pendientes_total: { chats: total.chats || 0, mensajes: total.mensajes || 0 },
    clientes,
  });
}

// Recibe lo que decidió Claude: [{ id, etapa, fecha_etapa, resumen, interes, recontactar_el, monto_venta } | { id, mensaje_sugerido }]
async function guardarAnalisis(db, env, b) {
  const lista = Array.isArray(b.resultados) ? b.resultados.slice(0, 100) : [];
  const hoy = hoyMx();
  const ahora = new Date().toISOString();
  const desde = new Date(Date.now() - DIAS_REPORTE * 864e5).toISOString().slice(0, 10);
  const out = [];
  const porVendedor = {};
  for (const r of lista) {
    const p = await db.prepare('SELECT * FROM pendientes WHERE id = ?1').bind(Number(r.id)).first();
    if (!p) { out.push({ id: r.id, error: 'no_existe' }); continue; }
    if (r.etapa !== undefined) {
      if (!ETAPA[r.etapa]) { out.push({ id: p.id, error: 'etapa_invalida' }); continue; }
      const mensajes = await leerChat(env.REPORTES_R2, p.vendedor, p.id);
      const f = await aplicarAnalisis(db, p, r, { hoy, ahora, ultimo: mensajes[mensajes.length - 1] });
      if (f && f >= desde) (porVendedor[p.vendedor] ||= new Set()).add(f);
    }
    if (r.mensaje_sugerido !== undefined) {
      await db
        .prepare('UPDATE pendientes SET sugerido = ?1, pide_mensaje = 0, pide_indicacion = NULL WHERE id = ?2')
        .bind(textoLargo(r.mensaje_sugerido, 600), p.id)
        .run();
    }
    out.push({ id: p.id, ok: true });
  }
  for (const [v, fechas] of Object.entries(porVendedor)) await recalcularReportes(db, v, [...fechas], lunes);
  return json({ guardados: out.filter((x) => x.ok).length, resultados: out });
}


// ---------- modo demo (solo admin): datos ficticios que se borran con un botón ----------
// Todo lo del demo cuelga de vendedores con id "demo-…" (sin contraseña: no entran, no reciben avisos ni pasan por la revisión de Claude).
const DEMO_VENDEDORES = [['demo-valeria', 'Valeria (demo)'], ['demo-marco', 'Marco (demo)']];
const DEMO_CLIENTES = [
  // vendedor, cliente, teléfono, días atrás del chat, conversación [yo?, texto], análisis (recontactar: días desde hoy)
  ['demo-valeria', 'Mariana Torres', '4491112233', 6,
    [[0, 'Hola, vi su anuncio de Dekton para cocina'], [1, '¡Hola Mariana! Con gusto. ¿Qué medidas tiene tu cocina?'], [0, 'Es una barra en L de 3.2 m'], [1, 'Te mando cotización en Dekton Entzo y Aura'], [1, '<documento omitido> cotizacion-mariana.pdf'], [0, 'Me gusta el Entzo, ¿hacen descuento de contado?'], [1, 'Sí, 5% de contado'], [0, 'Déjame verlo con mi esposo y te confirmo el lunes']],
    { etapa: 'negociacion', resumen: 'Cotizó barra en L de 3.2 m en Dekton Entzo; pidió descuento de contado y lo confirma con su esposo.', interes: 'Dekton Entzo, cocina', recontactar: 0,
      sugerido: 'Hola Mariana, ¿pudiste platicarlo con tu esposo? Si te late el Entzo te aparto el 5% de contado esta semana.' }],
  ['demo-valeria', 'Jorge Ramírez', '4492223344', 5,
    [[0, 'Buenas, ¿precio de Silestone para baño?'], [1, '¡Hola Jorge! ¿Es para lavabo o regadera?'], [0, 'Lavabo de 1.20'], [1, 'Te paso opciones en Silestone Calacatta Gold y Eternal Marquina']],
    { etapa: 'perfilado', resumen: 'Busca Silestone para lavabo de 1.20 m; se le mandaron opciones y no ha contestado.', interes: 'Silestone, baño', recontactar: -2 }],
  ['demo-valeria', 'Ana López', '4494445566', 2,
    [[0, 'Hola, ¿cuánto cuesta el Sensa?'], [1, '¡Hola Ana! ¿Para qué espacio es?'], [0, 'Isla de cocina 2.4 x 1'], [1, 'Te comparto cotización en Sensa Taj Mahal'], [1, '<documento omitido> cotizacion-ana.pdf'], [0, '¿Y si fuera Silestone?']],
    { etapa: 'cotizado', resumen: 'Isla de 2.4 x 1 m; se cotizó Sensa Taj Mahal y preguntó por Silestone.', interes: 'Sensa o Silestone, isla', recontactar: 0 }],
  ['demo-valeria', 'Constructora Albar', '4493334455', 3,
    [[0, 'Necesitamos cubiertas para 12 departamentos'], [1, '¿Tienen planos o medidas tipo?'], [0, '<documento omitido> planos-deptos.pdf'], [1, 'Te cotizo en Dekton y Silestone'], [1, '<documento omitido> cotizacion-albar.pdf'], [0, 'Lo presento el jueves al director']],
    { etapa: 'negociacion', resumen: 'Proyecto de 12 departamentos; lo presenta al director el jueves.', interes: 'Proyecto 12 deptos', recontactar: 4 }],
  ['demo-valeria', 'Luis Hernández', '4495556677', 1,
    [[0, 'Ya hice el depósito del anticipo'], [1, '¡Gracias Luis! Agendamos medición para el martes'], [0, 'Perfecto']],
    { etapa: 'vendido', resumen: 'Pagó anticipo de cocina en Dekton Kreta; medición agendada.', interes: 'Dekton Kreta', monto_venta: 48500 }],
  ['demo-valeria', 'Sofía Méndez', '4496667788', 0,
    [[0, 'Hola! Me interesa una cubierta para mi cocina'], [1, '¡Hola Sofía! Con gusto, ¿qué medidas tienes?']],
    { etapa: 'nuevo', resumen: 'Primer contacto, se le pidieron medidas.', interes: 'Cocina', recontactar: 2 }],
  ['demo-marco', 'Ricardo Fuentes', '7711112222', 3,
    [[0, '¿Precio de Dekton para exterior?'], [1, 'Hola Ricardo, ¿es para asador?'], [0, 'Sí, barra de asador de 2 m'], [1, '<documento omitido> cotizacion-ricardo.pdf'], [0, '¿Me lo pueden instalar en Pachuca?']],
    { etapa: 'cotizado', resumen: 'Barra de asador de 2 m en Dekton; preguntó por instalación en Pachuca.', interes: 'Dekton exterior', recontactar: 0 }],
  ['demo-marco', 'Hotel Real del Monte', '7713334444', 2,
    [[0, 'Cotización para 20 lavabos de hotel'], [1, '¡Con gusto! ¿Medida estándar?'], [0, '60 x 50 cm todos']],
    { etapa: 'perfilado', resumen: 'Hotel con 20 lavabos de 60 x 50 cm; falta cotizar.', interes: 'Proyecto hotel', recontactar: 1 }],
  ['demo-marco', 'Patricia Ortiz', '7714445555', 1,
    [[0, 'Ya quedó el pago completo'], [1, '¡Gracias Patricia! Instalamos el viernes']],
    { etapa: 'vendido', resumen: 'Pagó cocina en Silestone.', interes: 'Silestone', monto_venta: 36200 }],
  ['demo-marco', 'Laura Castillo', '7712223333', 4,
    [[1, 'Hola Laura, ¿pudiste ver la cotización?'], [0, 'Ya no, gracias, lo compré en otro lado']],
    { etapa: 'perdido', resumen: 'Compró con otro proveedor.', interes: 'Cocina' }],
];

async function hayDemo(db, usuario) {
  if (usuario && !usuario.admin) return !!(await db.prepare('SELECT 1 FROM pendientes WHERE vendedor = ?1 AND demo = 1 LIMIT 1').bind(usuario.id).first());
  return !!(await db.prepare("SELECT 1 FROM usuarios WHERE id LIKE 'demo-%' LIMIT 1").first());
}

// Demo de un vendedor: clientes ficticios "(demo)" en su propia cuenta, marcados demo = 1
async function cargarDemoVendedor(db, env, usuario) {
  if (!env.REPORTES_R2) return json({ error: 'sin_r2', mensaje: 'Falta el almacenamiento de chats.' }, 503);
  if (await hayDemo(db, usuario)) return json({ ok: true, ya: true });
  const hoy = hoyMx();
  const resultados = [];
  for (const [, cliente0, tel, dias, conv, an] of DEMO_CLIENTES.filter((c) => c[0] === 'demo-valeria')) {
    const cliente = cliente0 + ' (demo)';
    const dia = sumarDias(hoy, -dias);
    const mensajes = conv.map(([yo, t], i) => ({
      t: `${dia}T${String(10 + Math.floor((i * 9) / 60)).padStart(2, '0')}:${String((i * 9) % 60).padStart(2, '0')}:00`,
      de: yo ? 'Tú' : cliente, yo: !!yo, texto: t,
    }));
    const res = await subirChat(db, env, usuario, { nombre: cliente, mensajes });
    const d = await res.json();
    if (!d.cliente) continue;
    await db.prepare('UPDATE pendientes SET telefono = ?1, demo = 1 WHERE id = ?2').bind(tel, d.cliente.id).run();
    resultados.push({
      id: d.cliente.id, etapa: an.etapa, fecha_etapa: dia, resumen: an.resumen, interes: an.interes,
      recontactar_el: an.recontactar === undefined ? null : sumarDias(hoy, an.recontactar),
      monto_venta: an.monto_venta || null,
      ...(an.sugerido ? { mensaje_sugerido: an.sugerido } : {}),
    });
  }
  await guardarAnalisis(db, env, { resultados });
  return json({ ok: true, clientes: resultados.length });
}

async function borrarDemoVendedor(db, env, usuario) {
  const { results } = await db.prepare('SELECT * FROM pendientes WHERE vendedor = ?1 AND demo = 1').bind(usuario.id).all();
  for (const p of results) await eliminarCliente(db, env.REPORTES_R2 || null, p);
  return json({ ok: true, borrados: results.length });
}

async function cargarDemo(db, env, usuario) {
  if (!env.REPORTES_R2) return json({ error: 'sin_r2', mensaje: 'Falta el almacenamiento de chats.' }, 503);
  if (await hayDemo(db)) return json({ ok: true, ya: true });
  const ahora = new Date().toISOString();
  const hoy = hoyMx();
  for (const [id, nombre] of DEMO_VENDEDORES) {
    await db.prepare('INSERT INTO usuarios (id, nombre, telefono, activo, creado) VALUES (?1, ?2, NULL, 1, ?3)').bind(id, nombre, ahora).run();
  }
  const resultados = [];
  for (const [vendedor, cliente, tel, dias, conv, an] of DEMO_CLIENTES) {
    const dia = sumarDias(hoy, -dias);
    const mensajes = conv.map(([yo, t], i) => ({
      t: `${dia}T${String(10 + Math.floor((i * 9) / 60)).padStart(2, '0')}:${String((i * 9) % 60).padStart(2, '0')}:00`,
      de: yo ? 'Tú' : cliente, yo: !!yo, texto: t,
    }));
    const res = await subirChat(db, env, usuario, { vendedor, nombre: cliente, mensajes });
    const d = await res.json();
    if (!d.cliente) continue;
    await db.prepare('UPDATE pendientes SET telefono = ?1 WHERE id = ?2').bind(tel, d.cliente.id).run();
    resultados.push({
      id: d.cliente.id, etapa: an.etapa, fecha_etapa: dia, resumen: an.resumen, interes: an.interes,
      recontactar_el: an.recontactar === undefined ? null : sumarDias(hoy, an.recontactar),
      monto_venta: an.monto_venta || null,
      ...(an.sugerido ? { mensaje_sugerido: an.sugerido } : {}),
    });
  }
  await guardarAnalisis(db, env, { resultados });
  return json({ ok: true, clientes: resultados.length });
}

async function borrarDemo(db, env) {
  const { results } = await db.prepare("SELECT id, vendedor FROM pendientes WHERE vendedor LIKE 'demo-%'").all();
  if (env.REPORTES_R2) for (const p of results) await env.REPORTES_R2.delete(`chats/${p.vendedor}/${p.id}.json`);
  await db.batch([
    db.prepare("DELETE FROM actividad WHERE vendedor LIKE 'demo-%'"),
    db.prepare("DELETE FROM etapas_log WHERE vendedor LIKE 'demo-%'"),
    db.prepare("DELETE FROM pendientes WHERE vendedor LIKE 'demo-%'"),
    db.prepare("DELETE FROM reportes WHERE vendedor LIKE 'demo-%'"),
    db.prepare("DELETE FROM suscripciones WHERE usuario LIKE 'demo-%'"),
    db.prepare("DELETE FROM usuarios WHERE id LIKE 'demo-%'"),
  ]);
  return json({ ok: true, borrados: results.length });
}

// ---------- chats de WhatsApp ----------

async function pendienteDe(db, usuario, id) {
  const p = await db.prepare('SELECT * FROM pendientes WHERE id = ?1').bind(Number(id)).first();
  if (!p) return { error: json({ error: 'no_existe' }, 404) };
  if (!usuario.admin && p.vendedor !== usuario.id) return { error: json({ error: 'sin_permiso' }, 403) };
  return { p };
}

async function subirChat(db, env, usuario, b) {
  const r2 = env.REPORTES_R2;
  if (!r2) return json({ error: 'sin_r2', mensaje: 'Falta enlazar el almacenamiento REPORTES_R2 para los chats.' }, 503);
  const vendedor = vendedorDe(usuario, b.vendedor);
  const vend = vendedor && (await db.prepare('SELECT id, nombre, alias FROM usuarios WHERE id = ?1').bind(vendedor).first());
  if (!vend) return json({ error: 'vendedor_invalido', mensaje: 'Elige un vendedor.' }, 400);
  const nombre = texto(b.nombre, 120);
  const clave = normalizarNombre(nombre);
  if (!clave) return json({ error: 'nombre', mensaje: 'No se encontró el nombre del cliente en el archivo.' }, 400);
  const entrantes = limpiarMensajes(b.mensajes);
  if (!entrantes.length) return json({ error: 'vacio', mensaje: 'El archivo no trae mensajes.' }, 400);
  if (!entrantes.some((m) => m.yo)) return json({ error: 'sin_vendedor', mensaje: 'No se reconoció quién es el vendedor en este chat.' }, 400);

  const ahora = new Date().toISOString();
  const hoy = hoyMx();
  const tel = /^\+?\d[\d\s-]{7,}$/.test(nombre) ? telefono(nombre) : '';
  const huellaNueva = await huella(entrantes);
  // El mismo cliente: por nombre del chat; si no, por cómo empieza la conversación
  // (cambió el nombre del contacto); si no, por teléfono cuando el chat se llama con el número
  let p = await db.prepare('SELECT * FROM pendientes WHERE vendedor = ?1 AND chat_nombre = ?2').bind(vendedor, clave).first();
  let renombrado = false;
  if (!p && huellaNueva) {
    p = await db.prepare('SELECT * FROM pendientes WHERE vendedor = ?1 AND huella = ?2 ORDER BY id LIMIT 1').bind(vendedor, huellaNueva).first();
    renombrado = !!p;
  }
  if (!p && tel.replace(/\D/g, '').length >= 8) {
    // Número completo, con lada de país. En México el "1" de celular (+52 1 449…) ya no se usa,
    // así que +52 1 449… y +52 449… se comparan como el mismo número.
    p = await db.prepare("SELECT * FROM pendientes WHERE vendedor = ?1 AND (CASE WHEN replace(telefono, '+', '') LIKE '521__________' " +
      "THEN '52' || substr(replace(telefono, '+', ''), 4) ELSE replace(telefono, '+', '') END) = ?2 ORDER BY id LIMIT 1")
      .bind(vendedor, telCompleto(tel)).first();
    renombrado = !!p;
  }
  if (p && renombrado) {
    // Se queda con el nombre nuevo (suele ser el bueno: de número a nombre) y guarda el teléfono si lo trae
    const nombreVisible = /^\+?\d[\d\s-]{7,}$/.test(nombre) && !/^\+?\d[\d\s-]{7,}$/.test(p.cliente) ? p.cliente : nombre;
    await db.prepare("UPDATE pendientes SET chat_nombre = ?1, cliente = ?2, telefono = CASE WHEN COALESCE(telefono, '') = '' THEN ?3 ELSE telefono END WHERE id = ?4")
      .bind(clave, nombreVisible, tel, p.id).run();
    p = { ...p, chat_nombre: clave, cliente: nombreVisible, telefono: p.telefono || tel };
  }
  let creado = false;
  if (!p) {
    p = await db
      .prepare("INSERT INTO pendientes (vendedor, cliente, telefono, fecha, nota, estado, etapa, chat_nombre, creado, actualizado) VALUES (?1, ?2, ?3, ?4, '', 'pendiente', 'nuevo', ?5, ?6, ?6) RETURNING *")
      .bind(vendedor, nombre, tel, hoy, clave, ahora)
      .first();
    creado = true;
  }

  const previos = await leerChat(r2, vendedor, p.id);
  const { todos, nuevos } = juntar(previos, entrantes);
  const huellaChat = await huella(todos);
  if (huellaChat && huellaChat !== p.huella) await db.prepare('UPDATE pendientes SET huella = ?1 WHERE id = ?2').bind(huellaChat, p.id).run();
  if (nuevos.length) await guardarChat(r2, vendedor, p.id, todos);

  // Actividad por día de los mensajes nuevos
  const dias = porDia(nuevos);
  const ops = Object.entries(dias).map(([fecha, d]) =>
    db.prepare(
      'INSERT INTO actividad (pendiente, vendedor, fecha, enviados, recibidos) VALUES (?1, ?2, ?3, ?4, ?5) ' +
      'ON CONFLICT (pendiente, fecha) DO UPDATE SET enviados = enviados + excluded.enviados, recibidos = recibidos + excluded.recibidos'
    ).bind(p.id, vendedor, fecha, d.enviados, d.recibidos)
  );

  // Aprende los nombres con que aparece el vendedor en sus chats
  const alias = new Set(JSON.parse(vend.alias || '[]'));
  for (const m of entrantes) if (m.yo && m.de) alias.add(m.de.slice(0, 80));
  ops.push(db.prepare('UPDATE usuarios SET alias = ?1 WHERE id = ?2').bind(JSON.stringify([...alias].slice(0, 20)), vendedor));

  const ultimo = todos[todos.length - 1];
  const clienteHabloAlFinal = ultimo && !ultimo.yo;
  ops.push(
    db.prepare('UPDATE pendientes SET mensajes = ?1, ultimo_mensaje = ?2, actualizado = ?3 WHERE id = ?4')
      .bind(todos.length, ultimo ? ultimo.t : null, ahora, p.id)
  );
  await db.batch(ops);

  // Claude lee el chat en la revisión diaria (plan de Claude) vía api/por-analizar.
  // ANTHROPIC_API_KEY solo se usa para los mensajes sugeridos al momento.
  const fechasAfectadas = new Set(Object.keys(dias));
  if (nuevos.length) {
    // Los mensajes nuevos dejan viejo el sugerido anterior
    await db.prepare("UPDATE pendientes SET sugerido = '', por_analizar = 1 WHERE id = ?1").bind(p.id).run();
  }
  if (nuevos.length && clienteHabloAlFinal && p.analizado && !(ETAPA[p.etapa] || {}).cierra) {
    // Cliente ya revisado que volvió a escribir: mientras no se analiza: si el cliente escribió al final, toca responderle hoy
    await db.prepare("UPDATE pendientes SET estado = 'pendiente', fecha = ?1 WHERE id = ?2").bind(hoy, p.id).run();
  }

  const desde = new Date(Date.now() - DIAS_REPORTE * 864e5).toISOString().slice(0, 10);
  await recalcularReportes(db, vendedor, [...fechasAfectadas].filter((f) => f >= desde && f <= hoy), lunes);

  const final = await db.prepare('SELECT * FROM pendientes WHERE id = ?1').bind(p.id).first();
  return json({ cliente: final, creado, renombrado, nuevos: nuevos.length, total: todos.length, analizado: false, claude: !!env.ANTHROPIC_API_KEY });
}

async function verChat(db, env, usuario, q) {
  const { p, error } = await pendienteDe(db, usuario, q.get('pendiente'));
  if (error) return error;
  const todos = await leerChat(env.REPORTES_R2, p.vendedor, p.id);
  const n = Math.min(5000, Math.max(1, Number(q.get('ultimos')) || 40));
  return json({ cliente: p, total: todos.length, mensajes: todos.slice(-n) });
}

// Mensaje sugerido: solo cuando el vendedor lo pide
async function sugerir(db, env, usuario, b) {
  if (usuario.soloLectura) return json({ error: 'solo_lectura' }, 403);
  const { p, error } = await pendienteDe(db, usuario, b.pendiente);
  if (error) return error;
  const mensajes = await leerChat(env.REPORTES_R2, p.vendedor, p.id);
  if (!mensajes.length) return json({ error: 'sin_chat', mensaje: 'Este cliente no tiene chat subido.' }, 400);
  if (!env.ANTHROPIC_API_KEY) {
    // Sin llave de API: queda pedido para la siguiente ronda de Claude
    await db.prepare('UPDATE pendientes SET pide_mensaje = 1, pide_indicacion = ?1 WHERE id = ?2').bind(texto(b.indicacion, 300), p.id).run();
    return json({ pedido: true });
  }
  const vend = await db.prepare('SELECT nombre FROM usuarios WHERE id = ?1').bind(p.vendedor).first();
  const sugerido = await sugerirMensaje(
    env,
    { cliente: p.cliente, vendedorNombre: vend?.nombre || p.vendedor, hoy: hoyMx(), previo: p, mensajes },
    texto(b.indicacion, 300)
  );
  if (!sugerido) return json({ error: 'sin_respuesta', mensaje: 'Claude no pudo escribir el mensaje. Intenta de nuevo.' }, 502);
  const final = textoLargo(sugerido, 600);
  await db.prepare('UPDATE pendientes SET sugerido = ?1 WHERE id = ?2').bind(final, p.id).run();
  return json({ sugerido: final });
}

async function borrarPendiente(db, r2, usuario, q) {
  const { p, error } = await pendienteDe(db, usuario, q.get('id'));
  if (error) return error;
  await eliminarCliente(db, r2, p);
  return json({ ok: true });
}

// Borra un cliente con su chat y lo quita de los reportes de los días en que contaba
async function eliminarCliente(db, r2, p) {
  if (r2) await r2.delete(`chats/${p.vendedor}/${p.id}.json`);
  // Días en que contaba este cliente, para quitarlo también de los reportes
  const { results: dias } = await db
    .prepare('SELECT fecha FROM actividad WHERE pendiente = ?1 UNION SELECT fecha FROM etapas_log WHERE pendiente = ?1')
    .bind(p.id)
    .all();
  await db.batch([
    db.prepare('DELETE FROM actividad WHERE pendiente = ?1').bind(p.id),
    db.prepare('DELETE FROM etapas_log WHERE pendiente = ?1').bind(p.id),
    db.prepare('DELETE FROM pendientes WHERE id = ?1').bind(p.id),
  ]);
  const fechas = dias.map((d) => d.fecha);
  if (fechas.length) {
    await recalcularReportes(db, p.vendedor, fechas, lunes);
    // Un día automático que quedó en ceros ya no tiene nada que reportar
    for (const f of fechas) {
      await db
        .prepare(
          `DELETE FROM reportes WHERE vendedor = ?1 AND fecha = ?2 AND manual = 0 AND conversaciones = 0 AND cotizaciones = 0 AND ventas = 0
             AND NOT EXISTS (SELECT 1 FROM pendientes WHERE reporte = reportes.id)`
        )
        .bind(p.vendedor, f)
        .run();
    }
  }
}

// ---------- avisos push ----------

async function guardarSuscripcion(db, usuario, b) {
  const endpoint = String(b.endpoint || '');
  const keys = b.keys || {};
  if (!/^https:\/\//.test(endpoint) || !keys.p256dh || !keys.auth) return json({ error: 'suscripcion_invalida' }, 400);
  await db
    .prepare('INSERT INTO suscripciones (endpoint, usuario, p256dh, auth, creado) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (endpoint) DO UPDATE SET usuario = excluded.usuario, p256dh = excluded.p256dh, auth = excluded.auth')
    .bind(endpoint.slice(0, 1000), usuario.id, String(keys.p256dh).slice(0, 200), String(keys.auth).slice(0, 100), new Date().toISOString())
    .run();
  return json({ ok: true });
}

async function avisar(db, claves, usuarioId, datos) {
  const { results } = await db.prepare('SELECT * FROM suscripciones WHERE usuario = ?1').bind(usuarioId).all();
  let enviados = 0;
  for (const sub of results) {
    try {
      const status = await enviarPush(claves, sub, datos);
      if (status === 404 || status === 410) await db.prepare('DELETE FROM suscripciones WHERE endpoint = ?1').bind(sub.endpoint).run();
      else if (status < 300) enviados++;
    } catch (e) { console.error('push', e); }
  }
  return enviados;
}

function listaNombres(nombres, max = 3) {
  const n = nombres.slice(0, max);
  const resto = nombres.length - n.length;
  return n.join(', ') + (resto > 0 ? ` y ${resto} más` : '');
}

// Un cliente nuevo de chat no entra a los recontactos hasta que Claude lo lee y le pone fecha
const ANALIZADO = 'NOT (analizado IS NULL AND por_analizar = 1) AND demo = 0';

// Aviso de la mañana de un vendedor: sus recontactos de hoy y atrasados, y si no subió chats ayer
async function avisoVendedor(db, v, hoy, ayer) {
  const { results: pend } = await db
    .prepare(`SELECT cliente, fecha FROM pendientes WHERE vendedor = ?1 AND estado = 'pendiente' AND fecha <= ?2 AND ${ANALIZADO} ORDER BY fecha`)
    .bind(v.id, hoy)
    .all();
  const subio = !!(await db.prepare('SELECT 1 FROM actividad WHERE vendedor = ?1 AND fecha = ?2 LIMIT 1').bind(v.id, ayer).first());
  return { pendientes: pend.length, nombres: pend.map((p) => p.cliente), subio, mensaje: mensajeVendedor(v.nombre, pend.map((p) => p.cliente), subio) };
}

function mensajeVendedor(nombre, clientes, subio) {
  const n = clientes.length;
  const lineas = [];
  if (n) lineas.push(listaNombres(clientes, 5));
  if (!subio) lineas.push('No olvides subir tus chats de ayer.');
  return {
    title: n ? `${nombre}, tienes ${n} recontacto${n === 1 ? '' : 's'} hoy` : 'Sube tus chats',
    body: lineas.join('\n') || 'Hoy no tienes recontactos pendientes.',
    url: '/reportes-vendedores/#' + (n ? 'recontactos' : 'subir'),
  };
}

// Resumen para Luis: una línea por vendedor con sus clientes
function mensajeAdmin(filas, sinChats) {
  const total = filas.reduce((t, f) => t + f.nombres.length, 0);
  const lineas = filas.filter((f) => f.nombres.length).map((f) => `${f.nombre} (${f.nombres.length}): ${listaNombres(f.nombres, 4)}`);
  if (sinChats.length) lineas.push(`Sin chats de ayer: ${sinChats.join(', ')}`);
  return {
    title: total ? `Recontactos de hoy: ${total}` : 'Vendedores hoy',
    body: lineas.join('\n') || 'Nadie tiene recontactos para hoy.',
    url: '/reportes-vendedores/#recontactos',
  };
}

async function avisoAdmin(db, hoy, ayer) {
  const { results: vendedores } = await db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 AND pass_hash IS NOT NULL ORDER BY nombre').all();
  const porVendedor = [], filas = [], sinChats = [];
  for (const v of vendedores) {
    const a = await avisoVendedor(db, v, hoy, ayer);
    porVendedor.push({ v, a });
    filas.push({ nombre: v.nombre, nombres: a.nombres });
    if (!a.subio) sinChats.push(v.nombre);
  }
  return { porVendedor, total: filas.reduce((t, f) => t + f.nombres.length, 0), mensaje: mensajeAdmin(filas, sinChats) };
}

async function notificar(db) {
  const claves = await clavesVapid(db);
  const hoy = hoyMx();
  const ayer = diaAnterior(hoy);
  const admin = await avisoAdmin(db, hoy, ayer);
  let enviados = 0;
  for (const { v, a } of admin.porVendedor) {
    if (!a.pendientes && a.subio) continue;
    enviados += await avisar(db, claves, v.id, a.mensaje);
  }
  enviados += await avisar(db, claves, 'admin', admin.mensaje);
  return json({ ok: true, enviados, hoy });
}

// Prueba: el mismo aviso de la mañana, ahora y solo a quien lo pide
async function probarAviso(db, usuario) {
  const hoy = hoyMx();
  const ayer = diaAnterior(hoy);
  const a = usuario.admin ? await avisoAdmin(db, hoy, ayer) : await avisoVendedor(db, usuario, hoy, ayer);
  const hay = usuario.admin ? a.total > 0 : a.pendientes > 0;
  // Si hoy no hay recontactos, manda un ejemplo con nombres inventados para ver cómo se ve
  const m = hay ? a.mensaje
    : usuario.admin ? mensajeAdmin([{ nombre: 'Raquel', nombres: ['Ana López', 'Juan Pérez'] }, { nombre: 'Paola', nombres: ['Carlos Ruiz'] }], [])
    : mensajeVendedor(usuario.nombre, ['Ana López', 'Juan Pérez'], true);
  const n = await avisar(db, await clavesVapid(db), usuario.id, { ...m, title: (hay ? 'Prueba · ' : 'Ejemplo · ') + m.title });
  return json({ ok: true, enviados: n, ejemplo: !hay, aviso: m });
}

// Mensaje corto para avisar a cada vendedor de sus recontactos de hoy y atrasados (sin asteriscos)
async function avisos(db) {
  const hoy = hoyMx();
  const { results } = await db
    .prepare(
      `SELECT p.*, u.nombre AS vendedor_nombre, u.telefono AS vendedor_tel FROM pendientes p
       JOIN usuarios u ON u.id = p.vendedor
       WHERE p.estado = 'pendiente' AND p.fecha <= ?1 AND u.activo = 1 AND ${ANALIZADO} ORDER BY u.nombre, p.fecha`
    )
    .bind(hoy)
    .all();
  const por = {};
  for (const p of results) {
    (por[p.vendedor] ||= { vendedor: p.vendedor, nombre: p.vendedor_nombre, telefono: p.vendedor_tel || '', items: [] }).items.push(p);
  }
  const lista = Object.values(por).map((v) => {
    const lineas = v.items.slice(0, 15).map((p) => {
      const cuando = p.fecha < hoy ? ` (desde ${fechaCorta(p.fecha)})` : '';
      return `- ${p.cliente}${p.telefono ? ' ' + p.telefono : ''}${cuando}`;
    });
    if (v.items.length > 15) lineas.push(`y ${v.items.length - 15} más`);
    const mensaje = `Hola ${v.nombre}, hoy tienes ${v.items.length} recontacto${v.items.length === 1 ? '' : 's'} pendiente${v.items.length === 1 ? '' : 's'}:\n${lineas.join('\n')}\nCuando los atiendas, márcalos como hechos en stroitsurfaces.com/reportes-vendedores`;
    const tel = telWa(v.telefono);
    return {
      vendedor: v.vendedor,
      nombre: v.nombre,
      telefono: v.telefono,
      total: v.items.length,
      atrasados: v.items.filter((p) => p.fecha < hoy).length,
      mensaje,
      enlace: tel ? `https://wa.me/${tel}?text=${encodeURIComponent(mensaje)}` : '',
    };
  });
  const ayer = diaAnterior(hoy);
  const { results: faltan } = await db
    .prepare('SELECT id, nombre FROM usuarios u WHERE activo = 1 AND pass_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reportes r WHERE r.vendedor = u.id AND r.fecha = ?1) ORDER BY nombre')
    .bind(ayer)
    .all();
  return json({ hoy, avisos: lista, ayer, sinReporte: faltan });
}

// ---------- vendedores (admin) ----------

async function listarVendedores(db) {
  const { results } = await db
    .prepare('SELECT id, nombre, telefono, activo, (pass_hash IS NOT NULL) AS con_password FROM usuarios ORDER BY nombre')
    .all();
  return json({ vendedores: results });
}

function slug(nombre) {
  return nombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 30);
}

async function guardarVendedor(db, b) {
  const nombre = texto(b.nombre, 60);
  if (!nombre) return json({ error: 'nombre', mensaje: 'Escribe el nombre.' }, 400);
  let id = texto(b.id, 40).toLowerCase();
  const nuevo = !id;
  if (nuevo) {
    id = slug(nombre);
    if (!id || id === 'admin' || id === 'token' || id.startsWith('demo-')) return json({ error: 'nombre', mensaje: 'Ese nombre no se puede usar.' }, 400);
    if (await existeVendedor(db, id)) return json({ error: 'existe', mensaje: `Ya existe el usuario ${id}.` }, 400);
  } else if (!(await existeVendedor(db, id))) {
    return json({ error: 'no_existe' }, 404);
  }
  const password = String(b.password || '');
  if (password && password.length < 6) return json({ error: 'password', mensaje: 'La contraseña debe tener al menos 6 caracteres.' }, 400);
  const activo = b.activo === false ? 0 : 1;
  const tel = telefono(b.telefono);
  const ahora = new Date().toISOString();

  if (nuevo) {
    await db.prepare('INSERT INTO usuarios (id, nombre, telefono, activo, creado) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, nombre, tel, activo, ahora).run();
  } else {
    await db.prepare('UPDATE usuarios SET nombre = ?1, telefono = ?2, activo = ?3 WHERE id = ?4').bind(nombre, tel, activo, id).run();
  }
  if (password) {
    const { salt, hash } = await hashPassword(password);
    await db.prepare('UPDATE usuarios SET pass_hash = ?1, pass_salt = ?2 WHERE id = ?3').bind(hash, salt, id).run();
  }
  return listarVendedores(db);
}

// ---------- exportación (admin o token) ----------

function csv(filas, columnas) {
  const celda = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '﻿' + [columnas.join(','), ...filas.map((f) => columnas.map((c) => celda(f[c])).join(','))].join('\r\n');
}

async function exportar(db, q) {
  const desde = esFecha(q.get('desde')) ? q.get('desde') : '0000-01-01';
  const hasta = esFecha(q.get('hasta')) ? q.get('hasta') : '9999-12-31';
  const vendedor = texto(q.get('vendedor'), 40).toLowerCase();
  const args = [desde, hasta];
  let extra = '';
  if (vendedor) { args.push(vendedor); extra = ' AND r.vendedor = ?3'; }
  const { results: reportes } = await db
    .prepare(
      `SELECT r.id, r.vendedor, u.nombre AS vendedor_nombre, r.fecha, r.semana, r.anio, r.mes, r.conversaciones, r.cotizaciones,
        r.ventas, r.monto, r.notas, r.creado, r.actualizado
       FROM reportes r LEFT JOIN usuarios u ON u.id = r.vendedor
       WHERE r.fecha BETWEEN ?1 AND ?2${extra} ORDER BY r.fecha, r.vendedor`
    )
    .bind(...args)
    .all();
  const pArgs = vendedor ? [vendedor] : [];
  const { results: pendientes } = await db
    .prepare(
      `SELECT p.id, p.vendedor, u.nombre AS vendedor_nombre, p.reporte, p.cliente, p.telefono, p.fecha, p.nota, p.estado, p.etapa, p.resumen, p.interes, p.sugerido,
        p.monto, p.mensajes, p.ultimo_mensaje, p.creado, p.actualizado
       FROM pendientes p LEFT JOIN usuarios u ON u.id = p.vendedor ${vendedor ? 'WHERE p.vendedor = ?1' : ''} ORDER BY p.fecha, p.id`
    )
    .bind(...pArgs)
    .all();

  const formato = q.get('formato');
  if (formato === 'csv' || formato === 'csv-pendientes') {
    const esPend = formato === 'csv-pendientes';
    const cuerpoCsv = esPend
      ? csv(pendientes, ['vendedor_nombre', 'cliente', 'telefono', 'etapa', 'interes', 'resumen', 'fecha', 'estado', 'nota', 'monto', 'ultimo_mensaje', 'creado'])
      : csv(reportes, ['vendedor_nombre', 'fecha', 'semana', 'anio', 'mes', 'conversaciones', 'cotizaciones', 'ventas', 'monto', 'notas', 'actualizado']);
    return new Response(cuerpoCsv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${esPend ? 'recontactos' : 'reportes'}-${hoyMx()}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  return json({ generado: new Date().toISOString(), hoy: hoyMx(), desde, hasta, reportes, pendientes });
}

// ---------- ruteo ----------

export async function onRequest({ request, env, params, data }) {
  const db = env.REPORTES_DB;
  if (!db) return json({ error: 'sin_db', mensaje: 'Falta enlazar la base de datos REPORTES_DB.' }, 503);
  const usuario = data.usuario;
  if (!usuario) return json({ error: 'sin_sesion' }, 401);

  const ruta = (params.ruta || []).join('/');
  const metodo = request.method;
  const q = new URL(request.url).searchParams;

  if (ruta === 'export' && metodo === 'GET' && usuario.admin) return exportar(db, q);
  if (ruta === 'notificar' && metodo === 'POST' && usuario.admin) return notificar(db);
  if (ruta === 'por-analizar' && metodo === 'GET' && usuario.admin) return porAnalizar(db, env, q);
  if (ruta === 'analisis' && metodo === 'POST' && usuario.admin && !usuario.soloLectura) return guardarAnalisis(db, env, await cuerpo(request));
  if (usuario.porToken) return json({ error: 'no_encontrado' }, 404);
  if (usuario.soloLectura) return json({ error: 'solo_lectura' }, 403);

  if (ruta === 'yo' && metodo === 'GET') {
    const out = { id: usuario.id, nombre: usuario.nombre, admin: usuario.admin, hoy: hoyMx(), etapas: ETAPAS, chats: !!env.REPORTES_R2, claude: !!env.ANTHROPIC_API_KEY,
      vapid: (await clavesVapid(db)).publica };
    if (!usuario.admin) {
      out.demo = await hayDemo(db, usuario);
      const f = await db.prepare('SELECT alias FROM usuarios WHERE id = ?1').bind(usuario.id).first();
      out.alias = JSON.parse((f && f.alias) || '[]');
    }
    if (usuario.admin) {
      out.demo = await hayDemo(db);
      const { results } = await db.prepare('SELECT id, nombre, activo, alias FROM usuarios ORDER BY nombre').all();
      out.vendedores = results.map((v) => ({ ...v, alias: JSON.parse(v.alias || '[]') }));
    }
    return json(out);
  }
  if (ruta === 'reportes' && metodo === 'GET') return listarReportes(db, usuario, q);
  if (ruta === 'estadisticas' && metodo === 'GET') return estadisticas(db, usuario, q);
  if (ruta === 'reporte' && metodo === 'GET') return leerReporte(db, usuario, q);
  if (ruta === 'reporte' && metodo === 'PUT') return guardarReporte(db, usuario, await cuerpo(request));
  if (ruta === 'reporte' && metodo === 'DELETE') return borrarReporte(db, usuario, q);
  if (ruta === 'pendientes' && metodo === 'GET') return listarPendientes(db, usuario, q);
  const r2 = env.REPORTES_R2 || null;
  if (ruta === 'push' && metodo === 'POST') return guardarSuscripcion(db, usuario, await cuerpo(request));
  if (ruta === 'push' && metodo === 'DELETE') {
    const b = await cuerpo(request);
    await db.prepare('DELETE FROM suscripciones WHERE endpoint = ?1 AND usuario = ?2').bind(String(b.endpoint || ''), usuario.id).run();
    return json({ ok: true });
  }
  if (ruta === 'push-prueba' && metodo === 'POST') {
    const b = await cuerpo(request);
    if (b.recontactos) return probarAviso(db, usuario);
    const n = await avisar(db, await clavesVapid(db), usuario.id, { title: 'Avisos activados', body: 'Así te llegarán tus recontactos cada mañana.', url: '/reportes-vendedores/#recontactos' });
    return json({ ok: true, enviados: n });
  }
  if (ruta === 'pendiente' && metodo === 'DELETE') return borrarPendiente(db, r2, usuario, q);
  if (ruta === 'demo' && metodo === 'POST' && !usuario.admin) return cargarDemoVendedor(db, env, usuario);
  if (ruta === 'demo' && metodo === 'DELETE' && !usuario.admin) return borrarDemoVendedor(db, env, usuario);
  if (ruta === 'chat' && metodo === 'POST') return subirChat(db, env, usuario, await cuerpo(request));
  if (ruta === 'chat' && metodo === 'GET') return verChat(db, env, usuario, q);
  if (ruta === 'sugerir' && metodo === 'POST') return sugerir(db, env, usuario, await cuerpo(request));
  if (ruta === 'pendiente' && metodo === 'POST') return nuevoPendiente(db, usuario, await cuerpo(request));
  if (ruta === 'pendiente' && metodo === 'PATCH') return cambiarPendiente(db, env, usuario, await cuerpo(request));

  if (usuario.admin) {
    if (ruta === 'demo' && metodo === 'POST') return cargarDemo(db, env, usuario);
    if (ruta === 'demo' && metodo === 'DELETE') return borrarDemo(db, env);
    if (ruta === 'avisos' && metodo === 'GET') return avisos(db);
    if (ruta === 'vendedores' && metodo === 'GET') return listarVendedores(db);
    if (ruta === 'vendedor' && metodo === 'PUT') return guardarVendedor(db, await cuerpo(request));
  }
  return json({ error: 'no_encontrado' }, 404);
}
