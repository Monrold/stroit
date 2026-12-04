// Chats de WhatsApp exportados: los junta con lo ya subido, cuenta la actividad por día,
// le pide a Claude la etapa y el siguiente paso, y recalcula los reportes diarios.
//
// Los mensajes completos viven en R2 (REPORTES_R2) como JSON: chats/<vendedor>/<cliente id>.json
// Claude solo corre si existe el secret ANTHROPIC_API_KEY.

import Anthropic from '@anthropic-ai/sdk';
import { ETAPAS } from './reportes-vendedores.js';

const ETAPA = Object.fromEntries(ETAPAS.map((e) => [e.id, e]));
const MAX_MENSAJES = 20000; // por cliente, se guardan los más recientes
const MAX_TEXTO = 4000; // caracteres por mensaje
// El análisis de cada chat corre con Haiku (barato, basta para clasificar la etapa).
// El mensaje sugerido solo se genera cuando el vendedor lo pide, con Opus.
const MODELO_ANALISIS = 'claude-haiku-5-5';
const MODELO_MENSAJE = 'claude-opus-5-5';
const CONTEXTO_CHARS = 24000; // cuánto del final del chat lee Claude

export function normalizarNombre(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim()
    .slice(0, 80);
}

const esFechaHora = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(String(s || ''));

// Limpia lo que manda el navegador: [{ t: 'YYYY-MM-DDTHH:MM:SS', de, yo, texto }]
export function limpiarMensajes(lista) {
  const out = [];
  for (const m of Array.isArray(lista) ? lista : []) {
    if (!m || !esFechaHora(m.t)) continue;
    const texto = String(m.texto ?? '').slice(0, MAX_TEXTO);
    if (!texto.trim()) continue;
    out.push({ t: m.t.length === 16 ? m.t + ':00' : m.t, de: String(m.de || '').slice(0, 80), yo: !!m.yo, texto });
  }
  return out;
}

const llave = (m) => `${m.t}|${m.yo ? 1 : 0}|${m.texto.slice(0, 200)}`;

// Junta mensajes viejos y nuevos sin repetir; devuelve { todos, nuevos }
// Huella de una conversación: sus primeros mensajes. Un export nuevo del mismo chat empieza igual
// aunque el contacto haya cambiado de nombre, así que sirve para reconocer al mismo cliente.
export async function huella(mensajes) {
  const orden = mensajes.slice().sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)).slice(0, 3);
  if (orden.length < 2) return null;
  const datos = new TextEncoder().encode(orden.map(llave).join('\n'));
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', datos));
  return [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function juntar(previos, entrantes) {
  const vistos = new Set(previos.map(llave));
  const nuevos = [];
  for (const m of entrantes) {
    const k = llave(m);
    if (vistos.has(k)) continue;
    vistos.add(k);
    nuevos.push(m);
  }
  const todos = previos.concat(nuevos).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return { todos: todos.slice(-MAX_MENSAJES), nuevos };
}

export async function leerChat(r2, vendedor, id) {
  if (!r2) return [];
  const obj = await r2.get(`chats/${vendedor}/${id}.json`);
  if (!obj) return [];
  try { return (await obj.json()).mensajes || []; } catch { return []; }
}

export async function guardarChat(r2, vendedor, id, mensajes) {
  await r2.put(`chats/${vendedor}/${id}.json`, JSON.stringify({ mensajes }), {
    httpMetadata: { contentType: 'application/json' },
  });
}

// Mensajes por día, para la tabla actividad
export function porDia(mensajes) {
  const dias = {};
  for (const m of mensajes) {
    const d = (dias[m.t.slice(0, 10)] ||= { enviados: 0, recibidos: 0 });
    if (m.yo) d.enviados++; else d.recibidos++;
  }
  return dias;
}

// ---------- Claude ----------

const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['etapa', 'fecha_etapa', 'resumen', 'interes', 'recontactar_el', 'monto_venta'],
  properties: {
    etapa: { type: 'string', enum: ETAPAS.map((e) => e.id) },
    fecha_etapa: { type: 'string', description: 'YYYY-MM-DD: día del mensaje en que el cliente llegó a esa etapa' },
    resumen: { type: 'string', description: 'Máximo 2 frases: quién es, qué quiere y en qué quedó' },
    interes: { type: 'string', description: 'Material, marca o proyecto que le interesa, corto. Vacío si no se sabe' },
    recontactar_el: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'YYYY-MM-DD o null si ya no hay que recontactar' },
    monto_venta: { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Monto en MXN si la venta se cerró y se menciona; si no, null' },
  },
};

const SISTEMA = `Eres el asistente comercial de Stroit Surfaces (distribuidor de Cosentino: Dekton, Silestone, Sensa; y de porcelanato Cesantoni) en México.
Lees el chat de WhatsApp entre un vendedor y un cliente y devuelves el estado del cliente en el embudo de ventas.

Etapas, en orden:
- nuevo: solo saludo o primer contacto; aún no sabemos qué necesita.
- perfilado: ya sabemos qué busca (proyecto, uso, medidas, material o presupuesto), pero no se ha enviado cotización.
- cotizado: el vendedor ya envió precio o cotización formal.
- negociacion: después de cotizar, el cliente pregunta por descuentos, formas de pago, tiempos, muestras o compara opciones.
- vendido: el cliente confirmó la compra, pagó o dio anticipo.
- perdido: el cliente dijo que no, compró en otro lado, o lleva mucho tiempo sin responder pese a varios recontactos.

Reglas:
- Basa todo en lo que dice el chat. Si dudas entre dos etapas, elige la anterior.
- fecha_etapa es el día del mensaje que muestra la etapa, no hoy.
- recontactar_el: si el cliente dio una fecha, úsala; si el vendedor espera respuesta, 2 días hábiles después del último mensaje del vendedor; si el cliente escribió al final y no le han contestado, hoy; null si es vendido o perdido.
- Responde solo con el JSON pedido.`;

export function transcripcion(mensajes, max = CONTEXTO_CHARS) {
  let txt = '';
  for (let i = mensajes.length - 1; i >= 0; i--) {
    const m = mensajes[i];
    const linea = `[${m.t.replace('T', ' ').slice(0, 16)}] ${m.yo ? 'Vendedor' : 'Cliente'}: ${m.texto}\n`;
    if (txt.length + linea.length > max) {
      txt = '[…mensajes anteriores omitidos…]\n' + txt;
      break;
    }
    txt = linea + txt;
  }
  return txt;
}

function contextoChat({ cliente, vendedorNombre, hoy, previo, mensajes }) {
  return (
    `Hoy es ${hoy}. Vendedor: ${vendedorNombre}. Cliente: ${cliente}.\n` +
    (previo?.resumen ? `Lo que sabíamos antes: etapa ${previo.etapa}; ${previo.resumen}\n` : '') +
    `\nChat:\n${transcripcion(mensajes)}`
  );
}

function errorClaude(e) {
  if (e instanceof Anthropic.APIError) console.error('Claude', e.status, e.message);
  else console.error('Claude', e);
}

export async function analizar(env, datos) {
  if (!env.ANTHROPIC_API_KEY || !datos.mensajes.length) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  try {
    const res = await client.messages.create({
      model: MODELO_ANALISIS,
      max_tokens: 4000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
      system: SISTEMA,
      messages: [{ role: 'user', content: contextoChat(datos) }],
    });
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return null;
    const texto = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const r = JSON.parse(texto);
    if (!ETAPA[r.etapa]) return null;
    return r;
  } catch (e) {
    errorClaude(e);
    return null;
  }
}

const SISTEMA_MENSAJE = `Eres el asistente comercial de Stroit Surfaces (distribuidor de Cosentino: Dekton, Silestone, Sensa; y de porcelanato Cesantoni) en México.
Lees el chat de WhatsApp entre un vendedor y un cliente y escribes el siguiente mensaje que el vendedor le puede mandar al cliente.
Reglas: español de México, corto, cálido, sin asteriscos ni listas, máximo 3 líneas. No repitas precios que ya se enviaron. Que avance la venta según en qué quedó la conversación.
Responde solo con el texto del mensaje, sin comillas ni explicaciones.`;

// Mensaje sugerido a pedido del vendedor. Devuelve el texto o null.
export async function sugerirMensaje(env, datos, indicacion) {
  if (!env.ANTHROPIC_API_KEY || !datos.mensajes.length) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const extra = indicacion ? `\n\nIndicación del vendedor para este mensaje: ${indicacion}` : '';
  try {
    const res = await client.beta.messages.create({
      model: MODELO_MENSAJE,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: SISTEMA_MENSAJE,
      messages: [{ role: 'user', content: contextoChat(datos) + extra }],
    });
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return null;
    const texto = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    return texto || null;
  } catch (e) {
    errorClaude(e);
    return null;
  }
}

// Recalcula los reportes automáticos (manual = 0) de un vendedor en esos días
export async function recalcularReportes(db, vendedor, fechas, lunes) {
  const ahora = new Date().toISOString();
  for (const fecha of fechas) {
    const act = await db
      .prepare('SELECT COUNT(*) AS n FROM actividad WHERE vendedor = ?1 AND fecha = ?2 AND enviados > 0')
      .bind(vendedor, fecha)
      .first();
    const et = await db
      .prepare(
        `SELECT SUM(l.etapa = 'cotizado') AS cot, SUM(l.etapa = 'vendido') AS ven,
          COALESCE(SUM(CASE WHEN l.etapa = 'vendido' THEN p.monto END), 0) AS monto
         FROM etapas_log l LEFT JOIN pendientes p ON p.id = l.pendiente WHERE l.vendedor = ?1 AND l.fecha = ?2`
      )
      .bind(vendedor, fecha)
      .first();
    const [anio, mes] = fecha.split('-').map(Number);
    await db
      .prepare(
        `INSERT INTO reportes (vendedor, fecha, semana, anio, mes, conversaciones, cotizaciones, ventas, monto, notas, manual, creado, actualizado)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '', 0, ?10, ?10)
         ON CONFLICT (vendedor, fecha) DO UPDATE SET conversaciones = excluded.conversaciones, cotizaciones = excluded.cotizaciones,
           ventas = excluded.ventas, monto = excluded.monto, actualizado = excluded.actualizado
         WHERE reportes.manual = 0`
      )
      .bind(vendedor, fecha, lunes(fecha), anio, mes, act.n || 0, et.cot || 0, et.ven || 0, et.monto || 0, ahora)
      .run();
  }
}
