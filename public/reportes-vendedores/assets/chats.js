// Lee chats exportados de WhatsApp (zip o txt) en el navegador y los convierte en mensajes.
// Formatos: iPhone "[04/12/26, 13:27:05] Nombre: texto", Android "04/12/26, 13:27 - Nombre: texto",
// y variantes con a. m./p. m. o AM/PM, día/mes o mes/día (se detecta por el archivo completo).
(function () {
  'use strict';

  // ---------- zip (sin librerías: DecompressionStream) ----------
  function u16(v, o) { return v.getUint16(o, true); }
  function u32(v, o) { return v.getUint32(o, true); }

  function inflar(bytes) {
    if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('Este navegador no puede abrir zip. Actualízalo o sube el .txt.'));
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  function leerZip(buf) {
    var v = new DataView(buf);
    var fin = -1;
    for (var i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
      if (u32(v, i) === 0x06054b50) { fin = i; break; }
    }
    if (fin < 0) return Promise.reject(new Error('El zip está dañado.'));
    var total = u16(v, fin + 10), pos = u32(v, fin + 16);
    var entradas = [];
    var dec = new TextDecoder('utf-8');
    for (var n = 0; n < total; n++) {
      if (u32(v, pos) !== 0x02014b50) break;
      var metodo = u16(v, pos + 10), comp = u32(v, pos + 20);
      var nl = u16(v, pos + 28), el = u16(v, pos + 30), cl = u16(v, pos + 32), local = u32(v, pos + 42);
      var nombre = dec.decode(new Uint8Array(buf, pos + 46, nl));
      entradas.push({ nombre: nombre, metodo: metodo, comp: comp, local: local });
      pos += 46 + nl + el + cl;
    }
    return Promise.resolve(entradas.map(function (e) {
      return {
        nombre: e.nombre,
        datos: function () {
          var lnl = u16(v, e.local + 26), lel = u16(v, e.local + 28);
          var ini = e.local + 30 + lnl + lel;
          var bytes = new Uint8Array(buf, ini, e.comp);
          if (e.metodo === 0) return Promise.resolve(bytes);
          if (e.metodo === 8) return inflar(bytes);
          return Promise.reject(new Error('Formato de zip no soportado.'));
        }
      };
    }));
  }

  function base(n) { return String(n).split('/').pop(); }
  function esTxt(n) { return /\.txt$/i.test(n) && !/^__MACOSX\//.test(n) && base(n).charAt(0) !== '.'; }

  // Nombre del cliente según el archivo: "Chat de WhatsApp con Ana.zip", "WhatsApp Chat - Ana.zip", "Ana.zip"
  function nombreDeArchivo(n) {
    var s = base(n).replace(/\.(zip|txt)$/i, '').replace(/[_]+/g, ' ').trim();
    var m = s.match(/(?:chat de whatsapp con|whatsapp chat with|whatsapp chat -|chat con)\s+(.+)$/i);
    if (m) s = m[1];
    if (/^_?chat$/i.test(s)) return '';
    return s.trim();
  }

  // Devuelve [{ archivo, nombreArchivo, texto }] por cada chat encontrado (un zip o txt = un chat)
  function extraer(files) {
    var lista = Array.prototype.slice.call(files || []);
    var porCarpeta = {};
    lista.forEach(function (f) {
      var ruta = f.webkitRelativePath || f.name;
      if (/\.md$/i.test(f.name)) {
        var k = ruta.replace(/[^/]*$/, '');
        porCarpeta[k] = porCarpeta[k] || 0;
      }
    });
    var tareas = lista.filter(function (f) { return /\.(zip|txt)$/i.test(f.name) && f.name.charAt(0) !== '.'; }).map(function (f) {
      var ruta = f.webkitRelativePath || f.name;
      if (/\.txt$/i.test(f.name)) {
        // "_chat.txt" suelto dentro de una carpeta: el nombre del chat es el de la carpeta
        var carpeta = ruta.split('/').slice(-2, -1)[0] || '';
        var hint = nombreDeArchivo(f.name) || nombreDeArchivo(carpeta);
        return f.text().then(function (t) { return [{ archivo: ruta, nombreArchivo: hint, texto: t }]; });
      }
      return f.arrayBuffer().then(leerZip).then(function (entradas) {
        var txts = entradas.filter(function (e) { return esTxt(e.nombre); });
        var zips = entradas.filter(function (e) { return /\.zip$/i.test(e.nombre); });
        if (txts.length) {
          // Un zip de exportación trae un solo chat; si trae varios txt, el más grande
          var elegido = txts.filter(function (e) { return /chat\.txt$/i.test(e.nombre); })[0] || txts[0];
          return elegido.datos().then(function (b) {
            return [{ archivo: ruta, nombreArchivo: nombreDeArchivo(f.name), texto: new TextDecoder('utf-8').decode(b) }];
          });
        }
        // Zip de una carpeta con varios zips de chats adentro
        return Promise.all(zips.map(function (z) {
          return z.datos().then(function (b) {
            return leerZip(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)).then(function (sub) {
              var t = sub.filter(function (e) { return esTxt(e.nombre); })[0];
              if (!t) return [];
              return t.datos().then(function (tb) {
                return [{ archivo: ruta + '/' + z.nombre, nombreArchivo: nombreDeArchivo(z.nombre), texto: new TextDecoder('utf-8').decode(tb) }];
              });
            });
          });
        })).then(function (r) { return [].concat.apply([], r); });
      }).catch(function (e) { return [{ archivo: ruta, error: e.message }]; });
    });
    return Promise.all(tareas).then(function (r) { return [].concat.apply([], r); });
  }

  // ---------- texto del chat → mensajes ----------
  var LINEA = /^\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([aApP])\.?\s*[mM]\.?)?\]?\s*(?:-\s*)?(.*)$/;

  // Si ningún día pasa de 12 (12/3/26), no se sabe si es día/mes o mes/día:
  // se elige el orden con menos fechas en el futuro, que vaya en orden y cuyo último mensaje quede más cerca de hoy
  function adivinarMDY(crudos) {
    var hoy = Date.now() + 2 * 864e5;
    function puntos(mdy) {
      var futuro = 0, atras = 0, ant = 0, ult = 0;
      crudos.forEach(function (c) {
        if (c.a.length === 4) return;
        var anio = +c.c; if (anio < 100) anio += 2000;
        var mes = mdy ? +c.a : +c.b, dia = mdy ? +c.b : +c.a;
        var t = Date.UTC(anio, mes - 1, dia);
        if (t > hoy) futuro++;
        if (t < ant) atras++;
        ant = t; ult = Math.max(ult, t);
      });
      return futuro * 1e6 + atras * 1e3 + Math.abs(hoy - ult) / 864e5 / 1e3;
    }
    return puntos(true) < puntos(false);
  }

  function parsear(texto) {
    var lineas = String(texto || '').replace(/\r/g, '').split('\n');
    var crudos = [];
    var actual = null;
    var dmy = 0, mdy = 0;
    lineas.forEach(function (l0) {
      var l = l0.replace(/[‎‏‪-‮]/g, '').replace(/[  ]/g, ' ');
      var m = l.match(LINEA);
      if (m) {
        var a = +m[1], b = +m[2];
        if (m[1].length < 4) { if (a > 12) dmy++; if (b > 12) mdy++; }
        var resto = m[8];
        var dos = resto.indexOf(': ');
        actual = { a: m[1], b: m[2], c: m[3], h: +m[4], min: m[5], s: m[6] || '00', ap: (m[7] || '').toLowerCase(), de: null, texto: '' };
        if (dos > 0 && dos < 80 && resto.charAt(0) !== '[') {
          actual.de = resto.slice(0, dos).trim();
          actual.texto = resto.slice(dos + 2);
        } else {
          actual.texto = resto; // aviso del sistema o llamada
        }
        crudos.push(actual);
      } else if (actual) {
        actual.texto += '\n' + l;
      }
    });
    var ordenMDY = mdy > 0 && dmy === 0 ? true : dmy > 0 ? false : adivinarMDY(crudos);
    var mensajes = [];
    var remitentes = {};
    crudos.forEach(function (c) {
      if (!c.de) return;
      var anio, mes, dia;
      if (c.a.length === 4) { anio = +c.a; mes = +c.b; dia = +c.c; }
      else {
        anio = +c.c; if (anio < 100) anio += 2000;
        if (ordenMDY) { mes = +c.a; dia = +c.b; } else { dia = +c.a; mes = +c.b; }
      }
      var h = c.h;
      if (c.ap === 'p' && h < 12) h += 12;
      if (c.ap === 'a' && h === 12) h = 0;
      if (!(mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31)) return;
      var t = anio + '-' + String(mes).padStart(2, '0') + '-' + String(dia).padStart(2, '0') + 'T' + String(h).padStart(2, '0') + ':' + c.min + ':' + String(c.s).padStart(2, '0');
      var texto = c.texto.trim();
      if (!texto) return;
      mensajes.push({ t: t, de: c.de, texto: texto });
      remitentes[c.de] = (remitentes[c.de] || 0) + 1;
    });
    return { mensajes: mensajes, remitentes: remitentes };
  }

  var PROPIOS = ['tú', 'tu', 'you', 'yo'];
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim(); }

  // Decide quién es el vendedor y quién el cliente en cada chat de un lote
  function prepararLote(chats, aliasVendedor) {
    var propios = {};
    PROPIOS.concat(aliasVendedor || []).forEach(function (n) { propios[norm(n)] = 1; });
    var parseados = chats.filter(function (c) { return !c.error; }).map(function (c) { return { c: c, p: parsear(c.texto) }; });
    // Quien aparece en dos o más chats del lote es el vendedor
    var cuenta = {};
    parseados.forEach(function (x) { Object.keys(x.p.remitentes).forEach(function (r) { cuenta[norm(r)] = (cuenta[norm(r)] || 0) + 1; }); });
    if (parseados.length >= 2) Object.keys(cuenta).forEach(function (r) { if (cuenta[r] >= 2) propios[r] = 1; });

    var listos = parseados.map(function (x) {
      var rem = Object.keys(x.p.remitentes);
      var nombre = x.c.nombreArchivo;
      var yo = rem.filter(function (r) { return propios[norm(r)]; });
      if (!yo.length && nombre && rem.length === 2) {
        // El que no se llama como el chat es el vendedor
        yo = rem.filter(function (r) { return norm(r) !== norm(nombre); });
        if (yo.length !== 1) yo = [];
      }
      var otros = rem.filter(function (r) { return yo.indexOf(r) < 0; }).sort(function (a, b) { return x.p.remitentes[b] - x.p.remitentes[a]; });
      if (!nombre) nombre = otros[0] || '';
      var err = !x.p.mensajes.length ? 'No se encontraron mensajes en el archivo.'
        : !yo.length ? 'No supe cuál de los nombres eres tú (' + rem.join(', ') + ').'
        : !nombre ? 'No encontré el nombre del cliente.' : null;
      return {
        archivo: x.c.archivo,
        nombre: nombre,
        error: err,
        mensajes: x.p.mensajes.map(function (m) { return { t: m.t, de: m.de, yo: yo.indexOf(m.de) >= 0, texto: m.texto }; })
      };
    });
    chats.filter(function (c) { return c.error; }).forEach(function (c) { listos.push({ archivo: c.archivo, error: c.error, mensajes: [] }); });
    return listos;
  }

  window.ChatsWA = { extraer: extraer, parsear: parsear, prepararLote: prepararLote, nombreDeArchivo: nombreDeArchivo };
})();
