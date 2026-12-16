// =========================================================================
// ARMA LOS ARCHIVOS DE CALLES PARA EL RUTEO SIN SEÑAL (Scripts/ruteo_local.js)
// =========================================================================
// Baja de OpenStreetMap (Overpass) las calles por donde puede andar un vehículo en cada zona y las guarda
// compactas en data/calles/<zona>.json, más data/calles/zonas.json con los límites de cada una.
// Correr de nuevo cuando cambien las calles de una ciudad o se sume una zona:
//   node herramientas/armar_calles.mjs
// Datos © colaboradores de OpenStreetMap (licencia ODbL).

import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SALIDA = path.join(RAIZ, 'data', 'calles');
const OVERPASS = 'https://overpass-api.de/api/interpreter';

// [sur, oeste, norte, este]
const ZONAS = [
  { id: 'pico_truncado', nombre: 'Pico Truncado', bbox: [-46.835, -68.02, -46.765, -67.89] },
  // Zona de pruebas: Gran San Juan
  { id: 'san_juan', nombre: 'San Juan', bbox: [-31.6, -68.64, -31.48, -68.42] }
];

// Velocidad típica (km/h) por tipo de calle: solo sirve para estimar el tiempo y preferir avenidas
const VELOCIDAD = {
  motorway: 80, trunk: 70, primary: 50, secondary: 45, tertiary: 40,
  motorway_link: 50, trunk_link: 45, primary_link: 40, secondary_link: 35, tertiary_link: 30,
  unclassified: 30, residential: 30, living_street: 15, service: 15, road: 25
};
const TIPOS = Object.keys(VELOCIDAD);

function consulta([s, o, n, e]) {
  return `[out:json][timeout:120];
way["highway"~"^(${TIPOS.join('|')})$"]["access"!~"^(no|private)$"]["motor_vehicle"!~"^(no|private)$"]["service"!~"^(parking_aisle|driveway|drive-through)$"](${s},${o},${n},${e});
(._;>;);
out body qt;`;
}

// Overpass a veces está saturado: se reintenta y se prueba otro servidor
const SERVIDORES = [OVERPASS, 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function bajar(zona) {
  let ultimoError;
  for (let intento = 0; intento < 6; intento++) {
    const servidor = SERVIDORES[intento % SERVIDORES.length];
    try {
      const res = await fetch(servidor, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'armar-calles/1.0' },
        body: 'data=' + encodeURIComponent(consulta(zona.bbox))
      });
      if (res.ok) return await res.json();
      ultimoError = new Error(`${servidor} respondió ${res.status}`);
    } catch (e) {
      ultimoError = e;
    }
    process.stdout.write(`(reintento ${intento + 1}) `);
    await new Promise(r => setTimeout(r, 4000 * (intento + 1)));
  }
  throw ultimoError;
}

// Sentido de circulación: 1 = solo en el orden de los nodos, -1 = solo al revés, 0 = doble mano
function sentido(t) {
  if (t.oneway === '-1' || t.oneway === 'reverse') return -1;
  if (t.oneway === 'yes' || t.oneway === 'true' || t.oneway === '1') return 1;
  if (t.junction === 'roundabout' || t.junction === 'circular') return 1;
  if (t.highway === 'motorway' || t.highway === 'motorway_link') return 1;
  return 0;
}

function armar(zona, datos) {
  const nodosOsm = new Map();
  for (const el of datos.elements) if (el.type === 'node') nodosOsm.set(el.id, el);

  // Solo los nodos que usan las calles, con índice propio; coordenadas con 5 decimales (~1 m)
  const indice = new Map();
  const coords = [];
  const nombres = [''];
  const idNombre = new Map([['', 0]]);
  const calles = [];
  const tipoIdx = new Map(TIPOS.map((t, i) => [t, i]));

  for (const el of datos.elements) {
    if (el.type !== 'way' || !el.nodes?.length) continue;
    const t = el.tags || {};
    const nodos = [];
    for (const idOsm of el.nodes) {
      const n = nodosOsm.get(idOsm);
      if (!n) continue;
      if (!indice.has(idOsm)) {
        indice.set(idOsm, coords.length / 2);
        coords.push(Math.round(n.lat * 1e5), Math.round(n.lon * 1e5));
      }
      nodos.push(indice.get(idOsm));
    }
    if (nodos.length < 2) continue;
    const nombre = (t.name || t.ref || '').trim();
    if (!idNombre.has(nombre)) {
      idNombre.set(nombre, nombres.length);
      nombres.push(nombre);
    }
    const rotonda = t.junction === 'roundabout' || t.junction === 'circular' ? 1 : 0;
    // [nombre, tipo, sentido, rotonda, ...nodos]
    calles.push([idNombre.get(nombre), tipoIdx.get(t.highway) ?? tipoIdx.get('road'), sentido(t), rotonda, ...nodos]);
  }

  return {
    v: 1,
    zona: zona.id,
    nombre: zona.nombre,
    bbox: zona.bbox,
    fuente: '© colaboradores de OpenStreetMap (ODbL)',
    generado: new Date().toISOString().slice(0, 10),
    tipos: TIPOS,
    velocidades: TIPOS.map(t => VELOCIDAD[t]),
    nombres,
    coords,
    calles
  };
}

await mkdir(SALIDA, { recursive: true });
const indiceZonas = [];
for (const zona of ZONAS) {
  process.stdout.write(`Bajando ${zona.nombre}... `);
  const datos = await bajar(zona);
  const red = armar(zona, datos);
  const archivo = `${zona.id}.json`;
  const texto = JSON.stringify(red);
  await writeFile(path.join(SALIDA, archivo), texto);
  indiceZonas.push({ id: zona.id, nombre: zona.nombre, bbox: zona.bbox, archivo });
  console.log(`${red.calles.length} calles, ${red.coords.length / 2} puntos, ${(texto.length / 1024).toFixed(0)} KB`);
  await new Promise(r => setTimeout(r, 3000)); // no saturar Overpass
}
await writeFile(path.join(SALIDA, 'zonas.json'), JSON.stringify({ v: 1, zonas: indiceZonas }, null, 2));
console.log('Listo: data/calles/zonas.json');
