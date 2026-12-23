// =========================================================================
// FOTO DE PERFIL: mostrarla, pedir la selfie al cadete que no tiene y cambiarla desde su perfil
// =========================================================================
import { supabase, SUPABASE_URL } from './conexion_supabase.js';

const BUCKET = 'fotos-cadetes';
const LADO = 512; // px: alcanza para todas las pantallas y pesa menos de 100 KB

export const urlFotoCadete = (ruta) => (ruta ? `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${ruta}` : '');

/** Pone la foto encima de las iniciales de `contenedor`. Sin foto, o si no carga, quedan las iniciales. */
export function pintarFoto(contenedor, url) {
  if (!contenedor) return;
  const anterior = contenedor.querySelector(':scope > img[data-foto]');
  if (anterior?.src === url) return;
  anterior?.remove();
  if (!url) return;
  if (getComputedStyle(contenedor).position === 'static') contenedor.style.position = 'relative';
  const img = document.createElement('img');
  img.dataset.foto = '';
  img.alt = '';
  img.referrerPolicy = 'no-referrer'; // las fotos de Google suelen rechazar pedidos con referrer
  img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit';
  img.onerror = () => img.remove();
  img.src = url;
  contenedor.prepend(img);
}

/** Recorta el centro de la foto a un cuadrado y la comprime. Al redibujarla se pierden los datos de ubicación. */
async function prepararFoto(archivo) {
  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image();
    // onload y no decode(): decode() puede quedar esperando con la página oculta (al volver de la cámara)
    await new Promise((listo, falla) => {
      img.onload = listo;
      img.onerror = () => falla(new Error('Imagen ilegible'));
      img.src = url;
    });
    const lado = Math.min(img.naturalWidth, img.naturalHeight);
    const lienzo = document.createElement('canvas');
    lienzo.width = lienzo.height = LADO;
    lienzo.getContext('2d').drawImage(img, (img.naturalWidth - lado) / 2, (img.naturalHeight - lado) / 2, lado, lado, 0, 0, LADO, LADO);
    const foto = await new Promise(listo => lienzo.toBlob(listo, 'image/jpeg', 0.85));
    if (!foto) throw new Error('No se pudo comprimir la foto');
    return foto;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function subirFoto(idCad, foto) {
  const ruta = `${idCad}/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from(BUCKET).upload(ruta, foto, { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (error) throw error;
  const { data, error: errorGuardar } = await supabase.rpc('cadete_guardar_foto', { p_id_cad: Number(idCad), p_ruta: ruta });
  if (errorGuardar) throw errorGuardar;
  return data;
}

const clavePospuesta = (idCad) => `selfie_pospuesta_${idCad}`;
/** Al cerrar sesión: en el próximo ingreso se vuelve a pedir */
export const olvidarSelfiePospuesta = (idCad) => sessionStorage.removeItem(clavePospuesta(idCad));

/**
 * Muestra la pantalla de la selfie si el cadete no tiene foto y no tocó "Más tarde" en este ingreso.
 * @param {{ id_cad: number, foto_cad?: string|null }} cadete fila leída de la base
 * @param {(ruta: string) => void} alGuardar
 */
export function pedirSelfieSiFalta(cadete, alGuardar) {
  // undefined: la base todavía no tiene la columna o no se pudo leer; no se pide a ciegas
  if (cadete?.foto_cad !== null || sessionStorage.getItem(clavePospuesta(cadete.id_cad))) return;
  abrirSelfie(cadete, alGuardar, {
    titulo: 'Sacate una selfie',
    salir: 'Más tarde',
    alSalir: () => sessionStorage.setItem(clavePospuesta(cadete.id_cad), '1')
  });
}

/** Desde el perfil: saca otra foto y reemplaza la que tenía. "Cancelar" deja la anterior. */
export function cambiarFoto(cadete, alGuardar) {
  abrirSelfie(cadete, alGuardar, { titulo: 'Cambiá tu foto', salir: 'Cancelar' });
}

/** Pantalla de la selfie. Va con z-40: una oferta de pedido (z-50) siempre queda por encima. */
function abrirSelfie(cadete, alGuardar, { titulo, salir, alSalir }) {
  if (document.getElementById('pantallaSelfie')) return;

  const pantalla = document.createElement('div');
  pantalla.id = 'pantallaSelfie';
  pantalla.className = 'fixed inset-0 z-40 bg-brand-bg flex flex-col items-center justify-center overflow-y-auto p-6 text-center';
  pantalla.setAttribute('role', 'dialog');
  pantalla.setAttribute('aria-modal', 'true');
  pantalla.setAttribute('aria-labelledby', 'tituloSelfie');
  pantalla.innerHTML = `
    <div class="w-full max-w-sm space-y-6">
      <div data-vista class="w-44 h-44 mx-auto rounded-full overflow-hidden bg-brand-surface border-4 border-brand-accent text-brand-textMuted flex items-center justify-center">
        <svg class="w-20 h-20" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path>
        </svg>
      </div>
      <div class="space-y-2">
        <h2 id="tituloSelfie" class="text-xl font-extrabold text-white">${titulo}</h2>
        <p data-texto class="text-sm text-brand-textMuted">Va a ser tu foto de perfil. La ven los clientes y la central. Que se te vea bien la cara, sin casco.</p>
        <p data-error role="alert" class="hidden text-sm font-bold text-brand-danger"></p>
      </div>
      <input data-camara type="file" accept="image/*" capture="user" class="hidden" />
      <div class="space-y-3">
        <button data-principal type="button" class="w-full py-4 rounded-2xl bg-brand-accent text-brand-bg font-extrabold disabled:opacity-60">Abrir la cámara</button>
        <button data-otra type="button" class="hidden w-full py-3 rounded-2xl text-white font-bold disabled:opacity-60">Sacar otra</button>
        <button data-salir type="button" class="w-full py-3 rounded-2xl text-brand-textMuted font-bold disabled:opacity-60">${salir}</button>
      </div>
    </div>`;
  document.body.append(pantalla);

  const $ = (n) => pantalla.querySelector(`[data-${n}]`);
  const camara = $('camara'), principal = $('principal'), otra = $('otra'), botonSalir = $('salir');
  const bloquear = (si) => { principal.disabled = otra.disabled = botonSalir.disabled = si; };
  let foto = null;
  pintarFoto($('vista'), urlFotoCadete(cadete.foto_cad)); // la que tiene ahora, si tiene
  let vistaUrl = '';

  const mostrarError = (texto) => {
    $('error').textContent = texto;
    $('error').classList.toggle('hidden', !texto);
  };
  const cerrar = () => {
    if (vistaUrl) URL.revokeObjectURL(vistaUrl);
    pantalla.remove();
  };

  camara.onchange = async () => {
    const archivo = camara.files[0];
    camara.value = ''; // permite volver a elegir la misma foto
    if (!archivo) return;
    mostrarError('');
    try {
      foto = await prepararFoto(archivo);
    } catch (err) {
      console.warn('[Selfie] No se pudo leer la foto:', err);
      mostrarError('No pudimos leer esa foto. Probá con otra.');
      return;
    }
    if (vistaUrl) URL.revokeObjectURL(vistaUrl);
    vistaUrl = URL.createObjectURL(foto);
    const img = document.createElement('img');
    img.src = vistaUrl;
    img.alt = 'Tu selfie';
    img.className = 'w-full h-full object-cover';
    $('vista').replaceChildren(img);
    principal.textContent = 'Usar esta foto';
    otra.classList.remove('hidden');
  };

  principal.onclick = async () => {
    if (!foto) return camara.click();
    bloquear(true);
    principal.textContent = 'Guardando…';
    mostrarError('');
    try {
      const ruta = await subirFoto(cadete.id_cad, foto);
      cerrar();
      alGuardar(ruta);
    } catch (err) {
      console.error('[Selfie] No se pudo guardar:', err);
      mostrarError('No pudimos guardar la foto. Revisá la conexión y probá de nuevo.');
      bloquear(false);
      principal.textContent = 'Usar esta foto';
    }
  };

  otra.onclick = () => camara.click();

  botonSalir.onclick = () => {
    alSalir?.();
    cerrar();
  };
}
