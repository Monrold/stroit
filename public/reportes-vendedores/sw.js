// Service worker de Reportes: solo recibe avisos push y abre la app al tocarlos.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Reportes', {
    body: d.body || '',
    icon: '/reportes-vendedores/assets/icon-192.png',
    badge: '/reportes-vendedores/assets/icon-192.png',
    tag: 'reportes-dia',
    renotify: true,      // con la misma etiqueta, sin esto el segundo aviso reemplaza al primero sin sonar
    silent: false,
    vibrate: [200, 100, 200],
    data: { url: d.url || '/reportes-vendedores/' }
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || '/reportes-vendedores/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
    for (var i = 0; i < lista.length; i++) {
      if (lista[i].url.indexOf('/reportes-vendedores/') >= 0 && 'focus' in lista[i]) { lista[i].navigate(url); return lista[i].focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
