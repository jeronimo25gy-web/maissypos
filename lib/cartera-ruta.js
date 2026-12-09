import { supabase } from '@/lib/supabase'
import { paginado } from '@/lib/paginar'

// Créditos pendientes que le tocan a una ruta: los hechos en la ruta o por su
// vendedor, y los de los clientes de la ruta que se hicieron en otra parte (ej.
// le fiaron en el punto de venta o en otra ruta). La deuda es del cliente y de la
// empresa, así que su vendedor la ve y la puede cobrar.
export async function fiadosPendientesDeRuta({ rutaId, vendedorId, empresaId, select = 'id, nombre_cliente, cliente_id, saldo, fecha_pago, fecha_fiado' }) {
  const propia = rutaId ? (vendedorId ? `vendedor_id.eq.${vendedorId},ruta_id.eq.${rutaId}` : `ruta_id.eq.${rutaId}`) : `vendedor_id.eq.${vendedorId}`
  const sel = select.includes('cliente_id') ? select : select + ', cliente_id'
  const [{ data: propios, error }, { data: clientesRuta }, { data: deOtras }] = await Promise.all([
    paginado(() => supabase.from('cartera_fiados').select(sel).or(propia).eq('estado', 'pendiente').eq('empresa_id', empresaId)),
    rutaId ? paginado(() => supabase.from('clientes').select('id').eq('ruta_id', rutaId).eq('empresa_id', empresaId)) : Promise.resolve({ data: [] }),
    rutaId ? paginado(() => supabase.from('cartera_fiados').select(sel).not('cliente_id', 'is', null).or(`ruta_id.is.null,ruta_id.neq.${rutaId}`).eq('estado', 'pendiente').eq('empresa_id', empresaId)) : Promise.resolve({ data: [] }),
  ])
  const ids = new Set((clientesRuta || []).map(c => c.id))
  const vistos = new Set((propios || []).map(f => f.id))
  return { data: [...(propios || []), ...(deOtras || []).filter(f => ids.has(f.cliente_id) && !vistos.has(f.id))], error }
}

// Para anotar un crédito: todos los clientes activos de la empresa, sin importar
// la ruta (el crédito queda en la cartera de la ruta que atiende al cliente).
// Los de la ruta que se está cerrando van primero.
export async function clientesDeEmpresa({ empresaId, rutaId }) {
  const { data } = await paginado(() => supabase.from('clientes').select('id, nombre, apto, edificio, barrio, telefono, ruta_id, rutas(nombre)').eq('estado', true).eq('empresa_id', empresaId).order('nombre'))
  return primeroLaRuta(data || [], rutaId)
}

// Para anotar un abono: todos los créditos pendientes de la empresa, con su ruta.
export async function creditosPendientesEmpresa({ empresaId, rutaId, select = 'id, nombre_cliente, cliente_id, saldo, fecha_fiado' }) {
  const sel = [select, 'ruta_id', 'vendedor_id', 'rutas(nombre)'].join(', ')
  const { data, error } = await paginado(() => supabase.from('cartera_fiados').select(sel).eq('estado', 'pendiente').gt('saldo', 0).eq('empresa_id', empresaId))
  return { data: primeroLaRuta((data || []).sort((a, b) => (a.nombre_cliente || '').localeCompare(b.nombre_cliente || '')), rutaId), error }
}

export const primeroLaRuta = (lista, rutaId) => rutaId ? [...lista.filter(x => x.ruta_id === rutaId), ...lista.filter(x => x.ruta_id !== rutaId)] : lista
// "Ruta Residencial 1" para mostrar al lado de un cliente o crédito de otra ruta.
export const otraRuta = (x, rutaId) => x.ruta_id && x.ruta_id !== rutaId && x.rutas?.nombre ? x.rutas.nombre.replace(/\b(\w)(\w*)/g, (_, a, b) => a + b.toLowerCase()) : ''
