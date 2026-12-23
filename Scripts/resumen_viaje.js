// =========================================================================
// MODO "POCA SEÑAL": SONDEO DE RED Y RESUMEN DEL VIAJE SIN MAPA
// =========================================================================
// Hay una copia en cada app (SistemaClientes/scripts y SistemaCadetes/Scripts): los cambios van en las dos.
// Necesita styles/resumen_viaje.css (Styles/ en cadetes).
//   * vigilarConexion(): sondea la red cada 30 s con señal mala y cada 60 s con señal buena (y al instante
//     cuando el celular avisa que cambió la red) y dice si la señal es 'buena', 'lenta' o 'sin_red'.
//   * crearResumenViaje(): tarjeta que va en el lugar del mapa cuando el mapa no carga o no hay señal:
//     un esquema propio (sin mosaicos ni servicios externos) con retiro, entrega y cadete, la distancia y
//     el rumbo al destino, y los datos y botones de la otra persona (Llamar y SMS usan la red de llamadas).
//   * esperarMapaListo(): avisa si el mapa terminó de dibujarse dentro del tiempo dado.
//   * asegurarMapLibre(): vuelve a bajar MapLibre si no había llegado (para reintentar el mapa).

import { pintarFoto } from './foto_perfil.js';

export const ESPERA_MAPA_MS = 20000; // el mapa es pesado: se le da este margen antes de pasar al resumen

// ---------------- Distancias y rumbos ----------------
const RADIO_TIERRA_M = 6371000;
const aRad = (g) => (g * Math.PI) / 180;

export const puntoValido = (p) => Boolean(p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && Number(p.lat) && Number(p.lng));

export function distanciaMetros(a, b) {
  const dLat = aRad(b.lat - a.lat);
  const dLng = aRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aRad(a.lat)) * Math.cos(aRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RADIO_TIERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function rumboGrados(a, b) {
  const y = Math.sin(aRad(b.lng - a.lng)) * Math.cos(aRad(b.lat));
  const x = Math.cos(aRad(a.lat)) * Math.sin(aRad(b.lat)) - Math.sin(aRad(a.lat)) * Math.cos(aRad(b.lat)) * Math.cos(aRad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const PUNTOS_CARDINALES = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste'];
export const textoRumbo = (grados) => `al ${PUNTOS_CARDINALES[Math.round(grados / 45) % 8]}`;

export function textoDistancia(metros) {
  if (metros < 950) return `${Math.max(10, Math.round(metros / 10) * 10)} m`;
  return `${(metros / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} km`;
}

export function textoHace(ms) {
  if (!ms) return '';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 20) return 'Actualizado recién';
  if (s < 60) return `Actualizado hace ${s} s`;
  if (s < 3600) return `Actualizado hace ${Math.floor(s / 60)} min`;
  return `Actualizado a las ${new Date(ms).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
}

// ---------------- Sondeo de red ----------------
/**
 * Mide la señal pidiendo una respuesta chica al servidor. Cualquier respuesta HTTP cuenta como "hay red";
 * si tarda más de `umbralLentaMs`, o el celular dice que está en 2G / ahorro de datos, es 'lenta'.
 * @param {{ url: string, cabeceras?: Object, alCambiar?: (nueva, anterior) => void,
 *           msBuena?: number, msMala?: number, umbralLentaMs?: number, corteMs?: number }} opciones
 * @returns {{ calidad: () => string, sondear: () => Promise<string>, detener: () => void }}
 */
export function vigilarConexion({ url, cabeceras = {}, alCambiar, msBuena = 60000, msMala = 30000, umbralLentaMs = 3000, corteMs = 8000 }) {
  let calidad = 'desconocida'; // el primer sondeo (inmediato) siempre avisa el estado real
  let reloj = null;
  let enCurso = null;
  let ultimoSondeo = 0;
  let detenido = false;
  const conexion = navigator.connection;
  const celularDiceLenta = () => Boolean(conexion && (conexion.saveData || /2g$/.test(conexion.effectiveType || '')));

  function cambiar(nueva) {
    const anterior = calidad;
    calidad = nueva;
    if (nueva !== anterior) {
      try { alCambiar?.(nueva, anterior); } catch (e) { console.warn('[Red] Error al avisar el cambio:', e); }
    }
  }

  function programar() {
    clearTimeout(reloj);
    if (detenido) return;
    reloj = setTimeout(sondear, calidad === 'buena' ? msBuena : msMala);
  }

  function sondear() {
    if (detenido) return Promise.resolve(calidad);
    if (enCurso) return enCurso;
    enCurso = (async () => {
      let nueva = 'sin_red';
      if (navigator.onLine !== false) {
        const ctrl = new AbortController();
        const corte = setTimeout(() => ctrl.abort(), corteMs);
        const t0 = performance.now();
        try {
          await fetch(url, { headers: cabeceras, cache: 'no-store', signal: ctrl.signal });
          nueva = performance.now() - t0 > umbralLentaMs || celularDiceLenta() ? 'lenta' : 'buena';
        } catch {
          nueva = 'sin_red'; // sin respuesta en `corteMs`: para la app es lo mismo que no tener red
        } finally {
          clearTimeout(corte);
        }
      }
      ultimoSondeo = Date.now();
      cambiar(nueva);
      return nueva;
    })().finally(() => {
      enCurso = null;
      programar();
    });
    return enCurso;
  }

  const alPerderRed = () => { cambiar('sin_red'); programar(); };
  const alVolverRed = () => sondear();
  const alVolverALaApp = () => { if (document.visibilityState === 'visible' && Date.now() - ultimoSondeo > 10000) sondear(); };
  window.addEventListener('offline', alPerderRed);
  window.addEventListener('online', alVolverRed);
  document.addEventListener('visibilitychange', alVolverALaApp);
  conexion?.addEventListener?.('change', alVolverRed);

  sondear();

  return {
    calidad: () => calidad,
    sondear,
    detener() {
      detenido = true;
      clearTimeout(reloj);
      window.removeEventListener('offline', alPerderRed);
      window.removeEventListener('online', alVolverRed);
      document.removeEventListener('visibilitychange', alVolverALaApp);
      conexion?.removeEventListener?.('change', alVolverRed);
    }
  };
}

// ---------------- MapLibre ----------------
// Si el <script> de MapLibre no llegó a bajar (red caída al abrir), se pide de nuevo antes de reintentar el mapa.
// Misma versión que el <script> de las páginas.
const MAPLIBRE_JS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
const MAPLIBRE_CSS = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
let cargaMapLibre = null;
export function asegurarMapLibre() {
  if (typeof maplibregl !== 'undefined') return Promise.resolve(true);
  if (!cargaMapLibre) {
    cargaMapLibre = new Promise((resolver) => {
      const estilo = document.createElement('link');
      estilo.rel = 'stylesheet';
      estilo.href = MAPLIBRE_CSS;
      const script = document.createElement('script');
      script.src = MAPLIBRE_JS;
      script.onload = () => resolver(typeof maplibregl !== 'undefined');
      script.onerror = () => {
        cargaMapLibre = null; // la próxima vez se vuelve a intentar
        script.remove();
        estilo.remove();
        resolver(false);
      };
      document.head.append(estilo, script);
    });
  }
  return cargaMapLibre;
}

// ---------------- Mapa listo ----------------
/** true si el mapa (MapLibre) terminó de dibujarse dentro de `ms`; false si no llegó a tiempo */
export function esperarMapaListo(map, ms = ESPERA_MAPA_MS) {
  if (!map) return Promise.resolve(false);
  return new Promise((resolver) => {
    let listo = false;
    const terminar = (valor) => {
      if (listo) return;
      listo = true;
      clearTimeout(corte);
      map.off?.('idle', alTerminar);
      resolver(valor);
    };
    const alTerminar = () => terminar(true);
    const corte = setTimeout(() => terminar(false), ms);
    try {
      if (map.loaded() && map.areTilesLoaded()) return terminar(true);
    } catch { /* todavía sin estilo */ }
    map.on('idle', alTerminar);
  });
}

// ---------------- Resumen del viaje ----------------
const TEXTO_SENAL = {
  lenta: 'Señal débil',
  sin_red: 'Sin conexión',
  mapa: 'El mapa no cargó',
  manual: 'Vista resumida'
};

const ICONO_RESUMEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h7"></path></svg>';
const ICONO_MAPA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 4-6 3v13l6-3 6 3 6-3V4l-6 3-6-3zM9 4v13M15 7v13"></path></svg>';
const ICONO_LLAMAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>';
const ICONO_SMS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
const ICONO_NAVEGAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>';

// Como mucho `maximo` puntos, conservando el primero y el último (el SVG no necesita la ruta completa)
function submuestrear(lista, maximo) {
  if (lista.length <= maximo) return lista;
  const paso = (lista.length - 1) / (maximo - 1);
  return Array.from({ length: maximo }, (_, i) => lista[Math.round(i * paso)]);
}

const inicialesDe = (nombre) => String(nombre || '').trim().split(/\s+/).map(p => p[0] || '').join('').slice(0, 2).toUpperCase();
const soloTelefono = (t) => String(t || '').replace(/[^\d+]/g, '');

/**
 * Arma el resumen dentro de `marco` (position: relative). Arranca oculto.
 * @param {HTMLElement} marco
 * @param {{ tema?: 'claro'|'oscuro', boton?: HTMLElement, alAlternar?: (verResumen: boolean) => void,
 *           frase?: (distancia: string, rumbo: string, datos: Object) => string }} opciones
 *   boton: botón propio para alternar mapa / resumen; si no se pasa, se crea uno arriba a la derecha.
 *   frase: arma el texto de la distancia (ej: "El cadete está a 1,2 km, al noreste").
 */
export function crearResumenViaje(marco, { tema = 'claro', boton = null, alAlternar, frase } = {}) {
  const raiz = document.createElement('section');
  raiz.className = `td-resumen td-resumen--${tema}`;
  raiz.hidden = true;
  raiz.setAttribute('aria-label', 'Resumen del viaje');
  raiz.innerHTML = `
    <div class="td-resumen__cabeza">
      <span class="td-resumen__senal" data-senal></span>
      <span class="td-resumen__hora" data-hora></span>
    </div>
    <svg class="td-resumen__esquema" viewBox="0 0 320 132" data-esquema role="img"></svg>
    <div class="td-resumen__destino">
      <p class="td-resumen__etiqueta" data-objetivo></p>
      <p class="td-resumen__direccion" data-direccion></p>
      <p class="td-resumen__distancia" data-distancia></p>
    </div>
    <div class="td-resumen__persona" data-persona hidden>
      <span class="td-resumen__avatar" data-iniciales aria-hidden="true"></span>
      <div class="td-resumen__quien">
        <p class="td-resumen__etiqueta" data-rol></p>
        <p class="td-resumen__nombre" data-nombre></p>
        <p class="td-resumen__detalle" data-detalle></p>
      </div>
    </div>
    <div class="td-resumen__acciones" data-acciones></div>`;
  marco.append(raiz);
  const $ = (sel) => raiz.querySelector(`[data-${sel}]`);

  const propio = !boton;
  if (propio) {
    raiz.classList.add('td-resumen--con-boton'); // deja lugar arriba a la derecha para el botón
    boton = document.createElement('button');
    boton.type = 'button';
    boton.className = `td-resumen-alternar td-resumen-alternar--${tema}`;
    marco.append(boton);
  }
  boton.addEventListener('click', () => {
    navigator.vibrate?.(20);
    alAlternar?.(raiz.hidden);
  });

  let datos = { senal: 'desconocida', motivo: 'manual' };
  const relojHora = setInterval(() => { if (!raiz.hidden) pintarHora(); }, 15000);

  function pintarHora() {
    $('hora').textContent = textoHace(datos.actualizado);
  }

  function pintarBoton() {
    const verResumen = raiz.hidden;
    const debil = datos.senal === 'lenta' || datos.senal === 'sin_red';
    if (propio) {
      boton.innerHTML = `${verResumen ? ICONO_RESUMEN : ICONO_MAPA}<span></span>`;
      boton.querySelector('span').textContent = verResumen ? (debil ? `${TEXTO_SENAL[datos.senal]} · Resumen` : 'Resumen') : 'Ver mapa';
      boton.classList.toggle('td-resumen-alternar--aviso', verResumen && debil);
    }
    boton.setAttribute('aria-pressed', String(!verResumen));
    const texto = verResumen ? 'Ver el resumen del viaje' : 'Volver al mapa';
    boton.title = texto;
    boton.setAttribute('aria-label', texto);
  }

  function pintarSenal() {
    const el = $('senal');
    const clave = datos.senal === 'lenta' || datos.senal === 'sin_red' ? datos.senal : datos.motivo;
    el.textContent = TEXTO_SENAL[clave] || TEXTO_SENAL.manual;
    el.dataset.nivel = clave === 'sin_red' ? 'mal' : clave === 'manual' ? 'ok' : 'aviso';
  }

  // Esquema: los puntos en su posición relativa real (norte arriba), sin mosaicos
  function pintarEsquema() {
    const svg = $('esquema');
    const ancho = 320, alto = 132, margenX = 40, margenY = 30;
    const puntos = [
      puntoValido(datos.retiro) && { ...datos.retiro, tipo: 'retiro' },
      puntoValido(datos.entrega) && { ...datos.entrega, tipo: 'entrega' },
      puntoValido(datos.cadete) && { ...datos.cadete, tipo: 'cadete' }
    ].filter(Boolean).map(p => ({ ...p, lat: Number(p.lat), lng: Number(p.lng) }));
    // Ruta por calles que falta ([[lat, lng], ...]), si la hay: se dibuja en vez de la línea recta
    const ruta = submuestrear((Array.isArray(datos.ruta) ? datos.ruta : [])
      .filter(c => Number.isFinite(c?.[0]) && Number.isFinite(c?.[1]) && c[0] && c[1]), 120)
      .map(([lat, lng]) => ({ lat, lng }));

    if (!puntos.length) {
      svg.innerHTML = '';
      svg.setAttribute('aria-label', 'Sin ubicaciones para mostrar');
      return;
    }
    const lat0 = puntos.reduce((s, p) => s + p.lat, 0) / puntos.length;
    const k = Math.cos(aRad(lat0));
    const todos = [...puntos, ...ruta]; // la ruta real puede salirse de la caja de los pines
    const xs = todos.map(p => p.lng * k), ys = todos.map(p => -p.lat);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const escala = Math.min((ancho - 2 * margenX) / ((maxX - minX) || 1e-9), (alto - 2 * margenY) / ((maxY - minY) || 1e-9));
    const offX = (ancho - (maxX - minX) * escala) / 2, offY = (alto - (maxY - minY) * escala) / 2;
    const xy = (p) => [offX + (p.lng * k - minX) * escala, offY + (-p.lat - minY) * escala].map(v => Math.round(v * 10) / 10);
    const pos = Object.fromEntries(puntos.map(p => [p.tipo, xy(p)]));

    const objetivo = pos[datos.objetivo === 'retiro' ? 'retiro' : 'entrega'];
    const partes = [
      '<defs><pattern id="tdResumenPuntos" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" class="td-resumen__trama"></circle></pattern></defs>',
      `<rect width="${ancho}" height="${alto}" fill="url(#tdResumenPuntos)"></rect>`,
      '<g class="td-resumen__norte" transform="translate(302 18)"><path d="M0-9 4 3 0 0-4 3z"></path><text y="14" text-anchor="middle">N</text></g>'
    ];
    if (pos.retiro && pos.entrega) {
      partes.push(`<line class="td-resumen__tramo" x1="${pos.retiro[0]}" y1="${pos.retiro[1]}" x2="${pos.entrega[0]}" y2="${pos.entrega[1]}"></line>`);
    }
    if (ruta.length > 1) {
      partes.push(`<polyline class="td-resumen__ruta" points="${ruta.map(p => xy(p).join(',')).join(' ')}"></polyline>`);
    } else if (pos.cadete && objetivo) {
      partes.push(`<line class="td-resumen__hacia" x1="${pos.cadete[0]}" y1="${pos.cadete[1]}" x2="${objetivo[0]}" y2="${objetivo[1]}"></line>`);
    }
    const pin = (tipo, emoji, etiqueta) => {
      if (!pos[tipo]) return;
      const [x, y] = pos[tipo];
      const apagado = datos.objetivo && tipo !== 'cadete' && datos.objetivo !== tipo ? ' td-resumen__pin--apagado' : '';
      partes.push(`<g class="td-resumen__pin td-resumen__pin--${tipo}${apagado}" transform="translate(${x} ${y})">
        <circle r="13"></circle><text y="4.5" text-anchor="middle">${emoji}</text>
        <text class="td-resumen__nombre-pin" y="27" text-anchor="middle">${etiqueta}</text></g>`);
    };
    pin('retiro', '🏪', 'Retiro');
    pin('entrega', '🏠', 'Entrega');
    if (pos.cadete) {
      const [x, y] = pos.cadete;
      partes.push(`<g class="td-resumen__cadete" transform="translate(${x} ${y})"><circle class="td-resumen__onda" r="9"></circle><circle r="7"></circle>
        <text class="td-resumen__nombre-pin" y="-13" text-anchor="middle">${datos.etiquetaCadete === 'Vos' ? 'Vos' : 'Cadete'}</text></g>`);
    }
    svg.innerHTML = partes.join('');
    svg.setAttribute('aria-label', 'Esquema del recorrido: retiro, entrega' + (pos.cadete ? ' y posición del cadete' : ''));
  }

  function pintarDestino() {
    const haciaRetiro = datos.objetivo === 'retiro';
    $('objetivo').textContent = datos.tituloObjetivo || (haciaRetiro ? 'Retiro' : 'Entrega');
    $('direccion').textContent = datos.direccionObjetivo || 'Dirección no disponible sin conexión';
    const meta = haciaRetiro ? datos.retiro : datos.entrega;
    const desde = puntoValido(datos.cadete) ? datos.cadete : null;
    let texto = '';
    if (desde && puntoValido(meta)) {
      // Con ruta por calles (datos.distanciaRuta) se usa esa distancia; si no, la línea recta
      const porCalles = Number.isFinite(datos.distanciaRuta) && datos.distanciaRuta > 0;
      const d = porCalles ? datos.distanciaRuta : distanciaMetros(desde, meta);
      const r = textoRumbo(rumboGrados(desde, meta));
      texto = frase
        ? frase(textoDistancia(d), r, { ...datos, porCalles })
        : `A ${textoDistancia(d)} ${porCalles ? 'por calles' : 'en línea recta'}, ${r}`;
    } else if (puntoValido(datos.retiro) && puntoValido(datos.entrega)) {
      texto = `Recorrido de ${textoDistancia(distanciaMetros(datos.retiro, datos.entrega))} en línea recta`;
    }
    $('distancia').textContent = texto;
  }

  function pintarPersona() {
    const p = datos.persona;
    $('persona').hidden = !p?.nombre;
    if (p?.nombre) {
      const circulo = $('iniciales');
      const letras = inicialesDe(p.nombre) || '?';
      if (circulo.textContent !== letras) circulo.textContent = letras;
      pintarFoto(circulo, p.foto);
      $('rol').textContent = p.rol || '';
      $('nombre').textContent = p.nombre;
      $('detalle').textContent = p.detalle || '';
      $('detalle').hidden = !p.detalle;
    }
    const acciones = $('acciones');
    acciones.textContent = '';
    const tel = soloTelefono(p?.telefono);
    const agregar = (href, icono, texto, clase = '') => {
      const a = document.createElement('a');
      a.href = href;
      a.className = `td-resumen__accion ${clase}`;
      a.innerHTML = icono;
      a.append(texto);
      acciones.append(a);
      return a;
    };
    if (tel) {
      agregar(`tel:${tel}`, ICONO_LLAMAR, 'Llamar', 'td-resumen__accion--principal');
      agregar(`sms:${tel}`, ICONO_SMS, 'SMS');
    }
    const meta = datos.objetivo === 'retiro' ? datos.retiro : datos.entrega;
    if (datos.navegar && puntoValido(meta)) {
      // Abre la app de mapas del celular, que puede tener mapas descargados para usar sin datos
      const nav = agregar(`https://www.google.com/maps/dir/?api=1&destination=${Number(meta.lat)},${Number(meta.lng)}&travelmode=driving`, ICONO_NAVEGAR, 'Navegar');
      nav.target = '_blank';
      nav.rel = 'noopener';
    }
    acciones.hidden = !acciones.childElementCount;
  }

  function pintar() {
    pintarSenal();
    pintarHora();
    pintarEsquema();
    pintarDestino();
    pintarPersona();
    pintarBoton();
  }

  return {
    /** Mezcla los datos nuevos con los anteriores y vuelve a pintar */
    actualizar(nuevos) {
      datos = { ...datos, ...nuevos };
      pintar();
    },
    /** Muestra el resumen (true) o el mapa (false) */
    mostrar(verResumen) {
      raiz.hidden = !verResumen;
      marco.classList.toggle('td-con-resumen', Boolean(verResumen));
      pintar();
    },
    visible: () => !raiz.hidden,
    destruir() {
      clearInterval(relojHora);
      raiz.remove();
      if (propio) boton.remove();
    }
  };
}
