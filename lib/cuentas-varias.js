import { supabase } from './supabase'
import { getEmpresaId } from './empresa'
import { paginado, enTrozos } from './paginar'
import { retomar, guardarOperacion } from './operacion'

// Un solo pago que sale de una o de varias cuentas (0199).
//
// En pantalla se lleva como `partes`: [{ cuentaId, valor, manual }]. Mientras
// hay una sola, sale el total. Con varias, la primera que no se ha escrito a
// mano toma lo que falta, así al escribir el valor de la otra cuadran solas.
// Al guardar se convierten en `salidas`: [{ cuentaId, monto }].
const pesos = (n) => '$' + Math.round(n || 0).toLocaleString('es-CO')
const numero = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0 }
const centavos = (n) => Math.round(Number(n || 0) * 100)

export const partesNuevas = (cuentaId = '') => [{ cuentaId, valor: '', manual: false }]

// Partes de un pago ya guardado, para corregirlo.
export const partesDe = (salidas, cuentaId = '') => (salidas?.length || 0) > 1
  ? salidas.map(s => ({ cuentaId: s.cuentaId, valor: String(s.monto), manual: true }))
  : partesNuevas(salidas?.[0]?.cuentaId || cuentaId)

// Valor de cada parte y lo que falta por repartir (negativo: sobra).
export function repartir(partes, total) {
  if (partes.length === 1) return { valores: [String(total || '')], falta: 0 }
  const manual = partes.reduce((s, x) => s + (x.manual ? centavos(numero(x.valor)) : 0), 0)
  const resto = Math.max(0, centavos(total) - manual)
  const libre = partes.findIndex(x => !x.manual)
  const valores = partes.map((x, i) => x.manual ? x.valor : i === libre && resto > 0 ? String(resto / 100) : '')
  return { valores, falta: (centavos(total) - manual - (libre >= 0 ? resto : 0)) / 100 }
}

// Salidas listas para guardar. Con una sola cuenta sin escoger devuelve [];
// si algo no cuadra lanza el error con el texto para mostrar. `entra`: la
// plata llega a las cuentas en vez de salir.
export function salidasDe(partes, total, { entra = false } = {}) {
  const t = centavos(total)
  if (partes.length === 1) return partes[0].cuentaId ? [{ cuentaId: partes[0].cuentaId, monto: t / 100 }] : []
  const { valores } = repartir(partes, total)
  const salidas = partes.map((x, i) => ({ cuentaId: x.cuentaId, monto: centavos(numero(valores[i])) }))
  if (salidas.some(s => !s.cuentaId)) throw new Error('Escoja cada una de las cuentas.')
  if (salidas.some(s => !(s.monto > 0))) throw new Error(`Escriba cuánto ${entra ? 'entra a' : 'sale de'} cada cuenta.`)
  if (new Set(salidas.map(s => s.cuentaId)).size < salidas.length) throw new Error('Hay una cuenta repetida.')
  const dif = t - salidas.reduce((s, x) => s + x.monto, 0)
  if (Math.abs(dif) > 50) throw new Error(dif > 0 ? `Falta repartir ${pesos(dif / 100)} entre las cuentas.` : `Las cuentas suman ${pesos(-dif / 100)} más que el pago.`)
  // Centavos que no se ven en pantalla: van con la salida más grande.
  if (dif) salidas.reduce((a, b) => b.monto > a.monto ? b : a).monto += dif
  return salidas.map(s => ({ ...s, monto: s.monto / 100 }))
}

// Un pago a varias personas (nómina, primas) con el total repartido por
// cuentas: cada persona se paga con la primera cuenta que tenga y, cuando se
// acaba, con la siguiente. Devuelve las salidas de cada una, en el mismo orden.
export function repartirEn(salidas, montos) {
  if (salidas.length <= 1) return montos.map(m => salidas.length && centavos(m) > 0 ? [{ cuentaId: salidas[0].cuentaId, monto: centavos(m) / 100 }] : [])
  const quedan = salidas.map(s => ({ cuentaId: s.cuentaId, monto: centavos(s.monto) }))
  return montos.map(m => {
    let falta = centavos(m)
    const suyas = []
    for (const q of quedan) {
      if (falta <= 0) break
      const usa = Math.min(falta, q.monto)
      if (usa <= 0) continue
      suyas.push({ cuentaId: q.cuentaId, monto: usa / 100 })
      q.monto -= usa; falta -= usa
    }
    if (falta > 0) throw new Error('Lo que sale de las cuentas no alcanza para todos los pagos.')
    return suyas
  })
}

// "Caja General $1.942.519 y Katherin $210.000"; con una sola (o con
// `valores` en false), solo el nombre.
export function textoCuentas(salidas, cuentas, valores = true) {
  const l = salidas || []
  const nombre = (s) => s.nombre || cuentas?.find(c => c.id === s.cuentaId)?.nombre || 'Otra cuenta'
  if (l.length <= 1) return l.length ? nombre(l[0]) : ''
  const t = l.map(s => valores ? `${nombre(s)} ${pesos(s.monto)}` : nombre(s))
  return `${t.slice(0, -1).join(', ')} y ${t.at(-1)}`
}

// Paso de guardar_operacion con una salida por cuenta (null si no hay).
export const pasoSalidas = (salidas, { empresaId = getEmpresaId(), total, fecha, concepto, tipo, referencia }) => salidas.length ? {
  op: 'salidas', empresa_id: empresaId, cuentas: salidas.map(s => ({ cuenta_id: s.cuentaId, monto: s.monto })), total: centavos(total) / 100,
  fecha, concepto, referencia_tipo: tipo, referencia_id: referencia,
} : null

// Guarda el pago completo en un solo envío: entra todo o no entra nada, y al
// tocar de nuevo después de un corte no se duplica. `armar` devuelve los pasos
// y solo se llama si no había un envío pendiente con los mismos datos.
export async function enviarPago({ tipo, datos, usuario, armar }) {
  const firma = JSON.stringify([getEmpresaId(), datos])
  const r = (await retomar(tipo, firma)) || await guardarOperacion({ tipo, firma, empresaId: getEmpresaId(), usuario, pasos: await armar() })
  if (!r.ok) throw new Error(r.mensaje)
  return r
}

// De qué cuentas salió cada registro, según sus movimientos:
// { [id del registro]: [{ cuentaId, monto, nombre, entra, empresaId }] }.
// `sentidos` con 'entrada' trae también los que recibieron plata.
export async function cuentasDeRegistros(tipo, ids, sentidos = ['salida']) {
  const out = {}
  const trozos = await Promise.all(enTrozos([...new Set(ids)].filter(Boolean)).map(t => paginado(() =>
    supabase.from('movimientos_tesoreria').select('id, empresa_id, referencia_id, cuenta_id, tipo, monto, cuentas(nombre)').eq('referencia_tipo', tipo).in('tipo', sentidos).in('referencia_id', t))))
  const falla = trozos.find(t => t.error)
  if (falla) throw new Error(falla.error.message)
  trozos.flatMap(t => t.data).forEach(m => (out[m.referencia_id] = out[m.referencia_id] || []).push({ cuentaId: m.cuenta_id, monto: Number(m.monto), nombre: m.cuentas?.nombre, entra: m.tipo === 'entrada', empresaId: m.empresa_id }))
  Object.values(out).forEach(l => l.sort((a, b) => b.monto - a.monto))
  return out
}
