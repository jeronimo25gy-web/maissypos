'use client'
import { supabase } from './supabase'
import { getEmpresaId } from './empresa'
import { subirSoporte } from './soportes'
import { cargarProgramados } from './gastos'
import { cargarObligaciones, cuotaPagadaEn, esAbonoCapital, mesDeCuota } from './obligaciones'
import { cargarParametros, cargarAdelantos, detallePila, obligaciones as obligacionesLaborales, primaDe, tienePrima, semestrePrima } from './nomina'

// Salidas de plata desde Caja: lo que hay por pagar en el mes (gastos
// programados, cuotas de obligaciones, seguridad social, nómina y primas) y
// el registro de cada pago con su salida de la cuenta.
const dd = (n) => String(n).padStart(2, '0')
const ultimoDia = (mes) => { const [y, m] = mes.split('-').map(Number); return new Date(y, m, 0).getDate() }
const fechaEnMes = (mes, dia) => `${mes}-${dd(Math.min(Number(dia) || 1, ultimoDia(mes)))}`
export const mesAnterior = (mes) => { const [y, m] = mes.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${dd(m - 1)}` }
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export const nombreMes = (mes) => NOMBRE_MES[Number(mes.slice(5, 7)) - 1]

// Prima del semestre que falta pagar: el mismo cálculo de Nómina › Primas,
// empleado por empleado (con comisiones, fecha de ingreso y ajustes), menos lo
// ya pagado o abonado. La usan Caja, Flujo y Por pagar.
export async function primaPendiente(empresaId, emps, p, año, sem, primasPagadas = null) {
  const { ini, fin } = semestrePrima(año, sem)
  const [{ data: varPagos }, { data: ajustesPrima }, pagadasQ] = await Promise.all([
    supabase.from('nomina_pagos').select('empleado_id, periodo, comision, horas_extra').eq('empresa_id', empresaId).gte('periodo', ini.slice(0, 7)).lte('periodo', fin.slice(0, 7)),
    supabase.from('nomina_primas_ajustes').select('empleado_id, base_mensual, dias').eq('empresa_id', empresaId).eq('anio', año).eq('semestre', sem),
    primasPagadas ? Promise.resolve({ data: primasPagadas }) : supabase.from('nomina_primas').select('semestre, valor, empleado_id').eq('empresa_id', empresaId).eq('anio', año).eq('anulado', false),
  ])
  const v = {}
  ;(varPagos || []).forEach(x => { const a = (v[x.empleado_id] = v[x.empleado_id] || { total: 0, meses: new Set() }); a.total += Number(x.comision || 0) + Number(x.horas_extra || 0); a.meses.add(x.periodo) })
  const pagadasSem = (pagadasQ.data || []).filter(x => x.semestre === sem)
  // Se puede pagar por abonos: a cada empleado le falta su prima menos lo abonado.
  const abonado = {}
  pagadasSem.forEach(x => { abonado[x.empleado_id] = (abonado[x.empleado_id] || 0) + Number(x.valor || 0) })
  // Base y días corregidos en Nómina › Primas mandan sobre el cálculo.
  const aj = Object.fromEntries((ajustesPrima || []).map(x => [x.empleado_id, x]))
  const totalPrima = (e) => {
    const c = primaDe(e, p, v[e.id]?.meses.size ? v[e.id].total / v[e.id].meses.size : 0, ini, fin), g = aj[e.id]
    if (!g) return c.valor
    return Math.round((g.base_mensual != null ? Number(g.base_mensual) : c.baseMes) * (g.dias != null ? Number(g.dias) : c.dias) / 360)
  }
  const falta = (emps || []).filter(e => tienePrima(e, fin)).reduce((s, e) => s + Math.max(0, totalPrima(e) - (abonado[e.id] || 0)), 0)
  const pagado = pagadasSem.reduce((s, x) => s + Number(x.valor || 0), 0)
  return { falta: Math.round(falta), pagado }
}

// Lo que vence en el mes de `hoy` (y lo que quedó vencido), con su estado.
export async function cargarSalidasDelMes(hoy, empresaId = getEmpresaId()) {
  const mes = hoy.slice(0, 7), desde = `${mes}-01`, hasta = fechaEnMes(mes, 31)
  const periodo = mesAnterior(mes)
  const [programados, oblig, p, { data: emps }, { data: pila }, { data: pagosNom }, { data: primas }, { data: gastosProg }, { data: todosEmps }, { data: pagosPeriodo }] = await Promise.all([
    cargarProgramados(empresaId).catch(() => []),
    cargarObligaciones(empresaId).catch(() => []),
    cargarParametros(empresaId),
    supabase.from('empleados').select('id, salario_base, riesgo_arl, activo, con_auxilio, con_seguridad_social, con_prestaciones, inicio_q1, inicio_q2, fecha_inicio').eq('empresa_id', empresaId).eq('activo', true),
    supabase.from('nomina_seguridad_social').select('*').eq('empresa_id', empresaId).eq('anulado', false).gte('periodo', mesAnterior(mesAnterior(mes))).order('fecha', { ascending: false }),
    supabase.from('nomina_pagos').select('empleado_id, periodo, quincena').eq('empresa_id', empresaId).gte('periodo', mesAnterior(mes)),
    supabase.from('nomina_primas').select('semestre, valor, empleado_id').eq('empresa_id', empresaId).eq('anio', Number(hoy.slice(0, 4))).eq('anulado', false),
    supabase.from('gastos_admin').select('programado_id, fecha, valor').eq('empresa_id', empresaId).eq('anulado', false).not('programado_id', 'is', null).gte('fecha', desde).lte('fecha', hasta),
    supabase.from('empleados').select('id, nombre, salario_base, riesgo_arl, activo, con_seguridad_social, fecha_inicio').eq('empresa_id', empresaId),
    supabase.from('nomina_pagos').select('empleado_id, quincena, salario_base, comision, horas_extra, incapacidad, detalle').eq('empresa_id', empresaId).eq('periodo', periodo),
  ])
  const items = []
  const estado = (fecha) => fecha < hoy ? 'vencido' : fecha === hoy ? 'hoy' : 'pendiente'

  // Gastos programados: arriendo, servicios, internet y demás.
  programados.forEach(g => {
    const fecha = fechaEnMes(mes, g.dia)
    const pagos = (gastosProg || []).filter(x => x.programado_id === g.id)
    const pagado = g.ultimo_mes === mes
    items.push({
      id: 'prog:' + g.id, tipo: 'programado', titulo: g.nombre, detalle: g.categoria, fecha, ref: g,
      valor: pagado && pagos.length ? pagos.reduce((s, x) => s + Number(x.valor || 0), 0) : Number(g.valor || 0), estimado: !pagado && g.valor_variable,
      estado: pagado ? 'pagado' : estado(fecha), pagadoEl: pagos[0]?.fecha || null,
    })
  })

  // Cuotas de obligaciones financieras con cuota y día de pago.
  // Un crédito que se terminó de pagar este mes sigue saliendo, como pagado.
  oblig.filter(o => (o.estado === 'activa' || cuotaPagadaEn(o, mes)) && Number(o.cuota) > 0 && o.dia_pago && o.fecha_inicio.slice(0, 7) <= mes).forEach(o => {
    const fecha = fechaEnMes(mes, o.dia_pago)
    const pagos = o.pagos.filter(x => mesDeCuota(x) === mes && !esAbonoCapital(x))
    const pagado = pagos.length > 0
    items.push({
      id: 'cuota:' + o.id, tipo: 'cuota', titulo: `Cuota ${o.entidad}`, detalle: `Saldo del crédito $${Math.round(o.saldo).toLocaleString('es-CO')}`, fecha, ref: o,
      valor: pagado ? pagos.reduce((s, x) => s + Number(x.capital || 0) + Number(x.intereses || 0), 0) : Math.min(Number(o.cuota), o.saldo + Math.round(o.saldo * Number(o.tasa_mensual || 0) / 100)),
      estimado: false, estado: pagado ? 'pagado' : estado(fecha), pagadoEl: pagos[0]?.fecha || null,
    })
  })

  // Seguridad social: la planilla que se paga este mes cubre el mes anterior.
  const pilaMes = (pila || []).filter(x => x.periodo === periodo)
  const calculoPila = detallePila(todosEmps || [], p, periodo, pagosPeriodo || [])
  const estimadoPila = calculoPila.total
  if (estimadoPila > 0 || pilaMes.length) {
    const fecha = fechaEnMes(mes, p.dia_pila)
    const pagado = pilaMes.length > 0
    items.push({
      id: 'pila:' + periodo, tipo: 'pila', titulo: `Seguridad social de ${nombreMes(periodo)}`, detalle: 'Salud, pensión, ARL y caja', fecha, ref: { periodo, estimado: estimadoPila, calculo: calculoPila, planillas: pilaMes },
      valor: pagado ? pilaMes.reduce((s, x) => s + Number(x.valor || 0), 0) : estimadoPila, estimado: !pagado,
      estado: pagado ? 'pagado' : estado(fecha), pagadoEl: pilaMes[0]?.fecha || null,
    })
  }

  // Nómina y prestaciones: se liquidan en Nómina, que registra la salida de la cuenta.
  if ((emps || []).length) {
    // Pagado por empleado: la quincena queda pagada solo cuando se les pagó a todos.
    const pagados = new Set((pagosNom || []).map(x => `${x.empleado_id}|${x.periodo}-${x.quincena}`))
    obligacionesLaborales(emps, p, desde, hasta, pagados, await cargarAdelantos(empresaId)).filter(o => o.fecha >= desde && o.fecha <= hasta && o.tipo !== 'pila').forEach(o => {
      if (o.tipo === 'nomina') {
        const pagado = o.pendientes === 0
        items.push({ id: `nomina:${o.mes}-${o.q}:${o.fecha}`, tipo: 'nomina', titulo: o.titulo, detalle: o.detalle, fecha: o.fecha, valor: o.valor, estimado: !pagado, estado: pagado ? 'pagado' : estado(o.fecha), href: '/nomina?vista=liquidacion' })
      } else if (o.titulo === 'Prima de servicios') {
        items.push({ id: 'prima:' + (o.detalle === 'Primer semestre' ? 1 : 2), tipo: 'prima', titulo: 'Prima de servicios', detalle: o.detalle, fecha: o.fecha, sem: o.detalle === 'Primer semestre' ? 1 : 2, href: '/nomina?vista=primas' })
      } else {
        items.push({ id: 'prest:' + o.titulo, tipo: 'prestacion', titulo: o.titulo, detalle: o.detalle, fecha: o.fecha, valor: o.valor, estimado: true, estado: estado(o.fecha), href: '/nomina?vista=liquidacion' })
      }
    })
  }

  // Prima: el mismo cálculo de Nómina › Primas, empleado por empleado, menos lo ya pagado.
  const prima = items.find(i => i.tipo === 'prima')
  if (prima) {
    const { falta, pagado } = await primaPendiente(empresaId, emps, p, Number(hoy.slice(0, 4)), prima.sem, primas)
    Object.assign(prima, falta > 0
      ? { valor: falta, estimado: true, estado: estado(prima.fecha), detalle: `${prima.detalle}${pagado ? ` · ya pagado ${'$' + Math.round(pagado).toLocaleString('es-CO')}` : ''}` }
      : { valor: pagado, estimado: false, estado: 'pagado' })
  }

  const orden = { vencido: 0, hoy: 1, pendiente: 2, pagado: 3 }
  items.sort((a, b) => orden[a.estado] - orden[b.estado] || a.fecha.localeCompare(b.fecha))
  return { mes, items, obligaciones: oblig.filter(o => o.estado === 'activa'), programados, pila: { periodo, estimado: estimadoPila, calculo: calculoPila, pagos: pila || [] } }
}

// Gasto pagado desde una cuenta: queda en Gastos y sale de la cuenta.
export async function registrarGasto({ fecha, categoria, descripcion, valor, cuentaId, programadoId, foto, usuario, vehiculoId, rutaId }) {
  const empresa_id = getEmpresaId()
  const soporte = foto ? await subirSoporte(foto, 'gastos') : null
  const { data: g, error } = await supabase.from('gastos_admin').insert({
    empresa_id, fecha, categoria, descripcion: descripcion || null, valor, registrado_por: usuario, cuenta_id: cuentaId, soporte_url: soporte, programado_id: programadoId || null,
    vehiculo_id: vehiculoId || null, ruta_id: rutaId || null,
  }).select('id').single()
  if (error) throw new Error(error.message)
  if (programadoId) await supabase.from('gastos_programados').update({ ultimo_mes: fecha.slice(0, 7) }).eq('id', programadoId)
  const { error: e2 } = await supabase.from('movimientos_tesoreria').insert({
    empresa_id, cuenta_id: cuentaId, fecha, tipo: 'salida', monto: valor,
    concepto: `Gasto: ${categoria}${descripcion ? ' - ' + descripcion : ''}`, referencia_tipo: 'gasto', referencia_id: g.id,
  })
  if (e2) throw new Error('El gasto quedó registrado, pero no la salida de la cuenta: ' + e2.message)
}

// Planilla de seguridad social pagada desde una cuenta. No es gasto: los
// aportes ya están en la nómina de Finanzas como provisión.
export async function registrarSeguridadSocial({ periodo, fecha, valor, cuentaId, planilla, notas, usuario }) {
  const empresa_id = getEmpresaId()
  const { data, error } = await supabase.from('nomina_seguridad_social').insert({
    empresa_id, periodo, fecha, valor, cuenta_id: cuentaId, planilla: planilla || null, notas: notas || null, registrado_por: usuario,
  }).select('id').single()
  if (error) throw new Error(error.message)
  const { error: e2 } = await supabase.from('movimientos_tesoreria').insert({
    empresa_id, cuenta_id: cuentaId, fecha, tipo: 'salida', monto: valor,
    concepto: `Seguridad social de ${nombreMes(periodo)}${planilla ? ' · planilla ' + planilla : ''}`, referencia_tipo: 'seguridad_social', referencia_id: data.id,
  })
  if (e2) throw new Error('La planilla quedó registrada, pero no la salida de la cuenta: ' + e2.message)
}

// Corregir el valor de una planilla ya registrada (solo Gerencia, con motivo):
// cambia también la salida de la cuenta.
export async function corregirSeguridadSocial(id, valor, motivo, usuario) {
  const { error } = await supabase.rpc('corregir_seguridad_social', { p_id: id, p_valor: valor, p_motivo: motivo, p_usuario: usuario })
  if (error) throw new Error(error.message)
}

// Anular una planilla (solo Gerencia): la plata vuelve a la cuenta.
export async function anularSeguridadSocial(id, usuario) {
  const { error: e1 } = await supabase.from('movimientos_tesoreria').delete().eq('referencia_tipo', 'seguridad_social').eq('referencia_id', id)
  if (e1) throw new Error(e1.message)
  const { error: e2 } = await supabase.from('nomina_seguridad_social').update({ anulado: true, anulado_por: usuario }).eq('id', id)
  if (e2) throw new Error('Se devolvió la plata a la cuenta, pero la planilla no quedó anulada: ' + e2.message)
}
