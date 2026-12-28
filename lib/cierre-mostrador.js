'use client'
import { supabase } from './supabase'
import { obtenerFechaActual } from './supabase-helpers'

// Cierre diario del mostrador (0189): quien atiende cuenta el efectivo sin ver
// lo esperado, y Gerencia confirma lo recibido. Se exige desde la fecha que
// tenga la empresa en cierre_mostrador_desde (Configuración › Parámetros).
export const BILLETES = [100000, 50000, 20000, 10000, 5000, 2000]
export const MONEDAS = [1000, 500, 200, 100, 50]
export const sumaConteo = (c) => [...BILLETES, ...MONEDAS].reduce((s, d) => s + d * (parseInt(c?.[d]) || 0), 0)

// Días con efectivo en el mostrador que siguen sin cerrar, del más antiguo al
// más reciente. Hoy no cuenta: se cierra al final del día.
export async function diasSinCerrar(empresa) {
  if (!empresa?.cierre_mostrador_desde) return []
  const hoy = obtenerFechaActual()
  const { data: cuentas, error: e0 } = await supabase.from('cuentas').select('id').eq('empresa_id', empresa.id).eq('tipo', 'efectivo').eq('mostrador', true).eq('estado', true)
  if (e0) throw new Error(e0.message)
  if (!cuentas?.length) return []
  const [{ data: movs, error: e1 }, { data: cierres, error: e2 }] = await Promise.all([
    supabase.from('movimientos_tesoreria').select('fecha').eq('empresa_id', empresa.id).eq('cuenta_id', cuentas[0].id).eq('referencia_tipo', 'venta').gte('fecha', empresa.cierre_mostrador_desde).lt('fecha', hoy).order('fecha').limit(1000),
    supabase.from('cierres_mostrador').select('fecha').eq('empresa_id', empresa.id).gte('fecha', empresa.cierre_mostrador_desde),
  ])
  if (e1 || e2) throw new Error((e1 || e2).message)
  const cerrados = new Set((cierres || []).map(c => c.fecha))
  return [...new Set((movs || []).map(m => m.fecha))].filter(f => !cerrados.has(f))
}

export async function cargarCierres(empresaId, dias = 30) {
  const d = new Date(obtenerFechaActual() + 'T12:00:00'); d.setDate(d.getDate() - dias)
  const { data, error } = await supabase.from('cierres_mostrador').select('*').eq('empresa_id', empresaId).gte('fecha', d.toLocaleDateString('en-CA')).order('fecha', { ascending: false })
  if (error) throw new Error(error.message)
  return data || []
}

const llamar = async (fn, args) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw new Error(error.message); return data }
export const cerrarMostrador = (empresaId, fecha, conteo) => llamar('cerrar_mostrador', { p_empresa: empresaId, p_fecha: fecha, p_conteo: Object.fromEntries(Object.entries(conteo).filter(([, v]) => parseInt(v) > 0).map(([d, v]) => [d, parseInt(v)])) })
export const explicarCierre = (id, motivo) => llamar('explicar_cierre_mostrador', { p_id: id, p_motivo: motivo })
export const recibirCierre = (id, valor, cuentaId, nota) => llamar('recibir_cierre_mostrador', { p_id: id, p_valor: valor, p_cuenta: cuentaId, p_nota: nota || null })
