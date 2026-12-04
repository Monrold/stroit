// Protege /reportes-vendedores/ con usuario y contraseña.
//
// Cloudflare Pages → Settings → Variables and Secrets (como Secret, en Production):
//   REPORTES_ADMIN_PASSWORD  contraseña del administrador (usuario "admin"). Obligatoria.
//   REPORTES_API_TOKEN       token para leer los datos (api/export) y disparar los avisos diarios (api/notificar). Opcional.
// Binding D1: REPORTES_DB (base "reportes-vendedores").
//
// Los vendedores viven en la tabla usuarios de la D1; el administrador les pone contraseña
// desde la pestaña Vendedores. Cada sesión es una cookie firmada (HttpOnly, SESION_DIAS).
// Cambiar la contraseña de un vendedor cierra sus sesiones; cambiar la del admin cierra todas.

import { esquema, verificarPassword, igual, firmar } from '../../lib/reportes-vendedores.js';

const BASE = '/reportes-vendedores';
const LOGIN = BASE + '/acceso';
const SALIR = BASE + '/salir';
const EXPORT = BASE + '/api/export';
const NOTIFICAR = BASE + '/api/notificar';
const CON_TOKEN = new Set([EXPORT, NOTIFICAR, BASE + '/api/por-analizar', BASE + '/api/analisis']); // aceptan REPORTES_API_TOKEN
const COOKIE = 'reportes_vendedores';
const SESION_DIAS = 30;

function leerCookie(request, nombre) {
  const raw = request.headers.get('Cookie') || '';
  for (const parte of raw.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nombre) return v.join('=');
  }
  return null;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// Lo que se firma incluye el hash de la contraseña: si cambia, la cookie deja de valer
function huella(usuario) {
  return usuario.admin ? 'admin' : usuario.pass_hash || '';
}

async function usuarioDeCookie(request, env, db) {
  const valor = leerCookie(request, COOKIE);
  if (!valor) return null;
  const [id, exp, sig] = valor.split('.');
  if (!id || !exp || !sig || Number(exp) < Date.now()) return null;
  let usuario;
  if (id === 'admin') {
    usuario = { id: 'admin', nombre: 'Administrador', admin: true };
  } else {
    if (!db) return null;
    const fila = await db.prepare('SELECT id, nombre, pass_hash, activo FROM usuarios WHERE id = ?1').bind(id).first();
    if (!fila || !fila.activo || !fila.pass_hash) return null;
    usuario = { id: fila.id, nombre: fila.nombre, admin: false, pass_hash: fila.pass_hash };
  }
  const esperado = await firmar(env.REPORTES_ADMIN_PASSWORD, `rv:${id}:${exp}:${huella(usuario)}`);
  if (!(await igual(sig, esperado))) return null;
  delete usuario.pass_hash;
  return usuario;
}

async function cookieSesion(env, usuario) {
  const exp = Date.now() + SESION_DIAS * 864e5;
  const sig = await firmar(env.REPORTES_ADMIN_PASSWORD, `rv:${usuario.id}:${exp}:${huella(usuario)}`);
  return `${COOKIE}=${usuario.id}.${exp}.${sig}; Path=${BASE}; Max-Age=${SESION_DIAS * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

function escapar(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function paginaAcceso(error, status = 200, usuarioPrevio = '') {
  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Reportes de vendedores</title>
<meta property="og:title" content="Reportes de vendedores">
<meta property="og:description" content="Reporte semanal y recontactos pendientes.">
<link rel="icon" href="${BASE}/assets/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="${BASE}/manifest.webmanifest">
<link rel="apple-touch-icon" href="${BASE}/assets/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Reportes">
<meta name="theme-color" content="#000000">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:#141518;font-family:Figtree,Arial,sans-serif;color:#111;display:flex;align-items:center;justify-content:center;padding:16px}
.card{width:100%;max-width:420px;background:#fff;border-radius:22px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.35)}
.head{background:#000;color:#fff;padding:34px 32px 28px;text-align:center}
.head b{display:block;font-size:24px;font-weight:700;letter-spacing:-.01em}
.head span{display:block;margin-top:6px;color:#aaa;font-size:14px;letter-spacing:.16em;text-transform:uppercase}
form{padding:28px 32px 32px}
label{display:block;font-size:14px;font-weight:600;color:#333;margin:0 0 8px}
input{width:100%;font:inherit;font-size:16px;padding:13px 14px;border:1px solid #d4d4d4;border-radius:12px;outline:none;margin-bottom:16px}
input:focus{border-color:#000;box-shadow:0 0 0 3px rgba(0,0,0,.08)}
button{width:100%;font:inherit;font-size:16px;font-weight:600;padding:14px;border:0;border-radius:999px;background:#000;color:#fff;cursor:pointer}
button:hover{background:#222}
.err{margin:-4px 0 14px;color:#b00020;font-size:14px}
</style></head>
<body>
<main class="card">
  <div class="head"><b>Reportes de vendedores</b><span>Acceso</span></div>
  <form method="post" action="${LOGIN}" autocomplete="on">
    <label for="usuario">Usuario</label>
    <input id="usuario" name="usuario" autocapitalize="none" autocomplete="username" value="${escapar(usuarioPrevio)}" required ${usuarioPrevio ? '' : 'autofocus'}>
    <label for="password">Contraseña</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required ${usuarioPrevio ? 'autofocus' : ''}>
    ${error ? `<p class="err" role="alert">${escapar(error)}</p>` : ''}
    <button type="submit">Entrar</button>
  </form>
</main>
</body></html>`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

function redirigir(destino, cookie) {
  const headers = new Headers({ Location: destino, 'Cache-Control': 'no-store' });
  if (cookie) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 303, headers });
}

async function login(request, env, db) {
  let usuario = '', password = '';
  try {
    const form = await request.formData();
    usuario = String(form.get('usuario') || '').trim().toLowerCase();
    password = String(form.get('password') || '');
  } catch { /* cuerpo inválido */ }

  let encontrado = null;
  if (usuario === 'admin') {
    if (await igual(password, env.REPORTES_ADMIN_PASSWORD)) encontrado = { id: 'admin', admin: true };
  } else if (db && usuario) {
    const fila = await db
      .prepare('SELECT id, nombre, pass_hash, pass_salt, activo FROM usuarios WHERE id = ?1')
      .bind(usuario)
      .first();
    if (fila && fila.activo && fila.pass_hash && (await verificarPassword(password, fila.pass_salt, fila.pass_hash))) {
      encontrado = { id: fila.id, admin: false, pass_hash: fila.pass_hash };
    }
  }
  if (!encontrado) {
    await new Promise((r) => setTimeout(r, 700)); // frena intentos repetidos
    return paginaAcceso('Usuario o contraseña incorrectos.', 401, usuario);
  }
  return redirigir(BASE + '/', await cookieSesion(env, encontrado));
}

export async function onRequest(context) {
  const { request, env, next, data } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  // La app instalable pide su manifest, íconos y service worker sin sesión
  if (/^\/reportes-vendedores\/(assets\/(favicon\.svg|icon-\d+\.png|apple-touch-icon\.png)|manifest\.webmanifest|sw\.js)$/.test(path)) return next();

  if (!env.REPORTES_ADMIN_PASSWORD) {
    return new Response('Reportes no configurados: falta REPORTES_ADMIN_PASSWORD.', { status: 503 });
  }
  const db = env.REPORTES_DB || null;
  if (db) await esquema(db);

  // Lectura externa y avisos programados con token (Claude, GitHub Actions). No usan cookie.
  if (CON_TOKEN.has(path)) {
    const auth = request.headers.get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token') || '';
    if (env.REPORTES_API_TOKEN && token && (await igual(token, env.REPORTES_API_TOKEN))) {
      data.usuario = { id: 'token', nombre: 'Token', admin: true, soloLectura: path === EXPORT, porToken: true };
      return next();
    }
    // Sin token válido, se acepta la sesión del administrador (botón Descargar CSV)
  }

  if (path === SALIR) {
    return redirigir(BASE + '/', `${COOKIE}=; Path=${BASE}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  }

  if (path === LOGIN) {
    if (request.method !== 'POST') return redirigir(BASE + '/');
    return login(request, env, db);
  }

  const usuario = await usuarioDeCookie(request, env, db);
  if (!usuario || (CON_TOKEN.has(path) && !usuario.admin)) {
    if (path.startsWith(BASE + '/api/')) return json({ error: 'sin_sesion', mensaje: 'Inicia sesión de nuevo.' }, 401);
    return paginaAcceso('', 200);
  }
  data.usuario = usuario;

  const response = await next();
  const res = new Response(response.body, response);
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return res;
}
