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
