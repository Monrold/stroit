// Web Push sin dependencias (RFC 8291 aes128gcm + RFC 8292 VAPID), con WebCrypto de Workers.
// Las claves VAPID se generan solas la primera vez y se guardan en la D1 (tabla ajustes).

const enc = new TextEncoder();

export function b64url(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function deB64url(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function concat(...partes) {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of partes) { out.set(p, o); o += p.length; }
  return out;
}

async function hkdf(salt, ikm, info, largo) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, largo * 8));
}

// Claves VAPID: { publica (b64url, 65 bytes), jwk privada }
export async function clavesVapid(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)').run();
  const fila = await db.prepare("SELECT valor FROM ajustes WHERE clave = 'vapid'").first();
  if (fila) return JSON.parse(fila.valor);
  const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publica = b64url(await crypto.subtle.exportKey('raw', par.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', par.privateKey);
  const valor = { publica, jwk };
  await db.prepare("INSERT OR IGNORE INTO ajustes (clave, valor) VALUES ('vapid', ?1)").bind(JSON.stringify(valor)).run();
  const guardada = await db.prepare("SELECT valor FROM ajustes WHERE clave = 'vapid'").first();
  return JSON.parse(guardada.valor);
}

async function jwtVapid(claves, endpoint, contacto) {
  const aud = new URL(endpoint).origin;
  const cab = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const cuerpo = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto })));
  const key = await crypto.subtle.importKey('jwk', claves.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const firma = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(cab + '.' + cuerpo));
  return cab + '.' + cuerpo + '.' + b64url(firma);
}

export async function cifrar(sub, payload) {
  const uaPublic = deB64url(sub.p256dh);
  const authSecret = deB64url(sub.auth);
  const efimera = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', efimera.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const compartido = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, efimera.privateKey, 256));

  const ikm = await hkdf(authSecret, compartido, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plano = concat(enc.encode(payload), new Uint8Array([2]));
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plano));

  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cifrado);
}

// Envía un aviso. Devuelve el status HTTP (404/410 = suscripción vencida, hay que borrarla)
export async function enviarPush(claves, sub, datos, contacto = 'https://stroitsurfaces.com') {
  const cuerpo = await cifrar(sub, JSON.stringify(datos));
  const jwt = await jwtVapid(claves, sub.endpoint, contacto);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '43200',
      Urgency: 'normal',
      Authorization: `vapid t=${jwt}, k=${claves.publica}`,
    },
    body: cuerpo,
  });
  return res.status;
}
