// =========================================================================
// RUTEO SIN SEÑAL: EL CELULAR CALCULA EL RECORRIDO POR CALLES
// =========================================================================
// Usa la red de calles de la zona del pedido (data/calles/<zona>.json, armada con herramientas/armar_calles.mjs
// a partir de OpenStreetMap). El archivo se baja con señal y el service worker lo guarda: sin señal se sigue
// calculando el camino más corto (A*) respetando las manos únicas, con indicaciones de giro y nombres de calle.
//   * precargarCalles(punto): baja (y deja guardada) la red de la zona del punto. Llamarla con señal.
//   * rutaPorCalles(origen, destino): { coordinates [[lat, lng]], distance (m), duration (s), steps } con la
//     misma forma que OSRM, o null si el punto está fuera de las zonas o no hay camino.
//   * callesGeoJSON(punto): las calles de la zona como GeoJSON, para dibujarlas si el mapa no tiene mosaicos.
// Datos © colaboradores de OpenStreetMap (ODbL).

const BASE = new URL('../data/calles/', import.meta.url);
const RADIO_TIERRA_M = 6371000;
const aRad = (g) => (g * Math.PI) / 180;

function distanciaM(lat1, lng1, lat2, lng2) {
  const dLat = aRad(lat2 - lat1);
  const dLng = aRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aRad(lat1)) * Math.cos(aRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * RADIO_TIERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function rumbo(lat1, lng1, lat2, lng2) {
  const y = Math.sin(aRad(lng2 - lng1)) * Math.cos(aRad(lat2));
  const x = Math.cos(aRad(lat1)) * Math.sin(aRad(lat2)) - Math.sin(aRad(lat1)) * Math.cos(aRad(lat2)) * Math.cos(aRad(lng2 - lng1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// ---------------- Zonas y carga de la red ----------------
let zonasPromesa = null;
const redes = new Map(); // id de zona → Promise<red | null>

function cargarZonas() {
  if (!zonasPromesa) {
    zonasPromesa = fetch(new URL('zonas.json', BASE))
      .then(r => (r.ok ? r.json() : null))
      .then(d => d?.zonas || [])
      .catch(() => {
        zonasPromesa = null; // se vuelve a intentar la próxima vez
        return [];
      });
  }
  return zonasPromesa;
}

const dentro = (p, [s, o, n, e]) => p.lat >= s && p.lat <= n && p.lng >= o && p.lng <= e;

async function redDe(punto) {
  if (!punto || !Number.isFinite(punto.lat) || !Number.isFinite(punto.lng)) return null;
  const zona = (await cargarZonas()).find(z => dentro(punto, z.bbox));
  if (!zona) return null;
  if (!redes.has(zona.id)) {
    redes.set(zona.id, fetch(new URL(zona.archivo, BASE))
      .then(r => (r.ok ? r.json() : null))
      .then(datos => (datos ? construirRed(datos) : null))
      .catch(() => null)
      .then(red => {
        if (!red) redes.delete(zona.id); // sin archivo (sin señal y sin copia): otro intento más tarde
        return red;
      }));
  }
  return redes.get(zona.id);
}

export function precargarCalles(punto) {
  return redDe(punto).then(Boolean).catch(() => false);
}

// ---------------- Grafo ----------------
// Nodos con coordenadas; aristas en formato compacto (CSR): de cada nodo salen sus aristas con destino,
// largo (m), costo (s), nombre y si es rotonda.
function construirRed(d) {
  const n = d.coords.length / 2;
  const lat = new Float64Array(n);
  const lng = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lat[i] = d.coords[2 * i] / 1e5;
    lng[i] = d.coords[2 * i + 1] / 1e5;
  }

  const salidas = Array.from({ length: n }, () => []);
  let velocidadMax = 1;
  for (const calle of d.calles) {
    const [nombre, tipo, sentido, rotonda] = calle;
    const kmh = d.velocidades[tipo] || 25;
    velocidadMax = Math.max(velocidadMax, kmh);
    const mps = kmh / 3.6;
    for (let k = 5; k < calle.length; k++) {
      const a = calle[k - 1], b = calle[k];
      const largo = distanciaM(lat[a], lng[a], lat[b], lng[b]);
      const arista = { largo, costo: largo / mps, nombre, rotonda };
      if (sentido >= 0) salidas[a].push({ a: b, ...arista });
      if (sentido <= 0) salidas[b].push({ a: a, ...arista });
    }
  }

  // Grilla para encontrar rápido el nodo más cercano a un punto (~250 m por celda)
  const CELDA = 0.0025;
  const grilla = new Map();
  const clave = (la, ln) => `${Math.floor(la / CELDA)},${Math.floor(ln / CELDA)}`;
  for (let i = 0; i < n; i++) {
    if (!salidas[i].length) continue;
    const k = clave(lat[i], lng[i]);
    if (!grilla.has(k)) grilla.set(k, []);
    grilla.get(k).push(i);
  }

  function masCercano(p, radioCeldas = 3) {
    const ci = Math.floor(p.lat / CELDA), cj = Math.floor(p.lng / CELDA);
    let mejor = -1, mejorD = Infinity;
    for (let r = 0; r <= radioCeldas; r++) {
      for (let di = -r; di <= r; di++) {
        for (let dj = -r; dj <= r; dj++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          for (const i of grilla.get(`${ci + di},${cj + dj}`) || []) {
            const dd = distanciaM(p.lat, p.lng, lat[i], lng[i]);
            if (dd < mejorD) { mejorD = dd; mejor = i; }
          }
        }
      }
      if (mejor >= 0 && mejorD < r * CELDA * 111000) break; // ya no puede haber uno más cerca en otro anillo
    }
    return mejor >= 0 ? { nodo: mejor, distancia: mejorD } : null;
  }

  return { lat, lng, salidas, nombres: d.nombres, velocidadMax: velocidadMax / 3.6, masCercano, datos: d };
}

// ---------------- A* ----------------
class Monticulo {
  constructor() { this.h = []; }
  get size() { return this.h.length; }
  push(nodo, prioridad) {
    const h = this.h;
    h.push([prioridad, nodo]);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p][0] <= h[i][0]) break;
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  }
  pop() {
    const h = this.h;
    const tope = h[0];
    const ultimo = h.pop();
    if (h.length) {
      h[0] = ultimo;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < h.length && h[l][0] < h[m][0]) m = l;
        if (r < h.length && h[r][0] < h[m][0]) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }
    return tope[1];
  }
}

function caminoMasCorto(red, desde, hasta) {
  const { lat, lng, salidas, velocidadMax } = red;
  const g = new Map([[desde, 0]]);
  const previo = new Map();
  const abiertos = new Monticulo();
  const h = (i) => distanciaM(lat[i], lng[i], lat[hasta], lng[hasta]) / velocidadMax;
  abiertos.push(desde, h(desde));
  const cerrados = new Set();
  let visitados = 0;

  while (abiertos.size) {
    const actual = abiertos.pop();
    if (actual === hasta) break;
    if (cerrados.has(actual)) continue;
    cerrados.add(actual);
    if (++visitados > 400000) return null; // red rota o enorme: no colgar el celular
    const gActual = g.get(actual);
    for (const arista of salidas[actual]) {
      const nuevo = gActual + arista.costo;
      if (nuevo < (g.get(arista.a) ?? Infinity)) {
        g.set(arista.a, nuevo);
        previo.set(arista.a, { de: actual, arista });
        abiertos.push(arista.a, nuevo + h(arista.a));
      }
    }
  }
  if (!g.has(hasta)) return null;

  const tramos = [];
  for (let v = hasta; v !== desde;) {
    const p = previo.get(v);
    if (!p) return null;
    tramos.push({ de: p.de, a: v, ...p.arista });
    v = p.de;
  }
  return tramos.reverse();
}

// ---------------- Indicaciones (con la forma de los pasos de OSRM) ----------------
function modificador(delta) {
  const giro = ((delta + 540) % 360) - 180; // -180..180, positivo = a la derecha
  const abs = Math.abs(giro);
  if (abs < 25) return 'straight';
  const lado = giro > 0 ? 'right' : 'left';
  if (abs < 55) return `slight ${lado}`;
  if (abs > 140) return `sharp ${lado}`;
  return lado;
}

function armarPasos(red, tramos, destino) {
  const { lat, lng, nombres } = red;
  // Se agrupan los tramos seguidos de la misma calle (o de la misma rotonda)
  const grupos = [];
  for (const t of tramos) {
    const ultimo = grupos.at(-1);
    const mismaCalle = ultimo && (t.rotonda ? ultimo.rotonda : (!ultimo.rotonda && ultimo.nombre === t.nombre));
    if (mismaCalle) ultimo.tramos.push(t);
    else grupos.push({ nombre: t.nombre, rotonda: t.rotonda, tramos: [t] });
  }

  const pasos = grupos.map((grupo, k) => {
    const primero = grupo.tramos[0];
    const distancia = grupo.tramos.reduce((s, t) => s + t.largo, 0);
    const duracion = grupo.tramos.reduce((s, t) => s + t.costo, 0);
    let maneuver;
    if (k === 0) {
      maneuver = { type: 'depart' };
    } else if (grupo.rotonda && distancia >= 15) { // las "rotondas" de 1-2 m son cruces mal marcados
      maneuver = { type: 'roundabout' };
    } else {
      const anterior = grupos[k - 1].tramos.at(-1);
      const entrada = rumbo(lat[anterior.de], lng[anterior.de], lat[anterior.a], lng[anterior.a]);
      const salida = rumbo(lat[primero.de], lng[primero.de], lat[primero.a], lng[primero.a]);
      const mod = modificador(salida - entrada);
      maneuver = { type: mod === 'straight' ? 'new name' : 'turn', modifier: mod };
    }
    maneuver.location = [lng[primero.de], lat[primero.de]];
    return { distance: distancia, duration: duracion, name: nombres[grupo.nombre] || '', maneuver };
  });

  // Tramos muy cortos sin giro real (cambios de nombre de pocos metros) se suman al paso anterior
  const limpios = [];
  for (const p of pasos) {
    const anterior = limpios.at(-1);
    if (anterior && p.maneuver.type === 'new name' && (p.distance < 30 || !p.name)) {
      anterior.distance += p.distance;
      anterior.duration += p.duration;
    } else {
      limpios.push(p);
    }
  }
  limpios.push({ distance: 0, duration: 0, name: '', maneuver: { type: 'arrive', location: [destino.lng, destino.lat] } });
  return limpios;
}

/**
 * Recorrido por calles calculado en el celular. Devuelve la forma de OSRM con coordenadas [lat, lng]
 * (como las usa la pantalla del viaje) o null si no hay red de calles para la zona o no hay camino.
 */
export async function rutaPorCalles(origen, destino) {
  const red = await redDe(destino) || await redDe(origen);
  if (!red) return null;
  const a = red.masCercano(origen);
  const b = red.masCercano(destino);
  // Más de ~1,5 km de la calle más cercana: el punto no está en esta red
  if (!a || !b || a.distancia > 1500 || b.distancia > 1500) return null;

  if (a.nodo === b.nodo) {
    const d = distanciaM(origen.lat, origen.lng, destino.lat, destino.lng);
    return {
      coordinates: [[origen.lat, origen.lng], [destino.lat, destino.lng]],
      distance: d, duration: d / 6, steps: [], local: true, porCalles: true
    };
  }

  const tramos = caminoMasCorto(red, a.nodo, b.nodo);
  if (!tramos?.length) return null;

  const coords = [[origen.lat, origen.lng], [red.lat[a.nodo], red.lng[a.nodo]]];
  for (const t of tramos) coords.push([red.lat[t.a], red.lng[t.a]]);
  coords.push([destino.lat, destino.lng]);

  const steps = armarPasos(red, tramos, destino);
  // Los metros sueltos del principio (hasta la calle) y del final (de la calle a la puerta)
  steps[0].distance += a.distancia;
  if (steps.length > 1) steps[steps.length - 2].distance += b.distancia;
  const distance = steps.reduce((s, p) => s + p.distance, 0);
  const duration = steps.reduce((s, p) => s + p.duration, 0) + (a.distancia + b.distancia) / 4;

  return { coordinates: coords, distance, duration, steps, local: true, porCalles: true };
}

/** Las calles de la zona del punto como GeoJSON (LineString por calle), para dibujarlas sin mosaicos */
export async function callesGeoJSON(punto) {
  const red = await redDe(punto);
  if (!red) return null;
  const { lat, lng, datos } = red;
  return {
    type: 'FeatureCollection',
    features: datos.calles.map(calle => ({
      type: 'Feature',
      properties: { tipo: datos.tipos[calle[1]], nombre: datos.nombres[calle[0]] || '' },
      geometry: { type: 'LineString', coordinates: calle.slice(4).map(i => [lng[i], lat[i]]) }
    }))
  };
}
