'use client'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { conObsequiosRestados } from '@/lib/ventas-helpers'
import { rangoQuincena, diasQuincena, conAuxilio, conSeguridad, calcularIncapacidad, diasPrevios, TIPOS_INCAPACIDAD, semestrePrima, primaDe, tienePrima } from '@/lib/nomina'
import { paginado } from '../../../lib/paginar'

const rangoMes = (mes) => { const [y, m] = mes.split('-').map(Number); return { inicio: `${mes}-01`, fin: `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` } }

// Descuentos que salen solos de la operación dentro de un rango de fechas:
// descuadres de caja en liquidación, consumo propio y productos, préstamos en
// ruta y en Gastos, y transferencias no recibidas antes de su fecha límite.
export async function cargarDescuentos(empleados, desde, hasta) {
  const empresaId = getEmpresaId()
  const empleadoIds = empleados.map(e => e.id)
  const vendedorIds = empleados.filter(e => e.vendedor_id).map(e => e.vendedor_id)
  const empleadoPorVendedor = {}
  empleados.forEach(e => { if (e.vendedor_id) empleadoPorVendedor[e.vendedor_id] = e.id })
  const vacio = Promise.resolve({ data: [] })
  const [{ data: liq }, { data: prestamosGastos }, { data: consumos }, { data: prestamosRuta }, { data: transfVencidas }, { data: cargos }] = await Promise.all([
    vendedorIds.length ? paginado(() => supabase.from('liquidaciones_detalle').select('vendedor_id, diferencia, fecha').in('vendedor_id', vendedorIds).lt('diferencia', 0).gte('fecha', desde).lte('fecha', hasta).eq('empresa_id', empresaId)) : vacio,
    empleadoIds.length ? supabase.from('gastos_admin').select('empleado_id, valor, fecha, categoria').in('empleado_id', empleadoIds).eq('anulado', false).ilike('categoria', '%restamo%').gte('fecha', desde).lte('fecha', hasta).eq('empresa_id', empresaId) : vacio,
    empleadoIds.length ? paginado(() => supabase.from('consumos_empleado').select('empleado_id, vendedor_id, venta_id, valor, fecha').or(`empleado_id.in.(${empleadoIds.join(',')})${vendedorIds.length ? `,vendedor_id.in.(${vendedorIds.join(',')})` : ''}`).gte('fecha', desde).lte('fecha', hasta).eq('empresa_id', empresaId)) : vacio,
    vendedorIds.length ? paginado(() => supabase.from('liquidaciones_gastos').select('vendedor_id, valor, fecha, categoria').in('vendedor_id', vendedorIds).ilike('categoria', '%restamo%').gte('fecha', desde).lte('fecha', hasta).eq('empresa_id', empresaId)) : vacio,
    vendedorIds.length ? supabase.from('transferencias_ruta').select('id, vendedor_id, valor, fecha, fecha_limite, referencia').in('vendedor_id', vendedorIds).eq('estado', 'cargada').eq('empresa_id', empresaId) : vacio,
    empleadoIds.length ? supabase.from('cargos_empleado').select('id, empleado_id, valor, fecha, concepto').in('empleado_id', empleadoIds).eq('estado', 'cargado').eq('empresa_id', empresaId) : vacio,
  ])
  const porEmpleado = {}
  empleados.forEach(e => { porEmpleado[e.id] = { total: 0, detalle: [] } })
  const agregar = (empId, concepto, fecha, valor, extra = {}) => {
    if (!empId || !porEmpleado[empId] || !valor) return
    porEmpleado[empId].detalle.push({ concepto, fecha, valor, ...extra })
    porEmpleado[empId].total += valor
  }
  ;(liq || []).forEach(l => agregar(empleadoPorVendedor[l.vendedor_id], 'Descuadre de liquidación', l.fecha, Math.abs(l.diferencia)))
  ;(prestamosGastos || []).forEach(g => agregar(g.empleado_id, 'Préstamo registrado en Gastos', g.fecha, Number(g.valor) || 0))
  ;(consumos || []).forEach(c => agregar(c.empleado_id || empleadoPorVendedor[c.vendedor_id], c.venta_id ? 'Productos' : 'Consumo propio', c.fecha, Number(c.valor) || 0))
  ;(prestamosRuta || []).forEach(g => agregar(empleadoPorVendedor[g.vendedor_id], 'Préstamo en ruta', g.fecha, Number(g.valor) || 0))
  ;(transfVencidas || []).forEach(t => agregar(empleadoPorVendedor[t.vendedor_id], `Transferencia no recibida, cargada al vendedor${t.referencia ? ` (${t.referencia})` : ''}`, t.fecha, Number(t.valor) || 0, { transferenciaId: t.id }))
  // Cargos al empleado (faltantes de inventario): como las transferencias, entran
  // en la quincena que se esté pagando hasta que una nómina los descuente.
  ;(cargos || []).forEach(c => agregar(c.empleado_id, c.concepto, c.fecha, Number(c.valor) || 0, { cargoId: c.id }))
  Object.values(porEmpleado).forEach(p => p.detalle.sort((a, b) => a.fecha.localeCompare(b.fecha)))
  return porEmpleado
}

// Lo que la empresa le debe al vendedor y se le paga en la nómina: propinas de
// clientes y sobrantes de ruta confirmados (nomina_a_favor, estado pendiente).
// También trae los sobrantes de liquidación que todavía nadie ha confirmado,
// desde el arranque de la nómina (o desde el inicio de la quincena).
export async function cargarAFavor(empleados, desdeSobrantes, hasta) {
  const empresaId = getEmpresaId()
  const vendedorIds = empleados.filter(e => e.vendedor_id).map(e => e.vendedor_id)
  const empleadoPorVendedor = {}
  empleados.forEach(e => { if (e.vendedor_id) empleadoPorVendedor[e.vendedor_id] = e.id })
  const vacio = Promise.resolve({ data: [] })
  const [{ data: pendientes }, { data: sobrantes }, { data: decididos }] = await Promise.all([
    paginado(() => supabase.from('nomina_a_favor').select('id, empleado_id, vendedor_id, fecha, valor, origen, concepto, despacho_id').eq('estado', 'pendiente').eq('empresa_id', empresaId)),
    vendedorIds.length ? paginado(() => supabase.from('liquidaciones_detalle').select('despacho_id, vendedor_id, diferencia, fecha').in('vendedor_id', vendedorIds).gt('diferencia', 0).gte('fecha', desdeSobrantes).lte('fecha', hasta).eq('empresa_id', empresaId)) : vacio,
    paginado(() => supabase.from('nomina_a_favor').select('despacho_id').eq('origen', 'sobrante').gte('fecha', desdeSobrantes).eq('empresa_id', empresaId)),
  ])
  // Sobrantes ya confirmados cuya liquidación se corrigió después (la reabrió
  // alguien que no ve Nómina): se avisa en el renglón para revisarlo antes de pagar.
  const despSobrantes = (pendientes || []).filter(x => x.origen === 'sobrante' && x.despacho_id).map(x => x.despacho_id)
  const difActual = {}
  if (despSobrantes.length) {
    const { data: dets } = await supabase.from('liquidaciones_detalle').select('despacho_id, diferencia').in('despacho_id', despSobrantes).eq('empresa_id', empresaId)
    ;(dets || []).forEach(d => { difActual[d.despacho_id] = Math.round(Number(d.diferencia) || 0) })
  }
  const plata = (n) => '$' + Math.round(Math.abs(n)).toLocaleString('es-CO')
  const porEmpleado = {}
  ;(pendientes || []).forEach(x => {
    const emp = x.empleado_id || empleadoPorVendedor[x.vendedor_id]
    if (!emp) return
    let concepto = x.concepto || (x.origen === 'propina' ? 'Propina de cliente' : 'Sobrante de ruta')
    const dif = x.origen === 'sobrante' && x.despacho_id ? difActual[x.despacho_id] : undefined
    if (dif !== undefined && Math.abs(dif - Number(x.valor)) >= 1) {
      concepto += ` · OJO: la liquidación se corrigió y ahora ${dif === 0 ? 'cuadra exacto' : `da ${dif > 0 ? 'sobrante' : 'faltante'} de ${plata(dif)}`}; revíselo antes de pagar`
    }
    ;(porEmpleado[emp] ||= []).push({ id: x.id, concepto, fecha: x.fecha, valor: Number(x.valor) || 0 })
  })
  const ya = new Set((decididos || []).map(x => x.despacho_id))
  const sinDecidir = (sobrantes || []).filter(s => s.despacho_id && !ya.has(s.despacho_id) && Number(s.diferencia) >= 1)
  const rutaDe = {}
  if (sinDecidir.length) {
    const { data: desp } = await supabase.from('despachos_encab').select('id, rutas(nombre)').in('id', sinDecidir.map(s => s.despacho_id)).eq('empresa_id', empresaId)
    ;(desp || []).forEach(x => { rutaDe[x.id] = x.rutas?.nombre || '' })
  }
  const porConfirmar = sinDecidir.map(s => ({ despachoId: s.despacho_id, vendedorId: s.vendedor_id, empleadoId: empleadoPorVendedor[s.vendedor_id], fecha: s.fecha, valor: Math.round(Number(s.diferencia)), ruta: rutaDe[s.despacho_id] || '' }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
  return { porEmpleado, porConfirmar }
}

const comisionDeTramo = (pctMeta, utilidad, tramos) => {
  const t = (tramos || []).find(r => pctMeta >= r.meta_pct_min && (r.meta_pct_max == null || pctMeta <= r.meta_pct_max))
  return t ? utilidad * (t.comision_pct / 100) : 0
}

// Comisión del mes por ruta según los tramos de Finanzas → Metas.
export async function cargarComisionPorRuta(mes) {
  const { inicio, fin } = rangoMes(mes)
  const empresaId = getEmpresaId()
  const [{ data: tramos }, { data: rutas }, { data: metas }, { data: despachos }, { data: liq }, { data: gastos }] = await Promise.all([
    supabase.from('config_comisiones').select('*').eq('empresa_id', empresaId).order('meta_pct_min'),
    supabase.from('rutas').select('id').eq('estado', true).eq('empresa_id', empresaId),
    supabase.from('metas_ventas').select('*').eq('mes', mes).not('ruta_id', 'is', null).eq('empresa_id', empresaId),
    paginado(() => supabase.from('despachos_encab').select('id, ruta_id').gte('fecha', inicio).lte('fecha', fin).eq('empresa_id', empresaId)),
    paginado(() => supabase.from('liquidaciones').select('despacho_id, efectivo_esperado').gte('fecha', inicio).lte('fecha', fin).eq('empresa_id', empresaId)),
    paginado(() => supabase.from('liquidaciones_gastos').select('despacho_id, valor, categoria, vehiculo_id, ruta_id').is('sku', null).eq('de_empresa', false).gte('fecha', inicio).lte('fecha', fin).eq('empresa_id', empresaId)),
  ])
  const rutaDe = Object.fromEntries((despachos || []).map(d => [d.id, d.ruta_id]))
  const venta = {}, gasto = {}
  ;(await conObsequiosRestados(liq, { desde: inicio, hasta: fin, empresaId })).forEach(l => { const r = rutaDe[l.despacho_id]; if (r) venta[r] = (venta[r] || 0) + (l.efectivo_esperado || 0) })
  // Lo pagado por cuenta de la otra empresa del grupo no le resta a la ruta. El gasto
  // de un carro le resta a la ruta de ese carro, no a la que lo pagó.
  ;(gastos || []).filter(g => !/^por cuenta de otra empresa$/i.test(String(g.categoria || '').trim())).forEach(g => { const r = g.vehiculo_id ? g.ruta_id : rutaDe[g.despacho_id]; if (r) gasto[r] = (gasto[r] || 0) + (g.valor || 0) })
  const meta = Object.fromEntries((metas || []).map(m => [m.ruta_id, m.meta]))
  return Object.fromEntries((rutas || []).map(r => {
    const v = venta[r.id] || 0, m = meta[r.id] || 0
    return [r.id, comisionDeTramo(m > 0 ? v / m * 100 : 0, v - (gasto[r.id] || 0), tramos)]
  }))
}

// Préstamos con su saldo y cuotas pagadas.
export async function cargarPrestamos() {
  const empresaId = getEmpresaId()
  const [{ data: prestamos }, { data: abonos }] = await Promise.all([
    supabase.from('nomina_prestamos').select('*').eq('empresa_id', empresaId).order('fecha', { ascending: false }),
    supabase.from('nomina_prestamos_abonos').select('*').eq('empresa_id', empresaId).order('fecha'),
  ])
  return (prestamos || []).map(p => {
    const suyos = (abonos || []).filter(a => a.prestamo_id === p.id)
    const pagado = suyos.reduce((s, a) => s + Number(a.valor), 0)
    return { ...p, abonos: suyos, pagado, saldo: Math.max(0, Number(p.monto) - pagado), cuotasPagadas: suyos.filter(a => a.origen === 'nomina').length }
  })
}

// Novedades sin quincena (registradas antes del pago quincenal) van a la segunda.
export const quincenaDe = (n) => n.quincena || 2

// Descuentos de la operación que no se cobraron en su quincena y pasan a otra
// (nomina_aplazados). La clave identifica el descuento original.
export const claveDescuento = (x) => `${x.concepto}|${x.fecha}|${Math.round(Number(x.valor) || 0)}`
export const siguienteQuincena = (mes, q) => {
  if (q === 1) return { mes, q: 2 }
  const [y, m] = mes.split('-').map(Number)
  return { mes: m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`, q: 1 }
}
export const anteriorQuincena = (mes, q) => {
  if (q === 2) return { mes, q: 1 }
  const [y, m] = mes.split('-').map(Number)
  return { mes: m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`, q: 2 }
}
// Préstamos cuya cuota se pasó a esta quincena al pagar la anterior (queda
// anotado en ese pago; si el pago se anula, deja de contar).
export async function cargarPrestamosPasados(mes, q) {
  const a = anteriorQuincena(mes, q)
  const { data } = await supabase.from('nomina_pagos').select('detalle').eq('empresa_id', getEmpresaId()).eq('periodo', a.mes).eq('quincena', a.q)
  return new Set((data || []).flatMap(x => x.detalle?.prestamos_pasados || []).map(x => x.prestamo_id))
}
const llaveQ = (mes, q) => `${mes}-${q}`
export const nombreQCorto = (mes, q) => `${q === 1 ? '1.ª' : '2.ª'} quincena de ${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'][Number(mes.slice(5, 7)) - 1]}`
// Los que salen de esta quincena y los que todavía no se han cobrado.
export async function cargarAplazados(mes, q) {
  const { data } = await supabase.from('nomina_aplazados').select('*').eq('empresa_id', getEmpresaId())
    .or(`nomina_pago_id.is.null,and(de_periodo.eq.${mes},de_quincena.eq.${q})`).order('fecha')
  return data || []
}

// Liquidación de un empleado en una quincena. Las comisiones y las cuotas de
// préstamos van en la segunda quincena (fin de mes).
export function liquidar(e, { mes, q, p, novedades, automaticos, comisionPorRuta, vendedores, prestamos, cuotasEditadas, incapacidades = [], aFavor = {}, aplazados = [], primas = {}, prestamosPasados = new Set() }) {
  const dias = diasQuincena(e, mes, q)
  const salarioMes = Number(e.salario_base) || 0
  const { desde, hasta } = rangoQuincena(mes, q, e)
  // Los días de incapacidad salen del salario y se pagan aparte, según su tipo.
  let libres = dias
  const tramos = incapacidades
    .filter(i => i.empleado_id === e.id && !i.anulada && i.desde <= hasta && i.hasta >= desde)
    .sort((a, b) => a.desde.localeCompare(b.desde))
    .map(i => {
      const c = calcularIncapacidad(i, { desde, hasta, previos: diasPrevios(i, incapacidades), salarioMes, p, max: libres })
      libres -= c.dias
      return { ...c, id: i.id, tipo: i.tipo }
    })
    .filter(t => t.dias > 0)
  const diasIncapacidad = dias - libres
  const incapacidad = tramos.reduce((s, t) => s + t.valor, 0)
  const recobro = tramos.reduce((s, t) => s + t.recobro, 0)
  const salario = Math.round(salarioMes / 30 * libres)
  const auxilio = conAuxilio(e, salarioMes, p) ? Math.round(p.auxilio_transporte / 30 * libres) : 0
  const suyas = novedades.filter(n => n.empleado_id === e.id && quincenaDe(n) === q)
  const horas = suyas.filter(n => n.tipo === 'horas')
  const bonos = suyas.filter(n => n.tipo === 'bonificacion')
  const vendedor = vendedores.find(v => v.id === e.vendedor_id)
  const comision = q === 2 && vendedor?.ruta_id ? Math.round(comisionPorRuta[vendedor.ruta_id] || 0) : 0
  const valorHoras = horas.reduce((s, n) => s + Number(n.valor), 0)
  const bonosSalariales = bonos.filter(n => n.salarial).reduce((s, n) => s + Number(n.valor), 0)
  const base = salario + incapacidad + valorHoras + comision + bonosSalariales
  const salud = conSeguridad(e) ? Math.round(base * p.salud_empleado / 100) : 0
  const pension = conSeguridad(e) ? Math.round(base * p.pension_empleado / 100) : 0
  // Descuentos de la operación dentro del periodo de este empleado (las
  // transferencias vencidas entran en cualquier quincena).
  // Los que se pasaron a otra quincena no se cobran aquí (se descuentan tantos
  // como se pasaron con la misma clave).
  const suyos = aplazados.filter(a => a.empleado_id === e.id)
  const salen = suyos.filter(a => a.de_periodo === mes && a.de_quincena === q)
  const quedan = {}
  salen.forEach(a => { quedan[a.clave] = (quedan[a.clave] || 0) + 1 })
  const auto = { detalle: (automaticos[e.id]?.detalle || []).filter(x => x.transferenciaId || x.cargoId || (x.fecha >= desde && x.fecha <= hasta))
    .filter(x => { if (x.transferenciaId || x.cargoId) return true; const k = claveDescuento(x); if (quedan[k] > 0) { quedan[k]--; return false } return true }) }
  // Los que vienen de una quincena anterior y no se han cobrado.
  const entran = suyos.filter(a => !a.nomina_pago_id && llaveQ(a.a_periodo, a.a_quincena) <= llaveQ(mes, q) && llaveQ(a.de_periodo, a.de_quincena) < llaveQ(mes, q))
  // Pasados de esta quincena a una posterior que todavía no se han cobrado.
  const pasados = suyos.filter(a => !a.nomina_pago_id && llaveQ(a.de_periodo, a.de_quincena) <= llaveQ(mes, q) && llaveQ(a.a_periodo, a.a_quincena) > llaveQ(mes, q))
  const { fin } = rangoMes(mes)
  // Las cuotas van en la segunda quincena; en la primera se pueden cobrar si se
  // escribe el valor (y la segunda ya no la vuelve a cobrar ese mes). La cuota
  // que se pasó desde la quincena anterior sale sola en esta.
  const prest = prestamos
    .filter(x => x.empleado_id === e.id && x.estado === 'activo' && x.saldo > 0 && x.fecha <= (q === 2 ? fin : hasta) && !x.abonos.some(a => a.origen === 'nomina' && a.periodo === mes))
    .map(x => {
      const sugerida = q === 2 || prestamosPasados.has(x.id) ? Math.min(Number(x.valor_cuota), x.saldo) : 0
      const ed = cuotasEditadas?.[x.id]
      // Casilla vacía = no se cobra: es lo que se ve en pantalla ($0).
      const cuota = ed === undefined ? sugerida : Math.min(Math.max(0, parseFloat(ed) || 0), x.saldo)
      return { ...x, cuota, sugerida, numeroCuota: x.cuotasPagadas + 1 }
    })

  const devengos = [{ concepto: libres < 15 ? `Salario (${libres} días)` : 'Salario', valor: salario }]
  tramos.forEach(t => devengos.push({ concepto: `${TIPOS_INCAPACIDAD[t.tipo].nombre} (${t.dias} ${t.dias === 1 ? 'día' : 'días'})`, valor: t.valor }))
  if (auxilio) devengos.push({ concepto: 'Auxilio de transporte', valor: auxilio })
  if (comision) devengos.push({ concepto: 'Comisión del mes', valor: comision })
  horas.forEach(n => devengos.push({ concepto: n.concepto, valor: Number(n.valor) }))
  bonos.forEach(n => devengos.push({ concepto: `${n.concepto}${n.salarial ? ' (salarial)' : ''}`, valor: Number(n.valor) }))
  // Propinas y sobrantes confirmados: se pagan con la nómina, sin aportes ni
  // costo laboral (la plata ya había entrado a la cuenta).
  const favor = aFavor[e.id] || []
  favor.forEach(x => devengos.push({ concepto: `${x.concepto} (${x.fecha})`, valor: x.valor, aFavorId: x.id }))
  const totalAFavor = favor.reduce((s, x) => s + x.valor, 0)
  // Prima de servicios incluida en esta nómina: no es salario (sin salud ni pensión).
  const primasAqui = (primas[e.id] || []).filter(x => x.valor > 0)
  primasAqui.forEach(x => devengos.push({ concepto: `Prima de servicios · ${x.etiqueta}`, valor: x.valor, prima: x }))
  const totalPrima = primasAqui.reduce((s, x) => s + x.valor, 0)
  const deducciones = conSeguridad(e) ? [
    { concepto: `Salud (${p.salud_empleado}%)`, valor: salud, aporte: true },
    { concepto: `Pensión (${p.pension_empleado}%)`, valor: pension, aporte: true },
  ] : []
  auto.detalle.forEach(d => deducciones.push({ concepto: `${d.concepto} (${d.fecha})`, valor: d.valor, transferenciaId: d.transferenciaId, cargoId: d.cargoId, original: d.transferenciaId || d.cargoId ? null : { concepto: d.concepto, fecha: d.fecha, valor: d.valor } }))
  entran.forEach(a => deducciones.push({ concepto: `${a.concepto} (${a.fecha}) · viene de la ${nombreQCorto(a.de_periodo, a.de_quincena)}`, valor: Number(a.valor), aplazadoId: a.id }))
  prest.filter(x => x.cuota > 0).forEach(x => deducciones.push({ concepto: `Cuota préstamo ${x.numeroCuota} de ${x.num_cuotas}${x.concepto ? ` · ${x.concepto}` : ''}`, valor: x.cuota, prestamoId: x.id }))
  suyas.filter(n => n.tipo === 'descuento').forEach(n => deducciones.push({ concepto: n.concepto, valor: Number(n.valor) }))
  const totalDevengado = devengos.reduce((s, d) => s + d.valor, 0)
  const totalDeducciones = deducciones.reduce((s, d) => s + d.valor, 0)
  return {
    desde, hasta, dias, diasIncapacidad, incapacidad, recobro, tramos, pasados, salario, auxilio, comision, horas: valorHoras, salud, pension, prestamos: prest, devengos, deducciones,
    bonificaciones: bonos.reduce((s, n) => s + Number(n.valor), 0), aFavor: totalAFavor, prima: totalPrima, primas: primasAqui,
    otrosDescuentos: totalDeducciones - salud - pension,
    totalDevengado, totalDeducciones, neto: totalDevengado - totalDeducciones,
  }
}

export { rangoQuincena }
export function rangoTodos(empleados, mes, q) {
  const rs = (empleados.length ? empleados : [{}]).map(e => rangoQuincena(mes, q, e))
  return { desde: rs.map(r => r.desde).sort()[0], hasta: rs.map(r => r.hasta).sort().pop() }
}

// Agrupa conceptos repetidos de la nómina (descuadres, préstamos, productos,
// transferencias, propinas…) en una línea con el total; el detalle se abre aparte.
// Devuelve [{ grupo, valor, items }]; un grupo con un solo concepto queda tal cual.
const GRUPOS_NOMINA = [
  [/^Descuadre/i, 'Descuadres de liquidación'],
  [/^(Préstamo|Cuota préstamo|Anticipo)/i, 'Préstamos y anticipos'],
  [/^(Productos|Consumo propio)/i, 'Productos y consumos'],
  [/^Transferencia no recibida/i, 'Transferencias no recibidas'],
  [/^(Faltante|Cargo|Crédito vencido)/i, 'Cargos al empleado'],
  [/^(Propina|Sobrante)/i, 'Propinas y sobrantes'],
]
export function agruparConceptos(lista = []) {
  const out = [], porGrupo = {}
  lista.forEach(x => {
    const nombre = (GRUPOS_NOMINA.find(([re]) => re.test(String(x.concepto || ''))) || [])[1] || (x.cargoId ? 'Cargos al empleado' : null)
    if (!nombre) { out.push({ grupo: null, valor: Number(x.valor) || 0, items: [x] }); return }
    if (!porGrupo[nombre]) { porGrupo[nombre] = { grupo: nombre, valor: 0, items: [] }; out.push(porGrupo[nombre]) }
    porGrupo[nombre].valor += Number(x.valor) || 0
    porGrupo[nombre].items.push(x)
  })
  return out.map(g => g.items.length > 1 ? g : { grupo: null, valor: g.valor, items: g.items })
}

// Prima de servicios para pagar dentro de la nómina: el semestre de la quincena
// y el anterior (si quedó saldo). Trae lo abonado y el promedio de lo variable.
export async function cargarPrimas(mes) {
  const empresaId = getEmpresaId()
  const año = Number(mes.slice(0, 4)), sem = Number(mes.slice(5, 7)) <= 6 ? 1 : 2
  const semestres = [sem === 1 ? [año - 1, 2] : [año, 1], [año, sem]]
  return Promise.all(semestres.map(async ([a, s]) => {
    const { ini, fin } = semestrePrima(a, s)
    const [{ data: abonos }, { data: pagos }, { data: ajustes }] = await Promise.all([
      supabase.from('nomina_primas').select('empleado_id, valor, dias, base_mensual, fecha, created_at').eq('empresa_id', empresaId).eq('anio', a).eq('semestre', s).eq('anulado', false).order('fecha').order('created_at'),
      supabase.from('nomina_pagos').select('empleado_id, periodo, comision, horas_extra').eq('empresa_id', empresaId).gte('periodo', ini.slice(0, 7)).lte('periodo', fin.slice(0, 7)),
      supabase.from('nomina_primas_ajustes').select('empleado_id, base_mensual, dias').eq('empresa_id', empresaId).eq('anio', a).eq('semestre', s),
    ])
    const variable = {}
    ;(pagos || []).forEach(x => { const v = (variable[x.empleado_id] = variable[x.empleado_id] || { total: 0, meses: new Set() }); v.total += Number(x.comision || 0) + Number(x.horas_extra || 0); v.meses.add(x.periodo) })
    return { anio: a, semestre: s, ini, fin, etiqueta: `${s === 1 ? 'primer' : 'segundo'} semestre ${a}`, abonos: abonos || [], variable, ajustes: Object.fromEntries((ajustes || []).map(x => [x.empleado_id, x])) }
  }))
}
// Total, abonado y saldo de la prima de un empleado en un semestre (como en Primas).
export function saldoPrima(e, p, sem) {
  if (!tienePrima(e, sem.fin)) return null
  const v = sem.variable[e.id]
  const calc = primaDe(e, p, v?.meses.size ? v.total / v.meses.size : 0, sem.ini, sem.fin)
  const abonos = sem.abonos.filter(x => x.empleado_id === e.id)
  const ultimo = abonos[abonos.length - 1]
  // Base y días corregidos en Primas mandan sobre el último abono y el cálculo.
  const g = sem.ajustes?.[e.id]
  const dias = g?.dias != null ? Number(g.dias) : ultimo ? Number(ultimo.dias) : calc.dias
  const base = g?.base_mensual != null ? Number(g.base_mensual) : ultimo ? Number(ultimo.base_mensual) : calc.baseMes
  const total = Math.round(base * dias / 360)
  const abonado = abonos.reduce((s, x) => s + Number(x.valor || 0), 0)
  return { total, abonado, saldo: Math.max(0, total - abonado), dias, base, desde: calc.desde }
}
