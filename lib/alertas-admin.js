import { supabase } from './supabase'

// Crea una alerta en alertas_admin. De ahí salen la campanita y los avisos al
// celular de Gerencia (los manda la base, 0192 y 0193): un solo lugar para
// todas las pantallas que generan alertas.
export async function crearAlertaAdmin({ empresaId, tipo, mensaje, referenciaTipo, referenciaId }) {
  const { error } = await supabase.from('alertas_admin').insert({
    empresa_id: empresaId,
    tipo,
    mensaje,
    referencia_tipo: referenciaTipo || null,
    referencia_id: referenciaId || null,
  })
  return { error }
}
