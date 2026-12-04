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
  function sumarDias(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
  function corta(s) {
    var p = s.split('-');
    return Number(p[2]) + ' ' + MESES[Number(p[1]) - 1].slice(0, 3).toLowerCase();
  }
  function rangoSemana(s) {
    var l = lunes(s), dom = sumarDias(l, 6);
    return corta(l) + ' al ' + corta(dom) + ' ' + dom.slice(0, 4);
  }
  function hoyLocal() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function telWa(t) { var d = String(t || '').replace(/\D/g, ''); return d.length === 10 ? '52' + d : d; }
  function setStatus(el, msg, tipo) { el.textContent = msg || ''; el.className = 'status' + (tipo ? ' ' + tipo : ''); }

  // ---------- pestañas ----------
  var tabs = document.querySelectorAll('.tabs button');
  function mostrar(tab) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === tab)); });
    document.querySelectorAll('[data-vista]').forEach(function (s) { s.hidden = s.dataset.vista !== tab; });
    if (tab === 'panel') cargarPanel();
    if (tab === 'recontactos') cargarRecontactos();
    if (tab === 'vendedores') cargarVendedores();
    try { history.replaceState(null, '', '#' + tab); } catch (e) { /* nada */ }
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { mostrar(b.dataset.tab); }); });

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
    var semana = form.semana.value;
    var mesCuenta = semana ? MESES[Number(sumarDias(lunes(semana), 3).slice(5, 7)) - 1].toLowerCase() : '';
    $('semana-txt').textContent = semana ? 'Semana del ' + rangoSemana(semana) + ' · cuenta en ' + mesCuenta : '';
    var v = vendedorForm();
    if (!semana || !v) { llenar(null, []); return; }
    var n = ++pedido;
    api('reporte?semana=' + semana + '&vendedor=' + encodeURIComponent(v)).then(function (d) {
      if (n === pedido) llenar(d.reporte, d.pendientes);
    }).catch(function (e) { setStatus(statusR, e.message, 'err'); });
  }
  form.semana.addEventListener('change', cargarSemana);
  form.vendedor.addEventListener('change', cargarSemana);

  $('limpiar').addEventListener('click', function () {
    form.semana.value = lunes(hoy || hoyLocal());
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
        semana: form.semana.value,
        conversaciones: form.conversaciones.value,
        cotizaciones: form.cotizaciones.value,
        ventas: form.ventas.value,
        monto: form.monto.value,
        notas: form.notas.value,
        pendientes: pendientes
      }
    }).then(function (d) {
      llenar(d.reporte, d.pendientes);
      setStatus(statusR, 'Reporte guardado (semana del ' + rangoSemana(d.reporte.semana) + ').', 'ok');
    }).catch(function (e) {
      setStatus(statusR, e.message, 'err');
    }).then(function () { btn.disabled = false; });
  });

  function abrirReporte(r) {
    if (yo.admin) form.vendedor.value = r.vendedor;
    form.semana.value = r.semana;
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
          ? '<h3>Por vendedor</h3><div class="tabla-scroll"><table><thead><tr><th>Vendedor</th><th>Semanas</th><th>Conv.</th><th>Cotiz.</th><th>Ventas</th><th>Cierre</th><th>Monto</th></tr></thead><tbody>' +
            d.porVendedor.map(function (v) {
              return '<tr><td>' + esc(v.nombre) + '</td><td>' + v.reportes + '</td><td>' + num(v.conversaciones) + '</td><td>' + num(v.cotizaciones) + '</td><td>' + num(v.ventas) + '</td><td>' + pct(v.ventas, v.conversaciones) + '</td><td>' + dinero(v.monto) + '</td></tr>';
            }).join('') + '</tbody></table></div>'
          : '';
      }

      lista.innerHTML = '';
      if (!d.reportes.length) {
        lista.innerHTML = '<li class="vacio">No hay reportes en este periodo.</li>';
        return;
      }
      d.reportes.forEach(function (r) {
        var li = document.createElement('li');
        li.innerHTML =
          '<div class="l-main"><div class="l-top">' + (yo.admin ? esc(r.vendedor_nombre || r.vendedor) + ' · ' : '') + 'Semana del ' + esc(rangoSemana(r.semana)) + '</div>' +
          '<div class="l-sub">' + pl(r.conversaciones, 'conversación', 'conversaciones') + ' · ' + pl(r.cotizaciones, 'cotización', 'cotizaciones') + ' · ' + pl(r.ventas, 'venta', 'ventas') + ' · ' + dinero(r.monto) +
          (r.recontactos ? ' · ' + r.recontactos + ' por recontactar' : '') + '</div>' +
          (r.notas ? '<div class="l-sub">' + esc(r.notas) + '</div>' : '') + '</div>' +
          '<div class="l-acc"><button class="mini" data-a="abrir">Abrir</button><button class="mini peligro" data-a="borrar">Eliminar</button></div>';
        li.querySelector('[data-a=abrir]').addEventListener('click', function () { abrirReporte(r); });
        li.querySelector('[data-a=borrar]').addEventListener('click', function () {
          if (!confirm('¿Eliminar el reporte de la semana del ' + rangoSemana(r.semana) + (r.recontactos ? ' y sus ' + r.recontactos + ' recontactos' : '') + '?')) return;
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

  // ---------- recontactos ----------
  var pEstado = $('p-estado'), pVend = $('p-vendedor');

  function itemRecontacto(p) {
    var li = document.createElement('li');
    var tel = telWa(p.telefono);
    li.innerHTML =
      '<div class="l-main"><div class="l-top">' + esc(p.cliente) + '<span class="r-fecha">' + esc(p.estado === 'hecho' ? 'Hecho' : corta(p.fecha)) + '</span></div>' +
      '<div class="l-sub">' + (yo.admin ? esc(p.vendedor_nombre || p.vendedor) + ' · ' : '') + (p.telefono ? esc(p.telefono) : 'Sin teléfono') + (p.nota ? ' · ' + esc(p.nota) : '') + '</div></div>' +
      '<div class="l-acc">' +
      (tel ? '<a class="mini wa" target="_blank" rel="noopener" href="https://wa.me/' + tel + '">WhatsApp</a>' : '') +
      (p.estado === 'hecho'
        ? '<button class="mini" data-a="reabrir">Reabrir</button>'
        : '<input type="date" class="r-fecha-in" value="' + esc(p.fecha) + '" aria-label="Cambiar fecha"><button class="mini neg" data-a="hecho">Hecho</button>') +
      '</div>';
    function cambiar(cambios) {
      cambios.id = p.id;
      api('pendiente', { method: 'PATCH', body: cambios }).then(cargarRecontactos).catch(function (e) { alert(e.message); });
    }
    var b;
    if ((b = li.querySelector('[data-a=hecho]'))) b.addEventListener('click', function () { cambiar({ estado: 'hecho' }); });
    if ((b = li.querySelector('[data-a=reabrir]'))) b.addEventListener('click', function () { cambiar({ estado: 'pendiente' }); });
    if ((b = li.querySelector('.r-fecha-in'))) b.addEventListener('change', function () { if (this.value) cambiar({ fecha: this.value }); });
    return li;
  }

  function grupo(titulo, clase, items) {
    if (!items.length) return null;
    var div = document.createElement('div');
    div.className = 'grupo ' + clase;
    div.innerHTML = '<h3>' + titulo + ' (' + items.length + ')</h3>';
    var ul = document.createElement('ul');
    ul.className = 'lista';
    items.forEach(function (p) { ul.appendChild(itemRecontacto(p)); });
    div.appendChild(ul);
    return div;
  }

  function cargarRecontactos() {
    var cont = $('lista-recontactos');
    var qs = 'estado=' + pEstado.value + (yo.admin ? '&vendedor=' + encodeURIComponent(pVend.value) : '');
    api('pendientes?' + qs).then(function (d) {
      var h = d.hoy;
      cont.innerHTML = '';
      var lista = d.pendientes;
      var grupos;
      if (pEstado.value === 'hecho') {
        grupos = [grupo('Hechos', '', lista)];
      } else {
        var pend = lista.filter(function (p) { return p.estado === 'pendiente'; });
        grupos = [
          grupo('Atrasados', 'atrasados', pend.filter(function (p) { return p.fecha < h; })),
          grupo('Hoy', '', pend.filter(function (p) { return p.fecha === h; })),
          grupo('Próximos', '', pend.filter(function (p) { return p.fecha > h; })),
          grupo('Hechos', '', lista.filter(function (p) { return p.estado === 'hecho'; }))
        ];
      }
      grupos.forEach(function (g) { if (g) cont.appendChild(g); });
      if (!cont.children.length) cont.innerHTML = '<ul class="lista"><li class="vacio">No hay recontactos.</li></ul>';
    }).catch(function (e) {
      cont.innerHTML = '<ul class="lista"><li class="vacio">' + esc(e.message) + '</li></ul>';
    });
    if (yo.admin) cargarAvisos();
  }
  [pEstado, pVend].forEach(function (s) { s.addEventListener('change', cargarRecontactos); });

  function cargarAvisos() {
    var box = $('avisos');
    api('avisos').then(function (d) {
      if (!d.avisos.length) {
        box.innerHTML = '<div class="avisos-box"><h3>Avisos de hoy</h3><p class="hint-c">Nadie tiene recontactos para hoy ni atrasados.</p></div>';
        return;
      }
      box.innerHTML = '<div class="avisos-box"><h3>Avisos de hoy</h3><p class="hint-c">Manda a cada vendedor su lista de recontactos de hoy y atrasados.</p><ul class="lista" id="avisos-lista"></ul></div>';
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

  // ---------- inicio ----------
  api('yo').then(function (d) {
    yo = d;
    hoy = d.hoy;
    $('quien').textContent = d.admin ? 'Administrador' : d.nombre;
    if (d.admin) {
      document.querySelectorAll('.solo-admin').forEach(function (el) { el.hidden = false; });
      actualizarSelects(d.vendedores || []);
    }
    opcionesAnio([]);
    fMes.value = String(Number(hoy.slice(5, 7)));
    form.semana.value = lunes(hoy);
    cargarSemana();
    var inicial = (location.hash || '').slice(1);
    if (['panel', 'recontactos'].indexOf(inicial) >= 0 || (inicial === 'vendedores' && d.admin)) mostrar(inicial);
  }).catch(function (e) {
    var a = $('aviso-global');
    a.textContent = e.message;
    a.hidden = false;
  });
})();
