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
      'pass_hash TEXT, pass_salt TEXT, activo INTEGER NOT NULL DEFAULT 1, creado TEXT NOT NULL)'
    ),
    db.prepare(
      'CREATE TABLE IF NOT EXISTS reportes (id INTEGER PRIMARY KEY AUTOINCREMENT, vendedor TEXT NOT NULL, ' +
      'fecha TEXT NOT NULL, semana TEXT NOT NULL, anio INTEGER NOT NULL, mes INTEGER NOT NULL, conversaciones INTEGER NOT NULL DEFAULT 0, ' +
      'cotizaciones INTEGER NOT NULL DEFAULT 0, ventas INTEGER NOT NULL DEFAULT 0, monto REAL NOT NULL DEFAULT 0, ' +
      'notas TEXT, creado TEXT NOT NULL, actualizado TEXT NOT NULL, UNIQUE (vendedor, fecha))'
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS reportes_periodo ON reportes (anio, mes)'),
    db.prepare(
      'CREATE TABLE IF NOT EXISTS pendientes (id INTEGER PRIMARY KEY AUTOINCREMENT, vendedor TEXT NOT NULL, ' +
      'reporte INTEGER, cliente TEXT NOT NULL, telefono TEXT, fecha TEXT NOT NULL, nota TEXT, ' +
      "estado TEXT NOT NULL DEFAULT 'pendiente', creado TEXT NOT NULL, actualizado TEXT NOT NULL)"
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS pendientes_fecha ON pendientes (estado, fecha)'),
    ...VENDEDORES_INICIALES.map(([id, nombre]) =>
      db.prepare('INSERT OR IGNORE INTO usuarios (id, nombre, activo, creado) VALUES (?1, ?2, 1, ?3)').bind(id, nombre, new Date().toISOString())
    ),
  ]);
  esquemaListo = true;
}
