(function () {
  'use strict';

  var MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var yo = null;
  var hoy = '';
  var $ = function (id) { return document.getElementById(id); };

  // ---------- utilidades ----------
  function api(ruta, opciones) {
    opciones = opciones || {};
    var init = { method: opciones.method || 'GET', headers: {}, credentials: 'same-origin' };
    if (opciones.body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opciones.body); }
    return fetch('api/' + ruta, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401) { location.reload(); throw new Error('Sesión cerrada'); }
        if (!r.ok) throw new Error(data.mensaje || 'Error ' + r.status);
        return data;
      });
    });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dinero(n) { return '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 0 }); }
  function pl(n, uno, varios) { return num(n) + ' ' + (Number(n) === 1 ? uno : varios); }
  function num(n) { return Number(n || 0).toLocaleString('es-MX'); }
  function iso(d) { return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); }
  function lunes(s) {
    var d = new Date(s + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return iso(d);
  }
  // La revisión de Claude corre de lunes a sábado a las 11:47, 16:47 y 20:47 (hora de México)
  function proximaRevision() {
    var p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Mexico_City', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());
    var v = {}; p.forEach(function (x) { v[x.type] = x.value; });
    var dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(v.weekday);
    var min = (+v.hour % 24) * 60 + (+v.minute);
    var horas = [[11 * 60 + 47, '11:47 am'], [16 * 60 + 47, '4:47 pm'], [20 * 60 + 47, '8:47 pm']];
    if (dia !== 0) for (var i = 0; i < horas.length; i++) if (min < horas[i][0] + 5) return 'hoy a las ' + horas[i][1];
    if (dia === 6 || dia === 0) return 'el lunes a las 11:47 am';
    return 'mañana a las 11:47 am';
  }
  function sumarDias(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
  function corta(s) {
    var p = s.split('-');
    return Number(p[2]) + ' ' + MESES[Number(p[1]) - 1].slice(0, 3).toLowerCase();
  }
  function rangoSemana(s) {
    var l = lunes(s), dom = sumarDias(l, 6);
    return corta(l) + ' al ' + corta(dom) + ' ' + dom.slice(0, 4);
  }
  var DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  function diaLargo(s) {
    var d = new Date(s + 'T00:00:00Z');
    return DIAS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' de ' + MESES[d.getUTCMonth()].toLowerCase();
  }
  function diaAnterior(s) {
    var d = sumarDias(s, -1);
    return new Date(d + 'T00:00:00Z').getUTCDay() === 0 ? sumarDias(d, -1) : d;
  }
  function hoyLocal() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function telWa(t) { var d = String(t || '').replace(/\D/g, ''); return d.length === 10 ? '52' + d : d; }
  function setStatus(el, msg, tipo) { el.textContent = msg || ''; el.className = 'status' + (tipo ? ' ' + tipo : ''); }

  // ---------- pestañas ----------
  var tabs = document.querySelectorAll('.tabs button');
  var vistaActual = 'subir';
  function mostrar(tab, sinHash) {
    vistaActual = tab;
    var tabSel = tab === 'cliente' ? fichaOrigen : tab;
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === tabSel)); });
    var bSel = document.querySelector('.tabs button[data-tab="' + tabSel + '"]');
    $('seccion-actual').textContent = tab === 'cliente' ? 'Ficha del cliente' : tab === 'reporte' ? 'Corregir un día' : (bSel ? bSel.textContent : '');
    cerrarMenu();
    document.querySelectorAll('[data-vista]').forEach(function (s) { s.hidden = s.dataset.vista !== tab; });
    if (tab === 'panel') cargarPanel();
    if (tab === 'graficas') cargarGraficas();
    if (tab === 'reporte') cargarSemana();
    if (tab === 'recontactos') cargarRecontactos();
    if (tab === 'clientes') cargarClientes();
    if (tab === 'vendedores') cargarVendedores();
    if (!sinHash) { try { history.replaceState(null, '', '#' + tab); } catch (e) { /* nada */ } }
  }
  // Menú hamburguesa en celular
  var burger = $('burger');
  function cerrarMenu() { document.body.classList.remove('menu-abierto'); burger.setAttribute('aria-expanded', 'false'); }
  burger.addEventListener('click', function () {
    var abierto = document.body.classList.toggle('menu-abierto');
    burger.setAttribute('aria-expanded', String(abierto));
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') cerrarMenu(); });
  document.addEventListener('click', function (ev) {
    if (document.body.classList.contains('menu-abierto') && !ev.target.closest('.topbar')) cerrarMenu();
  });
  tabs.forEach(function (b) { b.addEventListener('click', function () { mostrar(b.dataset.tab); }); });
  document.getElementById('volver-panel').addEventListener('click', function (ev) { ev.preventDefault(); mostrar('panel'); });
  document.getElementById('volver-clientes').addEventListener('click', function (ev) {
    ev.preventDefault();
    if (fichaConHistorial && vistaActual === 'cliente') history.back(); else volverALista();
  });
  document.getElementById('ir-reporte').addEventListener('click', function () { mostrar('reporte'); });

  // ---------- formulario de reporte ----------
  var form = $('form-reporte');
  var listaPend = $('lista-pend');
  var statusR = $('status-reporte');
  var tpl = $('tpl-pend');

  function filaPend(p) {
    var nodo = tpl.content.firstElementChild.cloneNode(true);
    p = p || {};
    ['id', 'cliente', 'telefono', 'fecha', 'nota'].forEach(function (k) { nodo.querySelector('[name=' + k + ']').value = p[k] || ''; });
    if (!p.fecha) nodo.querySelector('[name=fecha]').value = sumarDias(hoy || hoyLocal(), 3);
    nodo.querySelector('.quitar').addEventListener('click', function () { nodo.remove(); });
    listaPend.appendChild(nodo);
    return nodo;
  }
  $('add-pend').addEventListener('click', function () { filaPend().querySelector('[name=cliente]').focus(); });

  function vendedorForm() { return yo && yo.admin ? form.vendedor.value : yo && yo.id; }

  function llenar(reporte, pendientes) {
    ['conversaciones', 'cotizaciones', 'ventas', 'monto'].forEach(function (k) {
      form[k].value = reporte && reporte[k] ? reporte[k] : '';
    });
    form.notas.value = reporte ? reporte.notas || '' : '';
    listaPend.innerHTML = '';
    (pendientes || []).forEach(filaPend);
    $('editando').hidden = !reporte;
  }

  var pedido = 0;
  function cargarSemana() {
    var fecha = form.fecha.value;
    var h = hoy || hoyLocal();
    $('fecha-txt').textContent = fecha ? (fecha === h ? 'Hoy, ' : fecha === sumarDias(h, -1) ? 'Ayer, ' : '') + diaLargo(fecha) : '';
    var v = vendedorForm();
    if (!fecha || !v) { llenar(null, []); return; }
    var n = ++pedido;
    api('reporte?fecha=' + fecha + '&vendedor=' + encodeURIComponent(v)).then(function (d) {
      if (n === pedido) llenar(d.reporte, d.pendientes);
    }).catch(function (e) { setStatus(statusR, e.message, 'err'); });
  }
  form.fecha.addEventListener('change', cargarSemana);
  form.vendedor.addEventListener('change', cargarSemana);

  $('limpiar').addEventListener('click', function () {
    form.fecha.value = diaAnterior(hoy || hoyLocal());
    setStatus(statusR, '');
    cargarSemana();
  });

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (yo.admin && !form.vendedor.value) { setStatus(statusR, 'Elige el vendedor.', 'err'); return; }
    var pendientes = [];
    var faltaFecha = null;
    listaPend.querySelectorAll('.pend-row').forEach(function (r) {
      var p = {};
      ['id', 'cliente', 'telefono', 'fecha', 'nota'].forEach(function (k) { p[k] = r.querySelector('[name=' + k + ']').value.trim(); });
      if (!p.cliente) return;
      if (!p.fecha) faltaFecha = p.cliente;
      pendientes.push(p);
    });
    if (faltaFecha) { setStatus(statusR, 'Falta la fecha de recontacto de ' + faltaFecha + '.', 'err'); return; }
    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    setStatus(statusR, 'Guardando…');
    api('reporte', {
      method: 'PUT',
      body: {
        vendedor: form.vendedor.value,
        fecha: form.fecha.value,
        conversaciones: form.conversaciones.value,
        cotizaciones: form.cotizaciones.value,
        ventas: form.ventas.value,
        monto: form.monto.value,
        notas: form.notas.value,
        pendientes: pendientes
      }
    }).then(function (d) {
      llenar(d.reporte, d.pendientes);
      setStatus(statusR, 'Reporte del ' + diaLargo(d.reporte.fecha) + ' guardado.', 'ok');
    }).catch(function (e) {
      setStatus(statusR, e.message, 'err');
    }).then(function () { btn.disabled = false; });
  });

  function abrirReporte(r) {
    if (yo.admin) form.vendedor.value = r.vendedor;
    form.fecha.value = r.fecha;
    setStatus(statusR, '');
    mostrar('reporte');
    cargarSemana();
    window.scrollTo(0, 0);
  }

  // ---------- panel ----------
  var fAnio = $('f-anio'), fMes = $('f-mes'), fVend = $('f-vendedor');
  var aniosConocidos = [];
  function opcionesAnio(anios) {
    var actual = Number((hoy || hoyLocal()).slice(0, 4));
    var set = {};
    set[actual] = 1;
    (anios || []).forEach(function (a) { set[a] = 1; });
    var lista = Object.keys(set).map(Number).sort(function (a, b) { return b - a; });
    if (lista.join() === aniosConocidos.join()) return;
    aniosConocidos = lista;
    var previo = fAnio.value || String(actual);
    fAnio.innerHTML = lista.map(function (a) { return '<option value="' + a + '">' + a + '</option>'; }).join('');
    fAnio.value = lista.indexOf(Number(previo)) >= 0 ? previo : String(actual);
  }
  fMes.innerHTML = '<option value="">Todo el año</option>' + MESES.map(function (m, i) { return '<option value="' + (i + 1) + '">' + m + '</option>'; }).join('');

  function kpi(valor, etiqueta, clase) { return '<div class="kpi ' + (clase || '') + '"><b>' + valor + '</b><span>' + etiqueta + '</span></div>'; }
  function pct(a, b) { return b ? Math.round((a / b) * 100) + '%' : '–'; }

  function cargarPanel() {
    var qs = 'anio=' + fAnio.value + '&mes=' + fMes.value + (yo.admin ? '&vendedor=' + encodeURIComponent(fVend.value) : '');
    var lista = $('lista-reportes');
    api('reportes?' + qs).then(function (d) {
      opcionesAnio(d.anios);
      var t = d.totales;
      $('kpis').innerHTML =
        kpi(num(t.conversaciones), 'Conversaciones') +
        kpi(num(t.cotizaciones), 'Cotizaciones') +
        kpi(num(t.ventas), 'Ventas') +
        kpi(pct(t.ventas, t.conversaciones), 'Cierre') +
        kpi(dinero(t.monto), 'Monto vendido', 'monto');

      if (yo.admin) {
        var pv = $('por-vendedor');
        pv.innerHTML = d.porVendedor.length && !fVend.value
          ? '<h3>Por vendedor</h3><div class="tabla-scroll"><table><thead><tr><th>Vendedor</th><th>Días</th><th>Conv.</th><th>Cotiz.</th><th>Ventas</th><th>Cierre</th><th>Monto</th></tr></thead><tbody>' +
            d.porVendedor.map(function (v) {
              return '<tr><td>' + esc(v.nombre) + '</td><td>' + v.reportes + '</td><td>' + num(v.conversaciones) + '</td><td>' + num(v.cotizaciones) + '</td><td>' + num(v.ventas) + '</td><td>' + pct(v.ventas, v.conversaciones) + '</td><td>' + dinero(v.monto) + '</td></tr>';
            }).join('') + '</tbody></table></div>'
          : '';
      }

      var maxE = Math.max.apply(null, d.embudo.map(function (x) { return x.n; }).concat([1]));
      var totalE = d.embudo.reduce(function (t, x) { return t + x.n; }, 0);
      $('embudo').innerHTML = totalE
        ? '<h3>Embudo de clientes</h3><p class="hint-c">Clientes registrados en el periodo, según la etapa en que van.</p><div class="embudo">' +
          d.embudo.map(function (x) {
            return '<div class="emb-fila"><span>' + esc(x.nombre) + '</span><div class="emb-barra"><i class="etq-' + x.etapa + '" style="width:' + (x.n ? Math.max(2, Math.round((x.n / maxE) * 100)) : 0) + '%"></i></div><b>' + x.n + '</b></div>';
          }).join('') + '</div>'
        : '';
      $('por-semana').innerHTML = d.porSemana.length
        ? '<h3>Por semana</h3><div class="tabla-scroll"><table><thead><tr><th>Semana</th><th>Días</th><th>Conv.</th><th>Cotiz.</th><th>Ventas</th><th>Monto</th></tr></thead><tbody>' +
          d.porSemana.map(function (w) {
            return '<tr><td>' + esc(corta(w.semana) + ' – ' + corta(sumarDias(w.semana, 6))) + '</td><td>' + w.dias + '</td><td>' + num(w.conversaciones) + '</td><td>' + num(w.cotizaciones) + '</td><td>' + num(w.ventas) + '</td><td>' + dinero(w.monto) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '';

      lista.innerHTML = '';
      if (!d.reportes.length) {
        lista.innerHTML = '<li class="vacio">No hay reportes en este periodo.</li>';
        return;
      }
      d.reportes.forEach(function (r) {
        var li = document.createElement('li');
        li.innerHTML =
          '<div class="l-main"><div class="l-top">' + (yo.admin ? esc(r.vendedor_nombre || r.vendedor) + ' · ' : '') + esc(diaLargo(r.fecha)) + '</div>' +
          '<div class="l-sub">' + pl(r.conversaciones, 'conversación', 'conversaciones') + ' · ' + pl(r.cotizaciones, 'cotización', 'cotizaciones') + ' · ' + pl(r.ventas, 'venta', 'ventas') + ' · ' + dinero(r.monto) +
          (r.recontactos ? ' · ' + r.recontactos + ' por recontactar' : '') + '</div>' +
          (r.notas ? '<div class="l-sub">' + esc(r.notas) + '</div>' : '') + '</div>' +
          '<div class="l-acc"><button class="mini" data-a="abrir">Abrir</button><button class="mini peligro" data-a="borrar">Eliminar</button></div>';
        li.querySelector('[data-a=abrir]').addEventListener('click', function () { abrirReporte(r); });
        li.querySelector('[data-a=borrar]').addEventListener('click', function () {
          if (!confirm('¿Eliminar el reporte del ' + diaLargo(r.fecha) + (r.recontactos ? ' y sus ' + r.recontactos + ' recontactos' : '') + '?')) return;
          api('reporte?id=' + r.id, { method: 'DELETE' }).then(cargarPanel).catch(function (e) { alert(e.message); });
        });
        lista.appendChild(li);
      });
    }).catch(function (e) {
      lista.innerHTML = '<li class="vacio">' + esc(e.message) + '</li>';
    });

    if (yo.admin) {
      var anio = Number(fAnio.value), mes = Number(fMes.value);
      var desde = mes ? anio + '-' + String(mes).padStart(2, '0') + '-01' : anio + '-01-01';
      var hasta = mes ? iso(new Date(Date.UTC(anio, mes, 0))) : anio + '-12-31';
      var v = fVend.value ? '&vendedor=' + encodeURIComponent(fVend.value) : '';
      $('dl-reportes').href = 'api/export?formato=csv&desde=' + desde + '&hasta=' + hasta + v;
      $('dl-pendientes').href = 'api/export?formato=csv-pendientes' + v;
    }
  }
  [fAnio, fMes, fVend].forEach(function (s) { s.addEventListener('change', cargarPanel); });

  // ---------- gráficas de efectividad ----------
  var gAgrupar = $('g-agrupar'), gAnio = $('g-anio'), gVend = $('g-vendedor'), gMes = $('g-mes');
  // Embudo ordinal en tonos piedra sobre la tarjeta negra: oscuro (llegaron) → claro (cerraron)
  var SERIES = [
    { key: 'llegaron', nombre: 'Llegaron', color: '#6f7680' },
    { key: 'siguieron', nombre: 'Siguieron', color: '#b9c0ca' },
    { key: 'cerraron', nombre: 'Cerraron', color: '#abd4e3' }
  ];
  var MESES_C = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  var gDatos = null, gMeses = null, gSel = -1;

  function corto(n) {
    if (n >= 1e6) return (Math.round(n / 1e5) / 10) + ' M';
    if (n >= 1e3) return Math.round(n / 1e3) + ' mil';
    return String(Math.round(n));
  }
  // Curva suave que no se pasa de los puntos (monótona, Fritsch-Carlson)
  function curva(pts) {
    var n = pts.length;
    if (n < 2) return n ? 'M' + pts[0][0] + ',' + pts[0][1] : '';
    var d = [], m = [];
    for (var i = 0; i < n - 1; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      var a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
      if (h > 9) { var t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    var path = 'M' + pts[0][0] + ',' + pts[0][1];
    for (i = 0; i < n - 1; i++) {
      var dx = (pts[i + 1][0] - pts[i][0]) / 3;
      path += 'C' + (pts[i][0] + dx) + ',' + (pts[i][1] + m[i] * dx) + ' ' + (pts[i + 1][0] - dx) + ',' + (pts[i + 1][1] - m[i + 1] * dx) + ' ' + pts[i + 1][0] + ',' + pts[i + 1][1];
    }
    return path;
  }
  // Líneas suaves con área tenue, columna resaltada en el periodo elegido y globo con el valor
  function graficaCurvas(cont, periodos, series, opts) {
    var W = Math.max(280, cont.clientWidth || 600), H = opts.alto || 200;
    var arr = 34, abj = 6, lado = 22;
    var max = 1;
    periodos.forEach(function (p) { series.forEach(function (s) { max = Math.max(max, p[s.key]); }); });
    max *= 1.08;
    var paso = (W - 2 * lado) / Math.max(1, periodos.length - 1);
    var X = function (i) { return lado + i * paso; };
    var Y = function (v) { return arr + (H - arr - abj) * (1 - v / max); };
    var id = cont.id;
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" role="img" aria-label="' + esc(opts.titulo) + '"><defs>';
    series.forEach(function (s, k) {
      svg += '<linearGradient id="' + id + 'g' + k + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + s.color + '" stop-opacity="' + (opts.area || 0.22) + '"/><stop offset="1" stop-color="' + s.color + '" stop-opacity="0"/></linearGradient>';
    });
    svg += '</defs>';
    if (gSel >= 0 && gSel < periodos.length) {
      var cw = Math.min(44, paso * 0.8);
      svg += '<rect x="' + (X(gSel) - cw / 2) + '" y="' + (arr - 8) + '" width="' + cw + '" height="' + (H - arr + 8) + '" rx="12" class="g-col"/>';
    }
    series.forEach(function (s, k) {
      var pts = periodos.map(function (p, i) { return [X(i), Y(p[s.key])]; });
      var linea = curva(pts);
      if (k === 0 || series.length === 1) svg += '<path d="' + linea + 'L' + X(periodos.length - 1) + ',' + H + 'L' + X(0) + ',' + H + 'Z" fill="url(#' + id + 'g' + k + ')"/>';
      svg += '<path d="' + linea + '" fill="none" stroke="' + s.color + '" stroke-width="2.5" stroke-linecap="round"/>';
    });
    if (gSel >= 0 && gSel < periodos.length) {
      var p = periodos[gSel], s0 = series[opts.principal || 0], cy = Y(p[s0.key]);
      series.forEach(function (s) {
        svg += '<circle cx="' + X(gSel) + '" cy="' + Y(p[s.key]) + '" r="5" fill="' + s.color + '" stroke="' + (opts.anillo || '#191919') + '" stroke-width="2.5"/>';
      });
      var txt = opts.globo(p), bw = Math.max(54, txt.length * 7.5 + 18), bx = Math.min(W - bw - 2, Math.max(2, X(gSel) + 12)), by = Math.max(2, cy - 40);
      if (X(gSel) + 12 + bw > W) bx = X(gSel) - 12 - bw;
      svg += '<g class="g-globo"><rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="26" rx="8"/><text x="' + (bx + bw / 2) + '" y="' + (by + 17) + '" text-anchor="middle">' + esc(txt) + '</text></g>';
    }
    periodos.forEach(function (p, i) {
      svg += '<rect class="g-hit" data-i="' + i + '" x="' + (X(i) - paso / 2) + '" y="0" width="' + paso + '" height="' + H + '"/>';
    });
    svg += '</svg>';
    cont.innerHTML = svg;
    cont.querySelectorAll('.g-hit').forEach(function (r) {
      var elegir = function () { var i = Number(r.dataset.i); if (i !== gSel) { gSel = i; pintarGraficas(); } };
      r.addEventListener('mouseenter', elegir);
      r.addEventListener('click', elegir);
    });
  }
  function anillo(p) {
    var r = 70, c = 2 * Math.PI * r, v = p && p.llegaron ? p.cerraron / p.llegaron : 0;
    var titulo = p ? MESES[Number(p.id.slice(5, 7)) - 1] + ' ' + p.id.slice(0, 4) : '';
    return '<svg viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="Efectividad ' + Math.round(v * 100) + '%">' +
      '<circle cx="90" cy="90" r="' + r + '" fill="none" stroke="rgba(0,0,0,.1)" stroke-width="14"/>' +
      (v > 0 ? '<circle cx="90" cy="90" r="' + r + '" fill="none" stroke="#111" stroke-width="14" stroke-linecap="round" transform="rotate(-90 90 90)" ' +
      'stroke-dasharray="' + (v * c) + ' ' + c + '" class="g-arco"/>' : '') +
      '<text x="90" y="98" text-anchor="middle" class="g-pct">' + (p && p.llegaron ? Math.round(v * 100) + '%' : '–') + '</text></svg>' +
      '<p class="g-anillo-pie">' + esc(titulo) + '<br><b>' + num(p ? p.cerraron : 0) + '</b> cerraron de <b>' + num(p ? p.llegaron : 0) + '</b> que llegaron</p>';
  }
  function pintarGraficas() {
    var d = gDatos;
    if (!d) return;
    var porMes = d.agrupar === 'mes';
    var ps = d.periodos;
    ps.forEach(function (p) {
      p.etiquetaLarga = porMes ? MESES[Number(p.id.slice(5, 7)) - 1] + ' ' + p.id.slice(0, 4) : 'Semana del ' + p.etiqueta;
      p.corta = porMes ? MESES_C[Number(p.id.slice(5, 7)) - 1] : p.etiqueta;
    });
    if (gSel < 0 || gSel >= ps.length) gSel = ps.length - 1;
    var sel = ps[gSel];

    $('g-ley').innerHTML = SERIES.map(function (s) { return '<span><i style="background:' + s.color + '"></i>' + s.nombre + '</span>'; }).join('');
    graficaCurvas($('g-embudo'), ps, SERIES, { titulo: 'Clientes que llegaron, siguieron y cerraron', alto: window.innerWidth > 820 ? 300 : 210,
      globo: function (p) { return num(p.llegaron) + ' llegaron'; } });
    // Etiquetas alineadas con cada punto; en pantallas chicas se salta algunas, pero la elegida siempre se ve
    var anchoP = $('g-embudo').clientWidth || 600, lado = 22;
    var cada = Math.max(1, Math.ceil(ps.length / Math.max(1, Math.floor(anchoP / 50))));
    $('g-ejes').innerHTML = ps.map(function (p, i) {
      var visible = i === gSel || (i % cada === 0 && Math.abs(i - gSel) >= cada);
      var x = lado + i * (anchoP - 2 * lado) / Math.max(1, ps.length - 1);
      return '<button type="button" data-i="' + i + '" class="' + (i === gSel ? 'on' : '') + '" style="left:' + x + 'px' + (visible ? '' : ';visibility:hidden') + '">' + esc(p.corta) + '</button>';
    }).join('');
    $('g-ejes').querySelectorAll('button').forEach(function (b) { b.addEventListener('click', function () { gSel = Number(b.dataset.i); pintarGraficas(); }); });
    $('g-stats').innerHTML =
      '<div><span>Llegaron</span><b>' + num(sel.llegaron) + '</b><small>' + esc(sel.etiquetaLarga) + '</small></div>' +
      '<div class="g-stat-centro"><span>Siguieron</span><b>' + num(sel.siguieron) + '</b><small>' + pct(sel.siguieron, sel.llegaron) + ' de los que llegaron</small></div>' +
      '<div><span>Cerraron</span><b>' + num(sel.cerraron) + '</b><small>' + pct(sel.cerraron, sel.llegaron) + ' efectividad</small></div>';

    // Monto: área suave dorada sobre tarjeta clara
    var totalMonto = ps.reduce(function (t, p) { return t + p.monto; }, 0);
    $('g-monto-total').innerHTML = '<div class="g-grande">' + dinero(sel.monto) + '</div><div class="g-sub">' + esc(sel.etiquetaLarga) + ' · ' + pl(sel.ventas, 'venta', 'ventas') +
      '</div><div class="g-sub">' + (porMes ? 'Año' : '12 semanas') + ': ' + dinero(totalMonto) + '</div>';
    graficaCurvas($('g-monto-plot'), ps, [{ key: 'monto', nombre: 'Monto', color: '#16181c' }], { titulo: 'Monto cerrado', alto: 110, area: 0.35, anillo: '#eef0f3',
      globo: function (p) { return '$' + corto(p.monto); } });

    // Efectividad por mes (anillo)
    if (gMeses) {
      var mesSel = Number(gMes.value) || 1;
      anilloMes(gMeses.periodos[mesSel - 1]);
    }

    if (yo.admin) {
      $('g-vendedores').innerHTML = d.porVendedor && d.porVendedor.length
        ? '<h3>Por vendedor</h3><div class="tabla-scroll"><table><thead><tr><th>Vendedor</th><th>Llegaron</th><th>Siguieron</th><th>Cerraron</th><th>Efectividad</th><th>Monto cerrado</th></tr></thead><tbody>' +
          d.porVendedor.map(function (v) {
            return '<tr><td>' + esc(v.nombre) + '</td><td>' + num(v.llegaron) + '</td><td>' + num(v.siguieron) + ' (' + pct(v.siguieron, v.llegaron) + ')</td><td>' + num(v.cerraron) +
              '</td><td>' + pct(v.cerraron, v.llegaron) + '</td><td>' + dinero(v.monto) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '';
    }
    $('g-tabla').innerHTML = '<table><thead><tr><th>' + (porMes ? 'Mes' : 'Semana') + '</th><th>Llegaron</th><th>Siguieron</th><th>Cerraron</th><th>Efectividad</th><th>Ventas</th><th>Monto</th></tr></thead><tbody>' +
      ps.map(function (p) {
        return '<tr><td>' + esc(p.etiquetaLarga) + '</td><td>' + num(p.llegaron) + '</td><td>' + num(p.siguieron) + ' (' + pct(p.siguieron, p.llegaron) + ')</td><td>' + num(p.cerraron) +
          '</td><td>' + pct(p.cerraron, p.llegaron) + '</td><td>' + num(p.ventas) + '</td><td>' + dinero(p.monto) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }
  function anilloMes(p) { $('g-anillo').innerHTML = anillo(p); }
  function cargarGraficas() {
    var actual = hoy || hoyLocal();
    if (!gAnio.options.length) {
      var a = Number(actual.slice(0, 4));
      gAnio.innerHTML = [a, a - 1].map(function (x) { return '<option value="' + x + '">' + x + '</option>'; }).join('');
      gMes.innerHTML = MESES.map(function (m, i) { return '<option value="' + (i + 1) + '">' + m + '</option>'; }).join('');
      gMes.value = String(Number(actual.slice(5, 7)));
    }
    var v = yo.admin ? '&vendedor=' + encodeURIComponent(gVend.value) : '';
    var porMes = gAgrupar.value === 'mes';
    var pedidos = [api('estadisticas?agrupar=mes&anio=' + gAnio.value + v)];
    if (!porMes) pedidos.push(api('estadisticas?agrupar=semana' + v));
    Promise.all(pedidos).then(function (r) {
      gMeses = r[0];
      gDatos = porMes ? r[0] : r[1];
      gSel = -1;
      if (porMes && gAnio.value === actual.slice(0, 4)) gSel = Number(actual.slice(5, 7)) - 1;
      pintarGraficas();
    }).catch(function (e) { $('g-stats').textContent = e.message; });
  }
  [gAgrupar, gAnio, gVend].forEach(function (s) { s.addEventListener('change', cargarGraficas); });
  gMes.addEventListener('change', function () { if (gMeses) anilloMes(gMeses.periodos[Number(gMes.value) - 1]); });
  var resizeG = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeG);
    resizeG = setTimeout(function () { if (gDatos && !$('g-embudo').closest('[hidden]')) pintarGraficas(); }, 150);
  });

  // ---------- clientes (recontactos y etapas) ----------
  var pVend = $('p-vendedor');
  function etapa(id) {
    var l = (yo && yo.etapas) || [];
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    return { id: id, nombre: id };
  }
  function selectEtapas(actual) {
    return (yo.etapas || []).map(function (e) {
      return '<option value="' + e.id + '"' + (e.id === actual ? ' selected' : '') + '>' + esc(e.nombre) + '</option>';
    }).join('');
  }
  function horaCorta(t) { return corta(t.slice(0, 10)) + ' ' + t.slice(11, 16); }

  // Conversación completa en pantalla grande, con separador por día
  function abrirConversacion(p) {
    var dlg = $('conversacion'), chat = $('conv-chat');
    $('conv-titulo').textContent = p.cliente;
    $('conv-sub').textContent = (p.vendedor_nombre || '') + (p.telefono ? ' · ' + p.telefono : '');
    $('conv-resumen').hidden = !p.resumen;
    $('conv-resumen').textContent = p.resumen || '';
    chat.innerHTML = '<p class="l-sub">Cargando…</p>';
    $('conv-cerrar').onclick = function () { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); };
    dlg.onclick = function (e) { if (e.target === dlg) $('conv-cerrar').onclick(); };
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    api('chat?pendiente=' + p.id + '&ultimos=5000').then(function (d) {
      var dia = '';
      chat.innerHTML = d.mensajes.map(function (m) {
        var f = m.t.slice(0, 10), sep = '';
        if (f !== dia) { dia = f; sep = '<div class="conv-dia">' + esc(diaLargo(f)) + '</div>'; }
        return sep + '<div class="msg' + (m.yo ? ' yo' : '') + '">' + esc(m.texto) + '<small>' + esc(m.t.slice(11, 16)) + '</small></div>';
      }).join('') || '<p class="l-sub">Sin mensajes.</p>';
      $('conv-sub').textContent += (($('conv-sub').textContent ? ' · ' : '') + d.total + ' mensajes');
      chat.scrollTop = chat.scrollHeight;
    }).catch(function (er) { chat.innerHTML = '<p class="status err">' + esc(er.message) + '</p>'; });
  }

  // Fila de la lista: compacta; al tocarla abre la ficha del cliente en su propia página
  var clienteSel = null;
  try { clienteSel = Number(sessionStorage.getItem('cliente-sel')) || null; } catch (e) { /* nada */ }
  function seleccionar(id) {
    clienteSel = id;
    try { sessionStorage.setItem('cliente-sel', String(id)); } catch (e) { /* nada */ }
    document.querySelectorAll('li.cli').forEach(function (li) {
      li.classList.toggle('sel', Number(li.dataset.id) === id);
    });
  }
  function revisando(p) { return p.estado !== 'hecho' && !p.analizado && p.por_analizar; }
  function textoFecha(p) { return p.estado === 'hecho' ? 'Hecho' : revisando(p) ? 'Por revisar' : corta(p.fecha); }
  function itemCliente(p, origen) {
    var li = document.createElement('li');
    li.className = 'cli' + (p.id === clienteSel ? ' sel' : '');
    li.dataset.id = p.id;
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    var e = etapa(p.etapa);
    var sub = [yo.admin ? (p.vendedor_nombre || p.vendedor) : '', p.interes || p.nota].filter(Boolean).map(esc).join(' · ');
    li.innerHTML =
      '<div class="c-nombre"><b>' + esc(p.cliente) + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</div>' +
      '<div class="c-etapa"><span class="etq etq-' + esc(p.etapa) + '">' + esc(e.nombre) + '</span></div>' +
      '<div class="c-fecha"><span class="r-fecha">' + esc(textoFecha(p)) + '</span></div>' +
      '<div class="c-ult">' + (p.ultimo_mensaje ? esc(horaCorta(p.ultimo_mensaje)) : '') + '</div>' +
      '<div class="c-ir" aria-hidden="true">›</div>';
    function abrir() { abrirCliente(p, false, origen); }
    li.addEventListener('click', abrir);
    li.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrir(); } });
    return li;
  }

  // Ficha del cliente: página aparte con todo lo que se puede hacer con él
  var fichaActual = null, fichaConHistorial = false, fichaOrigen = 'recontactos';
  function abrirCliente(p, sinHistorial, origen) {
    fichaOrigen = origen || fichaOrigen;
    $('volver-clientes').textContent = '← ' + (fichaOrigen === 'clientes' ? 'Clientes' : 'Recontactos');
    seleccionar(p.id);
    fichaActual = p;
    mostrar('cliente', true);
    fichaConHistorial = false;
    if (!sinHistorial) { try { history.pushState(null, '', '#cliente/' + p.id); fichaConHistorial = true; } catch (e) { /* nada */ } }
    pintarFicha(p);
    window.scrollTo(0, 0);
  }
  function volverALista() {
    fichaConHistorial = false;
    mostrar(fichaOrigen);
    setTimeout(function () {
      var li = document.querySelector('[data-vista=' + fichaOrigen + '] li.cli.sel');
      if (li) li.scrollIntoView({ block: 'center' });
    }, 400);
  }

  function pintarFicha(p) {
    var cont = $('ficha');
    var tel = telWa(p.telefono);
    var e = etapa(p.etapa);
    var atrasado = p.estado !== 'hecho' && !revisando(p) && hoy && p.fecha < hoy;
    var datos = [
      ['Recontactar', textoFecha(p)],
      ['Teléfono', p.telefono || ''],
      yo.admin ? ['Vendedor', p.vendedor_nombre || p.vendedor] : null,
      ['Le interesa', p.interes || ''],
      ['Último mensaje', p.ultimo_mensaje ? horaCorta(p.ultimo_mensaje) : '']
    ].filter(function (d) { return d && d[1]; });
    cont.innerHTML =
      '<div class="f-cab"><h2>' + esc(p.cliente) + '</h2><span class="etq etq-' + esc(p.etapa) + '">' + esc(e.nombre) + '</span>' +
      (atrasado ? '<span class="r-fecha atras">Atrasado</span>' : '') + '</div>' +
      '<dl class="f-datos">' + datos.map(function (d) { return '<div><dt>' + esc(d[0]) + '</dt><dd>' + esc(d[1]) + '</dd></div>'; }).join('') + '</dl>' +
      (p.resumen ? '<p class="f-resumen">' + esc(p.resumen) + '</p>' : (p.nota ? '<p class="f-resumen">' + esc(p.nota) + '</p>' : '')) +
      (p.por_analizar ? '<p class="l-sub espera">Claude lo revisa ' + proximaRevision() + (p.analizado ? '' : ' y le pone fecha de recontacto') + '</p>' : '') +
      '<div class="f-acc">' +
      (tel ? '<a class="mini wa" target="_blank" rel="noopener" href="https://wa.me/' + tel + '">WhatsApp</a>' : '') +
      '<label class="f-campo">Etapa<select class="sel-etapa">' + selectEtapas(p.etapa) + '</select></label>' +
      (p.estado === 'hecho'
        ? '<button class="mini" data-a="reabrir">Reabrir</button>'
        : '<label class="f-campo">Recontactar el<input type="date" class="r-fecha-in" value="' + esc(p.fecha) + '"></label><button class="mini neg" data-a="hecho">Hecho</button>') +
      '</div>' +
      '<div class="cli-paso" hidden></div><p class="status f-status"></p>' +
      '<div class="sug-box"></div>' +
      '<div class="chat-box"></div>' +
      '<details class="f-editar"><summary>Editar nombre o teléfono</summary><form class="det-editar">' +
      '<input name="cliente" placeholder="Nombre del cliente" value="' + esc(p.cliente) + '">' +
      '<input name="telefono" type="tel" inputmode="tel" placeholder="Teléfono (opcional)" value="' + esc(p.telefono || '') + '">' +
      '<button class="mini" type="submit">Guardar</button><p class="status"></p></form></details>' +
      '<div class="det-acc"><button class="mini peligro" data-a="borrar">Eliminar cliente</button></div>';

    var paso = cont.querySelector('.cli-paso');
    var stF = cont.querySelector('.f-status');
    var sel = cont.querySelector('.sel-etapa');
    function patch(cambios) {
      cambios.id = p.id;
      return api('pendiente', { method: 'PATCH', body: cambios });
    }
    // Guarda y vuelve a pintar la ficha con el cambio
    function cambiar(cambios, alTerminar) {
      setStatus(stF, 'Guardando…');
      patch(cambios).then(function () {
        Object.keys(cambios).forEach(function (k) { if (k !== 'id') p[k] = cambios[k]; });
        if (alTerminar) alTerminar(); else pintarFicha(p);
      }).catch(function (er) { setStatus(stF, er.message, 'err'); });
    }
    var b;
    if ((b = cont.querySelector('[data-a=hecho]'))) b.addEventListener('click', function () { cambiar({ estado: 'hecho' }, volverALista); });
    if ((b = cont.querySelector('[data-a=reabrir]'))) b.addEventListener('click', function () { cambiar({ estado: 'pendiente' }); });
    if ((b = cont.querySelector('.r-fecha-in'))) b.addEventListener('change', function () { if (this.value) cambiar({ fecha: this.value }); });

    // Corregir la etapa a mano (Perdido pide el motivo)
    sel.addEventListener('change', function () {
      var nueva = etapa(sel.value);
      if (!nueva.motivo) { cambiar({ etapa: nueva.id }); return; }
      paso.hidden = false;
      paso.innerHTML = '<p>¿Por qué quedó en <b>' + esc(nueva.nombre) + '</b>?</p><input class="motivo" placeholder="Precio, eligió otra marca, ya no contestó…"> ' +
        '<button class="mini neg" data-a="ok">Guardar</button> <button class="mini" data-a="cancelar">Cancelar</button><p class="status"></p>';
      var st = paso.querySelector('.status');
      paso.querySelector('[data-a=cancelar]').addEventListener('click', function () { sel.value = p.etapa; paso.hidden = true; });
      paso.querySelector('[data-a=ok]').addEventListener('click', function () {
        var m = paso.querySelector('.motivo').value.trim();
        if (!m) { setStatus(st, 'Escribe el motivo.', 'err'); return; }
        cambiar({ etapa: nueva.id, nota: (p.nota ? p.nota + ' · ' : '') + 'Motivo: ' + m });
      });
    });

    var puedeSugerir = p.mensajes && !(etapa(p.etapa) || {}).cierra;
    if (puedeSugerir) pintarSugerido(cont.querySelector('.sug-box'), p, tel);
    var fe = cont.querySelector('.det-editar');
    fe.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var stE = fe.querySelector('.status');
      if (!fe.cliente.value.trim()) { setStatus(stE, 'Escribe el nombre.', 'err'); return; }
      patch({ cliente: fe.cliente.value, telefono: fe.telefono.value }).then(function () {
        p.cliente = fe.cliente.value.trim(); p.telefono = fe.telefono.value.trim();
        pintarFicha(p);
      }).catch(function (er) { setStatus(stE, er.message, 'err'); });
    });
    cont.querySelector('[data-a=borrar]').addEventListener('click', function () {
      if (!confirm('¿Eliminar a ' + p.cliente + ' y su chat?')) return;
      api('pendiente?id=' + p.id, { method: 'DELETE' }).then(volverALista).catch(function (er) { alert(er.message); });
    });
    var box = cont.querySelector('.chat-box');
    if (!p.mensajes) return;
    box.innerHTML = '<p class="l-sub">Cargando chat…</p>';
    api('chat?pendiente=' + p.id + '&ultimos=40').then(function (d) {
      if (fichaActual !== p) return;
      box.innerHTML = '<div class="chat-top"><p class="l-sub">Últimos ' + d.mensajes.length + ' de ' + d.total + ' mensajes</p>' +
        '<button type="button" class="mini" data-a="conv">Leer conversación completa</button></div><div class="chat">' +
        d.mensajes.map(function (m) {
          return '<div class="msg' + (m.yo ? ' yo' : '') + '">' + esc(m.texto) + '<small>' + esc(horaCorta(m.t)) + '</small></div>';
        }).join('') + '</div>';
      var c = box.querySelector('.chat');
      c.scrollTop = c.scrollHeight;
      box.querySelector('[data-a=conv]').addEventListener('click', function () { abrirConversacion(p); });
    }).catch(function (er) { box.innerHTML = '<p class="status err">' + esc(er.message) + '</p>'; });
  }
  // Abrir una ficha desde el enlace (#cliente/123), por ejemplo al recargar
  function abrirClientePorId(id, sinHistorial) {
    return api('pendientes?estado=todos' + (yo.admin ? '&vendedor=' : '')).then(function (d) {
      var p = d.pendientes.filter(function (x) { return x.id === id; })[0];
      if (p) abrirCliente(p, sinHistorial); else mostrar('recontactos');
    }).catch(function () { mostrar('recontactos'); });
  }

  function grupo(titulo, clase, items, origen) {
    if (!items.length) return null;
    var div = document.createElement('div');
    div.className = 'grupo ' + clase;
    div.innerHTML = (titulo ? '<h3>' + esc(titulo) + ' (' + items.length + ')</h3>' : '') +
      '<div class="c-cols" aria-hidden="true"><span>Cliente</span><span>Etapa</span><span>Recontactar</span><span>Último mensaje</span><span></span></div>';
    var ul = document.createElement('ul');
    ul.className = 'lista tabla';
    items.forEach(function (p) { ul.appendChild(itemCliente(p, origen || 'recontactos')); });
    div.appendChild(ul);
    return div;
  }

  // Mensaje sugerido a pedido: Claude lo escribe solo cuando el vendedor lo pide
function pintarSugerido(box, p, tel) {
  var hay = !!p.sugerido;
  if (p.pide_mensaje) {
    box.innerHTML = '<p class="l-sub espera">Mensaje pedido' + (p.pide_indicacion ? ' (' + esc(p.pide_indicacion) + ')' : '') +
      '. Claude lo escribe ' + proximaRevision() + '.</p>';
    return;
  }
  box.innerHTML = (hay
    ? '<p class="cli-res"><b>Mensaje sugerido</b></p><div class="sug">' + esc(p.sugerido) + '</div>' +
      '<div class="det-acc">' + (tel ? '<a class="mini wa" target="_blank" rel="noopener" href="https://wa.me/' + tel + '?text=' + encodeURIComponent(p.sugerido) + '">Enviar por WhatsApp</a>' : '') +
      '<button class="mini" data-a="copiar">Copiar</button></div>'
    : '') +
    '<div class="det-acc sug-pedir"><input class="sug-ind" placeholder="Opcional: qué quieres decirle (ej. ofrecer visita)">' +
    '<button class="mini" data-a="sugerir">' + (hay ? 'Otro mensaje' : 'Sugerir mensaje') + '</button></div><p class="status"></p>';
  var st = box.querySelector('.status');
  var cp = box.querySelector('[data-a=copiar]');
  if (cp) cp.addEventListener('click', function () {
    (navigator.clipboard ? navigator.clipboard.writeText(p.sugerido) : Promise.reject()).then(function () {
      cp.textContent = 'Copiado';
      setTimeout(function () { cp.textContent = 'Copiar'; }, 1500);
    }).catch(function () { prompt('Copia el mensaje:', p.sugerido); });
  });
  var bt = box.querySelector('[data-a=sugerir]');
  bt.addEventListener('click', function () {
    bt.disabled = true;
    setStatus(st, 'Claude está escribiendo…');
    api('sugerir', { method: 'POST', body: { pendiente: p.id, indicacion: box.querySelector('.sug-ind').value } })
      .then(function (d) {
        if (d.pedido) { p.pide_mensaje = 1; p.pide_indicacion = box.querySelector('.sug-ind').value; }
        else p.sugerido = d.sugerido;
        pintarSugerido(box, p, tel);
      })
      .catch(function (er) { bt.disabled = false; setStatus(st, er.message, 'err'); });
  });
}

function cargarRecontactos() {
    var cont = $('lista-recontactos');
    var qs = 'estado=pendiente' + (yo.admin ? '&vendedor=' + encodeURIComponent(pVend.value) : '');
    api('pendientes?' + qs).then(function (d) {
      var h = d.hoy;
      cont.innerHTML = '';
      var lista = d.pendientes;
      var pend = lista.filter(function (p) { return !revisando(p); });
      [
        grupo('Atrasados', 'atrasados', pend.filter(function (p) { return p.fecha < h; })),
        grupo('Hoy', 'hoy', pend.filter(function (p) { return p.fecha === h; })),
        grupo('Próximos', '', pend.filter(function (p) { return p.fecha > h; })),
        grupo('Por revisar', 'revisar', lista.filter(revisando))
      ].forEach(function (g) { if (g) cont.appendChild(g); });
      if (!cont.children.length) cont.innerHTML = '<ul class="lista"><li class="vacio">No tienes recontactos pendientes.</li></ul>';
    }).catch(function (e) {
      cont.innerHTML = '<ul class="lista"><li class="vacio">' + esc(e.message) + '</li></ul>';
    });
    if (yo.admin) cargarAvisos();
  }
  pVend.addEventListener('change', cargarRecontactos);

  // ---------- clientes: todos, con buscador y filtro por día, semana o mes ----------
  var cBuscar = $('c-buscar'), cPeriodo = $('c-periodo'), cBase = $('c-base'), cEtapa = $('c-etapa'), cVend = $('c-vendedor'), cFecha = $('c-fecha');
  var clientesTodos = [];
  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function rangoPeriodo() {
    var f = cFecha.value || hoy;
    if (cPeriodo.value === 'dia') return [f, f, corta(f)];
    if (cPeriodo.value === 'semana') {
      var dow = (new Date(f + 'T00:00:00Z').getUTCDay() + 6) % 7; // lunes = 0
      var ini = sumarDias(f, -dow), fin = sumarDias(ini, 6);
      return [ini, fin, 'Semana del ' + corta(ini) + ' al ' + corta(fin)];
    }
    if (cPeriodo.value === 'mes') {
      var y = Number(f.slice(0, 4)), m = Number(f.slice(5, 7));
      var ult = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return [f.slice(0, 8) + '01', f.slice(0, 8) + String(ult).padStart(2, '0'), MESES[m - 1] + ' ' + y];
    }
    return null;
  }
  function moverPeriodo(n) {
    var f = cFecha.value || hoy;
    if (cPeriodo.value === 'dia') f = sumarDias(f, n);
    else if (cPeriodo.value === 'semana') f = sumarDias(f, 7 * n);
    else if (cPeriodo.value === 'mes') {
      var d = new Date(Date.UTC(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1 + n, 1));
      f = d.toISOString().slice(0, 10);
    }
    cFecha.value = f;
    pintarClientes();
  }
  function fechaBase(p) {
    return cBase.value === 'llegada' ? (p.llegada || '') : (p.ultimo_mensaje || p.actualizado || '').slice(0, 10);
  }
  function pintarClientes() {
    var cont = $('lista-clientes');
    var q = cBuscar.value.trim().toLowerCase();
    var qTel = q.replace(/\D/g, '');
    var r = rangoPeriodo();
    $('c-nav').hidden = !r;
    $('c-rango').textContent = r ? r[2] : '';
    var lista = clientesTodos.filter(function (p) {
      if (cEtapa.value && p.etapa !== cEtapa.value) return false;
      if (q) {
        var enNombre = (p.cliente || '').toLowerCase().indexOf(q) >= 0;
        var enTel = qTel.length >= 3 && String(p.telefono || '').replace(/\D/g, '').indexOf(qTel) >= 0;
        if (!enNombre && !enTel) return false;
      }
      if (r) { var f = fechaBase(p); if (!f || f < r[0] || f > r[1]) return false; }
      return true;
    });
    lista.sort(function (a, b) { return fechaBase(b) < fechaBase(a) ? -1 : fechaBase(b) > fechaBase(a) ? 1 : b.id - a.id; });
    $('c-total').textContent = lista.length + (lista.length === 1 ? ' cliente' : ' clientes') + (q || r || cEtapa.value ? ' con estos filtros' : '');
    cont.innerHTML = '';
    if (!lista.length) { cont.innerHTML = '<ul class="lista"><li class="vacio">No hay clientes con estos filtros.</li></ul>'; return; }
    var g = grupo('', 'todos', lista.slice(0, 300), 'clientes');
    cont.appendChild(g);
    if (lista.length > 300) cont.insertAdjacentHTML('beforeend', '<p class="hint-c">Se muestran los 300 más recientes. Usa el buscador o los filtros para encontrar el resto.</p>');
  }
  function cargarClientes() {
    if (!cEtapa.options.length) cEtapa.innerHTML = '<option value="">Todas las etapas</option>' + selectEtapas('');
    if (!cFecha.value) cFecha.value = hoy;
    var qs = 'estado=todos' + (yo.admin ? '&vendedor=' + encodeURIComponent(cVend.value) : '');
    api('pendientes?' + qs).then(function (d) {
      clientesTodos = d.pendientes;
      pintarClientes();
    }).catch(function (e) {
      $('lista-clientes').innerHTML = '<ul class="lista"><li class="vacio">' + esc(e.message) + '</li></ul>';
    });
  }
  var tBuscar = null;
  cBuscar.addEventListener('input', function () { clearTimeout(tBuscar); tBuscar = setTimeout(pintarClientes, 150); });
  [cPeriodo, cBase, cEtapa].forEach(function (el) { el.addEventListener('change', pintarClientes); });
  cFecha.addEventListener('change', pintarClientes);
  cVend.addEventListener('change', cargarClientes);
  $('c-ant').addEventListener('click', function () { moverPeriodo(-1); });
  $('c-sig').addEventListener('click', function () { moverPeriodo(1); });

  // Alta rápida sin chat
  var formP = $('form-pend');
  var statusP = $('status-pend');
  function pasoNuevo() { formP.motivo.parentNode.hidden = !etapa(formP.etapa.value).motivo; }
  formP.etapa.addEventListener('change', pasoNuevo);
  formP.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var e = etapa(formP.etapa.value);
    if (e.motivo && !formP.motivo.value.trim()) { setStatus(statusP, 'Escribe el motivo.', 'err'); return; }
    var btn = formP.querySelector('button[type=submit]');
    btn.disabled = true;
    setStatus(statusP, 'Guardando…');
    var nombre = formP.cliente.value;
    var nota = formP.nota.value;
    api('pendiente', {
      method: 'POST',
      body: { vendedor: formP.vendedor.value, cliente: nombre, telefono: formP.telefono.value, fecha: formP.fecha.value, nota: nota }
    }).then(function (d) {
      if (e.id === 'nuevo') return;
      var cambios = { id: d.id, etapa: e.id };
      if (e.motivo) cambios.nota = (nota ? nota + ' · ' : '') + 'Motivo: ' + formP.motivo.value.trim();
      return api('pendiente', { method: 'PATCH', body: cambios });
    }).then(function () {
      setStatus(statusP, nombre + ' agregado.', 'ok');
      var v = formP.vendedor.value;
      formP.reset();
      formP.vendedor.value = v;
      formP.fecha.value = sumarDias(hoy || hoyLocal(), 1);
      pasoNuevo();
      cargarClientes();
    }).catch(function (er) { setStatus(statusP, er.message, 'err'); }).then(function () { btn.disabled = false; });
  });

  // ---------- subir chats ----------
  var formS = $('form-subir');
  var statusS = $('status-subir');
  var listaS = $('lista-subidas');
  function aliasDe(vendedorId) {
    if (!yo.admin) return yo.alias || [];
    var v = (yo.vendedores || []).filter(function (x) { return x.id === vendedorId; })[0];
    return (v && v.alias) || [];
  }
  function subir(files) {
    if (!files || !files.length) return;
    if (yo.admin && !formS.vendedor.value) { setStatus(statusS, 'Elige el vendedor.', 'err'); return; }
    var vendedor = formS.vendedor.value;
    listaS.hidden = false;
    listaS.innerHTML = '';
    setStatus(statusS, 'Leyendo archivos…');
    ChatsWA.extraer(files).then(function (chats) {
      var lote = ChatsWA.prepararLote(chats, aliasDe(vendedor));
      if (!lote.length) { setStatus(statusS, 'No encontré chats (.zip o .txt) en lo que elegiste.', 'err'); return; }
      var ok = 0, i = 0;
      var filas = lote.map(function (c) {
        var li = document.createElement('li');
        li.innerHTML = '<div class="l-main"><div class="l-top">' + esc(c.nombre || c.archivo) + '</div><div class="l-sub">' + (c.error ? '<span class="err">' + esc(c.error) + '</span>' : 'En espera…') + '</div></div>';
        listaS.appendChild(li);
        return li;
      });
      function siguiente() {
        if (i >= lote.length) {
          setStatus(statusS, ok + ' de ' + lote.length + ' chats listos.', ok ? 'ok' : 'err');
          formS.reset();
          if (yo.admin) formS.vendedor.value = vendedor;
          return;
        }
        var c = lote[i], li = filas[i];
        i++;
        if (c.error) return siguiente();
        var sub = li.querySelector('.l-sub');
        setStatus(statusS, 'Subiendo ' + i + ' de ' + lote.length + '…');
        sub.textContent = c.mensajes.length + ' mensajes · ' + 'subiendo…';
        api('chat', { method: 'POST', body: { vendedor: vendedor, nombre: c.nombre, mensajes: c.mensajes } }).then(function (d) {
          ok++;
          var p = d.cliente;
          sub.innerHTML = '<span class="ok">' + (d.creado ? 'Cliente nuevo' : (d.renombrado ? 'Ya existía con otro nombre · ' : '') + (d.nuevos ? d.nuevos + ' mensajes nuevos' : 'Sin mensajes nuevos')) + '</span>' +
            ' · <span class="etq etq-' + esc(p.etapa) + '">' + esc(etapa(p.etapa).nombre) + '</span>' +
            (p.estado !== 'pendiente' ? '' : !p.analizado && p.por_analizar ? ' · Claude le pone fecha de recontacto' : ' · recontactar ' + esc(corta(p.fecha))) +
            (p.resumen ? '<br>' + esc(p.resumen) : '');
        }).catch(function (er) {
          sub.innerHTML = '<span class="err">' + esc(er.message) + '</span>';
        }).then(siguiente);
      }
      siguiente();
    }).catch(function (er) { setStatus(statusS, er.message, 'err'); });
  }
  formS.archivos.addEventListener('change', function () { subir(this.files); });
  formS.carpeta.addEventListener('change', function () { subir(this.files); });

  function cargarAvisos() {
    var box = $('avisos');
    api('avisos').then(function (d) {
      var falta = d.sinReporte && d.sinReporte.length
        ? '<p class="falta">Sin reporte del ' + esc(diaLargo(d.ayer)) + ': ' + d.sinReporte.map(function (v) { return esc(v.nombre); }).join(', ') + '.</p>'
        : '';
      if (!d.avisos.length) {
        box.innerHTML = '<div class="avisos-box"><h3>Avisos de hoy</h3>' + falta + '<p class="hint-c">Nadie tiene recontactos para hoy ni atrasados.</p></div>';
        return;
      }
      box.innerHTML = '<div class="avisos-box"><h3>Avisos de hoy</h3>' + falta + '<p class="hint-c">Manda a cada vendedor su lista de recontactos de hoy y atrasados.</p><ul class="lista" id="avisos-lista"></ul></div>';
      var ul = $('avisos-lista');
      d.avisos.forEach(function (a) {
        var li = document.createElement('li');
        li.innerHTML =
          '<div class="l-main"><div class="l-top">' + esc(a.nombre) + ' · ' + a.total + ' pendiente' + (a.total === 1 ? '' : 's') + (a.atrasados ? ' (' + a.atrasados + ' atrasado' + (a.atrasados === 1 ? '' : 's') + ')' : '') + '</div>' +
          '<pre>' + esc(a.mensaje) + '</pre></div>' +
          '<div class="l-acc">' +
          (a.enlace ? '<a class="mini wa" target="_blank" rel="noopener" href="' + esc(a.enlace) + '">Enviar por WhatsApp</a>' : '<span class="l-sub">Sin teléfono</span>') +
          '<button class="mini" data-a="copiar">Copiar</button></div>';
        li.querySelector('[data-a=copiar]').addEventListener('click', function () {
          var btn = this;
          (navigator.clipboard ? navigator.clipboard.writeText(a.mensaje) : Promise.reject()).then(function () {
            btn.textContent = 'Copiado';
            setTimeout(function () { btn.textContent = 'Copiar'; }, 1500);
          }).catch(function () { prompt('Copia el mensaje:', a.mensaje); });
        });
        ul.appendChild(li);
      });
    }).catch(function () { box.innerHTML = ''; });
  }

  // ---------- vendedores (admin) ----------
  var formV = $('form-vendedor');
  var statusV = $('status-vendedor');
  function resetVendedor() {
    formV.reset();
    formV.id.value = '';
    formV.activo.checked = true;
    $('fv-titulo').textContent = 'Agregar vendedor';
  }
  $('fv-cancelar').addEventListener('click', function () { resetVendedor(); setStatus(statusV, ''); });

  function pintarVendedores(lista) {
    var ul = $('lista-vendedores');
    ul.innerHTML = '';
    lista.forEach(function (v) {
      var li = document.createElement('li');
      li.innerHTML =
        '<div class="l-main"><div class="l-top">' + esc(v.nombre) + (v.activo ? '' : ' (inactivo)') + '</div>' +
        '<div class="l-sub">Usuario: ' + esc(v.id) + ' · ' + (v.telefono ? esc(v.telefono) : 'sin WhatsApp') + ' · ' + (v.con_password ? 'con contraseña' : 'sin contraseña, aún no puede entrar') + '</div></div>' +
        '<div class="l-acc"><button class="mini">Editar</button></div>';
      li.querySelector('button').addEventListener('click', function () {
        formV.id.value = v.id;
        formV.nombre.value = v.nombre;
        formV.telefono.value = v.telefono || '';
        formV.password.value = '';
        formV.activo.checked = !!v.activo;
        $('fv-titulo').textContent = 'Editar a ' + v.nombre + ' (usuario ' + v.id + ')';
        setStatus(statusV, '');
        formV.nombre.focus();
      });
      ul.appendChild(li);
    });
    actualizarSelects(lista);
  }

  function cargarVendedores() {
    api('vendedores').then(function (d) { pintarVendedores(d.vendedores); }).catch(function (e) { setStatus(statusV, e.message, 'err'); });
  }

  formV.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var btn = formV.querySelector('button[type=submit]');
    btn.disabled = true;
    api('vendedor', {
      method: 'PUT',
      body: { id: formV.id.value, nombre: formV.nombre.value, telefono: formV.telefono.value, password: formV.password.value, activo: formV.activo.checked }
    }).then(function (d) {
      pintarVendedores(d.vendedores);
      setStatus(statusV, 'Guardado.', 'ok');
      resetVendedor();
    }).catch(function (e) { setStatus(statusV, e.message, 'err'); }).then(function () { btn.disabled = false; });
  });

  function actualizarSelects(vendedores) {
    document.querySelectorAll('.sel-vendedor').forEach(function (s) {
      var previo = s.value;
      var primero = s.name === 'vendedor' ? '<option value="">Elige…</option>' : '<option value="">Todos los vendedores</option>';
      s.innerHTML = primero + vendedores.map(function (v) {
        return '<option value="' + esc(v.id) + '">' + esc(v.nombre) + (v.activo ? '' : ' (inactivo)') + '</option>';
      }).join('');
      s.value = previo;
    });
  }

  // ---------- avisos push ----------
  var esIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  var instalada = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function claveVapid(b64) {
    var t = b64.replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(t + '==='.slice((t.length + 3) % 4));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function prepararAvisos() {
    var box = $('avisos-push'), txt = $('push-txt'), btn = $('push-btn');
    // Con avisos activos: botón para recibir ahora el aviso de la mañana, de prueba
    function modoPrueba() {
      box.hidden = false;
      box.classList.add('activos');
      txt.textContent = 'Activados. Te llegan cada mañana (lunes a sábado, 9 am).';
      var nuevo = btn.cloneNode(false);
      btn.parentNode.replaceChild(nuevo, btn);
      btn = nuevo;
      btn.hidden = false; btn.disabled = false;
      btn.textContent = 'Probar aviso';
      btn.className = 'mini';
      btn.addEventListener('click', function () {
        btn.disabled = true;
        api('push-prueba', { method: 'POST', body: { recontactos: true } }).then(function (d) {
          txt.textContent = !d.enviados ? 'No se pudo enviar a este dispositivo. Desactiva y vuelve a activar los avisos.'
            : d.ejemplo ? 'Hoy no hay recontactos, así que te mandé un ejemplo con nombres inventados. Llega en unos segundos.'
            : 'Enviado con tus recontactos de hoy. Llega en unos segundos.';
        }).catch(function (er) { txt.textContent = er.message; }).then(function () { btn.disabled = false; });
      });
    }
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js', { scope: './' }).then(function (reg) {
      if (!('PushManager' in window) || !yo.vapid) {
        if (esIOS && !instalada) {
          box.hidden = false;
          txt.textContent = 'En iPhone: toca Compartir → Agregar a inicio, abre la app desde ahí y activa los avisos.';
          btn.hidden = true;
        }
        return;
      }
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub && Notification.permission === 'granted') {
          // Renueva el registro en el servidor por si cambió de usuario
          modoPrueba();
          return api('push', { method: 'POST', body: sub.toJSON() });
        }
        if (Notification.permission === 'denied') return;
        box.hidden = false;
        btn.addEventListener('click', function () {
          btn.disabled = true;
          Notification.requestPermission().then(function (perm) {
            if (perm !== 'granted') throw new Error('No diste permiso de notificaciones.');
            return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveVapid(yo.vapid) });
          }).then(function (nueva) {
            return api('push', { method: 'POST', body: nueva.toJSON() });
          }).then(function () {
            return api('push-prueba', { method: 'POST' });
          }).then(function () {
            modoPrueba();
            txt.textContent = 'Listo. Cada mañana te llegarán tus recontactos.';
          }).catch(function (er) {
            txt.textContent = er.message;
            btn.disabled = false;
          });
        });
      });
    }).catch(function () { /* sin service worker */ });
  }


  // ---------- modo demo (admin): datos ficticios, recorrido guiado y botón para borrarlos ----------
  var TOUR_ADMIN = [
    { tab: 'subir', ilus: 'exportar', t: 'Así trabaja cada vendedor: entra desde su celular con su usuario y solo ve lo suyo. Al final del día, en WhatsApp abre cada chat que tuvo movimiento y lo exporta: toca el nombre del cliente (en Android, ⋮ → Más), luego Exportar chat y Sin archivos.' },
    { tab: 'subir', ilus: 'carpeta', t: 'Cada chat se descarga como un archivo (.zip o .txt). Los guarda todos en una carpeta del día, por ejemplo "Chats 2026-12-04", en el celular o en Drive. No hay que abrirlos.' },
    { tab: 'subir', foco: '#form-subir', ilus: 'subir', t: 'Aquí toca Subir archivos y selecciona todos los de la carpeta, o Subir carpeta para mandarla completa, y se suben juntos. Si un chat ya se había subido, se junta con lo anterior y solo se toma lo nuevo. Al terminar ve la lista de lo que subió.' },
    { tab: 'subir', ilus: 'instalar', t: 'Primero, cada vendedor pone la app en su celular como si fuera una app más. En iPhone (Safari): botón Compartir → Agregar a inicio. En Android (Chrome): menú ⋮ → Instalar app o Agregar a la pantalla principal. Queda un ícono de Reportes junto a WhatsApp.' },
    { tab: 'subir', foco: '#avisos-push', ilus: 'aviso', t: 'Luego activa los avisos una sola vez con el botón Activar. Cada mañana a las 9 le llega una notificación como esta, con los clientes que le toca contactar. Tú, como admin, recibes el resumen de todos: "Raquel (2): Ana López, Juan Pérez".' },
    { tab: 'recontactos', foco: '#lista-recontactos', t: 'En Recontactos está a quién escribirle: Atrasados (en rojo), Hoy, Próximos y Por revisar. Claude lee los chats 3 veces al día y pone a cada cliente su etapa, un resumen y la fecha para volver a escribirle.' },
    { tab: 'recontactos', foco: '#avisos', t: 'Como admin, arriba ves los avisos de hoy de cada vendedor, listos para copiar y mandárselos si hace falta.' },
    { tab: 'recontactos', abrir: 'Mariana Torres', foco: '#ficha .sug-box', t: 'Al tocar un cliente se abre su ficha en otra página. Ahí ve los últimos mensajes y el mensaje que Claude le sugiere para responder (este ya viene escrito). También puede leer la conversación completa o pedir otro mensaje.' },
    { tab: 'recontactos', abrir: 'Mariana Torres', foco: '#ficha .f-acc', t: 'Desde la ficha abre WhatsApp directo, cambia la etapa o la fecha, y cuando ya lo atendió toca Hecho para quitarlo de Recontactos. Con "← Recontactos" regresa a la lista, con ese cliente marcado. Pruébalo: es un cliente ficticio.' },
    { tab: 'clientes', foco: '.c-filtros', t: 'En Clientes se guardan todos. Puedes buscar por nombre o teléfono y filtrar por día, semana o mes (del último mensaje o del primero), por etapa y por vendedor.' },
    { tab: 'panel', foco: '#kpis', t: 'En Panel ves el mes: conversaciones, cotizaciones, ventas, % de cierre y monto vendido.' },
    { tab: 'panel', foco: '#por-vendedor', t: 'Abajo, la comparación por vendedor y el embudo con la etapa en que va cada cliente.' },
    { tab: 'graficas', foco: '#g-overview', t: 'En Gráficas: cuántos clientes llegaron, cuántos siguieron la plática y cuántos cerraron, por semana o mes. Puedes filtrar por vendedor.' },
    { tab: 'graficas', foco: '#g-efect', t: 'La efectividad del mes (cerraron entre llegaron) y el monto cerrado.' },
    { tab: 'vendedores', foco: '#lista-vendedores', t: 'En Vendedores das de alta a cada uno con su usuario y contraseña. Los de "(demo)" son ficticios y se borran con el demo.' },
    { fin: true, t: 'Eso es todo. ¿Borramos el demo? Se eliminan los 2 vendedores y 10 clientes ficticios con sus chats; lo real no se toca.' },
  ];
  var TOUR_VENDEDOR = [
    { tab: 'subir', ilus: 'exportar', t: 'Bienvenido. Al final del día, en WhatsApp abre cada chat que tuvo movimiento (clientes nuevos y los que te respondieron) y expórtalo: toca el nombre del cliente (en Android, ⋮ → Más), luego Exportar chat y Sin archivos.' },
    { tab: 'subir', ilus: 'carpeta', t: 'Cada chat se descarga como un archivo (.zip o .txt). Guárdalos todos en una carpeta del día, por ejemplo "Chats 2026-12-04", en tu celular o en Drive. No hace falta abrirlos.' },
    { tab: 'subir', foco: '#form-subir', ilus: 'subir', t: 'Aquí toca Subir archivos y selecciona todos los de la carpeta, o Subir carpeta para mandarla completa, y se suben juntos. Si un chat ya lo habías subido, se junta con lo anterior y solo se toma lo nuevo. Al terminar ves la lista de lo que subiste.' },
    { tab: 'subir', ilus: 'instalar', t: 'Pon la app en tu celular para tenerla a la mano, como cualquier otra app. En iPhone (Safari): botón Compartir → Agregar a inicio. En Android (Chrome): menú ⋮ → Instalar app o Agregar a la pantalla principal. Te queda el ícono de Reportes junto a WhatsApp.' },
    { tab: 'subir', foco: '#avisos-push', ilus: 'aviso', t: 'Abre la app desde ese ícono y activa los avisos una sola vez con el botón Activar. Cada mañana a las 9 te llega una notificación como esta, con los clientes que te toca contactar ese día. Al tocarla se abre tu lista de Recontactos.' },
    { tab: 'recontactos', foco: '#lista-recontactos', t: 'En Recontactos está a quién escribirle: Atrasados (en rojo, ¡esos primero!), Hoy, Próximos y Por revisar. Claude lee tus chats 3 veces al día y le pone a cada cliente su etapa, un resumen y la fecha para volver a escribirle.' },
    { tab: 'recontactos', abrir: 'Mariana Torres', foco: '#ficha .sug-box', t: 'Toca un cliente y se abre su ficha. Ahí ves los últimos mensajes y el mensaje que te sugiere Claude para responder. Puedes copiarlo, mandarlo por WhatsApp o pedir otro. También puedes leer la conversación completa.' },
    { tab: 'recontactos', abrir: 'Mariana Torres', foco: '#ficha .f-acc', t: 'Con el botón verde abres WhatsApp directo con el cliente. Si la etapa o la fecha no van, cámbialas tú. Cuando ya lo atendiste, toca Hecho y sale de Recontactos. Con "← Recontactos" regresas a la lista. Pruébalo: son clientes de práctica.' },
    { tab: 'clientes', foco: '.c-filtros', t: 'En Clientes se guardan todos tus clientes. Búscalos por nombre o teléfono, o filtra por día, semana o mes para encontrar a los que te escribieron en esas fechas.' },
    { tab: 'panel', foco: '#kpis', t: 'En Panel ves cómo vas en el mes: conversaciones, cotizaciones, ventas, tu % de cierre y el monto vendido.' },
    { tab: 'graficas', foco: '#g-overview', t: 'En Gráficas ves, semana a semana, cuántos clientes te llegaron, cuántos siguieron la plática y cuántos cerraste.' },
    { tab: 'graficas', foco: '#g-efect', t: 'Y tu efectividad del mes: de los que llegaron, cuántos compraron.' },
    { fin: true, t: 'Eso es todo. ¿Borramos los clientes de práctica? Solo se borran los que dicen "(demo)"; tus clientes reales no se tocan.' },
  ];
  // Dibujos sencillos para explicar cómo se exportan y suben los chats
  var ILUS = {
    instalar:
      '<div class="il-pasos il-dos">' +
      '<div class="il-tel"><div class="il-bar">iPhone · Safari</div><div class="il-op">Copiar</div><div class="il-op on">Agregar a inicio</div><span class="il-n">⇧</span><small>Compartir → Agregar a inicio</small></div>' +
      '<div class="il-tel"><div class="il-bar">Android · Chrome</div><div class="il-op">Nueva pestaña</div><div class="il-op on">Instalar app</div><span class="il-n">⋮</span><small>Menú ⋮ → Instalar app</small></div>' +
      '<div class="il-home"><div class="il-app"><i class="il-wa"></i><small>WhatsApp</small></div><div class="il-app"><img class="il-rep" src="assets/favicon.svg" alt=""><small>Reportes</small></div><div class="il-app"><i></i><small>Fotos</small></div></div>' +
      '</div>',
    aviso:
      '<div class="il-bloqueo"><div class="il-hora">9:00</div><div class="il-fecha">sábado 5 de diciembre</div>' +
      '<div class="il-noti"><img class="il-rep" src="assets/favicon.svg" alt=""><div><b>Raquel, tienes 3 recontactos hoy</b><span>Mariana Torres, Ana López, Jorge Ramírez</span></div><small>ahora</small></div></div>',
    exportar:
      '<div class="il-pasos">' +
      '<div class="il-tel"><div class="il-bar">‹ <b>Mariana Torres</b></div><div class="il-msg">Me gusta el Entzo…</div><div class="il-msg yo">Sí, 5% de contado</div><span class="il-n">1</span><small>Toca el nombre</small></div>' +
      '<div class="il-tel"><div class="il-bar">Info. del contacto</div><div class="il-op">Silenciar</div><div class="il-op">Buscar</div><div class="il-op on">Exportar chat</div><span class="il-n">2</span><small>Exportar chat</small></div>' +
      '<div class="il-tel"><div class="il-bar">Exportar chat</div><div class="il-op on">Sin archivos</div><div class="il-op">Incluir archivos</div><span class="il-n">3</span><small>Sin archivos</small></div>' +
      '</div>',
    carpeta:
      '<div class="il-carpeta"><div class="il-fold">📁 Chats 2026-12-04</div>' +
      '<div class="il-arch">🗎 Chat de WhatsApp con Mariana Torres.zip</div>' +
      '<div class="il-arch">🗎 Chat de WhatsApp con Ana López.zip</div>' +
      '<div class="il-arch">🗎 Chat de WhatsApp con Jorge Ramírez.zip</div></div>',
    subir:
      '<div class="il-subir"><span class="il-btn">Subir archivos</span><span class="il-fl">→</span>' +
      '<div class="il-ok"><div>✓ Mariana Torres · 3 mensajes nuevos</div><div>✓ Ana López · cliente nuevo</div><div>✓ Jorge Ramírez · 5 mensajes nuevos</div></div></div>'
  };
  var TOUR = TOUR_ADMIN;
  var tourI = 0;
  function quitarFoco() { document.querySelectorAll('.tour-foco').forEach(function (el) { el.classList.remove('tour-foco'); }); }
  function enfocar(el) {
    if (!el) return;
    el.classList.add('tour-foco');
    var y = el.getBoundingClientRect().top + window.scrollY - 70;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  }
  function filaCliente(nombre) {
    var lis = document.querySelectorAll('#lista-recontactos li.cli');
    for (var i = 0; i < lis.length; i++) if (lis[i].textContent.indexOf(nombre) >= 0) return lis[i];
    return null;
  }
  function pasoTour() {
    var p = TOUR[tourI];
    quitarFoco();
    $('tour').hidden = false;
    document.body.classList.add('con-tour');
    $('tour-paso').textContent = 'DEMO · ' + (tourI + 1) + ' DE ' + TOUR.length;
    $('tour-texto').textContent = p.t;
    var il = $('tour-ilus');
    il.hidden = !p.ilus;
    il.innerHTML = p.ilus ? ILUS[p.ilus] : '';
    $('tour-atras').hidden = tourI === 0;
    var sig = $('tour-sig');
    sig.textContent = p.fin ? 'Eliminar demo' : 'Siguiente';
    sig.className = 'mini ' + (p.fin ? 'peligro' : 'neg');
    $('tour-salir').textContent = p.fin ? 'Dejarlo un rato' : 'Salir';
    if (p.fin) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    // Abrir la ficha de un cliente de la lista
    if (p.abrir) {
      if (vistaActual === 'cliente' && fichaActual && fichaActual.cliente.indexOf(p.abrir) >= 0) {
        enfocar(document.querySelector(p.foco));
        return;
      }
      if (vistaActual !== 'recontactos') mostrar('recontactos');
      setTimeout(function () {
        var li = filaCliente(p.abrir);
        if (li) li.click();
        setTimeout(function () { if (!$('tour').hidden) enfocar(document.querySelector(p.foco)); }, 700);
      }, 900);
      return;
    }
    if (vistaActual !== p.tab) mostrar(p.tab);
    // espera a que la pestaña cargue sus datos
    setTimeout(function () { if (p.foco && !$('tour').hidden) enfocar(document.querySelector(p.foco)); }, 900);
  }
  function cerrarTour() { quitarFoco(); $('tour').hidden = true; document.body.classList.remove('con-tour'); }
  function borrarDemo(btn) {
    if (btn) btn.disabled = true;
    return api('demo', { method: 'DELETE' }).then(function () {
      try { sessionStorage.removeItem('demo-tour'); } catch (e) { /* nada */ }
      location.hash = '';
      location.reload();
    }).catch(function (er) { alert(er.message); if (btn) btn.disabled = false; });
  }
  $('tour-sig').addEventListener('click', function () {
    if (TOUR[tourI].fin) { borrarDemo(this); return; }
    tourI = Math.min(TOUR.length - 1, tourI + 1); pasoTour();
  });
  $('tour-atras').addEventListener('click', function () { tourI = Math.max(0, tourI - 1); pasoTour(); });
  $('tour-salir').addEventListener('click', cerrarTour);
  $('demo-recorrido').addEventListener('click', function () { tourI = 0; pasoTour(); });
  $('demo-borrar').addEventListener('click', function () {
    if (confirm(yo.admin ? '¿Eliminar el demo? Se borran los vendedores y clientes ficticios. Lo real no se toca.' : '¿Borrar los clientes de práctica "(demo)"? Tus clientes reales no se tocan.')) borrarDemo(this);
  });
  $('demo-no').addEventListener('click', function () {
    $('demo-box').hidden = true;
    try { localStorage.setItem('demo-oculto', '1'); } catch (e) { /* nada */ }
  });
  $('demo-cargar').addEventListener('click', function () {
    var btn = this; btn.disabled = true; btn.textContent = 'Cargando…';
    api('demo', { method: 'POST' }).then(function () {
      try { sessionStorage.setItem('demo-tour', '1'); } catch (e) { /* nada */ }
      location.hash = '';
      location.reload();
    }).catch(function (er) { alert(er.message); btn.disabled = false; btn.textContent = 'Cargar demo'; });
  });
  function prepararDemo(d) {
    TOUR = d.admin ? TOUR_ADMIN : TOUR_VENDEDOR;
    if (!d.admin) {
      $('demo-box-txt').textContent = 'Carga unos clientes de práctica marcados "(demo)", recorre la app paso a paso y al final bórralos con un botón. Tus clientes reales no se tocan.';
      $('demo-barra-txt').textContent = 'los clientes que dicen "(demo)" son de práctica';
    } else {
      $('demo-box-txt').textContent = 'Carga un demo con dos vendedores y diez clientes ficticios, recórrelo paso a paso y al final bórralo con un botón.';
    }
    var oculto = false;
    try { oculto = localStorage.getItem('demo-oculto') === '1'; } catch (e) { /* nada */ }
    $('demo-box').hidden = !!d.demo || oculto;
    $('demo-barra').hidden = !d.demo;
    var iniciar = false;
    try { iniciar = sessionStorage.getItem('demo-tour') === '1'; sessionStorage.removeItem('demo-tour'); } catch (e) { /* nada */ }
    if (d.demo && iniciar) { tourI = 0; setTimeout(pasoTour, 300); }
  }

  // ---------- inicio ----------
  api('yo').then(function (d) {
    yo = d;
    hoy = d.hoy;
    $('quien').textContent = d.admin ? 'Administrador' : d.nombre;
    if (!d.admin && d.nombre) { $('saludo').textContent = 'Hola, ' + String(d.nombre).replace(/\s*\(demo\)\s*$/i, '').split(' ')[0] + ' 👋'; $('saludo').hidden = false; }
    if (d.admin) {
      document.querySelectorAll('.solo-admin').forEach(function (el) { el.hidden = false; });
      actualizarSelects(d.vendedores || []);
    }
    opcionesAnio([]);
    fMes.value = String(Number(hoy.slice(5, 7)));
    form.fecha.value = diaAnterior(hoy);
    form.fecha.max = hoy;
    formP.fecha.value = sumarDias(hoy, 1);
    formP.etapa.innerHTML = selectEtapas('nuevo');
    pasoNuevo();
    cargarSemana();
    prepararAvisos();
    prepararDemo(d);
    if (!d.chats) { $('aviso-chats').textContent = 'Falta configurar el almacenamiento de chats (REPORTES_R2). Avísale a Luis.'; $('aviso-chats').hidden = false; }
    var inicial = (location.hash || '').slice(1);
    if (/^cliente\/\d+$/.test(inicial)) abrirClientePorId(Number(inicial.slice(8)), true);
    else if (['panel', 'graficas', 'recontactos', 'clientes', 'reporte'].indexOf(inicial) >= 0 || (inicial === 'vendedores' && d.admin)) mostrar(inicial);
    // Botón atrás del celular: de la ficha regresa a la lista
    window.addEventListener('popstate', function () {
      var h = (location.hash || '').slice(1);
      if (/^cliente\/\d+$/.test(h)) { if (!fichaActual || fichaActual.id !== Number(h.slice(8))) abrirClientePorId(Number(h.slice(8)), true); }
      else if (vistaActual === 'cliente') volverALista();
    });
  }).catch(function (e) {
    var a = $('aviso-global');
    a.textContent = e.message;
    a.hidden = false;
  });
})();
