import { supabase } from './supabase'
import { apagarAvisos } from './avisos-celular'

export const registrarSesion = async (usuarioId) => {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    await fetch('/api/sesion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
      body: JSON.stringify({ usuario_id: usuarioId, dispositivo: navigator.userAgent })
    })
  } catch {
    // no bloquear el login si falla el registro de sesion
  }
}

export const cerrarSesionUsuario = async (usuarioId) => {
  // El update tiene que ir ANTES de signOut(): una vez cerrada la sesion de
  // Auth ya no hay JWT valido para que RLS deje marcar la fila como propia.
  // Al salir, este celular deja de recibir los avisos de esa cuenta.
  await apagarAvisos().catch(() => {})
  if (usuarioId) {
    await supabase.from('sesiones_activas').update({ activo: false }).eq('usuario_id', usuarioId)
  }
  await supabase.auth.signOut()
}

// Si la sesion de Supabase se vencio (o se borro) pero el navegador todavia
// recuerda al usuario, las pantallas abrian vacias: sin sesion la base no
// devuelve nada. Aqui se detecta y se manda a la entrada a iniciar de nuevo.
export const sesionVigente = async () => {
  const { data: { session } } = await supabase.auth.getSession()
  if (session) return true
  try { localStorage.removeItem('maissy_usuario') } catch {}
  return false
}
