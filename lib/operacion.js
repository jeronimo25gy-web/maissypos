import { supabase } from './supabase'
import { enviarSeguro } from './enviar-seguro'

// Guardar una operación completa (venta, domicilio, devolución, cambio…) en un
// solo envío: entra toda o no entra nada (función guardar_operacion, 0197).
//
// Si se pierde la señal, lo enviado queda guardado aquí. Al tocar otra vez con
// los mismos datos se manda el MISMO envío, que la base reconoce y no repite.
//
//   const r = (await retomar('venta', firma)) || await guardarOperacion({ tipo: 'venta', firma, empresaId, usuario, pasos })
//   if (!r.ok) { alert(r.mensaje); return }
//
// firma: texto con lo que escogió la persona (productos, pago, cliente…).
const pendientes = {}

const enviar = async (tipo, op) => {
  const { data, error, corte } = await enviarSeguro(() => op.funcion ? supabase.rpc(op.funcion, { p_id: op.id, ...op.datos }) : supabase.rpc('guardar_operacion', {
    p_id: op.id, p_empresa_id: op.empresaId, p_tipo: tipo, p_pasos: op.pasos, p_usuario: op.usuario || null,
  }))
  if (corte) {
    pendientes[tipo] = op
    return { ok: false, corte: true, mensaje: 'Sin conexión: no hay respuesta de que haya quedado registrado. No cierre esta pantalla y tóquelo de nuevo cuando vuelva la señal. Si ya había entrado, no se duplica.' }
  }
  delete pendientes[tipo]
  if (error) return { ok: false, corte: false, mensaje: 'No se guardó nada: ' + error.message }
  return { ok: true, repetida: data?.estado === 'ya_estaba', resultado: data?.resultado || {} }
}

// Va antes de volver a revisar existencias o saldos: si el envío anterior sí
// entró, esas revisiones ya lo ven descontado y darían un aviso equivocado.
export async function retomar(tipo, firma) {
  const op = pendientes[tipo]
  if (!op) return null
  if (op.firma === firma) return enviar(tipo, op)
  // Cambiaron los datos: primero se averigua si lo anterior alcanzó a entrar.
  const { data, error } = await supabase.from('operaciones').select('id').eq('id', op.id).maybeSingle()
  if (error) return { ok: false, corte: true, mensaje: 'Sin conexión: falta confirmar si el registro anterior quedó. Intente de nuevo cuando vuelva la señal.' }
  delete pendientes[tipo]
  if (data) return { ok: false, corte: false, anterior: true, mensaje: 'El registro anterior, el que se quedó sin respuesta, sí había quedado guardado con los datos de antes. Revíselo en la lista antes de registrar otro.' }
  return null
}

export const guardarOperacion = ({ tipo, firma, empresaId, usuario, pasos }) =>
  enviar(tipo, { id: crypto.randomUUID(), firma, empresaId, usuario, pasos: pasos.filter(Boolean) })

// Lo mismo con una función propia de la base que recibe p_id y lo anota en
// `operaciones` (pagar_deudas_grupo, 0202).
export const enviarFuncion = ({ tipo, firma, funcion, datos }) => enviar(tipo, { id: crypto.randomUUID(), firma, funcion, datos })

// Lecturas de las que depende lo que se va a guardar: si una no llega, no se
// guarda nada (antes se seguía como si no hubiera datos).
export const SIN_LEER = 'No fue posible leer los datos (revise la señal). No se guardó nada: intente de nuevo.'
export async function leer(consulta) {
  const { data, error } = await consulta
  if (error) throw new Error(SIN_LEER)
  return data
}
