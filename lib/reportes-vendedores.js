// Código compartido por functions/reportes-vendedores (middleware y API).
// Vive fuera de functions/ para que Cloudflare Pages no lo publique como ruta.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function firmar(secreto, dato) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(dato)));
}

// Comparación de tiempo constante sobre el hash de ambos valores
export async function igual(a, b) {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const va = new Uint8Array(ha), vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

// PBKDF2 (100 000 iteraciones es el máximo que permite Workers)
async function derivar(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256));
}

export async function hashPassword(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await derivar(password, salt) };
}

export async function verificarPassword(password, salt, hash) {
  if (!salt || !hash) return false;
  return igual(await derivar(password, salt), hash);
}

// Etapas del embudo, en orden. Claude las asigna al leer cada chat; el vendedor puede corregirlas.
// cierra: al entrar, el recontacto queda como hecho. motivo: al ponerla a mano se pide una nota.
export const ETAPAS = [
  { id: 'nuevo', nombre: 'Nuevo contacto', orden: 0 },
  { id: 'perfilado', nombre: 'Perfilado', orden: 1 },
  { id: 'cotizado', nombre: 'Cotizado', orden: 2 },
  { id: 'negociacion', nombre: 'Negociación', orden: 3 },
  { id: 'vendido', nombre: 'Vendido', orden: 4, cierra: true },
  { id: 'perdido', nombre: 'Perdido', orden: 4, cierra: true, motivo: true },
];

const VENDEDORES_INICIALES = [
  ['raquel', 'Raquel'],
  ['paola', 'Paola'],
  ['gerardo', 'Gerardo'],
];

let esquemaListo = false;
export async function esquema(db) {
  if (esquemaListo) return;
  await db.batch([
    db.prepare(
      'CREATE TABLE IF NOT EXISTS usuarios (id TEXT PRIMARY KEY, nombre TEXT NOT NULL, telefono TEXT, ' +
      "pass_hash TEXT, pass_salt TEXT, activo INTEGER NOT NULL DEFAULT 1, alias TEXT NOT NULL DEFAULT '[]', creado TEXT NOT NULL)"
    ),
    // Un reporte por vendedor y día. manual = 1 si alguien lo corrigió a mano (los chats ya no lo recalculan)
    db.prepare(
      'CREATE TABLE IF NOT EXISTS reportes (id INTEGER PRIMARY KEY AUTOINCREMENT, vendedor TEXT NOT NULL, ' +
      'fecha TEXT NOT NULL, semana TEXT NOT NULL, anio INTEGER NOT NULL, mes INTEGER NOT NULL, conversaciones INTEGER NOT NULL DEFAULT 0, ' +
      'cotizaciones INTEGER NOT NULL DEFAULT 0, ventas INTEGER NOT NULL DEFAULT 0, monto REAL NOT NULL DEFAULT 0, ' +
      'notas TEXT, manual INTEGER NOT NULL DEFAULT 0, creado TEXT NOT NULL, actualizado TEXT NOT NULL, UNIQUE (vendedor, fecha))'
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS reportes_periodo ON reportes (anio, mes)'),
    // Clientes (con su recontacto y su etapa). chat_nombre: nombre del chat de WhatsApp, para juntar subidas
    db.prepare(
      'CREATE TABLE IF NOT EXISTS pendientes (id INTEGER PRIMARY KEY AUTOINCREMENT, vendedor TEXT NOT NULL, ' +
      'reporte INTEGER, cliente TEXT NOT NULL, telefono TEXT, fecha TEXT NOT NULL, nota TEXT, ' +
      "estado TEXT NOT NULL DEFAULT 'pendiente', etapa TEXT NOT NULL DEFAULT 'nuevo', etapa_fija INTEGER NOT NULL DEFAULT 0, " +
      'chat_nombre TEXT, mensajes INTEGER NOT NULL DEFAULT 0, ultimo_mensaje TEXT, resumen TEXT, interes TEXT, sugerido TEXT, ' +
      'monto REAL, analizado TEXT, por_analizar INTEGER NOT NULL DEFAULT 0, pide_mensaje INTEGER NOT NULL DEFAULT 0, pide_indicacion TEXT, ' +
      'creado TEXT NOT NULL, actualizado TEXT NOT NULL)'
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS pendientes_fecha ON pendientes (estado, fecha)'),
    db.prepare('CREATE INDEX IF NOT EXISTS pendientes_chat ON pendientes (vendedor, chat_nombre)'),
    // Mensajes por cliente y día (para contar conversaciones atendidas)
    db.prepare(
      'CREATE TABLE IF NOT EXISTS actividad (pendiente INTEGER NOT NULL, vendedor TEXT NOT NULL, fecha TEXT NOT NULL, ' +
      'enviados INTEGER NOT NULL DEFAULT 0, recibidos INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pendiente, fecha))'
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS actividad_fecha ON actividad (vendedor, fecha)'),
    // Cuándo entró cada cliente a cada etapa (para contar cotizaciones y ventas por día)
    db.prepare(
      'CREATE TABLE IF NOT EXISTS etapas_log (id INTEGER PRIMARY KEY AUTOINCREMENT, pendiente INTEGER NOT NULL, vendedor TEXT NOT NULL, ' +
      'etapa TEXT NOT NULL, fecha TEXT NOT NULL, origen TEXT NOT NULL, creado TEXT NOT NULL, UNIQUE (pendiente, etapa))'
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS etapas_log_fecha ON etapas_log (vendedor, fecha)'),
    // Avisos push (app instalada en celular o compu). usuario = id del vendedor o 'admin'
    db.prepare(
      'CREATE TABLE IF NOT EXISTS suscripciones (endpoint TEXT PRIMARY KEY, usuario TEXT NOT NULL, p256dh TEXT NOT NULL, ' +
      'auth TEXT NOT NULL, creado TEXT NOT NULL)'
    ),
    ...VENDEDORES_INICIALES.map(([id, nombre]) =>
      db.prepare('INSERT OR IGNORE INTO usuarios (id, nombre, activo, creado) VALUES (?1, ?2, 1, ?3)').bind(id, nombre, new Date().toISOString())
    ),
  ]);
  // Columnas agregadas después de crear la tabla (falla sin problema si ya existen)
  for (const sql of ['ALTER TABLE pendientes ADD COLUMN huella TEXT', 'ALTER TABLE pendientes ADD COLUMN demo INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare(sql).run(); } catch { /* ya existe */ }
  }
  await db.prepare('CREATE INDEX IF NOT EXISTS pendientes_huella ON pendientes (vendedor, huella)').run();
  esquemaListo = true;
}
