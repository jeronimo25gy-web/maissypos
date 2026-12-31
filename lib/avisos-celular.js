import { supabase } from './supabase'

// Avisos al celular (0192). El celular se registra una vez y desde ahi la base
// le manda los avisos, aunque MaissyPOS este cerrado.
export const TIPOS_AVISO = [
  ['liquidada', 'Ruta liquidada'],
  ['por_aprobar', 'Liquidación por aprobar'],
  ['reaperturas', 'Permiso para reabrir una liquidación'],
  ['descuadre', 'Descuadre de caja o de conteo'],
  ['venta_anulada', 'Venta anulada'],
  ['gasto', 'Gasto grande'],
  ['transferencias', 'Transferencias sin verificar'],
  ['mercancia', 'Mercancía entre vendedores'],
  ['claves', 'Contraseña olvidada'],
  ['precio_compra', 'Cambio de precio de compra'],
  ['vehiculos', 'Novedades de vehículos'],
]

const hayServicio = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator
export const esIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const instalada = () => window.matchMedia('(display-mode: standalone)').matches || !!navigator.standalone
// En iPhone los avisos solo existen cuando se entra desde el icono.
export const permiteAvisos = () => hayServicio() && 'PushManager' in window && 'Notification' in window

const nombreEquipo = () => {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua) || esIphone()) return 'iPad'
  if (/Android/.test(ua)) return ua.match(/Android [^;)]*; ([^;)]+)/)?.[1]?.replace(/ Build.*/, '').replace(/^K$/, 'Celular Android') || 'Celular Android'
  return /Mac/.test(ua) ? 'Computador Mac' : /Windows/.test(ua) ? 'Computador Windows' : 'Computador'
}

async function registroActual() {
  if (!hayServicio()) return null
  const r = await navigator.serviceWorker.getRegistration('/')
  return (await r?.pushManager?.getSubscription()) || null
}

const COLUMNAS = 'id, nombre, tipos, ocultar_valores, gasto_desde, ultimo_error, created_at, endpoint'

// { este, otros }: el registro de este equipo (o null) y los demas de la cuenta.
export async function cargarAvisos() {
  const [sub, { data, error }] = await Promise.all([registroActual(), supabase.from('avisos_dispositivos').select(COLUMNAS).order('created_at')])
  if (error) throw error
  const este = (sub && data.find(d => d.endpoint === sub.endpoint)) || null
  return { este, otros: data.filter(d => d !== este) }
}

const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))

export async function activarAvisos() {
  // El permiso se pide de primero: el iPhone solo lo muestra pegado al toque.
  const permiso = await Notification.requestPermission()
  if (permiso !== 'granted') throw new Error('Los avisos están bloqueados para MaissyPOS. Permítalos en los ajustes de notificaciones del celular.')
  const { data: clave, error: e1 } = await supabase.rpc('avisos_clave')
  if (e1 || !clave) throw new Error('No se pudo preparar el registro. Intente de nuevo.')
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
  const reg = await navigator.serviceWorker.ready
  const opciones = { userVisibleOnly: true, applicationServerKey: bytes(clave) }
  const sub = await reg.pushManager.subscribe(opciones).catch(async () => {
    // Quedo un registro viejo con otra clave: se quita y se hace de nuevo.
    await (await reg.pushManager.getSubscription())?.unsubscribe()
    return reg.pushManager.subscribe(opciones)
  })
  const { endpoint, keys } = sub.toJSON()
  const { data: id, error } = await supabase.rpc('avisos_activar', { p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_nombre: nombreEquipo() })
  if (error) { await sub.unsubscribe(); throw error }
  await supabase.rpc('avisos_probar', { p_id: id })
}

export const probarAvisos = (id) => supabase.rpc('avisos_probar', { p_id: id })
export const cambiarAvisos = (id, cambios) => supabase.from('avisos_dispositivos').update(cambios).eq('id', id)
export const quitarAvisos = (id) => supabase.from('avisos_dispositivos').delete().eq('id', id)

export async function apagarAvisos() {
  const sub = await registroActual()
  if (!sub) return
  await supabase.from('avisos_dispositivos').delete().eq('endpoint', sub.endpoint)
  await sub.unsubscribe()
}
