import { supabase } from './supabase'
import { salidasInventario } from './combos'
import { leerEnCurso } from './borrador-ruta'

// Control de existencias, igual en todas las pantallas que sacan producto. Al
// escogerlo se ve cuánto hay en el lugar de donde sale: la bodega (express,
// mostrador, despacho, cambios) o el carro (pedidos que lleva la ruta).
const redondo = (n) => Math.round(n * 1000) / 1000
const num = (n) => Number(n).toLocaleString('es-CO', { maximumFractionDigits: 3 })
const LUGAR = { bodega: 'Disponible en bodega', carro: 'Disponible en ruta' }

// Cuánto hay de un producto, sin contar lo ya apartado para otros pedidos.
// null: no se controla (empresa que no lleva su inventario en el sistema,
// producto sin conteo fuera de la planta, o el Kilo de Masa, que se anota solo
// al venderlo). Un saldo negativo se muestra como 0.
export function hayDe(sku, { stock, apartado = {}, produce = false, controla = true, nombre = (s) => s }) {
  const s = stock?.[sku]
  if (!controla || !s || s.stockActual == null || (s.sinConteo && !produce) || /kilo de masa/i.test(nombre(sku))) return null
  return Math.max(0, redondo(Number(s.stockActual) - (apartado[sku] || 0)))
}

// Lo que no alcanza para unas líneas [{ sku, cantidad }]. Los combos se abren
// en lo que llevan y se suma con lo que se venda suelto del mismo producto.
export function faltantesDeBodega(lineas, ctx) {
  const nombre = ctx.nombre || ((s) => s)
  return salidasInventario(lineas, ctx.combos).flatMap(({ sku, cantidad }) => {
    const hay = hayDe(sku, ctx)
    return hay == null || cantidad <= hay ? [] : [{ sku, nombre: nombre(sku), hay, pide: cantidad }]
  })
}

export const textoFaltante = (f) => `${f.nombre}: disponible ${num(f.hay)}, solicitado ${num(f.pide)}`

// El aviso de un producto al escogerlo: { texto, falta }. `faltan` es el
// resultado de faltantesDeBodega de todo el pedido.
export function avisoStock(sku, ctx, faltan = [], lugar = 'bodega') {
  const titulo = LUGAR[lugar]
  const comps = ctx.combos?.[sku]
  if (comps?.length) {
    const cortos = faltan.filter(f => comps.some(c => c.sku === f.sku))
    if (cortos.length) return { falta: true, texto: `Stock insuficiente. ${titulo}: ${cortos.map(f => `${f.nombre} ${num(f.hay)}`).join(', ')}` }
    const alcanza = comps.map(c => { const h = hayDe(c.sku, ctx); return h == null ? null : Math.floor(h / c.cantidad) })
    return alcanza.includes(null) ? { falta: false, texto: '' } : { falta: false, texto: `${titulo}: ${Math.min(...alcanza)}` }
  }
  const hay = hayDe(sku, ctx)
  if (hay == null) return { falta: false, texto: '' }
  if (faltan.some(f => f.sku === sku)) return { falta: true, texto: `Stock insuficiente. ${titulo}: ${num(hay)}` }
  return { falta: hay <= 0, texto: `${titulo}: ${num(hay)}` }
}

// Lo que lleva hoy el carro de una ruta: su despacho abierto menos lo vendido
// con ticket y los obsequios (misma cuenta de Mi ruta). null: aún no sale.
export async function stockDelCarro({ empresaId, rutaId, fecha }) {
  const { data: abiertos, error } = await supabase.from('despachos_encab').select('id').eq('empresa_id', empresaId)
    .eq('ruta_id', rutaId).eq('fecha', fecha).eq('estado', 'despachado').order('created_at')
  if (error) throw new Error(error.message)
  if (!abiertos?.length) return null
  const ids = abiertos.map(d => d.id)
  const [det, prods, ventas, enCurso] = await Promise.all([
    supabase.from('despachos_detalle').select('sku, total').in('despacho_id', ids).eq('empresa_id', empresaId),
    supabase.from('productos').select('sku, tipo, vende_como_sku').eq('empresa_id', empresaId).neq('tipo', 'materia_prima'),
    supabase.from('ventas_ruta').select('ventas_ruta_detalle(sku, cantidad)').in('despacho_id', ids).eq('estado', 'activa').eq('empresa_id', empresaId),
    leerEnCurso(ids[0]).catch(() => null),
  ])
  const falla = det.error || prods.error || ventas.error
  if (falla) throw new Error(falla.message)
  // Lo que se vende como otro producto (tela amarilla como Arepa Tela) va sumado a ese.
  const comoSku = Object.fromEntries((prods.data || []).filter(p => p.vende_como_sku).map(p => [p.sku, p.vende_como_sku]))
  const queda = {}
  const mover = (sku, n) => { const k = comoSku[sku] || sku; queda[k] = (queda[k] || 0) + n }
  ;(det.data || []).forEach(d => mover(d.sku, Number(d.total || 0)))
  ;(ventas.data || []).forEach(v => (v.ventas_ruta_detalle || []).forEach(l => mover(l.sku, -Number(l.cantidad || 0))))
  ;(enCurso?.datos?.obsequios || []).forEach(o => { if (o.sku) mover(o.sku, -(parseFloat(o.cantidad) || 0)) })
  return Object.fromEntries((prods.data || []).filter(p => p.tipo !== 'combo').map(p => [p.sku, { stockActual: redondo(queda[comoSku[p.sku] || p.sku] || 0) }]))
}
