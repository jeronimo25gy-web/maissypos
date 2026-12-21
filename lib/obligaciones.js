'use client'
import { supabase } from './supabase'
import { getEmpresaId } from './empresa'
import { paginado } from './paginar'

// Obligaciones financieras de la empresa: créditos, leasing, tarjetas y demás.
// El abono a capital baja la deuda y no es gasto; los intereses sí son gasto
// del mes y entran al resultado en Finanzas.
export const TIPOS_OBLIGACION = {
  credito: 'Crédito bancario', vehiculo: 'Crédito de vehículo', leasing: 'Leasing', tarjeta: 'Tarjeta de crédito',
  rotativo: 'Cupo rotativo o sobregiro', socio: 'Préstamo de socio o tercero', otro: 'Otra obligación',
}

const dd = (n) => String(n).padStart(2, '0')
const fechaDelMes = (mes, dia) => { const [y, m] = mes.split('-').map(Number); return `${mes}-${dd(Math.min(dia, new Date(y, m, 0).getDate()))}` }
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export const nombreMesCorto = (mes) => mes ? `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}` : ''
const mesMas = (mes, n) => { const [y, m] = mes.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${dd(d.getMonth() + 1)}` }

// Un abono a capital no es la cuota del mes: la cuota sigue pendiente.
export const esAbonoCapital = (p) => p?.notas === 'Abono a capital'
// Cada cuota guarda el mes al que corresponde (0182): una cuota de noviembre
// pagada el 2 de diciembre es de noviembre, y la de diciembre sigue pendiente.
export const mesDeCuota = (p) => p.periodo || p.fecha.slice(0, 7)
export const cuotaPagadaEn = (o, mes) => o.pagos.some(p => !esAbonoCapital(p) && mesDeCuota(p) === mes)

// Meses cuya cuota se puede estar pagando en una fecha: el anterior (pago
// tarde), el de la fecha y el siguiente (pago adelantado). El anterior solo
// cuenta si el sistema ya llevaba ese crédito (hay una cuota anterior
// registrada o ese mes fue el primero): los pagos de antes del arranque no
// están, y no se puede dar por pendiente lo que no se registró. El primero de
// la lista es el que se propone.
export function mesesSinPagar(o, fecha) {
  const base = fecha.slice(0, 7), inicio = o.fecha_inicio.slice(0, 7), ant = mesMas(base, -1), out = []
  const llevado = ant === inicio || o.pagos.some(p => !esAbonoCapital(p) && mesDeCuota(p) < ant)
  if (ant >= inicio && llevado && !cuotaPagadaEn(o, ant)) out.push(ant)
  for (const m of [base, mesMas(base, 1)]) if (m >= inicio && !cuotaPagadaEn(o, m)) out.push(m)
  return out
}

// Próxima cuota: la del mes si aún no se ha pagado; si ya pasó queda vencida.
export function proximaCuota(o, hoy) {
  if (o.estado !== 'activa' || !o.dia_pago || !(Number(o.cuota) > 0) || o.saldo <= 0) return null
  let mes = hoy.slice(0, 7)
  if (o.fecha_inicio.slice(0, 7) > mes) mes = o.fecha_inicio.slice(0, 7)
  if (cuotaPagadaEn(o, mes)) mes = mesMas(mes, 1)
  return fechaDelMes(mes, o.dia_pago)
}

export async function cargarObligaciones(empresaId = getEmpresaId()) {
  const [{ data: lista }, { data: pagosRaw }, { data: movs }] = await Promise.all([
    supabase.from('obligaciones_financieras').select('*').eq('empresa_id', empresaId).order('estado').order('created_at'),
    supabase.from('obligaciones_pagos').select('*').eq('empresa_id', empresaId).order('fecha', { ascending: false }),
    paginado(() => supabase.from('movimientos_tesoreria').select('referencia_id, cuenta_id, monto').eq('empresa_id', empresaId).eq('referencia_tipo', 'obligacion_pago')),
  ])
  // De qué cuentas salió cada pago (puede ser de varias).
  const pagos = (pagosRaw || []).map(p => ({ ...p, cuentas: (movs || []).filter(m => m.referencia_id === p.id).map(m => ({ cuentaId: m.cuenta_id, monto: Number(m.monto) })) }))
  return (lista || []).map(o => {
    const suyos = pagos.filter(p => p.obligacion_id === o.id)
    const capital = suyos.reduce((s, p) => s + Number(p.capital || 0), 0)
    return { ...o, pagos: suyos, capitalPagado: capital, interesesPagados: suyos.reduce((s, p) => s + Number(p.intereses || 0), 0), saldo: Math.max(0, Number(o.saldo_inicial) - capital) }
  })
}

// Cuotas con fecha dentro de un rango, para el flujo de caja y el calendario.
export function cuotasEnRango(obligaciones, desde, hasta) {
  const out = []
  obligaciones.forEach(o => {
    if (o.estado !== 'activa' || !o.dia_pago || !(Number(o.cuota) > 0) || o.saldo <= 0) return
    for (let mes = desde.slice(0, 7), n = 0; mes <= hasta.slice(0, 7) && n < 14; mes = mesMas(mes, 1), n++) {
      if (o.fecha_inicio.slice(0, 7) > mes || cuotaPagadaEn(o, mes)) continue
      const fecha = fechaDelMes(mes, o.dia_pago)
      if (fecha >= desde && fecha <= hasta) out.push({ fecha, valor: Math.min(Number(o.cuota), o.saldo + o.saldo * Number(o.tasa_mensual || 0) / 100), o })
    }
  })
  return out
}

export const interesSugerido = (o) => Math.round(o.saldo * Number(o.tasa_mensual || 0) / 100)

export async function crearObligacion(datos, { cuentaId, usuario }) {
  const empresa_id = getEmpresaId()
  const { data, error } = await supabase.from('obligaciones_financieras').insert({ ...datos, empresa_id, registrado_por: usuario }).select().single()
  if (error) throw new Error(error.message)
  // Si el dinero del crédito entró a una cuenta, queda como entrada de esa cuenta.
  if (cuentaId) {
    const { error: e2 } = await supabase.from('movimientos_tesoreria').insert({ empresa_id, cuenta_id: cuentaId, fecha: datos.fecha_inicio, tipo: 'entrada', monto: datos.saldo_inicial, concepto: `Desembolso ${datos.entidad}`, referencia_tipo: 'obligacion', referencia_id: data.id })
    if (e2) throw new Error('La obligación quedó registrada, pero falló la entrada a la cuenta: ' + e2.message)
  }
  return data
}

// Corrige los datos de la obligación (entidad, cuota, tasa...). Los pagos no se tocan.
export async function editarObligacion(id, campos) {
  const { error } = await supabase.from('obligaciones_financieras').update(campos).eq('id', id).eq('empresa_id', getEmpresaId())
  if (error) throw new Error(error.message)
}

// Cuota o abono a capital. Puede salir de una cuenta o de varias:
// cuentas = [{ cuentaId, monto }]; con una sola basta cuentaId.
export async function registrarPagoObligacion(o, { fecha, capital, intereses, cuentaId, cuentas, abono, periodo, usuario }) {
  const empresa_id = getEmpresaId()
  const total = capital + intereses
  const salidas = (cuentas?.length ? cuentas : cuentaId ? [{ cuentaId, monto: total }] : []).filter(c => c.cuentaId && c.monto > 0)
  if (salidas.length > 1 && Math.abs(salidas.reduce((s, c) => s + c.monto, 0) - total) > 0.5) throw new Error('Lo que sale de las cuentas no suma el valor del pago.')
  // La cuota es del mes escogido o, si no se escogió, del mes más antiguo sin pagar.
  const mes = abono ? null : (periodo || mesesSinPagar(o, fecha)[0] || fecha.slice(0, 7))
  const { data, error } = await supabase.from('obligaciones_pagos').insert({ empresa_id, obligacion_id: o.id, fecha, periodo: mes, capital, intereses, cuenta_id: salidas[0]?.cuentaId || null, notas: abono ? 'Abono a capital' : null, registrado_por: usuario }).select().single()
  if (error) throw new Error(error.message)
  const fallos = []
  if (salidas.length) {
    const concepto = `${abono ? 'Abono a capital' : `Cuota de ${nombreMesCorto(mes)}`} ${o.entidad}${o.descripcion ? ' · ' + o.descripcion : ''}`
    const { error: e2 } = await supabase.from('movimientos_tesoreria').insert(salidas.map(c => ({ empresa_id, cuenta_id: c.cuentaId, fecha, tipo: 'salida', monto: c.monto, concepto, referencia_tipo: 'obligacion_pago', referencia_id: data.id })))
    if (e2) fallos.push('la salida de las cuentas')
  }
  if (o.saldo - capital <= 0.5) {
    const { error: e3 } = await supabase.from('obligaciones_financieras').update({ estado: 'pagada' }).eq('id', o.id)
    if (e3) fallos.push('marcarla como pagada')
  }
  if (fallos.length) throw new Error(`El pago quedó registrado, pero falló ${fallos.join(' y ')}.`)
}
