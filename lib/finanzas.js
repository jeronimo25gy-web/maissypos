'use client'
import { supabase } from './supabase'
import { getEmpresaId } from './empresa'
import { obtenerFechaActual } from './supabase-helpers'
import { cargarPorPagar } from './por-pagar'
import { cargarCostos, costoVariable, esBaseTela } from './costos'
import { cargarCostosDistri } from './costos-distri'
import { cargarParametros, provisionDePago, obligaciones, cargarAdelantos } from './nomina'
import { cargarObligaciones, cuotasEnRango, mesDeCuota } from './obligaciones'
import { cargarProgramados, programadosProximos } from './gastos'
import { paginado } from './paginar'
import { obsequiosEnNegativo } from './ventas-helpers'
import { primaPendiente } from './salidas'
import { esDiaDeOperacion, diasDeOperacion, ritmoDelMes } from './rutas-dias'

// Finanzas de una empresa: resultado del mes (con el costo de lo vendido, no
// las compras), caja y bancos, flujo y lo que viene, y metas por ruta.

const PRESTAMO = 'prestamo al vendedor'
// Lo que la ruta pagó por la otra empresa del grupo: no es gasto de esta empresa.
const OTRA_EMPRESA = 'por cuenta de otra empresa'
const normal = (t) => (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
export const rango = (mes) => { const [y, m] = mes.split('-').map(Number); const ult = new Date(y, m, 0).getDate(); return { desde: `${mes}-01`, hasta: `${mes}-${String(ult).padStart(2, '0')}`, dias: ult } }
export const mesAnterior = (mes) => { const [y, m] = mes.split('-').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
const sumar = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }

export async function cargarEmpresa() {
  const { data } = await supabase.from('empresas').select('id, nombre, logo_url, modelos').eq('id', getEmpresaId()).maybeSingle()
  return data
}

// Venta, costo y margen de cada canal: rutas, puntos de venta y mostrador. Un
// canal que casi no deja margen (arepas o pan al costo en el mostrador) no
// baja el margen de los demás.
const CANALES = [['ruta', 'Rutas'], ['punto_venta', 'Puntos de venta'], ['mostrador', 'Mostrador']]
export function porCanal(filas) {
  const filaDe = (r) => {
    const ventas = r.ventas - r.obsequios - r.descuentos, margen = ventas - r.mercancia
    return { id: r.id, nombre: r.nombre, ventas, costo: r.mercancia, margen, pct: ventas ? margen / ventas * 100 : null, gastos: r.gastos, vendedor: r.vendedor || 0, reparto: r.repartir, otros: r.perdidas, obsequios: r.obsequios, descuentos: r.descuentos, sinCosto: r.sinCosto, deja: r.deja, det: r.det }
  }
  return CANALES.map(([tipo, nombre]) => {
    const detalle = filas.filter(r => (r.tipo === 'punto_venta' || r.tipo === 'mostrador' ? r.tipo : 'ruta') === tipo && r.ventas > 0).map(filaDe)
    const s = (k) => detalle.reduce((t, r) => t + Number(r[k] || 0), 0)
    const ventas = s('ventas'), margen = s('margen')
    return { tipo, nombre, ventas, costo: s('costo'), margen, pct: ventas ? margen / ventas * 100 : null, reparto: s('reparto'), otros: s('otros'), deja: s('deja'), sinCosto: s('sinCosto'), detalle }
  }).filter(c => c.detalle.length)
}

// Los demás meses con ventas para ver la evolución: los últimos seis hasta hoy, o
// los seis que terminan en el mes consultado si es más antiguo.
export async function cargarHistoriaCanales(mes, empresa, cuantos = 6) {
  const { data } = await supabase.from('liquidaciones').select('fecha').eq('empresa_id', empresa?.id || getEmpresaId()).order('fecha').limit(1)
  const primero = data?.[0]?.fecha?.slice(0, 7)
  if (!primero) return []
  const hasta = (fin) => { const l = [fin]; while (l.length < cuantos) l.unshift(mesAnterior(l[0])); return l }
  const recientes = hasta(obtenerFechaActual().slice(0, 7))
  const meses = (recientes.includes(mes) ? recientes : hasta(mes)).filter(x => x >= primero && x !== mes)
  return Promise.all(meses.map(async x => ({ mes: x, canales: porCanal((await cargarCostosDistri(x, empresa?.id)).filasRuta) })))
}

// Costo de lo vendido en el mes.
// Distri: unidades vendidas × última compra (lib/costos-distri).
// Arepas: unidades vendidas × costo variable de cada referencia (maíz,
// conservante, aceite y bolsa); la nómina y los servicios de planta van aparte
// para no contarlos dos veces.
async function costoVendido(mes, empresa, costos) {
  if (!(empresa?.modelos || []).includes('produccion')) {
    const d = await cargarCostosDistri(mes, empresa?.id)
    return { valor: d.filasRuta.reduce((s, r) => s + r.mercancia, 0), incompleto: d.sinCosto.length > 0, nota: 'Unidades vendidas por su última compra', canales: porCanal(d.filasRuta) }
  }
  const d = await (costos || cargarCostos(mes, empresa?.id))
  const { desde, hasta } = rango(mes)
  const empresaId = empresa?.id || getEmpresaId()
  const [{ data: liq }, { data: ventas }] = await Promise.all([
    paginado(() => supabase.from('liquidaciones').select('sku, vendido_neto').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('ventas_encab').select('ventas_detalle(sku, cantidad)').eq('empresa_id', empresaId).eq('estado', 'confirmada').gte('fecha', desde).lte('fecha', hasta)),
  ])
  const unidades = {}
  ;(liq || []).forEach(l => { unidades[l.sku] = (unidades[l.sku] || 0) + Number(l.vendido_neto || 0) })
  ;(ventas || []).forEach(v => (v.ventas_detalle || []).forEach(x => { unidades[x.sku] = (unidades[x.sku] || 0) + Number(x.cantidad || 0) }))
  let valor = 0, incompleto = false
  for (const p of d.refs) {
    const n = unidades[p.sku]
    if (!n) continue
    const c = costoVariable(d, p)
    if (c.incompleto) incompleto = true
    if (c.total != null) valor += n * c.total
  }
  return { valor, incompleto, nota: 'Maíz, conservante, aceite y bolsa de lo vendido' }
}

// Cambios por calidad (quien fabrica): cada arepa buena que se entregó por una
// mala. Si la mala se bota se pierde todo su costo; si va a reproceso se
// recupera la masa y se pierde solo la bolsa.
export async function cambiosCalidad(mes, empresaId = getEmpresaId(), costos) {
  const { desde, hasta } = rango(mes)
  const [d, { data }] = await Promise.all([
    costos || cargarCostos(mes, empresaId),
    supabase.from('novedades').select('sku, cantidad, destino').eq('empresa_id', empresaId).in('tipo', ['mano_a_mano', 'perdida_negocio']).not('anulado', 'is', true).gte('fecha', desde).lte('fecha', hasta),
  ])
  const r = { valor: 0, desecho: 0, reproceso: 0, undDesecho: 0, undReproceso: 0, incompleto: false }
  ;(data || []).forEach(n => {
    const p = d.refs.find(x => x.sku === n.sku)
    const c = p ? costoVariable(d, p) : null
    const reproceso = n.destino === 'reproceso'
    const unidad = reproceso ? c?.bolsa : c?.total
    const q = Number(n.cantidad || 0)
    if (unidad == null) { r.incompleto = true; return }
    if (reproceso) { r.reproceso += q * unidad; r.undReproceso += q } else { r.desecho += q * unidad; r.undDesecho += q }
  })
  r.valor = r.desecho + r.reproceso
  return r
}

// Costo de una unidad que se cambia: completo si se bota, solo la bolsa si va a reproceso.
export function costoCambio(d, sku, destino) {
  const p = d?.refs.find(x => x.sku === sku)
  const c = p ? costoVariable(d, p) : null
  return destino === 'reproceso' ? c?.bolsa ?? null : c?.total ?? null
}

// Diferencias de inventario: lo que se ajustó al contar (faltantes y
// sobrantes aprobados en Ajustes de inventario, y los ajustes de arranque),
// al costo. No mueve caja: muestra cuánto se pierde o aparece en bodega.
// Lo que se le cargó a un empleado (cargos_empleado) lo recupera la empresa
// en nómina, así que resta de la pérdida.
export async function diferenciasInventario(mes, empresaId = getEmpresaId(), costos) {
  const { desde, hasta } = rango(mes)
  const [{ data: movs }, { data: prods }, d, { data: cargos }] = await Promise.all([
    paginado(() => supabase.from('inventario_mov').select('sku, cantidad, tipo_movimiento, fecha, referencia').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)
      .or('referencia.ilike.Ajuste por conteo%,referencia.ilike.Ajuste de arranque%,referencia.ilike.Ajuste de inventario%')),
    supabase.from('productos').select('sku, nombre, costo_compra').eq('empresa_id', empresaId),
    costos || Promise.resolve(null),
    supabase.from('cargos_empleado').select('valor, fecha, concepto, empleados(nombre)').eq('empresa_id', empresaId).eq('origen', 'faltante_inventario').neq('estado', 'anulado').gte('fecha', desde).lte('fecha', hasta),
  ])
  const costoDe = (sku) => {
    const p = d?.refs?.find(x => x.sku === sku)
    const c = p ? costoVariable(d, p)?.total : null
    if (c != null) return c
    const n = Number((prods || []).find(x => x.sku === sku)?.costo_compra || 0)
    return n || null
  }
  // filas: el detalle de cada ajuste, para el reporte de pérdidas.
  const r = { faltante: 0, sobrante: 0, recuperado: 0, valor: 0, incompleto: false, filas: [], cargos: [] }
  ;(movs || []).forEach(m => {
    const c = costoDe(m.sku)
    const signo = m.tipo_movimiento === 'salida' ? -1 : 1
    r.filas.push({ fecha: m.fecha, sku: m.sku, nombre: (prods || []).find(x => x.sku === m.sku)?.nombre || m.sku, cantidad: signo * Number(m.cantidad || 0), costo: c, valor: c == null ? null : signo * Number(m.cantidad || 0) * c, referencia: m.referencia || '' })
    if (c == null) { r.incompleto = true; return }
    const v = Number(m.cantidad || 0) * c
    if (m.tipo_movimiento === 'salida') r.faltante += v; else r.sobrante += v
  })
  r.filas.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''))
  r.cargos = (cargos || []).map(c => ({ fecha: c.fecha, empleado: c.empleados?.nombre || '', concepto: c.concepto, valor: Number(c.valor) || 0 })).sort((a, b) => a.fecha.localeCompare(b.fecha))
  r.recuperado = r.cargos.reduce((s, c) => s + c.valor, 0)
  r.valor = r.faltante - r.sobrante - r.recuperado
  return r
}

export async function cargarResultado(mes, empresa) {
  const empresaId = empresa?.id || getEmpresaId()
  const { desde, hasta } = rango(mes)
  const produce = (empresa?.modelos || []).includes('produccion')
  const costos = produce ? cargarCostos(mes, empresaId) : null
  const [{ data: liq }, { data: ventas }, { data: gRuta }, { data: gAdm }, { data: cats }, { data: pagos }, cv, { data: pagosObl }, obsequiosNeg, { data: descRuta }] = await Promise.all([
    paginado(() => supabase.from('liquidaciones').select('efectivo_esperado').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('ventas_encab').select('total').eq('empresa_id', empresaId).eq('estado', 'confirmada').gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('liquidaciones_gastos').select('categoria, valor, de_empresa').eq('empresa_id', empresaId).is('sku', null).gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('gastos_admin').select('categoria, valor').eq('empresa_id', empresaId).eq('anulado', false).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('categorias_gasto').select('nombre, tipo_costo').eq('empresa_id', empresaId).eq('tipo', 'admin'),
    supabase.from('nomina_pagos').select('empleado_id, salario_base, comision, total_bonificaciones, auxilio_transporte, horas_extra, incapacidad, incapacidad_recobro, fecha_pago').eq('empresa_id', empresaId).eq('periodo', mes),
    costoVendido(mes, empresa, costos).catch(() => ({ valor: 0, incompleto: true, nota: 'No se pudo calcular' })),
    paginado(() => supabase.from('obligaciones_pagos').select('fecha, periodo, notas, intereses, capital').eq('empresa_id', empresaId)),
    // Obsequios y descuentos de ruta: salen dentro de lo "vendido" de la
    // liquidación pero no se cobran, así que no son venta.
    obsequiosEnNegativo({ desde, hasta, empresaId }).catch(() => []),
    paginado(() => supabase.from('liquidaciones_descuentos').select('valor').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
  ])
  const cambios = produce ? await cambiosCalidad(mes, empresaId, costos).catch(() => ({ valor: 0, incompleto: true })) : null
  const inventario = await diferenciasInventario(mes, empresaId, costos).catch(() => ({ faltante: 0, sobrante: 0, valor: 0, incompleto: true }))
  const porCat = (lista) => {
    const m = {}
    ;(lista || []).forEach(g => { const k = g.categoria || 'Otro'; m[k] = (m[k] || 0) + Number(g.valor || 0) })
    return Object.entries(m).sort((a, b) => b[1] - a[1])
  }
  const obsequiosRuta = -(obsequiosNeg || []).reduce((s, o) => s + Number(o.efectivo_esperado || 0), 0)
  const descuentosRuta = (descRuta || []).reduce((s, d) => s + Number(d.valor || 0), 0)
  const rutas = (liq || []).reduce((s, l) => s + Number(l.efectivo_esperado || 0), 0) - obsequiosRuta - descuentosRuta
  const mostrador = (ventas || []).reduce((s, v) => s + Number(v.total || 0), 0)
  const gastosRuta = porCat((gRuta || []).filter(g => !g.de_empresa && normal(g.categoria) !== PRESTAMO && normal(g.categoria) !== OTRA_EMPRESA))
  const tipoCat = Object.fromEntries((cats || []).map(c => [c.nombre, c.tipo_costo]))
  // Lo que una ruta pagó por la empresa (centro de distribución, planta) va con los gastos de la empresa.
  const gEmpresa = [...(gAdm || []), ...(gRuta || []).filter(g => g.de_empresa && normal(g.categoria) !== OTRA_EMPRESA)]
  const planta = porCat(gEmpresa.filter(g => tipoCat[g.categoria] === 'cif'))
  const admin = porCat(gEmpresa.filter(g => tipoCat[g.categoria] !== 'cif'))
  // La nómina es del mes de su quincena, no del día en que se pagó (la segunda
  // de noviembre pagada en diciembre es gasto de noviembre).
  // Nómina pagada más la provisión de aportes del empleador y prestaciones sociales.
  const nominaPagada = (pagos || []).reduce((s, p) => s + Number(p.salario_base || 0) + Number(p.comision || 0) + Number(p.total_bonificaciones || 0) + Number(p.auxilio_transporte || 0) + Number(p.horas_extra || 0), 0)
  let prestaciones = 0
  if ((pagos || []).length) {
    const [parametros, { data: emps }] = await Promise.all([cargarParametros(empresaId), supabase.from('empleados').select('id, salario_base, riesgo_arl, con_seguridad_social, con_prestaciones').eq('empresa_id', empresaId)])
    const emp = Object.fromEntries((emps || []).map(e => [e.id, e]))
    prestaciones = Math.round((pagos || []).reduce((s, p) => s + provisionDePago(p, emp[p.empleado_id], parametros), 0))
  }
  // Lo que devuelve la EPS o ARL no es gasto de la empresa.
  const incapacidadPropia = (pagos || []).reduce((s, p) => s + Number(p.incapacidad || 0) - Number(p.incapacidad_recobro || 0), 0)
  const nomina = nominaPagada + incapacidadPropia + prestaciones
  // De las obligaciones solo los intereses son gasto; el capital baja la deuda.
  // Los intereses son del mes de la cuota (una cuota de noviembre pagada en
  // diciembre es gasto de noviembre); el capital, del mes en que salió la plata.
  const financieros = (pagosObl || []).filter(p => mesDeCuota(p) === desde.slice(0, 7)).reduce((s, p) => s + Number(p.intereses || 0), 0)
  const capitalObligaciones = (pagosObl || []).filter(p => p.fecha >= desde && p.fecha <= hasta).reduce((s, p) => s + Number(p.capital || 0), 0)
  const suma = (l) => l.reduce((s, [, v]) => s + v, 0)
  const ventasTotal = rutas + mostrador
  const resultado = ventasTotal - cv.valor - (cambios?.valor || 0) - (inventario?.valor || 0) - suma(gastosRuta) - nomina - suma(planta) - suma(admin) - financieros
  const comisiones = (pagos || []).reduce((s, p) => s + Number(p.comision || 0), 0)
  return { rutas, obsequiosRuta, descuentosRuta, capitalObligaciones, mostrador, ventas: ventasTotal, costo: cv, cambios, inventario, gastosRuta, planta, admin, nomina, nominaPagada, prestaciones, comisiones, financieros, nominaPagos: (pagos || []).length, resultado }
}

export async function cargarCaja(mes, empresaId = getEmpresaId()) {
  const { desde, hasta } = rango(mes)
  const [{ data: cuentas }, { data: movs }, { data: porVerif }] = await Promise.all([
    supabase.from('cuentas').select('id, nombre, tipo, saldo_inicial, banco, responsable_empleado_id').eq('empresa_id', empresaId).eq('estado', true).order('tipo').order('nombre'),
    paginado(() => supabase.from('movimientos_tesoreria').select('id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, created_at').eq('empresa_id', empresaId).order('fecha', { ascending: false }).order('created_at', { ascending: false })),
    supabase.from('transferencias_ruta').select('valor, fecha_limite').eq('empresa_id', empresaId).eq('estado', 'por_verificar'),
  ])
  const lista = (cuentas || []).map(c => {
    const propios = (movs || []).filter(m => m.cuenta_id === c.id)
    const saldo = Number(c.saldo_inicial || 0) + propios.reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0)
    const saldoCierre = Number(c.saldo_inicial || 0) + propios.filter(m => m.fecha <= hasta).reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0)
    return { ...c, saldo, saldoCierre, ultimo: propios[0] || null }
  })
  return {
    cuentas: lista,
    cierre: hasta < obtenerFechaActual() ? hasta : null, // mes ya terminado: se muestra también el saldo de ese día
    total: lista.reduce((s, c) => s + c.saldo, 0),
    efectivo: lista.filter(c => c.tipo === 'efectivo').reduce((s, c) => s + c.saldo, 0),
    bancos: lista.filter(c => c.tipo !== 'efectivo').reduce((s, c) => s + c.saldo, 0),
    movimientosMes: (movs || []).filter(m => m.fecha >= desde && m.fecha <= hasta),
    sinCuenta: (movs || []).filter(m => !m.cuenta_id),
    porVerificar: { n: (porVerif || []).length, valor: (porVerif || []).reduce((s, t) => s + Number(t.valor || 0), 0) },
  }
}

// Traslado entre cuentas: sale de una y entra a la otra el mismo día; no
// es gasto ni venta (referencia_tipo 'traslado').
export async function moverPlata({ origen, destino, monto, fecha, usuario, nombreOrigen, nombreDestino }) {
  const empresaId = getEmpresaId()
  const id = crypto.randomUUID()
  const { error } = await supabase.from('movimientos_tesoreria').insert([
    { empresa_id: empresaId, cuenta_id: origen, fecha, tipo: 'salida', monto, concepto: `Traslado a ${nombreDestino}${usuario ? ' · ' + usuario : ''}`, referencia_tipo: 'traslado', referencia_id: id },
    { empresa_id: empresaId, cuenta_id: destino, fecha, tipo: 'entrada', monto, concepto: `Traslado de ${nombreOrigen}${usuario ? ' · ' + usuario : ''}`, referencia_tipo: 'traslado', referencia_id: id },
  ])
  if (error) throw new Error(error.message)
}

// Flujo: entra y sale por semana del mes (sin traslados) y lo que viene en 30 días.
export async function cargarFlujo(mes, caja, empresaId = getEmpresaId()) {
  const hoy = obtenerFechaActual()
  const { desde, dias } = rango(mes)
  const semanas = []
  for (let ini = 1; ini <= dias; ini += 7) semanas.push({ desde: ini, hasta: Math.min(dias, ini + 6), entra: 0, sale: 0 })
  caja.movimientosMes.filter(m => m.referencia_tipo !== 'traslado').forEach(m => {
    const d = Number(m.fecha.slice(8, 10)), s = semanas.find(x => d >= x.desde && d <= x.hasta)
    if (s) s[m.tipo === 'entrada' ? 'entra' : 'sale'] += Number(m.monto || 0)
  })
  const hasta30 = sumar(hoy, 30)
  const [deudas, { data: creditos }, { data: pagosRecientes }, { data: emps }, parametros, programados, financieras] = await Promise.all([
    cargarPorPagar([empresaId], hoy).catch(() => []),
    supabase.from('cartera_fiados').select('saldo, fecha_pago').eq('empresa_id', empresaId).eq('estado', 'pendiente').gt('saldo', 0).gte('fecha_pago', hoy).lte('fecha_pago', hasta30),
    supabase.from('nomina_pagos').select('empleado_id, periodo, quincena').eq('empresa_id', empresaId).gte('periodo', mesAnterior(hoy.slice(0, 7))),
    supabase.from('empleados').select('id, salario_base, riesgo_arl, activo, con_auxilio, con_seguridad_social, con_prestaciones, inicio_q1, inicio_q2, fecha_inicio').eq('empresa_id', empresaId).eq('activo', true),
    cargarParametros(empresaId),
    cargarProgramados(empresaId).catch(() => []),
    cargarObligaciones(empresaId).catch(() => []),
  ])
  // Lo que tiene fecha: proveedores, nómina, obligaciones y gastos programados.
  // Lo vencido no se carga completo a hoy: se le busca el primer día en que la
  // caja lo cubre sin dejar corto ningún pago con fecha.
  const viene = []
  const conFecha = deudas.filter(d => d.vence && d.vence <= hasta30)
  conFecha.filter(d => d.vence >= hoy).forEach(d => viene.push({ fecha: d.vence, valor: -d.saldo, titulo: `Pago a ${d.nombre}`, detalle: 'Proveedor · Compras', proveedor: true }))
  const vencidos = conFecha.filter(d => d.vence < hoy).sort((a, b) => (a.delGrupo ? 1 : 0) - (b.delGrupo ? 1 : 0) || a.vence.localeCompare(b.vence))
  // Créditos de clientes: informativo. Su recaudo ya está en el promedio de cobros.
  const creditosVencen = { n: (creditos || []).length, valor: (creditos || []).reduce((s, c) => s + Number(c.saldo || 0), 0) }
  // Nómina y obligaciones laborales (quincenas sin pagar, seguridad social,
  // prima y cesantías) y gastos programados.
  const pagados = new Set((pagosRecientes || []).map(p => `${p.empleado_id}|${p.periodo}-${p.quincena}`))
  // Prima: lo que falta por empleado, con el mismo cálculo de Caja y Nómina › Primas.
  const primaFalta = {}
  for (const sem of [1, 2]) primaFalta[sem] = (emps || []).length ? (await primaPendiente(empresaId, emps, parametros, Number(hoy.slice(0, 4)), sem)).falta : 0
  // La seguridad social que se paga en un mes cubre el mes anterior.
  const { data: ss } = await supabase.from('nomina_seguridad_social').select('periodo').eq('empresa_id', empresaId).eq('anulado', false).gte('periodo', mesAnterior(hoy.slice(0, 7)))
  const ssPagada = new Set((ss || []).map(x => x.periodo))
  if ((emps || []).length) {
    const año = hoy.slice(0, 4), adelantos = await cargarAdelantos(empresaId)
    const deEsteAño = obligaciones(emps, parametros, hoy, hasta30, pagados, adelantos)
      .map(o => o.titulo === 'Prima de servicios' ? { ...o, valor: primaFalta[o.detalle === 'Primer semestre' ? 1 : 2] } : o)
    // El cálculo de Nómina llega al 31 de diciembre: lo de enero en adelante se
    // estima con los valores vigentes para que la proyección no quede sin nómina.
    const delSiguiente = hasta30.slice(0, 4) > año
      ? obligaciones(emps, parametros, `${Number(año) + 1}-01-01`, hasta30, pagados, adelantos).map(o => ({ ...o, detalle: `${o.detalle} · con valores de ${año}` })) : []
    ;[...deEsteAño, ...delSiguiente].filter(o => o.tipo !== 'nomina' || o.pendientes > 0)
      .filter(o => o.tipo !== 'pila' || !ssPagada.has(mesAnterior(o.fecha.slice(0, 7))))
      .filter(o => o.valor > 0)
      .forEach(o => viene.push({ fecha: o.fecha, valor: -o.valor, titulo: o.titulo, detalle: `${o.detalle} · Nómina`, estimado: true }))
  }
  programadosProximos(programados, hoy, hasta30).forEach(g => viene.push({ ...g, valor: -g.valor, gasto: true }))
  cuotasEnRango(financieras, hoy, hasta30).forEach(c => viene.push({ fecha: c.fecha, valor: -c.valor, titulo: `Cuota ${c.o.entidad}`, detalle: 'Obligaciones', estimado: true }))

  // Lo habitual, con la plata que de verdad entró y salió en las últimas cuatro
  // semanas. Lo que entra se reparte por día de la semana, sin domingos ni
  // festivos. Lo pagado a proveedores no incluye lo que se cruza con
  // liquidaciones, porque eso no sale de la caja.
  const hace28 = sumar(hoy, -28)
  const COBROS = ['liquidacion', 'transferencia_ruta', 'venta', 'abono_cartera', 'base_despacho', 'anulacion_venta']
  const { data: movs28 } = await paginado(() => supabase.from('movimientos_tesoreria').select('fecha, tipo, monto, referencia_tipo').eq('empresa_id', empresaId).gte('fecha', hace28).lte('fecha', hoy)
    .in('referencia_tipo', [...COBROS, 'abono_proveedor', 'compra', 'gasto']))
  const neto = (l) => l.reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0)
  const antes = (movs28 || []).filter(m => m.fecha < hoy)
  const cobros = antes.filter(m => COBROS.includes(m.referencia_tipo))
  const semana = (f) => new Date(f + 'T12:00:00').getDay()
  const cobroDia = {}
  for (let d = 1; d <= 6; d++) {
    let n = 0
    for (let i = 1; i <= 28; i++) { const f = sumar(hoy, -i); if (semana(f) === d && esDiaDeOperacion(f)) n++ }
    cobroDia[d] = n ? Math.max(0, neto(cobros.filter(m => semana(m.fecha) === d && esDiaDeOperacion(m.fecha))) / n) : 0
  }
  // Si la mayoría de los días de operación no tienen cobros registrados, la
  // proyección no dice nada de la caja real: se avisa eso y no un faltante.
  const operados = Array.from({ length: 28 }, (_, i) => sumar(hoy, -i - 1)).filter(esDiaDeOperacion)
  const conCobro = operados.filter(f => cobros.some(m => m.fecha === f)).length
  const sinDatos = conCobro < operados.length / 2 ? { conCobro, dias: operados.length } : null
  const pagoSemana = Math.max(0, -neto(antes.filter(m => ['abono_proveedor', 'compra'].includes(m.referencia_tipo))) / 4)
  const gastoSemana = Math.max(0, -neto(antes.filter(m => m.referencia_tipo === 'gasto')) / 4)
  const entradaDe = (f) => {
    if (!esDiaDeOperacion(f)) return 0
    const v = cobroDia[semana(f)] || 0
    // Hoy solo cuenta lo que falta por entrar.
    return Math.round(f === hoy ? Math.max(0, v - Math.max(0, neto((movs28 || []).filter(m => m.fecha === hoy && COBROS.includes(m.referencia_tipo))))) : v)
  }

  const proximas = []
  for (let ini = 0; ini <= 30; ini += 7) {
    const fin = Math.min(30, ini + 6), parte = (fin - ini + 1) / 7
    const fechas = Array.from({ length: fin - ini + 1 }, (_, i) => sumar(hoy, ini + i))
    const enLaSemana = viene.filter(v => v.fecha >= fechas[0] && v.fecha <= fechas.at(-1))
    const ultima = [...fechas].reverse().find(esDiaDeOperacion) || fechas.at(-1)
    // Compras y gastos que aún no tienen fecha: el promedio menos lo que ya la tiene.
    const provConFecha = -enLaSemana.filter(v => v.proveedor).reduce((s, v) => s + v.valor, 0) + (ini === 0 ? vencidos.reduce((s, d) => s + d.saldo, 0) : 0)
    const gastoConFecha = -enLaSemana.filter(v => v.gasto).reduce((s, v) => s + v.valor, 0)
    const reponer = Math.round(Math.max(0, pagoSemana * parte - provConFecha)), otros = Math.round(Math.max(0, gastoSemana * parte - gastoConFecha))
    if (reponer > 0) viene.push({ fecha: ultima, valor: -reponer, titulo: 'Compras por pagar de la semana', detalle: 'Promedio pagado a proveedores en las últimas 4 semanas', estimado: true })
    if (otros > 0) viene.push({ fecha: ultima, valor: -otros, titulo: 'Gastos de la semana', detalle: 'Promedio de las últimas 4 semanas', estimado: true })
    proximas.push({ desde: fechas[0], hasta: fechas.at(-1), fechas })
  }

  // Saldo al final de cada día con lo que tiene fecha.
  const fechas = Array.from({ length: 31 }, (_, i) => sumar(hoy, i))
  const entra = fechas.map(entradaDe)
  const saldos = []
  let acumulado = caja.total
  fechas.forEach((f, i) => { acumulado += entra[i] + viene.filter(v => v.fecha === f).reduce((s, v) => s + v.valor, 0); saldos.push(acumulado) })
  // Lo vencido, en el primer día que alcanza sin dejar corto lo que sigue.
  const sinCupo = []
  vencidos.forEach(d => {
    // A la otra empresa del grupo se le paga dejando una semana de gastos de reserva.
    const reserva = d.delGrupo ? gastoSemana : 0
    const i = saldos.findIndex((_, k) => Math.min(...saldos.slice(k)) >= d.saldo + reserva)
    const base = { valor: -d.saldo, titulo: `Pago a ${d.nombre}`, detalle: `Venció el ${new Date(d.vence + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })}${d.delGrupo ? ' · empresa del grupo' : ''}`, vencido: true, delGrupo: d.delGrupo }
    if (i < 0) { sinCupo.push({ ...base, vence: d.vence }); return }
    viene.push({ ...base, fecha: fechas[i] })
    for (let k = i; k < saldos.length; k++) saldos[k] -= d.saldo
  })
  viene.sort((a, b) => a.fecha.localeCompare(b.fecha))
  viene.forEach(v => { v.saldo = saldos[fechas.indexOf(v.fecha)] })
  const minimo = saldos.reduce((m, s, i) => s < m.saldo ? { saldo: s, fecha: fechas[i] } : m, { saldo: Infinity, fecha: hoy })
  const corto = saldos.findIndex(s => s < 0)
  const mayor = corto >= 0 ? viene.filter(v => v.fecha <= fechas[corto]).sort((a, b) => b.fecha.localeCompare(a.fecha) || a.valor - b.valor)[0] : null
  const primeroNegativo = corto >= 0 && !sinDatos ? { fecha: fechas[corto], saldo: saldos[corto], titulo: mayor?.titulo || 'Pagos con fecha' } : null
  proximas.forEach(p => {
    const idx = p.fechas.map(f => fechas.indexOf(f))
    p.entra = idx.reduce((s, i) => s + entra[i], 0)
    p.items = viene.filter(v => v.fecha >= p.desde && v.fecha <= p.hasta)
    p.sale = -p.items.reduce((s, v) => s + v.valor, 0)
    p.saldo = saldos[idx.at(-1)]
    p.minimo = Math.min(...idx.map(i => saldos[i]))
  })
  // Cuánto pueden bajar las ventas antes de que falte: el margen más estrecho.
  let suma = 0, holgura = 1
  saldos.forEach((s, i) => { suma += entra[i]; if (suma > 0) holgura = Math.min(holgura, s / suma) })
  return { semanas, viene, proximas, sinDatos, sinCupo, creditosVencen, minimo, holgura: Math.max(0, holgura), saldoFinal: saldos.at(-1), primeroNegativo, desde, cobroSemana: Object.values(cobroDia).reduce((s, v) => s + v, 0), entraTotal: suma, saleTotal: -viene.reduce((s, v) => s + v.valor, 0) }
}

// Metas por ruta: lo vendido contra la meta y el ritmo (en los días que sale
// cada ruta, sin festivos), y la comisión que va ganando.
export async function cargarMetas(mes, empresaId = getEmpresaId()) {
  const { desde, hasta } = rango(mes)
  const hoy = obtenerFechaActual()
  const dias = diasDeOperacion(desde, hasta)
  const transcurridos = hoy.slice(0, 7) === mes ? diasDeOperacion(desde, hoy) : hoy > hasta ? dias : 0
  const [{ data: rutas }, { data: metas }, { data: desps }, { data: liq }, { data: vends }, { data: tramos }] = await Promise.all([
    supabase.from('rutas').select('id, nombre, tipo, dias_operacion').eq('empresa_id', empresaId).eq('estado', true).order('nombre'),
    supabase.from('metas_ventas').select('id, ruta_id, meta').eq('empresa_id', empresaId).eq('mes', mes).not('ruta_id', 'is', null),
    paginado(() => supabase.from('despachos_encab').select('id, ruta_id').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('liquidaciones').select('despacho_id, efectivo_esperado').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('vendedores').select('nombre, ruta_id').eq('empresa_id', empresaId).eq('estado', true),
    supabase.from('config_comisiones').select('id, meta_pct_min, meta_pct_max, comision_pct').eq('empresa_id', empresaId).order('meta_pct_min'),
  ])
  const rutaDe = Object.fromEntries((desps || []).map(d => [d.id, d.ruta_id]))
  const vendido = {}
  ;(liq || []).forEach(l => { const r = rutaDe[l.despacho_id]; if (r) vendido[r] = (vendido[r] || 0) + Number(l.efectivo_esperado || 0) })
  const tramo = (pct) => (tramos || []).find(t => pct >= Number(t.meta_pct_min) && (t.meta_pct_max == null || pct < Number(t.meta_pct_max)))
  const filas = (rutas || []).map(r => {
    const m = (metas || []).find(x => x.ruta_id === r.id)
    const v = vendido[r.id] || 0
    const pct = m?.meta ? v / Number(m.meta) * 100 : null
    const ritmo = ritmoDelMes(mes, hoy, r)
    return { ruta: r, vendedor: (vends || []).find(x => x.ruta_id === r.id)?.nombre, meta: m ? Number(m.meta) : null, metaId: m?.id, vendido: v, pct, ritmo,
      estado: pct == null ? null : pct >= ritmo ? 'al_dia' : pct >= ritmo - 10 ? 'atras' : 'muy_atras', comision: pct != null ? tramo(pct)?.comision_pct ?? null : null }
  })
  return { filas, tramos: tramos || [], transcurridos, dias }
}

export async function guardarMeta(mes, rutaId, valor, metaId) {
  const empresaId = getEmpresaId()
  const { error } = metaId
    ? await supabase.from('metas_ventas').update({ meta: valor }).eq('id', metaId).eq('empresa_id', empresaId)
    : await supabase.from('metas_ventas').insert({ empresa_id: empresaId, mes, ruta_id: rutaId, meta: valor })
  if (error) throw new Error(error.message)
}

export { esBaseTela }
