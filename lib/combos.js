'use client'
import { supabase } from './supabase'

// Combos: un producto que se vende por un solo valor y lleva otros productos.
// Al venderlo sale del inventario cada producto que lleva (el combo no tiene
// existencias propias) y su costo es la suma del costo de lo que lleva.

export const esCombo = (p) => p?.tipo === 'combo'

// { skuDelCombo: [{ producto_id, sku, nombre, cantidad }] } de una empresa.
export async function cargarCombos(empresaId) {
  const { data: filas, error } = await supabase.from('combo_componentes').select('combo_id, producto_id, cantidad').eq('empresa_id', empresaId)
  if (error || !filas?.length) return {}
  const ids = [...new Set(filas.flatMap(f => [f.combo_id, f.producto_id]))]
  const { data: prods } = await supabase.from('productos').select('id, sku, nombre').in('id', ids)
  const porId = Object.fromEntries((prods || []).map(p => [p.id, p]))
  const out = {}
  for (const f of filas) {
    const combo = porId[f.combo_id], comp = porId[f.producto_id]
    if (!combo || !comp) continue
    ;(out[combo.sku] = out[combo.sku] || []).push({ producto_id: comp.id, sku: comp.sku, nombre: comp.nombre, cantidad: Number(f.cantidad) })
  }
  return out
}

// Lo que sale del inventario por unas líneas vendidas [{ sku, cantidad }]: los
// combos se abren en lo que llevan; lo demás sale tal cual. Junta por SKU.
export function salidasInventario(lineas, combos = {}) {
  const tot = {}
  for (const l of lineas) {
    const n = Number(l.cantidad) || 0
    if (!n) continue
    const comps = combos[l.sku]
    if (comps?.length) comps.forEach(c => { tot[c.sku] = (tot[c.sku] || 0) + n * c.cantidad })
    else tot[l.sku] = (tot[l.sku] || 0) + n
  }
  return Object.entries(tot).map(([sku, cantidad]) => ({ sku, cantidad: Math.round(cantidad * 1000) / 1000 }))
}

// Cuántos combos alcanzan con las existencias de lo que llevan (null si alguno no tiene conteo).
export function combosQueAlcanzan(comps, stock) {
  if (!comps?.length) return null
  let min = Infinity
  for (const c of comps) {
    const st = stock?.[c.sku]?.stockActual
    if (st == null) return null
    min = Math.min(min, Math.floor(Math.max(0, Number(st)) / c.cantidad))
  }
  return min === Infinity ? null : min
}
