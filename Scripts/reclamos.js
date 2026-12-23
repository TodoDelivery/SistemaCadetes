// =========================================================================
// RECLAMOS DEL CADETE (TICKETS CON LA CENTRAL)
// =========================================================================
// Misma hoja que la app de clientes (SistemaClientes/scripts/reclamos.js: cambiarlas juntas): motivos,
// detalle, enviar, y la salida por WhatsApp / llamada a la central. Se guarda con las funciones del servidor
// reclamo_crear / reclamos_mios / reclamo_ver / reclamo_escribir pasando el id_cad (los cadetes todavía no
// usan Supabase Auth). La central responde desde el dashboard; llega como push y en vivo por el canal
// 'reclamos-cadete-<id_cad>'. Historial y conversación: Templates/reclamos.html.
//
// Las clases usan solo colores brand-* que existen en las paletas de inicio, listas y viaje.
import { supabase } from './conexion_supabase.js';

export const MOTIVOS_RECLAMO = [
  { id: 'no_atiende', icono: '🚪', texto: 'El cliente no atiende la puerta ni el teléfono', conPedido: true },
  { id: 'direccion', icono: '📍', texto: 'Dirección incorrecta o inaccesible', conPedido: true },
  { id: 'no_paga', icono: '💵', texto: 'El cliente no paga o cancela en la puerta', conPedido: true },
  { id: 'local', icono: '🏪', texto: 'Problema al retirar el pedido', conPedido: true },
  { id: 'vehiculo', icono: '🛵', texto: 'Problema con mi vehículo o accidente' },
  { id: 'rendicion', icono: '🧾', texto: 'Problema con pagos o la rendición', sinPedido: true },
  { id: 'app', icono: '📱', texto: 'Problema con la app o mi cuenta', sinPedido: true },
  { id: 'otro', icono: '✏️', texto: 'Otro tema' }
];
export const LARGO_MAX_MENSAJE = 1000;

export const ESTADOS_RECLAMO = {
  abierto: { texto: 'Enviado', clases: 'bg-brand-danger/15 text-brand-danger border-brand-danger/30' },
  en_revision: { texto: 'En revisión', clases: 'bg-amber-400/10 text-amber-300 border-amber-400/30' },
  resuelto: { texto: 'Resuelto', clases: 'bg-brand-accent/10 text-brand-accent border-brand-accent/30' }
};

// ---------- WhatsApp de la central ----------
let numeroCentral = null;
export async function leerNumeroCentral() {
  if (numeroCentral !== null) return numeroCentral;
  try {
    const { data } = await supabase.from('Datos_cotiz').select('whatsapp_central')
      .order('id', { ascending: true }).limit(1).maybeSingle();
    numeroCentral = String(data?.whatsapp_central || '').replace(/\D/g, '');
  } catch (err) {
    console.warn('[Reclamos] No se pudo leer el número de la central:', err);
    numeroCentral = '';
  }
  return numeroCentral;
}

export function textoWhatsapp(cadete, { id_reclamo, id_pedido, motivo } = {}) {
  const nombre = cadete?.nombre_cad || cadete?.alias_cad || '';
  let texto = `Hola, soy ${nombre ? `${nombre} ` : ''}(cadete #${cadete?.id_cad})`;
  if (id_reclamo) texto += `, por mi reclamo #${id_reclamo}`;
  if (id_pedido) texto += `${id_reclamo ? ' del' : ', por el'} pedido #${id_pedido}`;
  return `${texto}${motivo ? `: "${motivo}"` : ''}.`;
}

export async function enlaceWhatsappCentral(texto) {
  const numero = await leerNumeroCentral();
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(texto)}` : null;
}

// ---------- Servidor ----------
async function llamar(funcion, args) {
  const { data, error } = await supabase.rpc(funcion, args);
  if (error) throw error;
  return data;
}

export const crearReclamo = (idCad, { motivo, detalle, idPedido = null }) =>
  llamar('reclamo_crear', { p_motivo: motivo, p_texto: detalle || null, p_id_pedido: idPedido, p_id_cad: idCad });
export const misReclamos = (idCad) => llamar('reclamos_mios', { p_id_cad: idCad });
export const verReclamo = (idCad, idReclamo) => llamar('reclamo_ver', { p_id_reclamo: idReclamo, p_id_cad: idCad });
export const escribirEnReclamo = (idCad, idReclamo, texto) =>
  llamar('reclamo_escribir', { p_id_reclamo: idReclamo, p_texto: texto, p_id_cad: idCad });

/** Avisos en vivo de mis reclamos (solo traen el id). Devuelve cómo cortarlo */
export function escucharReclamos(idCad, alCambiar) {
  const canal = supabase.channel(`reclamos-cadete-${idCad}`)
    .on('broadcast', { event: 'reclamo' }, ({ payload }) => alCambiar(payload || {}))
    .subscribe();
  return () => supabase.removeChannel(canal);
}

export function errorReclamo(err) {
  const msj = String(err?.message || '');
  if (/muchos reclamos|vacío|motivo|no es tuyo|ya está resuelto/i.test(msj)) return msj;
  return 'No se pudo enviar. Revisá tu conexión e intentá de nuevo.';
}

// ---------- Aviso breve ----------
export function avisoBreve(mensaje, { error = false, alTocar } = {}) {
  const aviso = document.createElement('div');
  aviso.setAttribute('role', error ? 'alert' : 'status');
  aviso.className = `fixed left-1/2 -translate-x-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[70] w-[calc(100%-2rem)] max-w-sm px-4 py-3 rounded-2xl border shadow-2xl text-sm font-bold backdrop-blur-xl cursor-pointer ${error
    ? 'bg-brand-surface/95 border-brand-danger/40 text-brand-danger'
    : 'bg-brand-surface/95 border-brand-accent/40 text-white'}`;
  aviso.textContent = mensaje;
  aviso.addEventListener('click', () => { alTocar?.(); aviso.remove(); });
  document.body.append(aviso);
  setTimeout(() => aviso.remove(), 6000);
}

// ---------- Hoja de reclamo ----------

/**
 * Abre la hoja de reclamo. Devuelve { motivo, detalle } o null si la cerró sin enviar.
 * @param {{ id_cad: number, nombre_cad?: string }} cadete
 * @param {{ id_pedido: number } | null} pedido - null para un reclamo general (desde el perfil)
 */
export function abrirHojaReclamo(cadete, pedido) {
  const motivos = MOTIVOS_RECLAMO.filter(m => (pedido ? !m.sinPedido : !m.conPedido));
  return new Promise((resolve) => {
    const capa = document.createElement('div');
    capa.className = 'fixed inset-0 z-[60] bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-4';
    capa.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="tituloHojaReclamo"
        class="w-full max-w-md max-h-[100dvh] overflow-y-auto bg-brand-surface border-t sm:border border-brand-border rounded-t-3xl sm:rounded-3xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4">
        <div class="flex items-start justify-between gap-3 border-b border-brand-border/60 pb-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-10 h-10 rounded-2xl bg-brand-danger/15 border border-brand-danger/30 flex items-center justify-center text-lg shrink-0" aria-hidden="true">🚩</span>
            <div class="min-w-0">
              <h3 id="tituloHojaReclamo" class="text-sm font-extrabold text-white"></h3>
              <p data-subtitulo class="text-[11px] text-brand-textMuted"></p>
            </div>
          </div>
          <button type="button" data-cerrar aria-label="Cerrar"
            class="w-8 h-8 rounded-full bg-brand-surfaceLight border border-brand-border flex items-center justify-center text-brand-textMuted hover:text-white shrink-0">&times;</button>
        </div>
        <div data-motivos class="space-y-2" role="radiogroup" aria-labelledby="tituloHojaReclamo"></div>
        <div data-caja-detalle class="hidden">
          <label for="detalleHojaReclamo" class="block text-xs font-bold text-white">Contanos qué pasó</label>
          <textarea id="detalleHojaReclamo" rows="3" maxlength="${LARGO_MAX_MENSAJE}"
            class="mt-1.5 w-full px-3.5 py-3 rounded-xl bg-brand-surfaceLight border border-brand-border text-sm text-white placeholder:text-brand-textMuted focus:outline-none focus:border-brand-accent resize-none"></textarea>
        </div>
        <button type="button" data-enviar disabled
          class="w-full h-12 rounded-xl bg-brand-danger text-white font-extrabold text-sm active:scale-[0.98] transition-all disabled:opacity-40">Enviar reclamo a la central</button>
        <div data-contacto class="hidden grid grid-cols-2 gap-2">
          <a data-whatsapp href="#" target="_blank" rel="noopener"
            class="h-11 rounded-xl bg-brand-surfaceLight border border-brand-border text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform">💬 WhatsApp</a>
          <a data-llamar href="#"
            class="h-11 rounded-xl bg-brand-surfaceLight border border-brand-border text-brand-accent text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform">📞 Llamar de urgencia</a>
        </div>
        <p class="text-[11px] text-brand-textMuted text-center">La central te responde en "Mis reclamos" y te avisamos con una notificación.</p>
      </div>`;

    const $ = (sel) => capa.querySelector(sel);
    $('#tituloHojaReclamo').textContent = pedido ? 'Reportar un problema' : 'Nuevo reclamo';
    $('[data-subtitulo]').textContent = pedido ? `Pedido #${pedido.id_pedido} · Elegí el motivo` : 'Elegí el tema del reclamo';
    const lista = $('[data-motivos]');
    const cajaDetalle = $('[data-caja-detalle]');
    const detalle = $('#detalleHojaReclamo');
    const enviar = $('[data-enviar]');
    let elegido = null;

    leerNumeroCentral().then(numero => {
      if (!numero) return;
      $('[data-whatsapp]').href = `https://wa.me/${numero}?text=${encodeURIComponent(textoWhatsapp(cadete, { id_pedido: pedido?.id_pedido }))}`;
      $('[data-llamar]').href = `tel:+${numero}`;
      $('[data-contacto]').classList.remove('hidden');
    });

    const puedeEnviar = () => Boolean(elegido) && (elegido.id !== 'otro' || detalle.value.trim().length > 0);

    motivos.forEach(motivo => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.className = 'w-full p-3.5 rounded-xl bg-brand-surfaceLight border border-brand-border text-left text-xs font-bold text-white flex items-center gap-3 transition-all hover:border-brand-danger/50 aria-checked:border-brand-danger aria-checked:bg-brand-danger/10';
      btn.innerHTML = '<span class="text-base" aria-hidden="true"></span><span class="flex-1"></span>';
      btn.firstElementChild.textContent = motivo.icono;
      btn.lastElementChild.textContent = motivo.texto;
      btn.addEventListener('click', () => {
        elegido = motivo;
        lista.querySelectorAll('[role="radio"]').forEach(b => b.setAttribute('aria-checked', String(b === btn)));
        cajaDetalle.classList.remove('hidden');
        detalle.placeholder = motivo.id === 'otro' ? 'Escribí qué pasó' : 'Si querés, sumá un detalle';
        enviar.disabled = !puedeEnviar();
        if (motivo.id === 'otro') detalle.focus();
      });
      lista.append(btn);
    });

    const cerrar = (valor) => {
      document.removeEventListener('keydown', onTecla, true);
      capa.remove();
      resolve(valor);
    };
    const onTecla = (e) => { if (e.key === 'Escape') cerrar(null); };
    document.addEventListener('keydown', onTecla, true);
    capa.addEventListener('click', (e) => { if (e.target === capa) cerrar(null); });
    $('[data-cerrar]').addEventListener('click', () => cerrar(null));
    detalle.addEventListener('input', () => { enviar.disabled = !puedeEnviar(); });
    enviar.addEventListener('click', () => {
      if (!puedeEnviar()) return;
      cerrar({ motivo: elegido.texto, detalle: detalle.value.trim().slice(0, LARGO_MAX_MENSAJE) });
    });

    document.body.append(capa);
  });
}

/** Hoja + envío en un solo paso. Devuelve el reclamo creado o null */
export async function iniciarReclamo(cadete, pedido) {
  const datos = await abrirHojaReclamo(cadete, pedido);
  if (!datos) return null;
  navigator.vibrate?.([100, 50, 100]);
  try {
    const reclamo = await crearReclamo(cadete.id_cad, { ...datos, idPedido: pedido?.id_pedido ?? null });
    const url = new URL(`../Templates/reclamos.html?id_cad=${cadete.id_cad}&reclamo=${reclamo.id_reclamo}`, import.meta.url).href;
    avisoBreve('Reclamo enviado a la central. Te avisamos cuando responda. Tocá para verlo.', {
      alTocar: () => { window.location.href = url; }
    });
    return reclamo;
  } catch (err) {
    console.error('[Reclamos] No se pudo enviar:', err);
    avisoBreve(errorReclamo(err), { error: true });
    return null;
  }
}
