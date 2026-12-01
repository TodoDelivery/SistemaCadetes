// =========================================================================
// CAMBIOS DE ESTADO DEL VIAJE QUE NO LLEGARON A SUPABASE (SIN SEÑAL)
// =========================================================================
// Si el cadete desliza "retiré" o confirma la entrega sin red, el cambio queda guardado en el celular y se
// manda apenas vuelve la conexión: lo reintenta la pantalla del viaje (con su sondeo de red) y el dashboard
// (si el cadete ya salió del viaje). Usa el mismo UPDATE condicional que conexion_rt_pedido_en_curso.js:
// nunca vuelve atrás un pedido que ya avanzó ni pisa el de otro cadete.
import { supabase } from './conexion_supabase.js';

const CLAVE = 'td_estados_pendientes';
const VIGENCIA_MS = 24 * 60 * 60 * 1000;
const REINTENTO_MS = 30000;

// Desde qué estados se puede avanzar a cada uno (lo usa también conexion_rt_pedido_en_curso.js)
export const ESTADOS_PREVIOS = {
  en_camino_entrega: ['asignado'],
  entregado: ['asignado', 'en_camino_entrega']
};

function leer() {
  try {
    const lista = JSON.parse(localStorage.getItem(CLAVE));
    return Array.isArray(lista) ? lista.filter(p => p?.id_pedido && Date.now() - (p.creado || 0) < VIGENCIA_MS) : [];
  } catch {
    return [];
  }
}

function escribir(lista) {
  try {
    if (lista.length) localStorage.setItem(CLAVE, JSON.stringify(lista));
    else localStorage.removeItem(CLAVE);
  } catch { /* sin almacenamiento */ }
}

/**
 * Guarda un cambio de estado para mandarlo cuando haya red. Si ya había uno del mismo pedido, queda el más nuevo.
 * @param {{ id_pedido: number, id_cadete?: number, estado: string, extra?: Object, liberarCadete?: boolean }} cambio
 *   liberarCadete: al guardarse, el cadete vuelve a 'disponible' (después de la entrega)
 */
export function encolarEstado({ id_pedido, id_cadete = null, estado, extra = {}, liberarCadete = false }) {
  const lista = leer().filter(p => Number(p.id_pedido) !== Number(id_pedido));
  lista.push({ id_pedido, id_cadete, estado, extra, liberarCadete, creado: Date.now() });
  escribir(lista);
  vigilarEstadosPendientes();
}

/** El cambio pendiente de ese pedido, o null */
export function estadoPendiente(idPedido) {
  return leer().find(p => Number(p.id_pedido) === Number(idPedido)) || null;
}

let enCurso = null;
/** Manda los pendientes. Devuelve cuántos quedan sin mandar (0 = todo al día) */
export function reintentarEstadosPendientes() {
  if (enCurso) return enCurso;
  enCurso = (async () => {
    const mandados = new Set();
    const clave = (p) => `${p.id_pedido}:${p.creado}`;
    for (const p of leer()) {
      try {
        let consulta = supabase.from('Pedidos')
          .update({ estado_pedido: p.estado, ...(p.extra || {}) })
          .eq('id_pedido', p.id_pedido);
        if (p.id_cadete != null) consulta = consulta.eq('id_cadete', p.id_cadete);
        if (ESTADOS_PREVIOS[p.estado]) consulta = consulta.in('estado_pedido', ESTADOS_PREVIOS[p.estado]);
        const { data, error } = await consulta.select('id_pedido').maybeSingle();
        if (error) throw error;
        // data null: el pedido ya había avanzado (o se canceló); no hay nada más que mandar
        if (data) console.log(`[Pendientes] Pedido #${p.id_pedido} pasado a '${p.estado}' al volver la red.`);
        if (p.liberarCadete && p.id_cadete != null) {
          const { error: errorCadete } = await supabase.from('Cadetes').update({ estado_cad: 'disponible' }).eq('id_cad', p.id_cadete);
          if (errorCadete) console.warn('[Pendientes] No se pudo liberar al cadete:', errorCadete.message);
        }
        mandados.add(clave(p));
      } catch (err) {
        console.warn(`[Pendientes] Pedido #${p.id_pedido} sigue sin mandarse:`, err?.message || err);
      }
    }
    // Se relee: lo que se encoló mientras se mandaban los otros no se pierde
    const quedan = leer().filter(p => !mandados.has(clave(p)));
    escribir(quedan);
    return quedan.length;
  })().finally(() => { enCurso = null; });
  return enCurso;
}

let reloj = null;
let escuchando = false;
/** Reintenta cada 30 s mientras haya pendientes, y al instante cuando el celular recupera la red */
export function vigilarEstadosPendientes() {
  if (!escuchando) {
    escuchando = true;
    window.addEventListener('online', () => reintentarEstadosPendientes());
  }
  if (reloj || !leer().length) return;
  reloj = setInterval(async () => {
    if (navigator.onLine === false) return;
    const quedan = await reintentarEstadosPendientes();
    if (!quedan) {
      clearInterval(reloj);
      reloj = null;
    }
  }, REINTENTO_MS);
}
