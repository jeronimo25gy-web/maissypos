'use client'
import { supabase } from './supabase'

// Nómina quincenal y costo laboral por empresa (legislación colombiana).
// Los valores legales se guardan por empresa en nomina_parametros y se
// ajustan cada año; estos son los vigentes en 2026.
export const PARAMETROS_BASE = {
  smmlv: 1750905,
  auxilio_transporte: 249095,
  horas_mes: 210, // jornada de 42 horas semanales desde el 15 de julio de 2026
  recargos: { extra_diurna: 25, extra_nocturna: 75, recargo_nocturno: 35, dominical: 90 },
  salud_empleado: 4,
  pension_empleado: 4,
  pension_empleador: 12,
  salud_empleador: 8.5,
  caja: 4,
  sena: 2,
  icbf: 3,
  exonerado: true, // art. 114-1 E.T.: sin salud, SENA ni ICBF del empleador por debajo de 10 salarios mínimos
  dia_pila: 10,
  // Desde cuándo se liquida la nómina en el sistema (arranque). Antes de esa
  // fecha no se muestran quincenas. Editable en Nómina → Calendario.
  inicio_nomina: '',
  // Fechas de pago del calendario de obligaciones (mes-día), editables en Nómina.
  fecha_prima_1: '06-30',
  fecha_prima_2: '12-20',
  fecha_intereses_cesantias: '01-31',
  fecha_cesantias: '02-14',
  // Incapacidades: porcentajes editables en Nómina → Incapacidades.
  incap_empresa_dias: 2,
  incap_empresa_pct: 66.67,
  incap_eps_pct: 66.67,
  incap_eps_pct_91: 50,
  incap_laboral_pct: 100,
  incap_licencia_pct: 100,
  incap_minimo: true, // la de enfermedad general no baja del salario mínimo diario
  incap_adelanta: true, // la empresa le paga al empleado y después cobra a la EPS o ARL
}

export const CLASES_HORA = {
  extra_diurna: { nombre: 'Hora extra diurna', extra: true },
  extra_nocturna: { nombre: 'Hora extra nocturna', extra: true },
  recargo_nocturno: { nombre: 'Recargo nocturno', extra: false },
  dominical: { nombre: 'Dominical o festivo', extra: false },
}

export const TARIFA_ARL = { 1: 0.522, 2: 1.044, 3: 2.436, 4: 4.35, 5: 6.96 }
export const NIVEL_ARL = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' }

export async function cargarParametros(empresaId) {
  const { data } = await supabase.from('nomina_parametros').select('datos').eq('empresa_id', empresaId).maybeSingle()
  const d = data?.datos || {}
  return { ...PARAMETROS_BASE, ...d, recargos: { ...PARAMETROS_BASE.recargos, ...(d.recargos || {}) } }
}

export async function guardarParametros(empresaId, datos) {
  const { error } = await supabase.from('nomina_parametros').upsert({ empresa_id: empresaId, datos, updated_at: new Date().toISOString() })
  if (error) throw new Error(error.message)
}

// Guarda solo unos parámetros sin tocar los demás.
export async function guardarParametrosParte(empresaId, parte) {
  const { data } = await supabase.from('nomina_parametros').select('datos').eq('empresa_id', empresaId).maybeSingle()
  await guardarParametros(empresaId, { ...(data?.datos || {}), ...parte })
}

// Tipo de empleado según su destino en Costos.
export const tipoEmpleado = (e) => e.es_mano_obra_directa ? 'mod' : e.vendedor_id ? 'ventas' : 'admin'
export const NOMBRE_TIPO = { mod: 'Mano de obra directa', ventas: 'Ventas', admin: 'Administrativo' }

export const tieneAuxilio = (salario, p) => Number(salario) > 0 && Number(salario) <= 2 * p.smmlv
// Lo que aplica a cada empleado (Nómina → Empleados): por defecto todo. El que
// vive al lado de la empresa puede no recibir auxilio; quien no es empleado
// (el dueño, un contratista) no lleva seguridad social ni prestaciones.
export const conAuxilio = (e, salario, p) => e?.con_auxilio !== false && tieneAuxilio(salario ?? e?.salario_base, p)
export const conSeguridad = (e) => e?.con_seguridad_social !== false
export const conPrestaciones = (e) => e?.con_prestaciones !== false

// Quincenas. Cada empleado tiene el día en que empieza cada una (por defecto
// 1 y 16: del 1 al 15 y del 16 a fin de mes; con 5 y 21: del 5 al 20 y del 21
// al 4 del mes siguiente). La segunda quincena es la del fin de mes.
export const ultimoDia = (mes) => { const [y, m] = mes.split('-').map(Number); return new Date(y, m, 0).getDate() }
const dd = (n) => String(n).padStart(2, '0')
const mesSiguiente = (mes) => { const [y, m] = mes.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${dd(m + 1)}` }
const diaAntes = (f) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toLocaleDateString('en-CA') }
export const cortes = (e) => ({ q1: Number(e?.inicio_q1) || 1, q2: Number(e?.inicio_q2) || 16 })
export const esCalendario = (e) => { const c = cortes(e); return c.q1 === 1 && c.q2 === 16 }
export function rangoQuincena(mes, q, e) {
  const c = cortes(e)
  if (q === 1) return { desde: `${mes}-${dd(c.q1)}`, hasta: `${mes}-${dd(c.q2 - 1)}` }
  return { desde: `${mes}-${dd(c.q2)}`, hasta: c.q1 === 1 ? `${mes}-${dd(ultimoDia(mes))}` : diaAntes(`${mesSiguiente(mes)}-${dd(c.q1)}`) }
}
export const fechaPago = (mes, q, e) => rangoQuincena(mes, q, e).hasta
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const diaMes = (f) => `${Number(f.slice(8, 10))} de ${NOMBRE_MES[Number(f.slice(5, 7)) - 1]}`
// Texto del periodo: "16 al 31 de octubre 2026", "21 de octubre al 4 de noviembre 2026".
export function textoRango(desde, hasta) {
  const año = hasta.slice(0, 4)
  return desde.slice(0, 7) === hasta.slice(0, 7) ? `${Number(desde.slice(8, 10))} al ${diaMes(hasta)} ${año}` : `${diaMes(desde)} al ${diaMes(hasta)} ${año}`
}
export const nombreQuincena = (mes, q, e) => {
  const [y, m] = mes.split('-').map(Number)
  if (!q) return `${NOMBRE_MES[m - 1]} ${y}`
  const r = rangoQuincena(mes, q, e)
  return textoRango(r.desde, r.hasta)
}
export const nombreMesQ = (mes, q) => `${q === 1 ? 'Primera' : 'Segunda'} quincena de ${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]}`
export function quincenaActual(hoy) {
  return { mes: hoy.slice(0, 7), q: Number(hoy.slice(8, 10)) <= 15 ? 1 : 2 }
}

// Días a pagar en la quincena (mes comercial: 15 por quincena); si ingresó
// dentro del periodo se cuentan desde su fecha de ingreso.
export function diasQuincena(e, mes, q) {
  const { desde, hasta } = rangoQuincena(mes, q, e)
  if (e.fecha_inicio && e.fecha_inicio > hasta) return 0
  if (!e.fecha_inicio || e.fecha_inicio <= desde) return 15
  const faltaron = Math.round((new Date(e.fecha_inicio + 'T12:00:00') - new Date(desde + 'T12:00:00')) / 864e5)
  return Math.max(0, 15 - faltaron)
}

// Incapacidades y licencias. Cada día se paga según el tipo y el número de día
// contando las prórrogas; lo que paga la EPS o ARL queda por cobrar.
export const TIPOS_INCAPACIDAD = {
  general: { nombre: 'Enfermedad general', paga: 'EPS' },
  laboral: { nombre: 'Accidente o enfermedad laboral', paga: 'ARL' },
  maternidad: { nombre: 'Licencia de maternidad', paga: 'EPS' },
  paternidad: { nombre: 'Licencia de paternidad', paga: 'EPS' },
}
export const diasEntre = (desde, hasta) => Math.round((new Date(hasta + 'T12:00:00') - new Date(desde + 'T12:00:00')) / 864e5) + 1
const diaDespues = (f) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.toLocaleDateString('en-CA') }
export function diasPrevios(inc, todas) {
  let n = 0, actual = inc, vueltas = 0
  while (actual?.prorroga_de && vueltas++ < 24) {
    const anterior = todas.find(x => x.id === actual.prorroga_de)
    if (!anterior) break
    n += diasEntre(anterior.desde, anterior.hasta)
    actual = anterior
  }
  return n
}
const reglaDia = (tipo, n, p) => {
  if (tipo === 'laboral') return { pct: p.incap_laboral_pct, empresa: false }
  if (tipo !== 'general') return { pct: p.incap_licencia_pct, empresa: false }
  if (n <= p.incap_empresa_dias) return { pct: p.incap_empresa_pct, empresa: true }
  return { pct: n <= 90 ? p.incap_eps_pct : p.incap_eps_pct_91, empresa: false }
}
// Lo que corresponde pagar entre dos fechas. `max` limita los días (mes comercial de 30).
export function calcularIncapacidad(inc, { desde = inc.desde, hasta = inc.hasta, previos = 0, salarioMes, p, max = Infinity }) {
  const ini = inc.desde > desde ? inc.desde : desde, fin = inc.hasta < hasta ? inc.hasta : hasta
  const salida = { dias: 0, empresa: 0, recobro: 0, valor: 0 }
  if (ini > fin) return salida
  const salarioDia = Number(salarioMes || 0) / 30
  const minimo = p.incap_minimo && inc.tipo === 'general' ? Math.min(p.smmlv / 30, salarioDia) : 0
  let n = previos + diasEntre(inc.desde, ini) - 1
  for (let f = ini; f <= fin && salida.dias < max; f = diaDespues(f)) {
    n++
    const r = reglaDia(inc.tipo, n, p)
    const valor = Math.max(salarioDia * Number(r.pct) / 100, minimo)
    if (r.empresa) salida.empresa += valor; else salida.recobro += valor
    salida.dias++
  }
  // Si el trabajador cobra directo a la EPS, la empresa solo paga su parte.
  if (!p.incap_adelanta) salida.recobro = 0
  salida.empresa = Math.round(salida.empresa)
  salida.recobro = Math.round(salida.recobro)
  salida.valor = salida.empresa + salida.recobro
  return salida
}

export const valorHora = (salario, p) => Number(salario || 0) / p.horas_mes
export function valorHoras(salario, horas, clase, p) {
  const pct = Number(p.recargos[clase] || 0) / 100
  const factor = CLASES_HORA[clase]?.extra ? 1 + pct : pct
  return Math.round(valorHora(salario, p) * Number(horas || 0) * factor)
}

// Costo laboral mensual de un empleado: salario, auxilio, aportes del
// empleador y provisión de prestaciones sociales.
export function costoLaboral(e, p) {
  const sal = Number(e.salario_base || 0)
  const aux = conAuxilio(e, sal, p) ? p.auxilio_transporte : 0
  const exento = p.exonerado && sal < 10 * p.smmlv
  const ss = conSeguridad(e) ? 1 : 0, pr = conPrestaciones(e) ? 1 : 0
  const partes = {
    pension: ss * sal * p.pension_empleador / 100,
    salud: exento ? 0 : ss * sal * p.salud_empleador / 100,
    arl: ss * sal * (TARIFA_ARL[e.riesgo_arl || 1] || TARIFA_ARL[1]) / 100,
    caja: ss * sal * p.caja / 100,
    parafiscales: exento ? 0 : ss * sal * (p.sena + p.icbf) / 100,
    prima: pr * (sal + aux) * 8.33 / 100,
    cesantias: pr * (sal + aux) * 8.33 / 100,
    intereses: pr * (sal + aux) * 1 / 100,
    vacaciones: pr * sal * 4.17 / 100,
    auxilio: aux,
  }
  const adicional = Object.values(partes).reduce((s, v) => s + v, 0)
  return { salario: sal, partes, adicional, total: sal + adicional }
}

// Provisión de aportes y prestaciones de un pago ya hecho (para Finanzas).
export function provisionDePago(pago, e, p) {
  const base = Number(pago.salario_base || 0) + Number(pago.incapacidad || 0) + Number(pago.comision || 0) + Number(pago.horas_extra || 0)
  const aux = Number(pago.auxilio_transporte || 0)
  const exento = p.exonerado && Number(e?.salario_base || 0) < 10 * p.smmlv
  const tarifa = TARIFA_ARL[e?.riesgo_arl || 1] || TARIFA_ARL[1]
  const ss = conSeguridad(e) ? 1 : 0, pr = conPrestaciones(e) ? 1 : 0
  return base * (ss * (p.pension_empleador + tarifa + p.caja + (exento ? 0 : p.salud_empleador + p.sena + p.icbf)) + pr * 4.17) / 100
    + pr * (base + aux) * (8.33 + 8.33 + 1) / 100
}

// Prima de servicios de un empleado en un semestre (art. 306 C.S.T.):
// base mensual (salario + auxilio + promedio de lo variable) × días / 360.
export const dias360 = (a, b) => {
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number)
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (Math.min(d2, 30) - Math.min(d1, 30)) + 1
}
export const semestrePrima = (año, sem) => ({ ini: `${año}-${sem === 1 ? '01-01' : '07-01'}`, fin: `${año}-${sem === 1 ? '06-30' : '12-30'}` })
export function primaDe(e, p, varProm, ini, fin) {
  const sal = Number(e.salario_base || 0)
  const aux = conAuxilio(e, sal, p) ? Number(p.auxilio_transporte || 0) : 0
  const desde = e.fecha_inicio && e.fecha_inicio > ini ? e.fecha_inicio : ini
  const dias = Math.max(0, Math.min(180, dias360(desde, fin)))
  const baseMes = sal + aux + Math.round(varProm || 0)
  return { sal, aux, varProm: Math.round(varProm || 0), desde, dias, baseMes, valor: Math.round(baseMes * dias / 360) }
}
export const tienePrima = (e, fin) => e.activo !== false && conPrestaciones(e) && (!e.fecha_inicio || e.fecha_inicio <= fin)

// Seguridad social de un mes (planilla PILA): aportes del empleador y lo que
// se le descuenta al empleado. Estimado con el salario base de los activos.
export function aportesDelMes(empleados, p) {
  const activos = empleados.filter(e => e.activo !== false)
  const aportes = activos.reduce((s, e) => { const c = costoLaboral(e, p).partes; return s + c.pension + c.salud + c.arl + c.caja + c.parafiscales }, 0)
  const deduccionEmpleado = activos.filter(conSeguridad).reduce((s, e) => s + Number(e.salario_base || 0), 0) * (p.salud_empleado + p.pension_empleado) / 100
  return { aportes, deduccionEmpleado, total: Math.round(aportes + deduccionEmpleado) }
}

// Planilla de seguridad social de un mes (PILA), empleado por empleado.
// El IBC sale de la nómina pagada de ese mes (salario de los días pagados,
// comisiones, horas extra, incapacidad y bonos salariales); si el empleado no
// tiene nómina pagada, del salario base por los días desde su ingreso.
// Del empleador: pensión, ARL según su nivel y caja (y salud, SENA e ICBF si
// la empresa no está exonerada). Del empleado: salud y pensión sobre el IBC.
export function detallePila(empleados, p, periodo, pagos = []) {
  const n = (v) => Number(v) || 0
  const r = Math.round
  const fin = `${periodo}-${String(ultimoDia(periodo)).padStart(2, '0')}`
  const salariales = (x) => (x.detalle?.devengos || []).filter(d => /\(salarial\)$/.test(d.concepto || '')).reduce((s, d) => s + n(d.valor), 0)
  const filas = []
  empleados.filter(conSeguridad).forEach(e => {
    const suyos = pagos.filter(x => x.empleado_id === e.id)
    let ibc, dias, origen
    if (suyos.length) {
      ibc = suyos.reduce((s, x) => s + n(x.salario_base) + n(x.comision) + n(x.horas_extra) + n(x.incapacidad) + salariales(x), 0)
      dias = Math.min(30, suyos.reduce((s, x) => s + n(x.detalle?.dias), 0)) || 30
      origen = suyos.length === 1 ? 'Nómina pagada (una quincena)' : 'Nómina pagada'
    } else {
      if (e.activo === false || (e.fecha_inicio && e.fecha_inicio > fin)) return
      dias = e.fecha_inicio && e.fecha_inicio.slice(0, 7) === periodo ? Math.max(1, 30 - Math.min(30, Number(e.fecha_inicio.slice(8, 10))) + 1) : 30
      ibc = n(e.salario_base) * dias / 30
      origen = 'Salario base (sin nómina pagada)'
    }
    if (ibc <= 0) return
    const exento = p.exonerado && n(e.salario_base) < 10 * p.smmlv
    const tarifaArl = TARIFA_ARL[e.riesgo_arl || 1] || TARIFA_ARL[1]
    const f = {
      id: e.id, nombre: e.nombre || '', dias, ibc: r(ibc), origen, nivelArl: NIVEL_ARL[e.riesgo_arl || 1] || 'I', tarifaArl, exento,
      pension: r(ibc * p.pension_empleador / 100), salud: exento ? 0 : r(ibc * p.salud_empleador / 100), arl: r(ibc * tarifaArl / 100),
      caja: r(ibc * p.caja / 100), parafiscales: exento ? 0 : r(ibc * (p.sena + p.icbf) / 100),
      empleado: r(ibc * (p.salud_empleado + p.pension_empleado) / 100),
    }
    f.empleador = f.pension + f.salud + f.arl + f.caja + f.parafiscales
    f.total = f.empleador + f.empleado
    filas.push(f)
  })
  filas.sort((a, b) => a.nombre.localeCompare(b.nombre))
  const suma = (k) => filas.reduce((s, f) => s + f[k], 0)
  return { periodo, filas, ibc: suma('ibc'), empleador: suma('empleador'), empleado: suma('empleado'), total: suma('total'), p }
}

// Cesantías e intereses ya pagados a empleados activos, por año causado: se
// restan de lo que vence en enero y febrero del año siguiente.
export async function cargarAdelantos(empresaId) {
  const { data } = await supabase.from('nomina_prestaciones').select('cesantias, intereses, ces_hasta, empleados!inner(activo)').eq('empresa_id', empresaId).eq('anulado', false).eq('empleados.activo', true).not('ces_hasta', 'is', null)
  const r = {}
  ;(data || []).forEach(x => { const a = (r[x.ces_hasta.slice(0, 4)] = r[x.ces_hasta.slice(0, 4)] || { cesantias: 0, intereses: 0 }); a.cesantias += Number(x.cesantias || 0); a.intereses += Number(x.intereses || 0) })
  return r
}

// Obligaciones laborales con fecha: próximas quincenas, seguridad social,
// prima, intereses y cesantías. Para Finanzas y el calendario de Nómina.
// pagados (opcional): Set de `${empleado_id}|${mes}-${q}` ya pagados. Con él,
// cada quincena trae solo lo que falta pagar (valor) y cuántos van pagados.
// adelantos (opcional): lo ya pagado al empleado por año causado (ver cargarAdelantos).
export function obligaciones(empleados, p, hoy, hastaPedido, pagados = null, adelantos = {}) {
  // Solo hasta el 31 de diciembre: desde el 1 de enero cambian salario mínimo,
  // aportes y fechas.
  const año = Number(hoy.slice(0, 4))
  const hasta = hastaPedido < `${año}-12-31` ? hastaPedido : `${año}-12-31`
  const activos = empleados.filter(e => e.activo !== false)
  const conPrest = activos.filter(conPrestaciones)
  const mensualPrest = conPrest.reduce((s, e) => s + Number(e.salario_base || 0), 0)
  const auxPrest = conPrest.reduce((s, e) => s + (conAuxilio(e, null, p) ? p.auxilio_transporte : 0), 0)
  const { aportes, deduccionEmpleado } = aportesDelMes(activos, p)
  const lista = []
  // Quincenas de este mes y los siguientes, por grupo de empleados con el mismo periodo de pago.
  const grupos = {}
  activos.forEach(e => { const c = cortes(e); (grupos[`${c.q1}-${c.q2}`] = grupos[`${c.q1}-${c.q2}`] || []).push(e) })
  let [y, m] = hoy.slice(0, 7).split('-').map(Number)
  y = m === 1 ? y - 1 : y; m = m === 1 ? 12 : m - 1 // desde el mes anterior: su segunda quincena puede pagarse este mes
  for (let i = 0; i < 4; i++) {
    const mes = `${y}-${String(m).padStart(2, '0')}`
    Object.values(grupos).forEach(g => {
      const netoDe = (lista) => lista.reduce((s, e) => { const sal = Number(e.salario_base || 0); return s + (sal + (conAuxilio(e, sal, p) ? p.auxilio_transporte : 0)) / 2 - (conSeguridad(e) ? sal * (p.salud_empleado + p.pension_empleado) / 200 : 0) }, 0)
      ;[1, 2].forEach(q => {
        const f = fechaPago(mes, q, g[0])
        if (!(f >= hoy && f <= hasta)) return
        const faltan = pagados ? g.filter(e => !pagados.has(`${e.id}|${mes}-${q}`)) : g
        const total = Math.round(netoDe(g))
        lista.push({ fecha: f, valor: faltan.length ? Math.round(netoDe(faltan)) : total, total, empleados: g.length, pendientes: faltan.length, titulo: `Nómina ${nombreQuincena(mes, q, g[0])}`,
          detalle: `${g.length} ${g.length === 1 ? 'empleado' : 'empleados'}${pagados && faltan.length && faltan.length < g.length ? ` · faltan ${faltan.length}` : ''}${q === 2 ? ' · sin comisiones' : ''}`, tipo: 'nomina', mes, q })
      })
    })
    if (i > 0) {
      const pila = `${mes}-${String(Math.min(p.dia_pila, ultimoDia(mes))).padStart(2, '0')}`
      if (pila >= hoy && pila <= hasta && aportes + deduccionEmpleado > 0) lista.push({ fecha: pila, valor: Math.round(aportes + deduccionEmpleado), titulo: 'Seguridad social', detalle: 'Aportes del empleador y del empleado', tipo: 'pila' })
    }
    m++; if (m > 12) { m = 1; y++ }
  }
  const base = mensualPrest + auxPrest
  const fijas = [
    { fecha: `${año}-${p.fecha_prima_1}`, valor: base / 2, titulo: 'Prima de servicios', detalle: 'Primer semestre' },
    { fecha: `${año}-${p.fecha_prima_2}`, valor: base / 2, titulo: 'Prima de servicios', detalle: 'Segundo semestre' },
    { fecha: `${año}-${p.fecha_intereses_cesantias}`, valor: Math.max(0, base * 0.12 - (adelantos[año - 1]?.intereses || 0)), titulo: 'Intereses sobre cesantías', detalle: 'Pago al empleado' },
    { fecha: `${año}-${p.fecha_cesantias}`, valor: Math.max(0, base - (adelantos[año - 1]?.cesantias || 0)), titulo: 'Consignación de cesantías', detalle: 'Al fondo de cada empleado' },
  ]
  fijas.filter(o => o.valor > 0 && o.fecha >= hoy && o.fecha <= hasta).forEach(o => lista.push({ ...o, valor: Math.round(o.valor), tipo: 'prestacion' }))
  return lista.sort((a, b) => a.fecha.localeCompare(b.fecha))
}
