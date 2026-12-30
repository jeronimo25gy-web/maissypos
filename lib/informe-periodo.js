'use client'
import { supabase } from './supabase'
import { obtenerFechaActual } from './supabase-helpers'
import { paginado } from './paginar'
import { cargarResultado, rango } from './finanzas'
import { detectorInterno } from './inicio-datos'
import { cargarParametros, costoLaboral, ultimoDia } from './nomina'
import { cargarObligaciones, cuotaPagadaEn, esAbonoCapital } from './obligaciones'
import { esDiaDeOperacion } from './rutas-dias'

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

// `empresas`: una, o las del grupo. `todas`: para reconocer las ventas entre ellas.
export async function cargarInforme(empresas, todas, desde, hasta) {
  const primeros = await Promise.all(empresas.map(e => primerRegistro(e.id)))
  const conDatos = primeros.filter(Boolean).sort()[0] || null
  const meses = mesesEntre(desde, hasta).filter(m => conDatos && m >= conDatos.slice(0, 7))
  const interna = detectorInterno(todas), grupo = empresas.length > 1
  const total = vacias(), porMes = [], porEmpresa = empresas.map(e => ({ empresa: e, ...vacias() })), falta = [], gastos = new Map()
  let internas = 0, estimado = 0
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
    total, porMes, porEmpresa: grupo ? porEmpresa : [], internas, estimado, falta: unirFalta(falta), desdeRegistro: conDatos,
    gastos: [...gastos].map(([k, v]) => [...k.split('|'), v]).sort((a, b) => b[2] - a[2]),
  }
}

// Las secciones del informe para PDF y Excel (lib/exportar.js).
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
  ]
}
