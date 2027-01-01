'use client'
import { supabase } from './supabase'
import { obtenerFechaActual } from './supabase-helpers'
import { paginado } from './paginar'
import { cargarResultado, cargarCaja, rango } from './finanzas'
import { detectorInterno } from './inicio-datos'
import { cargarParametros, costoLaboral, ultimoDia } from './nomina'
import { cargarObligaciones, cuotaPagadaEn, esAbonoCapital } from './obligaciones'
import { esDiaDeOperacion } from './rutas-dias'
import { cargarInventarioDistri } from './inventario-datos'

// Informe de un mes, varios meses o un año, de una empresa o del grupo. Sale del
// mismo cálculo de Finanzas mes por mes, y al lado dice lo que falta por
// registrar: un resultado sin eso se lee como definitivo y no lo es.

const suma = (l) => l.reduce((s, [, v]) => s + v, 0)
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`
const pesos = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')
const corto = (n) => (n || '').replace(/ S\.?A\.?S\.?$/i, '')
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const diaMes = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })
export const nombreDeMes = (m) => { const t = new Date(m + '-15T12:00:00').toLocaleDateString('es-CO', { month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1) }
export const mesesEntre = (desde, hasta) => {
  const l = []
  for (let [y, m] = desde.slice(0, 7).split('-').map(Number); ;) {
    const x = `${y}-${String(m).padStart(2, '0')}`
    if (x > hasta.slice(0, 7)) return l
    l.push(x); m++; if (m > 12) { m = 1; y++ }
  }
}

// Desde qué día tiene ventas la empresa en el sistema.
async function primerRegistro(empresaId) {
  const [a, b] = await Promise.all(['liquidaciones', 'ventas_encab'].map(t => supabase.from(t).select('fecha').eq('empresa_id', empresaId).order('fecha').limit(1)))
  return [a.data?.[0]?.fecha, b.data?.[0]?.fecha].filter(Boolean).sort()[0] || null
}

const PARTIDAS = ['ventas', 'costo', 'cambios', 'inventario', 'ruta', 'nomina', 'planta', 'admin', 'financieros', 'resultado']
const partidas = (r) => ({
  ventas: r.ventas, costo: r.costo.valor, cambios: r.cambios?.valor || 0, inventario: r.inventario?.valor || 0, ruta: suma(r.gastosRuta),
  nomina: r.nomina, planta: suma(r.planta), admin: suma(r.admin), financieros: r.financieros, resultado: r.resultado,
})
const vacias = () => Object.fromEntries(PARTIDAS.map(k => [k, 0]))
const acumular = (a, b) => { PARTIDAS.forEach(k => { a[k] += b[k] }); return a }
export const gastosDe = (p) => p.cambios + p.inventario + p.ruta + p.planta + p.admin + p.financieros

export const lineas = (p) => [
  { rotulo: 'Ventas', valor: p.ventas, tipo: 'base' },
  { rotulo: 'Costo de lo vendido', valor: -p.costo, tipo: 'resta' },
  { rotulo: 'Margen sobre la mercancía', valor: p.ventas - p.costo, tipo: 'sub' },
  ...[['Cambios por calidad', 'cambios'], ['Diferencias de inventario', 'inventario'], ['Gastos de ruta', 'ruta'], ['Nómina', 'nomina'], ['Servicios y gastos de planta', 'planta'], ['Gastos administrativos', 'admin'], ['Intereses de obligaciones', 'financieros']]
    .filter(([, k]) => p[k]).map(([rotulo, k]) => ({ rotulo, valor: -p[k], tipo: 'resta' })),
  { rotulo: 'Resultado', valor: p.resultado, tipo: 'total' },
]

// Lo que falta por registrar en un mes. `valor` es lo que bajaría el resultado
// (estimado); lo que no se puede calcular sale sin valor.
export async function faltaPorRegistrar(empresa, mes, res, primero) {
  const id = empresa.id, hoy = obtenerFechaActual(), { desde, hasta } = rango(mes)
  const ayer = sumarDias(hoy, -1), corte = hasta < ayer ? hasta : ayer
  const inicio = primero && primero > desde ? primero : desde
  if (!primero || inicio > hasta) return []
  const [{ data: emps }, p, { data: pagos }, obls, { data: desps }, { data: rutas }, { data: vts }] = await Promise.all([
    supabase.from('empleados').select('*').eq('empresa_id', id).eq('activo', true),
    cargarParametros(id),
    supabase.from('nomina_pagos').select('empleado_id, periodo, quincena').eq('empresa_id', id),
    cargarObligaciones(id).catch(() => []),
    paginado(() => supabase.from('despachos_encab').select('fecha, estado, ruta_id').eq('empresa_id', id).neq('estado', 'cancelado').neq('estado', 'borrador').gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('rutas').select('id, nombre, dias_operacion').eq('empresa_id', id).eq('estado', true),
    paginado(() => supabase.from('ventas_encab').select('fecha').eq('empresa_id', id).eq('estado', 'confirmada').gte('fecha', desde).lte('fecha', hasta)),
  ])
  const falta = []

  // Nómina: cada quincena ya corrida de cada empleado sin su pago, con aportes y
  // prestaciones. La quincena en curso cuenta por los días que lleva.
  const fin = ultimoDia(mes), dia = hoy.slice(0, 7) === mes ? Number(hoy.slice(8)) : mes < hoy.slice(0, 7) ? fin : 0
  const corrido = { 1: Math.min(1, dia / 15), 2: Math.max(0, Math.min(1, (dia - 15) / (fin - 15))) }
  const pagada = new Set((pagos || []).flatMap(x => (x.quincena ? [x.quincena] : [1, 2]).map(q => `${x.empleado_id}|${x.periodo}|${q}`)))
  // Cuenta desde que está en la nómina de esta empresa: su primera quincena
  // pagada o, si no tiene ninguna, lo último entre el ingreso y la creación de
  // la ficha (la fecha de ingreso puede ser de otra empresa del grupo).
  const desdeMes = (e) => (pagos || []).filter(x => x.empleado_id === e.id).map(x => x.periodo).sort()[0] || [e.fecha_inicio?.slice(0, 7), e.created_at.slice(0, 7)].filter(Boolean).sort().at(-1)
  const porQ = [1, 2].map(q => {
    const l = (emps || []).filter(e => Number(e.salario_base) > 0 && corrido[q] > 0 && desdeMes(e) <= mes && !(p.inicio_nomina && hasta < p.inicio_nomina) && !pagada.has(`${e.id}|${mes}|${q}`))
    return { q, n: l.length, valor: l.reduce((s, e) => s + costoLaboral(e, p).total / 2 * corrido[q], 0) }
  }).filter(x => x.n)
  if (porQ.length) falta.push({
    clave: 'nomina', titulo: `Nómina de ${nombreDeMes(mes).toLowerCase()}`, valor: Math.round(porQ.reduce((s, x) => s + x.valor, 0)), href: '/nomina', estimado: true,
    detalle: `${porQ.map(x => `${x.q === 1 ? 'primera' : 'segunda'} quincena de ${plural(x.n, 'empleado', 'empleados')}`).join(' y ')}, con aportes y prestaciones`.replace(/^./, c => c.toUpperCase()),
  })
  if (!res.admin.length && !res.planta.length) falta.push({ clave: 'gastos', titulo: 'Gastos de la empresa', detalle: 'No hay ninguno registrado en el mes: servicios, arriendo, insumos', href: '/caja' })

  // Créditos: la cuota del mes que no está, y los que no tienen tasa.
  const cuotas = obls.filter(o => o.estado === 'activa' && o.dia_pago && Number(o.cuota) > 0 && o.saldo > 0 && o.fecha_inicio.slice(0, 7) <= mes && !cuotaPagadaEn(o, mes) && `${mes}-${String(Math.min(o.dia_pago, fin)).padStart(2, '0')}` < hoy)
  cuotas.forEach(o => falta.push({ clave: 'cuota' + o.id, titulo: `Cuota de ${o.entidad}`, detalle: `Venció el ${o.dia_pago} por ${pesos(o.cuota)}; al resultado solo entran sus intereses`, href: '/financiero?vista=obligaciones' }))
  const sinTasa = obls.filter(o => ['vehiculo', 'credito', 'leasing'].includes(o.tipo) && o.estado === 'activa' && !Number(o.tasa_mensual) && o.fecha_inicio.slice(0, 7) <= mes && !o.pagos.some(x => Number(x.intereses) > 0) && (o.pagos.some(x => !esAbonoCapital(x)) || cuotas.includes(o)))
  if (sinTasa.length) falta.push({ clave: 'tasa', titulo: `Intereses de ${sinTasa.map(o => o.entidad).filter((x, i, l) => l.indexOf(x) === i).join(' y ')}`, detalle: 'El crédito no tiene tasa: la cuota completa figura como abono a la deuda', href: '/financiero?vista=obligaciones' })

  // Ventas: días de operación sin ninguna, rutas sin liquidar y rutas que dejaron de salir.
  const conVenta = new Set([...(desps || []), ...(vts || [])].map(x => x.fecha))
  const sinVenta = []
  for (let f = inicio; f <= corte; f = sumarDias(f, 1)) if (esDiaDeOperacion(f) && !conVenta.has(f)) sinVenta.push(f)
  if (sinVenta.length) falta.push({ clave: 'dias', titulo: `${plural(sinVenta.length, 'día', 'días')} de operación sin ventas`, detalle: sinVenta.slice(0, 5).map(diaMes).join(', ') + (sinVenta.length > 5 ? ` y ${sinVenta.length - 5} más` : ''), href: '/liquidacion' })
  const sinLiquidar = (desps || []).filter(d => d.estado !== 'liquidado' && d.fecha <= corte)
  if (sinLiquidar.length) falta.push({ clave: 'liquidar', titulo: `${plural(sinLiquidar.length, 'ruta despachada', 'rutas despachadas')} sin liquidar`, detalle: [...new Set(sinLiquidar.map(d => diaMes(d.fecha)))].join(', '), href: '/liquidacion' })
  const paradas = (rutas || []).filter(r => r.dias_operacion && !(desps || []).some(d => d.ruta_id === r.id))
  if (paradas.length && corte >= sumarDias(inicio, 7)) falta.push({ clave: 'rutas', titulo: `Ventas de ${paradas.map(r => r.nombre).join(', ')}`, detalle: 'Ruta activa sin ningún despacho en el mes', href: '/despacho' })
  if (res.costo.incompleto) falta.push({ clave: 'costo', titulo: 'Costo de algunos productos', detalle: 'Se vendieron sin costo registrado: el margen real es menor', href: '/costeo' })
  return falta
}

// Para Finanzas: el resultado del mes ya está calculado.
export const cargarFalta = async (empresa, mes, res) => (await faltaPorRegistrar(empresa, mes, res, await primerRegistro(empresa.id))).sort((a, b) => (b.valor || 0) - (a.valor || 0))

// Junta lo que falta de varios meses: el mismo asunto es un solo renglón.
function unirFalta(lista) {
  const m = new Map()
  lista.forEach(({ mes, empresa, f }) => {
    const k = `${empresa.id}|${f.clave}`, x = m.get(k)
    if (!x) { m.set(k, { ...f, empresa, meses: [mes] }); return }
    x.meses.push(mes)
    if (f.valor != null) x.valor = (x.valor || 0) + f.valor
    x.detalles = [...(x.detalles || [x.detalle]), f.detalle]
  })
  return [...m.values()].map(x => {
    if (x.meses.length < 2) return x
    const ms = x.meses.map(m => nombreDeMes(m).toLowerCase())
    const juntos = `${ms.slice(0, -1).join(', ')} y ${ms.at(-1)}`
    return { ...x, titulo: x.clave === 'nomina' ? 'Nómina' : x.clave === 'dias' ? 'Días de operación sin ventas' : x.titulo, detalle: new Set(x.detalles).size === 1 && x.clave !== 'nomina' ? `${x.detalle} (${juntos})` : juntos.replace(/^./, c => c.toUpperCase()) }
  }).sort((a, b) => (b.valor || 0) - (a.valor || 0))
}

// Con qué quedó la empresa el último día del periodo: lo que tiene, lo que le
// deben, lo que debe y lo que falta aclarar. Cada saldo se devuelve a esa fecha
// quitando lo que pasó después, así el informe de un mes no cambia con los días.
// El inventario solo se conoce hoy: sale mientras el periodo no haya terminado.
const fechaDe = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })
const total = (l, k = 'valor') => l.reduce((s, x) => s + Number(x[k] || 0), 0)
export const GRUPOS_CIERRE = [['tiene', 'Plata e inventario'], ['cobrar', 'Por cobrar'], ['pagar', 'Por pagar'], ['averiguar', 'Por averiguar']]

// Antes de esta fecha hubo saldos de proveedores corregidos sin movimiento: no se
// pueden devolver a un día anterior.
const SALDOS_DESDE = '2026-12-31'

async function cierreDeEmpresa(empresa, desde, hasta) {
  const id = empresa.id, hoy = obtenerFechaActual(), corte = hasta < hoy ? hasta : hoy
  const mirar = async (q) => { const { data, error } = await q; if (error) throw new Error(error.message); return data || [] }
  const [caja, proveedores, abonosProv, comprasDespues, descuentosProv, creditos, abonosCartera, prestamos, arqueos, obls] = await Promise.all([
    cargarCaja(corte.slice(0, 7), id),
    mirar(supabase.from('facturas_proveedores').select('proveedor_id, total_pendiente, estado, proveedores(nombre, empresa_grupo_id)').eq('empresa_id', id)),
    mirar(paginado(() => supabase.from('abonos_proveedores').select('id, proveedor_id, valor').eq('empresa_id', id).gt('fecha', corte).order('id'))),
    mirar(paginado(() => supabase.from('compras_encab').select('id, proveedor_id, total').eq('empresa_id', id).eq('estado_pago', 'cuenta_por_pagar').in('estado', ['confirmada', 'pagada']).gt('fecha', corte).order('id'))),
    mirar(paginado(() => supabase.from('novedades').select('id, proveedor_id, valor').eq('empresa_id', id).eq('tipo', 'descuenta_proveedor').eq('anulado', false).gt('fecha', corte).order('id'))),
    mirar(paginado(() => supabase.from('cartera_fiados').select('id, saldo, nombre_cliente, clientes(empresa_grupo_id)').eq('empresa_id', id).eq('estado', 'pendiente').gt('saldo', 0).lte('fecha_fiado', corte).order('id'))),
    mirar(paginado(() => supabase.from('abonos_cartera').select('id, valor, cartera_fiados!inner(id, nombre_cliente, fecha_fiado, clientes(empresa_grupo_id))').eq('empresa_id', id).gt('fecha', corte).lte('cartera_fiados.fecha_fiado', corte).order('id'))),
    mirar(supabase.from('nomina_prestamos').select('id, fecha, monto, estado, concepto, cuenta_id, empleados(nombre), nomina_prestamos_abonos(fecha, valor)').eq('empresa_id', id).lte('fecha', corte)),
    mirar(supabase.from('arqueos').select('fecha, diferencia, motivo, cuentas(nombre)').eq('empresa_id', id).in('decision', ['ajuste', 'revision']).gte('fecha', desde).lte('fecha', corte)),
    cargarObligaciones(id),
  ])
  const lista = [], agregar = (tipo, titulo, detalle, valor, href) => { if (Math.abs(valor) >= 1) lista.push({ tipo, titulo, detalle, valor, href, empresa }) }

  const cuentas = caja.cuentas.map(c => ({ ...c, valor: c.saldoCierre }))
  cuentas.forEach(c => agregar('tiene', c.nombre, c.tipo === 'efectivo' ? 'Efectivo' : 'Banco', c.valor, '/caja'))
  // La bodega de planta se lleva distinto: solo se valora la de distribución.
  if (hasta >= hoy && (empresa.modelos || []).includes('distribucion') && !empresa.modelos.includes('produccion')) {
    const inv = await cargarInventarioDistri(id, hoy, hoy)
    agregar('tiene', 'Inventario en bodega', 'Al costo de compra', inv.valor, '/inventario')
  }

  const clientes = new Map()
  const sumar = (c, v) => { const x = clientes.get(c.id) || { interna: !!c.clientes?.empresa_grupo_id, valor: 0 }; x.valor += Number(v); clientes.set(c.id, x) }
  creditos.forEach(c => sumar(c, c.saldo)); abonosCartera.forEach(a => sumar(a.cartera_fiados, a.valor))
  const porCliente = [...clientes.values()], ajenos = porCliente.filter(c => !c.interna)
  agregar('cobrar', 'Créditos de clientes', plural(ajenos.length, 'crédito', 'créditos'), total(ajenos), '/cartera')

  const porEmpleado = new Map()
  prestamos.forEach(p => {
    const nombre = p.empleados?.nombre || 'Empleado', abonos = p.nomina_prestamos_abonos || []
    const despues = total(abonos.filter(a => a.fecha > corte))
    const saldo = p.estado === 'activo' ? Number(p.monto) - total(abonos) + despues : despues
    porEmpleado.set(nombre, (porEmpleado.get(nombre) || 0) + saldo)
    if (!p.cuenta_id && p.fecha >= desde && saldo >= 1) agregar('averiguar', `Préstamo de ${nombre}`, `${fechaDe(p.fecha)}, sin la cuenta de donde salió`, Number(p.monto), '/nomina')
  })
  porEmpleado.forEach((v, n) => agregar('cobrar', n, 'Préstamos a empleado', v, '/nomina'))

  if (corte < SALDOS_DESDE) lista.push({ tipo: 'pagar', titulo: 'Proveedores', detalle: `Sin saldo exacto antes del ${diaMes(SALDOS_DESDE)} de ${SALDOS_DESDE.slice(0, 4)}`, valor: null, href: '/compras?vista=cuentas', empresa })
  else {
    const porProveedor = new Map()
    const delGrupo = new Set(proveedores.filter(f => f.proveedores?.empresa_grupo_id).map(f => f.proveedor_id))
    const mover = (k, v, nombre) => { const x = porProveedor.get(k) || { nombre: 'Proveedor', valor: 0, interna: delGrupo.has(k) }; x.valor += Number(v); if (nombre) x.nombre = nombre; porProveedor.set(k, x) }
    proveedores.forEach(f => mover(f.proveedor_id, f.estado === 'pendiente' ? f.total_pendiente : 0, f.proveedores?.nombre))
    comprasDespues.forEach(c => mover(c.proveedor_id, -c.total))
    descuentosProv.forEach(n => mover(n.proveedor_id, n.valor))
    abonosProv.forEach(a => mover(a.proveedor_id, a.valor))
    porProveedor.forEach(x => x.interna || agregar('pagar', x.nombre, x.valor < 0 ? 'Saldo a favor' : 'Proveedor', x.valor, '/compras?vista=cuentas'))
  }
  obls.filter(o => o.fecha_inicio <= corte).forEach(o => {
    const despues = total(o.pagos.filter(x => x.fecha > corte), 'capital')
    agregar('pagar', o.entidad, ['vehiculo', 'credito', 'leasing'].includes(o.tipo) && !Number(o.tasa_mensual) ? 'Saldo del crédito. Sin tasa registrada: lo que se debe es más' : 'Saldo del crédito', o.saldo + despues, '/financiero?vista=obligaciones')
  })

  arqueos.forEach(a => agregar('averiguar', `${Number(a.diferencia) > 0 ? 'Sobrante' : 'Faltante'} en ${a.cuentas?.nombre || 'una cuenta'}`, `Arqueo del ${fechaDe(a.fecha)}${a.motivo ? `. ${a.motivo}` : ''}`, Number(a.diferencia), '/caja'))
  return lista
}

// Lo que una empresa del grupo le debe a otra, neto, como en Cartera › Entre
// empresas: el producto (según las Compras de la que debe; si no compra por ahí,
// según la cartera de la que vende) más compras de empleados y pagos por cuenta.
async function netosDelGrupo(corte) {
  const mirar = async (q) => { const { data, error } = await q; if (error) throw new Error(error.message); return data || [] }
  const [facturas, fiados, deudas] = await Promise.all([
    mirar(supabase.from('facturas_proveedores').select('empresa_id, proveedor_id, total_pendiente, estado, proveedores!inner(empresa_grupo_id)').not('proveedores.empresa_grupo_id', 'is', null)),
    mirar(paginado(() => supabase.from('cartera_fiados').select('id, empresa_id, saldo, clientes!inner(empresa_grupo_id)').not('clientes.empresa_grupo_id', 'is', null).eq('estado', 'pendiente').gt('saldo', 0).lte('fecha_fiado', corte).order('id'))),
    mirar(paginado(() => supabase.from('deudas_entre_empresas').select('id, acreedora_id, deudora_id, valor, estado, pagada_at').neq('estado', 'anulada').lte('fecha', corte).order('id'))),
  ])
  const provs = [...new Set(facturas.map(f => f.proveedor_id))]
  const despues = (tabla, campos, filtro = (q) => q) => provs.length ? mirar(paginado(() => filtro(supabase.from(tabla).select(campos).in('proveedor_id', provs).gt('fecha', corte)).order('id'))) : []
  const [abonos, compras, descuentos, porCuenta] = await Promise.all([
    despues('abonos_proveedores', 'id, proveedor_id, valor'),
    despues('compras_encab', 'id, proveedor_id, total', q => q.eq('estado_pago', 'cuenta_por_pagar').in('estado', ['confirmada', 'pagada'])),
    despues('novedades', 'id, proveedor_id, valor', q => q.eq('tipo', 'descuenta_proveedor').eq('anulado', false)),
    // Lo pagó la otra empresa: a ella se le quedó debiendo.
    mirar(paginado(() => supabase.from('abonos_proveedores').select('id, empresa_id, valor, pagado_por_empresa_id').not('pagado_por_empresa_id', 'is', null).gt('fecha', corte).order('id'))),
  ])
  const producto = {}, otros = {}, mas = (o, debe, cobra, v) => { const k = `${debe}|${cobra}`; o[k] = (o[k] || 0) + Number(v) }
  const par = Object.fromEntries(facturas.map(f => [f.proveedor_id, [f.empresa_id, f.proveedores.empresa_grupo_id]]))
  facturas.forEach(f => mas(producto, ...par[f.proveedor_id], f.estado === 'pendiente' ? f.total_pendiente : 0))
  ;[...abonos, ...descuentos].forEach(x => mas(producto, ...par[x.proveedor_id], x.valor))
  compras.forEach(c => mas(producto, ...par[c.proveedor_id], -c.total))
  porCuenta.forEach(a => mas(producto, a.empresa_id, a.pagado_por_empresa_id, -a.valor))
  const enCompras = new Set(Object.values(par).map(x => x.join('|')))
  fiados.filter(f => !enCompras.has(`${f.clientes.empresa_grupo_id}|${f.empresa_id}`)).forEach(f => mas(producto, f.clientes.empresa_grupo_id, f.empresa_id, f.saldo))
  const diaDe = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  deudas.filter(d => d.estado === 'pendiente' || (d.pagada_at && diaDe(d.pagada_at) > corte)).forEach(d => mas(otros, d.deudora_id, d.acreedora_id, d.valor))
  return { producto, otros }
}

// En el grupo no va lo que una empresa le debe a la otra.
// Lo que Gerencia dejó escrito al aceptar la diferencia entre empresas de ese mes.
// Mientras el mes está abierto vive en cierres_mes_flujo; al cerrarlo pasa al resumen.
async function notasDelGrupo(mes) {
  const [a, b] = await Promise.all([
    supabase.from('cierres_mes_flujo').select('motivo_grupo').eq('mes', mes).not('motivo_grupo', 'is', null),
    supabase.from('cierres_mes').select('motivo_grupo:resumen->flujo->>motivo_grupo').eq('mes', mes),
  ])
  const error = a.error || b.error
  if (error) throw new Error(error.message)
  return [...new Set([...a.data, ...b.data].map(x => x.motivo_grupo?.trim()).filter(Boolean))].join(' ')
}

export async function cargarCierre(empresas, desde, hasta) {
  const { data, error } = await supabase.from('empresas').select('id, nombre')
  if (error) throw new Error(error.message)
  const lista = [], hoy = obtenerFechaActual(), fecha = hasta < hoy ? hasta : hoy, ids = empresas.map(e => e.id)
  const [netos, nota] = fecha >= SALDOS_DESDE ? await Promise.all([netosDelGrupo(fecha), notasDelGrupo(fecha.slice(0, 7))]) : [null, '']
  for (const e of empresas) {
    lista.push(...await cierreDeEmpresa(e, desde, hasta))
    if (netos) (data || []).filter(o => o.id !== e.id && !ids.includes(o.id)).forEach(o => {
      const neto = (k) => (netos[k][`${e.id}|${o.id}`] || 0) - (netos[k][`${o.id}|${e.id}`] || 0)
      const producto = neto('producto'), otros = neto('otros'), v = producto + otros
      if (Math.abs(v) < 1) return
      const signo = v > 0 ? 1 : -1
      lista.push({ tipo: v > 0 ? 'pagar' : 'cobrar', titulo: o.nombre, empresa: e, valor: Math.abs(v), href: '/cartera', nota,
        detalle: `Neto entre empresas: producto ${pesos(producto * signo)}${Math.abs(otros) >= 1 ? `, compras de empleados y pagos por cuenta ${pesos(otros * signo)}` : ''}` })
    })
  }
  return { fecha, lista: lista.sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)) }
}

// `empresas`: una, o las del grupo. `todas`: para reconocer las ventas entre ellas.
export async function cargarInforme(empresas, todas, desde, hasta) {
  const primeros = await Promise.all(empresas.map(e => primerRegistro(e.id)))
  const conDatos = primeros.filter(Boolean).sort()[0] || null
  const meses = mesesEntre(desde, hasta).filter(m => conDatos && m >= conDatos.slice(0, 7))
  const interna = detectorInterno(todas), grupo = empresas.length > 1
  const total = vacias(), porMes = [], porEmpresa = empresas.map(e => ({ empresa: e, ...vacias() })), falta = [], gastos = new Map()
  let internas = 0, estimado = 0
  const cierre = meses.length ? await cargarCierre(empresas.filter((e, i) => primeros[i] && primeros[i] <= hasta), desde, hasta) : null
  // Un mes a la vez: un año entero de golpe son cientos de consultas.
  for (const mes of meses) {
    const filas = await Promise.all(empresas.map(async (e, i) => {
      if (!primeros[i] || primeros[i].slice(0, 7) > mes) return null
      const r = await cargarResultado(mes, e)
      return { e, i, r, f: await faltaPorRegistrar(e, mes, r, primeros[i]) }
    }))
    const m = { mes, ...vacias(), estimado: 0 }
    filas.filter(Boolean).forEach(({ e, i, r, f }) => {
      const p = partidas(r)
      acumular(m, p); acumular(porEmpresa[i], p)
      f.forEach(x => { falta.push({ mes, empresa: e, f: x }); m.estimado += x.valor || 0 })
      ;[['Ruta', r.gastosRuta], ['Planta', r.planta], ['Administrativo', r.admin]].forEach(([t, l]) => l.forEach(([k, v]) => { const c = `${t}|${k}`; gastos.set(c, (gastos.get(c) || 0) + v) }))
    })
    if (grupo) {
      // Lo que una le vende a la otra es venta de una y costo de la otra: se quita de los dos lados.
      const x = rango(mes)
      const { data } = await paginado(() => supabase.from('ventas_encab').select('total, cliente_nombre, empresa_id').eq('estado', 'confirmada').in('empresa_id', empresas.map(e => e.id)).gte('fecha', x.desde).lte('fecha', x.hasta))
      const ids = empresas.map(e => e.id)
      const v = (data || []).filter(d => ids.includes(interna(d))).reduce((s, d) => s + Number(d.total || 0), 0)
      m.ventas -= v; m.costo -= v; internas += v
    }
    acumular(total, m); estimado += m.estimado
    porMes.push(m)
  }
  return {
    total, porMes, porEmpresa: grupo ? porEmpresa : [], internas, estimado, falta: unirFalta(falta), cierre, desdeRegistro: conDatos,
    gastos: [...gastos].map(([k, v]) => [...k.split('|'), v]).sort((a, b) => b[2] - a[2]),
  }
}

// Los grupos del cierre con renglones. La nómina corrida sin pagar también se debe.
export function gruposDeCierre(inf) {
  if (!inf?.cierre) return []
  const nomina = inf.falta.filter(f => f.clave === 'nomina' && f.valor).map(f => ({ ...f, tipo: 'pagar', detalle: `${f.detalle}. Estimado` }))
  const lista = [...inf.cierre.lista, ...nomina].sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor))
  return GRUPOS_CIERRE.map(([tipo, titulo]) => { const l = lista.filter(x => x.tipo === tipo); return { tipo, titulo, l, suma: total(l), nota: l.find(x => x.nota)?.nota || '' } }).filter(g => g.l.length)
}

// Las secciones del informe para PDF y Excel (lib/exportar.js).
// Solo el estado de resultados, para compartir: sin saldos ni indicadores. La
// nota de los saldos entre empresas sí va, porque Gerencia la dejó en el informe.
export function seccionesResultado(inf) {
  const saldos = gruposDeCierre(inf).map(g => g.titulo)
  const notas = [...new Set(gruposDeCierre(inf).map(g => g.nota).filter(Boolean))]
  return [
    ...seccionesInforme(inf).filter(s => !saldos.includes(s.titulo)).map((s, i) => i ? s : { ...s, titulo: 'Resultado del periodo' }),
    ...(notas.length ? [{ titulo: 'Saldos entre empresas', nota: notas.join('\n') }] : []),
  ]
}

export function seccionesInforme(inf, nombreMargen = '') {
  if (!inf?.porMes.length) return []
  const pct = (a, b) => b ? a / b * 100 : null
  const t = inf.total
  const fila = (n, p) => [n, p.ventas, p.ventas - p.costo, p.nomina, gastosDe(p), p.resultado, pct(p.resultado, p.ventas)]
  const columnas = (n) => [{ titulo: n }, { titulo: 'Ventas', tipo: 'pesos' }, { titulo: 'Margen', tipo: 'pesos' }, { titulo: 'Nómina', tipo: 'pesos' }, { titulo: 'Gastos', tipo: 'pesos' }, { titulo: 'Resultado', tipo: 'pesos' }, { titulo: '% de la venta', tipo: 'pct' }]
  return [
    { titulo: 'Estado de resultados', kpis: [
      { rotulo: 'Ventas', valor: pesos(t.ventas), valorNumero: t.ventas },
      { rotulo: 'Resultado con lo registrado', valor: pesos(t.resultado), valorNumero: t.resultado },
      ...(inf.estimado ? [{ rotulo: 'Resultado con lo que falta', valor: pesos(t.resultado - inf.estimado), valorNumero: t.resultado - inf.estimado, nota: 'Estimado' }] : []),
    ], cascada: lineas(t), nota: [nombreMargen, inf.internas ? `Sin ${pesos(inf.internas)} vendidos entre empresas del grupo.` : ''].filter(Boolean).join(' ') || null },
    ...(inf.porMes.length > 1 ? [{ titulo: 'Mes por mes', tabla: { columnas: columnas('Mes'), filas: inf.porMes.map(m => fila(`${nombreDeMes(m.mes)} ${m.mes.slice(0, 4)}`, m)), total: fila('Total', t) } }] : []),
    ...(inf.porEmpresa.length ? [{ titulo: 'Por empresa', nota: inf.internas ? 'Cada empresa incluye lo que le vende o le compra a la otra; el grupo no.' : null, tabla: { columnas: columnas('Empresa'), filas: inf.porEmpresa.map(p => fila(corto(p.empresa.nombre), p)), total: fila('Grupo', t) } }] : []),
    ...(inf.gastos.length ? [{ titulo: 'Gastos por categoría', tabla: { columnas: [{ titulo: 'Tipo' }, { titulo: 'Categoría' }, { titulo: 'Valor', tipo: 'pesos' }], filas: inf.gastos, total: ['Total', '', inf.gastos.reduce((s, g) => s + g[2], 0)] } }] : []),
    ...(inf.falta.length ? [{ titulo: 'Falta por registrar', tabla: { columnas: [...(inf.porEmpresa.length ? [{ titulo: 'Empresa' }] : []), { titulo: 'Qué falta' }, { titulo: 'Detalle' }, { titulo: 'Valor estimado', tipo: 'pesos' }],
      filas: inf.falta.map(f => [...(inf.porEmpresa.length ? [corto(f.empresa.nombre)] : []), f.titulo, f.detalle, f.valor ?? null]) } }] : []),
    ...gruposDeCierre(inf).map(({ tipo, titulo, l, suma: t, nota }) => ({
      titulo, nota: tipo === 'averiguar' ? null : `Saldos al ${diaMes(inf.cierre.fecha)}.${nota ? ` Nota: ${nota}` : ''}`,
      tabla: { columnas: [...(inf.porEmpresa.length ? [{ titulo: 'Empresa' }] : []), { titulo: 'Concepto' }, { titulo: 'Detalle' }, { titulo: 'Valor', tipo: 'pesos' }],
        filas: l.map(x => [...(inf.porEmpresa.length ? [corto(x.empresa.nombre)] : []), x.titulo, x.detalle, x.valor]),
        ...(tipo === 'averiguar' ? {} : { total: [...(inf.porEmpresa.length ? [''] : []), 'Total', '', t] }) },
    })),
  ]
}
