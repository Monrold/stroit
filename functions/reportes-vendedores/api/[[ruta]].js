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
//   PATCH  api/pendiente { id, estado?, fecha?, nota? }
//   GET    api/avisos                    (admin)    → { avisos: [...], sinReporte: [...] }
//   GET    api/vendedores                (admin)    → { vendedores }
//   PUT    api/vendedor { id?, nombre, telefono, password?, activo } (admin)
//   GET    api/export?desde=&hasta=&vendedor=&formato=json|csv  (admin o token REPORTES_API_TOKEN, solo lectura)

import { hashPassword } from '../../../lib/reportes-vendedores.js';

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

  return json({
    reportes,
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
      `INSERT INTO reportes (vendedor, fecha, semana, anio, mes, conversaciones, cotizaciones, ventas, monto, notas, creado, actualizado)
       VALUES (?1, ?11, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
       ON CONFLICT (vendedor, fecha) DO UPDATE SET semana = excluded.semana, anio = excluded.anio, mes = excluded.mes, conversaciones = excluded.conversaciones,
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
  for (const id of previosIds) if (!siguen.has(id)) ops.push(db.prepare('DELETE FROM pendientes WHERE id = ?1').bind(id));
  if (ops.length) await db.batch(ops);

  return leerReporte(db, usuario, new URLSearchParams({ fecha, vendedor }));
}

async function borrarReporte(db, usuario, q) {
  const id = Number(q.get('id'));
  const r = await db.prepare('SELECT vendedor FROM reportes WHERE id = ?1').bind(id).first();
  if (!r) return json({ error: 'no_existe' }, 404);
  if (!usuario.admin && r.vendedor !== usuario.id) return json({ error: 'sin_permiso' }, 403);
  await db.batch([
    db.prepare('DELETE FROM pendientes WHERE reporte = ?1').bind(id),
    db.prepare('DELETE FROM reportes WHERE id = ?1').bind(id),
  ]);
  return json({ ok: true });
}

// ---------- recontactos ----------

async function listarPendientes(db, usuario, q) {
  const estado = ['pendiente', 'hecho', 'todos'].includes(q.get('estado')) ? q.get('estado') : 'pendiente';
  const vendedor = vendedorDe(usuario, q.get('vendedor'));
  const where = [], args = [];
  if (estado !== 'todos') { args.push(estado); where.push(`p.estado = ?${args.length}`); }
  if (vendedor) { args.push(vendedor); where.push(`p.vendedor = ?${args.length}`); }
  const { results } = await db
    .prepare(
      `SELECT p.*, u.nombre AS vendedor_nombre FROM pendientes p LEFT JOIN usuarios u ON u.id = p.vendedor
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${estado === 'hecho' ? 'p.actualizado DESC' : 'p.fecha, p.id'} LIMIT 500`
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
  await db
    .prepare("INSERT INTO pendientes (vendedor, reporte, cliente, telefono, fecha, nota, estado, creado, actualizado) VALUES (?1, NULL, ?2, ?3, ?4, ?5, 'pendiente', ?6, ?6)")
    .bind(vendedor, cliente, telefono(b.telefono), b.fecha, texto(b.nota, 500), ahora)
    .run();
  return json({ ok: true });
}

async function cambiarPendiente(db, usuario, b) {
  const id = Number(b.id);
  const p = await db.prepare('SELECT vendedor FROM pendientes WHERE id = ?1').bind(id).first();
  if (!p) return json({ error: 'no_existe' }, 404);
  if (!usuario.admin && p.vendedor !== usuario.id) return json({ error: 'sin_permiso' }, 403);
  const sets = [], args = [];
  if (b.estado !== undefined) {
    if (!['pendiente', 'hecho'].includes(b.estado)) return json({ error: 'estado_invalido' }, 400);
    args.push(b.estado); sets.push(`estado = ?${args.length}`);
  }
  if (b.fecha !== undefined) {
    if (!esFecha(b.fecha)) return json({ error: 'fecha_invalida' }, 400);
    args.push(b.fecha); sets.push(`fecha = ?${args.length}`);
  }
  if (b.nota !== undefined) { args.push(texto(b.nota, 500)); sets.push(`nota = ?${args.length}`); }
  if (!sets.length) return json({ error: 'sin_cambios' }, 400);
  args.push(new Date().toISOString()); sets.push(`actualizado = ?${args.length}`);
  args.push(id);
  await db.prepare(`UPDATE pendientes SET ${sets.join(', ')} WHERE id = ?${args.length}`).bind(...args).run();
  return json({ ok: true });
}

// Mensaje corto para avisar a cada vendedor de sus recontactos de hoy y atrasados (sin asteriscos)
async function avisos(db) {
  const hoy = hoyMx();
  const { results } = await db
    .prepare(
      `SELECT p.*, u.nombre AS vendedor_nombre, u.telefono AS vendedor_tel FROM pendientes p
       JOIN usuarios u ON u.id = p.vendedor
       WHERE p.estado = 'pendiente' AND p.fecha <= ?1 AND u.activo = 1 ORDER BY u.nombre, p.fecha`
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
    if (!id || id === 'admin' || id === 'token') return json({ error: 'nombre', mensaje: 'Ese nombre no se puede usar.' }, 400);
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
      `SELECT p.id, p.vendedor, u.nombre AS vendedor_nombre, p.reporte, p.cliente, p.telefono, p.fecha, p.nota, p.estado, p.creado, p.actualizado
       FROM pendientes p LEFT JOIN usuarios u ON u.id = p.vendedor ${vendedor ? 'WHERE p.vendedor = ?1' : ''} ORDER BY p.fecha, p.id`
    )
    .bind(...pArgs)
    .all();

  const formato = q.get('formato');
  if (formato === 'csv' || formato === 'csv-pendientes') {
    const esPend = formato === 'csv-pendientes';
    const cuerpoCsv = esPend
      ? csv(pendientes, ['vendedor_nombre', 'cliente', 'telefono', 'fecha', 'estado', 'nota', 'creado'])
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
  if (usuario.soloLectura) return json({ error: 'solo_lectura' }, 403);

  if (ruta === 'yo' && metodo === 'GET') {
    const out = { id: usuario.id, nombre: usuario.nombre, admin: usuario.admin, hoy: hoyMx() };
    if (usuario.admin) {
      const { results } = await db.prepare('SELECT id, nombre, activo FROM usuarios ORDER BY nombre').all();
      out.vendedores = results;
    }
    return json(out);
  }
  if (ruta === 'reportes' && metodo === 'GET') return listarReportes(db, usuario, q);
  if (ruta === 'reporte' && metodo === 'GET') return leerReporte(db, usuario, q);
  if (ruta === 'reporte' && metodo === 'PUT') return guardarReporte(db, usuario, await cuerpo(request));
  if (ruta === 'reporte' && metodo === 'DELETE') return borrarReporte(db, usuario, q);
  if (ruta === 'pendientes' && metodo === 'GET') return listarPendientes(db, usuario, q);
  if (ruta === 'pendiente' && metodo === 'POST') return nuevoPendiente(db, usuario, await cuerpo(request));
  if (ruta === 'pendiente' && metodo === 'PATCH') return cambiarPendiente(db, usuario, await cuerpo(request));

  if (usuario.admin) {
    if (ruta === 'avisos' && metodo === 'GET') return avisos(db);
    if (ruta === 'vendedores' && metodo === 'GET') return listarVendedores(db);
    if (ruta === 'vendedor' && metodo === 'PUT') return guardarVendedor(db, await cuerpo(request));
  }
  return json({ error: 'no_encontrado' }, 404);
}
