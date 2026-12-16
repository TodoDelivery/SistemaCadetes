// Service worker de la app de cadetes: recibe las notificaciones push y guarda una copia de las páginas y
// scripts propios para que la pantalla del viaje abra aunque no haya señal. Vive en la raíz para cubrir todo el sitio.
// Red primero (como en la app de clientes): los .js no llevan hash en el nombre y una copia vieja podría no
// coincidir con el HTML nuevo, así que la copia guardada solo se usa cuando no hay conexión.
const CACHE = 'td-cadetes-v1';
// Copia del mapa para usarlo sin señal: mosaicos, letras, íconos, el estilo y la librería MapLibre.
// Se llena con lo que el cadete ve y con los mosaicos del recorrido que baja la pantalla del viaje.
const CACHE_MAPA = 'td-cadetes-mapa-v1';
const MAX_MAPA = 1500; // entradas; al pasarse se borran las más viejas
let guardadosDesdeRecorte = 0;

// Para calcular rutas sin señal desde el primer viaje: el ruteo y las calles de la zona donde trabajamos.
// Las demás zonas (data/calles/zonas.json) se guardan solas la primera vez que se usan con señal.
const PRECARGA = [
  'Scripts/ruteo_local.js',
  'data/calles/zonas.json',
  'data/calles/pico_truncado.json'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Si falla (sin señal al instalar), no frena la instalación: se guardan al usarlos
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PRECARGA)).catch(() => {}));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(nombres => Promise.all(nombres.filter(n => n !== CACHE && n !== CACHE_MAPA).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function esRecursoDeMapa(url) {
  return url.hostname === 'tiles.openfreemap.org'
    || url.hostname === 'tile.openstreetmap.org'
    || (url.hostname === 'unpkg.com' && url.pathname.startsWith('/maplibre-gl@'));
}

// El estilo y el índice de mosaicos (rutas sin extensión) cambian: red primero. Los mosaicos, letras, íconos y
// la librería tienen la versión en la ruta: se usa la copia guardada y solo se baja lo que falta.
function respuestaDeMapa(request, url) {
  const cambiante = url.hostname === 'tiles.openfreemap.org' && !/\.[a-z0-9]+$/i.test(url.pathname);
  const guardar = (respuesta) => {
    // 'opaque': el <script> y el <link> de MapLibre se piden sin CORS; igual se pueden guardar y servir
    if (respuesta.ok || respuesta.type === 'opaque') {
      const copia = respuesta.clone();
      caches.open(CACHE_MAPA).then(cache => cache.put(request, copia)).then(recortarMapa);
    }
    return respuesta;
  };
  if (cambiante) {
    return fetch(request).then(guardar).catch(async () => (await caches.match(request, { cacheName: CACHE_MAPA })) || Response.error());
  }
  return caches.match(request, { cacheName: CACHE_MAPA }).then(guardada => guardada || fetch(request).then(guardar));
}

async function recortarMapa() {
  if (++guardadosDesdeRecorte < 50) return;
  guardadosDesdeRecorte = 0;
  const cache = await caches.open(CACHE_MAPA);
  const claves = await cache.keys(); // en el orden en que se guardaron
  await Promise.all(claves.slice(0, Math.max(0, claves.length - MAX_MAPA)).map(c => cache.delete(c)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (esRecursoDeMapa(url)) {
    event.respondWith(respuestaDeMapa(request, url));
    return;
  }
  // Supabase, OSRM, otros CDN y todo lo que no sea de este sitio pasa directo, sin tocarlo
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then(respuesta => {
        if (respuesta.ok) {
          const copia = respuesta.clone();
          caches.open(CACHE).then(cache => cache.put(request, copia));
        }
        return respuesta;
      })
      .catch(async () => {
        // Las páginas se buscan sin los parámetros (?id_cad=...): sirve la última copia de esa pantalla
        const guardada = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
        return guardada || Response.error();
      })
  );
});

// ---- Notificaciones push ---------------------------------------------------
// Las manda la Edge Function enviar-push (ver supabase/functions). Con { titulo, texto, url, tag, ocultarSiAbierta, mostrarSiempre }.
// Si la pantalla del aviso ya está visible, no se muestra nada: la app ya lo está mostrando (salvo mostrarSiempre).
// La app de clientes tiene una copia de esta parte (su sw.js): cambiarlas juntas.
const ICONO_AVISO = 'images/icons/icon-192.png';
// Ícono chico de la barra de estado y del encabezado del aviso en Android: silueta blanca sobre transparente.
// Sin él, Chrome pone su propio ícono.
const BADGE_AVISO = 'images/icons/badge-96.png';

function mismaPantalla(urlVentana, destino) {
  return new URL(urlVentana).pathname === destino.pathname;
}

// Misma pantalla y mismos parámetros (id_pedido, id_cad), sin contar 'chat'
function mismoPedido(urlVentana, destino) {
  const ventana = new URL(urlVentana);
  if (ventana.pathname !== destino.pathname) return false;
  return [...destino.searchParams].every(([clave, valor]) => clave === 'chat' || ventana.searchParams.get(clave) === valor);
}

self.addEventListener('push', (event) => {
  let aviso = {};
  try {
    aviso = event.data ? event.data.json() : {};
  } catch {
    aviso = { texto: event.data ? event.data.text() : '' };
  }

  event.waitUntil((async () => {
    const destino = new URL(aviso.url || '/', self.location.origin);
    const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibles = ventanas.filter(v => v.visibilityState === 'visible');
    const yaEnPantalla = aviso.mostrarSiempre ? false : aviso.ocultarSiAbierta
      ? visibles.length > 0
      : visibles.some(v => mismaPantalla(v.url, destino));
    if (yaEnPantalla) return;

    await self.registration.showNotification(aviso.titulo || 'Todo Delivery', {
      body: aviso.texto || '',
      tag: aviso.tag || undefined,
      renotify: Boolean(aviso.tag), // con la misma etiqueta reemplaza al anterior, pero vuelve a sonar
      icon: new URL(ICONO_AVISO, self.registration.scope).href,
      badge: new URL(BADGE_AVISO, self.registration.scope).href,
      data: { url: destino.href }
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destino = new URL(event.notification.data?.url || self.registration.scope);

  event.waitUntil((async () => {
    const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Si esa pantalla ya está abierta con el mismo pedido, se trae al frente; si no, se abre
    const abierta = ventanas.find(v => mismoPedido(v.url, destino));
    if (abierta) return abierta.focus();
    return self.clients.openWindow(destino.href);
  })());
});
