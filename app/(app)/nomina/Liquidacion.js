'use client'
import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { nombreQuincena, nombreMesQ, textoRango, esCalendario, obligaciones, cargarAdelantos, NOMBRE_TIPO, tipoEmpleado, guardarParametrosParte, rangoQuincena } from '@/lib/nomina'
import CampoFecha from '@/components/CampoFecha'
import InputDinero from '@/components/InputDinero'
import { cargarDescuentos, cargarComisionPorRuta, cargarPrestamos, liquidar, rangoTodos, cargarAFavor, cargarAplazados, claveDescuento, siguienteQuincena, nombreQCorto, agruparConceptos, cargarPrimas, saldoPrima } from './datos'
import AgregarEnNomina from './AgregarEnNomina'
import { puedeAnular } from '@/lib/permisos'
import { C, $, fechaCorta, Pill, Kpi, Kpis, Tarjeta, H2, Nota, Boton, campo, campoEstilo, Segmento, Tabla, td, Aviso } from '../gastos/ui'

// Liquidación de la quincena: salario, auxilio, horas extra y recargos,
// comisiones (segunda quincena), deducciones de ley y de la operación, y pago
// desde una cuenta de la empresa.
// Fechas del calendario de obligaciones que cada empresa puede cambiar.
const FECHAS_OBLIGACIONES = [['fecha_prima_1', 'Prima, primer semestre'], ['fecha_prima_2', 'Prima, segundo semestre'], ['fecha_intereses_cesantias', 'Intereses sobre cesantías'], ['fecha_cesantias', 'Consignación de cesantías']]

export default function Liquidacion({ base, usuario, periodo, setPeriodo, irA, recargar }) {
  const { empleados, p, vendedores, cuentas, sinRegistrar } = base
  const { mes, q } = periodo
  const [d, setD] = useState(null)
  const [cuotas, setCuotas] = useState({})
  const [primaValores, setPrimaValores] = useState({}) // empleado -> { 'año-sem': valor } prima incluida en la nómina
  const [cuentaId, setCuentaId] = useState('')
  // Fecha de pago: la nómina del 30 se registra muchas veces el 1 (1 dic: toda
  // la de noviembre quedó en diciembre). Por defecto, el fin de la quincena si ya pasó.
  const [fechaPago, setFechaPago] = useState('')
  // El empleado abierto sobrevive a recargar la página (se guarda en la pestaña del navegador).
  const [abierto, setAbiertoEstado] = useState(() => { try { return sessionStorage.getItem('nomina_abierto') || null } catch { return null } })
  const setAbierto = (id) => { setAbiertoEstado(id); try { id ? sessionStorage.setItem('nomina_abierto', id) : sessionStorage.removeItem('nomina_abierto') } catch { /* sin almacenamiento */ } }
  // Quincena que ya está en pantalla: al volver a cargar la misma (después de
  // pagar, pasar o devolver un descuento) no se borra la tabla ni las cuotas
  // editadas; solo se actualizan los datos.
  const cargadaPara = useRef('')
  const [pagando, setPagando] = useState(null)
  const [fechas, setFechas] = useState(null) // edición de las fechas del calendario
  // Arranque de la nómina en el sistema: solo se liquida a quien tiene en
  // esta quincena días desde esa fecha (ej. Jaime, del 21 de octubre al 4 de
  // noviembre, cuando el arranque fue el 2 de noviembre).
  const inicio = /^\d{4}-\d{2}-\d{2}$/.test(p.inicio_nomina || '') ? p.inicio_nomina : null
  const todosActivos = empleados.filter(e => e.activo)
  const activos = todosActivos.filter(e => !inicio || rangoQuincena(mes, q, e).hasta >= inicio)

  const cargar = useCallback(async () => {
    const otraQuincena = cargadaPara.current !== `${mes}-${q}`
    if (otraQuincena) setD(null)
    const empresaId = getEmpresaId()
    const { desde, hasta } = rangoTodos(activos, mes, q)
    const [{ data: pagos }, { data: novedades }, { data: incapacidades }, prestamos, automaticos, comisionPorRuta, aFavor, aplazados, primasSem, adelantos] = await Promise.all([
      supabase.from('nomina_pagos').select('*').eq('empresa_id', empresaId).eq('periodo', mes),
      supabase.from('nomina_novedades').select('*').eq('empresa_id', empresaId).eq('periodo', mes),
      supabase.from('nomina_incapacidades').select('*').eq('empresa_id', empresaId).eq('anulada', false),
      cargarPrestamos(),
      cargarDescuentos(activos, desde, hasta),
      q === 2 ? cargarComisionPorRuta(mes) : Promise.resolve({}),
      cargarAFavor(activos, inicio && inicio < desde ? inicio : desde, hasta),
      cargarAplazados(mes, q),
      cargarPrimas(mes),
      cargarAdelantos(empresaId),
    ])
    // Pagos de esta quincena; un pago mensual anterior cubre las dos.
    const pagado = {}
    ;(pagos || []).forEach(x => { if (x.quincena === q || x.quincena == null) pagado[x.empleado_id] = x })
    if (otraQuincena) { setCuotas({}); setPrimaValores({}) }
    cargadaPara.current = `${mes}-${q}`
    setD({ pagado, novedades: novedades || [], incapacidades: incapacidades || [], prestamos, automaticos, comisionPorRuta, aFavor, aplazados, primasSem, adelantos })
  }, [mes, q, empleados]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { cargar() }, [cargar])

  // Prima de cada empleado por semestre (el de la quincena y el anterior con saldo).
  const primasDe = (e) => (d?.primasSem || []).map(sem => ({ key: `${sem.anio}-${sem.semestre}`, etiqueta: sem.etiqueta, sem, saldo: saldoPrima(e, p, sem) }))
  const primasIncluidas = {}
  if (d) activos.forEach(e => {
    const lista = primasDe(e).filter(x => x.saldo && Number(primaValores[e.id]?.[x.key] || 0) > 0)
      .map(x => ({ key: x.key, etiqueta: x.etiqueta, anio: x.sem.anio, semestre: x.sem.semestre, fin: x.sem.fin, desde: x.saldo.desde, dias: x.saldo.dias, base: x.saldo.base, valor: Math.min(x.saldo.saldo, Math.round(Number(primaValores[e.id][x.key]) || 0)) }))
    if (lista.length) primasIncluidas[e.id] = lista
  })
  const ctx = d && { mes, q, p, novedades: d.novedades, incapacidades: d.incapacidades, automaticos: d.automaticos, comisionPorRuta: d.comisionPorRuta, vendedores, prestamos: d.prestamos, cuotasEditadas: cuotas, aFavor: d.aFavor.porEmpleado, aplazados: d.aplazados, primas: primasIncluidas }
  const filas = d ? activos.map(e => ({ e, l: liquidar(e, ctx), pago: d.pagado[e.id] })) : []
  const suma = (k) => filas.reduce((s, f) => s + (f.pago ? valorPagado(f.pago, k) : f.l[k]), 0)
  const pendientes = filas.filter(f => !f.pago && f.l.dias > 0)
  const hoy = obtenerFechaActual()
  // Fecha de pago: la más próxima entre los empleados pendientes.
  const fPago = (pendientes.length ? pendientes : filas).map(f => f.l.hasta).sort()[0] || `${mes}-15`
  const faltan = Math.round((new Date(fPago + 'T12:00:00') - new Date(hoy + 'T12:00:00')) / 864e5)
  const hasta90 = new Date(Date.now() + 90 * 864e5).toLocaleDateString('en-CA')
  const calendario = obligaciones(todosActivos, p, hoy, hasta90, null, d?.adelantos)
  const fechaPorDefecto = fPago < hoy ? fPago : hoy
  const fechaUsar = fechaPago && fechaPago <= hoy ? fechaPago : fechaPorDefecto

  const pagar = async (e, l, silencioso) => {
    if (!cuentaId) { alert('Seleccione la cuenta desde la que se paga la nómina.'); return false }
    if (l.neto < 0) { alert(`El neto de ${e.nombre} da negativo (${$(l.neto)}). Ajuste la cuota del préstamo o los descuentos.`); return false }
    if (!silencioso && !confirm(`¿Pagar la nómina de ${e.nombre} (${textoRango(l.desde, l.hasta)}) por ${$(l.neto)} con fecha ${fechaCorta(fechaUsar)}?`)) return false
    setPagando(e.id)
    const empresaId = getEmpresaId()
    const fecha = fechaUsar
    const prestamosAplicados = l.prestamos.filter(x => x.cuota > 0).map(x => ({ prestamo_id: x.id, concepto: x.concepto || 'Préstamo', cuota: x.cuota, numero: x.numeroCuota, num_cuotas: x.num_cuotas, saldo_despues: Math.max(0, x.saldo - x.cuota) }))
    const { data: pago, error } = await supabase.from('nomina_pagos').insert({
      empresa_id: empresaId, empleado_id: e.id, periodo: mes, quincena: q,
      salario_base: l.salario, auxilio_transporte: l.auxilio, horas_extra: l.horas, incapacidad: l.incapacidad, incapacidad_recobro: l.recobro,
      deduccion_salud: l.salud, deduccion_pension: l.pension, total_descuentos: l.otrosDescuentos,
      total_bonificaciones: l.bonificaciones, total_a_favor: l.aFavor, comision: l.comision, neto_a_pagar: l.neto,
      detalle_descuentos: l.deducciones.filter(x => !x.aporte).map(x => ({ tipo: x.concepto, fecha, valor: x.valor })),
      detalle: { devengos: l.devengos, deducciones: l.deducciones.map(({ concepto, valor }) => ({ concepto, valor })), prestamos: prestamosAplicados, tramos: l.tramos.filter(t => t.recobro > 0).map(t => ({ id: t.id, recobro: t.recobro })), total_devengado: l.totalDevengado, total_deducciones: l.totalDeducciones, dias: l.dias, desde: l.desde, hasta: l.hasta },
      cuenta_id: cuentaId, fecha_pago: `${fecha}T12:00:00-05:00`,
    }).select().single()
    if (error) { alert('No se pudo registrar el pago: ' + error.message); setPagando(null); return false }
    const fallos = []
    // Prima pagada con la nómina: queda como abono en Primas, ligado a este pago.
    for (const x of l.primas || []) {
      const { error: epr } = await supabase.from('nomina_primas').insert({
        empresa_id: empresaId, empleado_id: e.id, anio: x.anio, semestre: x.semestre, desde: x.desde, hasta: x.fin, dias: x.dias, base_mensual: x.base, valor: x.valor,
        cuenta_id: cuentaId, fecha, registrado_por: usuario.nombre, nomina_pago_id: pago.id,
      })
      if (epr) fallos.push('abono de la prima')
    }
    for (const x of prestamosAplicados) {
      const { error: ea } = await supabase.from('nomina_prestamos_abonos').insert({ empresa_id: empresaId, prestamo_id: x.prestamo_id, periodo: mes, fecha, valor: x.cuota, origen: 'nomina', nomina_pago_id: pago.id, registrado_por: usuario.nombre })
      if (ea) fallos.push('abono de préstamo')
      else if (x.saldo_despues <= 0.5) await supabase.from('nomina_prestamos').update({ estado: 'pagado' }).eq('id', x.prestamo_id)
    }
    // Lo que debe devolver la EPS o ARL queda por cobrar en cada incapacidad.
    for (const t of l.tramos.filter(x => x.recobro > 0)) {
      const inc = d.incapacidades.find(x => x.id === t.id)
      const { error: ei } = await supabase.from('nomina_incapacidades').update({ valor_recobro: Number(inc?.valor_recobro || 0) + t.recobro }).eq('id', t.id)
      if (ei) fallos.push('saldo por cobrar de la incapacidad')
    }
    const favor = l.devengos.filter(x => x.aFavorId).map(x => x.aFavorId)
    if (favor.length) {
      const { error: ef } = await supabase.from('nomina_a_favor').update({ estado: 'pagado', nomina_pago_id: pago.id }).in('id', favor).eq('estado', 'pendiente')
      if (ef) fallos.push('propinas y sobrantes pagados')
    }
    const transf = l.deducciones.filter(x => x.transferenciaId).map(x => x.transferenciaId)
    if (transf.length) {
      const { error: et } = await supabase.from('transferencias_ruta').update({ estado: 'descontada', nomina_pago_id: pago.id }).in('id', transf).eq('estado', 'cargada')
      if (et) fallos.push('transferencias descontadas')
    }
    const cargos = l.deducciones.filter(x => x.cargoId).map(x => x.cargoId)
    if (cargos.length) {
      const { error: ec } = await supabase.from('cargos_empleado').update({ estado: 'descontado', nomina_pago_id: pago.id }).in('id', cargos).eq('estado', 'cargado')
      if (ec) fallos.push('cargos al empleado descontados')
    }
    const aplazados = l.deducciones.filter(x => x.aplazadoId).map(x => x.aplazadoId)
    if (aplazados.length) {
      const { error: ep } = await supabase.from('nomina_aplazados').update({ nomina_pago_id: pago.id }).in('id', aplazados)
      if (ep) fallos.push('descuentos que venían de otra quincena')
    }
    const { error: em } = await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuentaId, fecha, tipo: 'salida', monto: l.neto, concepto: `Nómina ${textoRango(l.desde, l.hasta)}${l.prima ? ' y prima' : ''} - ${e.nombre}`, referencia_tipo: 'nomina', referencia_id: pago.id })
    if (em) fallos.push('salida de la cuenta')
    if (fallos.length) alert(`El pago de ${e.nombre} quedó registrado, pero falló: ${fallos.join(', ')}.`)
    setPagando(null)
    return true
  }
  // Pasa un descuento de la operación a la quincena siguiente, o lo devuelve.
  const sig = siguienteQuincena(mes, q)
  const [moviendo, setMoviendo] = useState(null)
  const aplazar = async (e, lista) => {
    setMoviendo(e.id)
    const ids = lista.filter(x => x.aplazadoId).map(x => x.aplazadoId)
    const nuevos = lista.filter(x => x.original).map(x => ({ empresa_id: getEmpresaId(), empleado_id: e.id, de_periodo: mes, de_quincena: q, a_periodo: sig.mes, a_quincena: sig.q, concepto: x.original.concepto, fecha: x.original.fecha, valor: x.original.valor, clave: claveDescuento(x.original), registrado_por: usuario.nombre }))
    const r1 = ids.length ? await supabase.from('nomina_aplazados').update({ a_periodo: sig.mes, a_quincena: sig.q }).in('id', ids) : {}
    const r2 = nuevos.length ? await supabase.from('nomina_aplazados').insert(nuevos) : {}
    setMoviendo(null)
    const error = r1.error || r2.error
    if (error) { alert('No se pudo pasar el descuento: ' + error.message); return }
    cargar()
  }
  const devolver = async (lista) => {
    setMoviendo(lista[0].empleado_id)
    const propios = lista.filter(a => a.de_periodo === mes && a.de_quincena === q).map(a => a.id)
    const otros = lista.filter(a => !(a.de_periodo === mes && a.de_quincena === q)).map(a => a.id)
    const r1 = propios.length ? await supabase.from('nomina_aplazados').delete().in('id', propios) : {}
    const r2 = otros.length ? await supabase.from('nomina_aplazados').update({ a_periodo: mes, a_quincena: q }).in('id', otros) : {}
    const error = r1.error || r2.error
    setMoviendo(null)
    if (error) { alert('No se pudo devolver el descuento: ' + error.message); return }
    cargar()
  }
  // Solo Gerencia: anula un pago ya registrado y el empleado vuelve a quedar pendiente.
  const anularPago = async (e, pago, motivo) => {
    const { error } = await supabase.rpc('anular_pago_nomina', { p_pago_id: pago.id, p_motivo: motivo, p_usuario: usuario.nombre })
    if (error) { alert('No se pudo anular: ' + error.message); return false }
    cargar()
    return true
  }
  // Sobrante de una liquidación: a favor del vendedor (se le paga en la nómina)
  // o se queda en la empresa. Una vez decidido no vuelve a salir.
  const [decidiendo, setDecidiendo] = useState(null)
  const decidirSobrante = async (s, aFavor) => {
    setDecidiendo(s.despachoId)
    const nombre = activos.find(e => e.id === s.empleadoId)?.nombre || ''
    const { error } = await supabase.from('nomina_a_favor').insert({
      empresa_id: getEmpresaId(), vendedor_id: s.vendedorId, empleado_id: s.empleadoId || null, fecha: s.fecha, valor: s.valor, origen: 'sobrante',
      concepto: `Sobrante de ruta${s.ruta ? ' ' + s.ruta : ''}`, despacho_id: s.despachoId, estado: aFavor ? 'pendiente' : 'empresa', registrado_por: usuario.nombre,
    })
    setDecidiendo(null)
    if (error) { alert(`No se pudo registrar el sobrante${nombre ? ' de ' + nombre : ''}: ` + error.message); return }
    cargar()
  }
  const pagarTodos = async () => {
    if (!cuentaId) { alert('Seleccione la cuenta desde la que se paga la nómina.'); return }
    const total = pendientes.reduce((s, f) => s + f.l.neto, 0)
    if (!confirm(`¿Pagar la nómina de ${pendientes.length} empleados (${nombreMesQ(mes, q).toLowerCase()}) por ${$(total)} con fecha ${fechaCorta(fechaUsar)}?`)) return
    for (const f of pendientes) { const ok = await pagar(f.e, f.l, true); if (!ok) break }
    cargar()
  }

  // Meses que se pueden liquidar: desde el arranque de la nómina en el sistema
  // (si está definido) hasta el actual; si no, los últimos cuatro.
  const mesesOpc = (() => {
    const out = []; const [y, m] = hoy.slice(0, 7).split('-').map(Number)
    // El mes anterior al arranque solo sale si alguien tiene ahí una quincena
    // que termina después del arranque.
    let desde = inicio ? inicio.slice(0, 7) : null
    if (desde) {
      const anterior = new Date(Number(desde.slice(0, 4)), Number(desde.slice(5, 7)) - 2, 1).toLocaleDateString('en-CA').slice(0, 7)
      if (todosActivos.some(e => rangoQuincena(anterior, 2, e).hasta >= inicio)) desde = anterior
    }
    for (let i = 0; i < (desde ? 24 : 4); i++) {
      const mm = new Date(y, m - 1 - i, 1).toLocaleDateString('en-CA').slice(0, 7)
      if (desde && mm < desde) break
      out.push(mm)
    }
    return out.length ? out : [hoy.slice(0, 7)]
  })()

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2 flex-wrap items-center">
        <select value={mes} onChange={e => setPeriodo({ mes: e.target.value, q })} aria-label="Mes" className="h-10 rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo}>
          {mesesOpc.map(m => <option key={m} value={m}>{nombreQuincena(m).replace(/^\w/, c => c.toUpperCase())}</option>)}
        </select>
        <Segmento etiqueta="Quincena" opciones={[[1, 'Primera quincena'], [2, 'Segunda quincena']]} valor={q} onCambio={v => setPeriodo({ mes, q: v })} />
      </div>
      {!d ? <Nota>Calculando la nómina…</Nota> : (<>
        <Kpis>
          <Kpi rotulo="Nómina de la quincena" valor={$(filas.reduce((s, f) => s + (f.pago ? Number(f.pago.neto_a_pagar) : f.l.neto), 0))} nota={`${nombreMesQ(mes, q)} · ${activos.length} empleados`} />
          {q === 2
            ? <Kpi rotulo="Comisiones" valor={$(suma('comision'))} />
            : <Kpi rotulo="Auxilio de transporte" valor={$(suma('auxilio'))} />}
          <Kpi rotulo="Deducciones" valor={$(filas.reduce((s, f) => s + (f.pago ? Number(f.pago.deduccion_salud) + Number(f.pago.deduccion_pension) + Number(f.pago.total_descuentos) : f.l.totalDeducciones), 0))} />
          <Kpi rotulo={pendientes.length ? 'Fecha de pago' : 'Estado'} valor={pendientes.length ? fechaCorta(fPago) : 'Pagada'} rojo={pendientes.length > 0 && faltan < 0}
            nota={pendientes.length ? (faltan > 0 ? `Faltan ${faltan} días` : faltan === 0 ? 'Hoy' : `Vencida hace ${-faltan} días`) : 'Todos los empleados pagados'} />
        </Kpis>
        {sinRegistrar.length > 0 && (
          <Aviso><b style={{ color: C.tinta }}>{sinRegistrar.length === 1 ? '1 vendedor sin registro en Nómina:' : `${sinRegistrar.length} vendedores sin registro en Nómina:`}</b> {sinRegistrar.map(v => v.nombre + (v.ruta ? ` (${v.ruta})` : '')).join(', ')}. Sin ellos, Costos no incluye su salario en el costo de distribución de su ruta. <button type="button" onClick={() => irA('empleados')} className="font-bold underline" style={{ color: C.tinta }}>Registrar en Empleados</button></Aviso>
        )}
        {usuario.rol === 'admin' && d.aFavor.porConfirmar.length > 0 && (
          <Tarjeta>
            <H2>Sobrantes de ruta por confirmar</H2>
            {d.aFavor.porConfirmar.map((s, i) => (
              <div key={s.despachoId} className="flex flex-wrap items-center justify-between gap-2.5 pt-2.5" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                <span className="min-w-0"><b>{activos.find(e => e.id === s.empleadoId)?.nombre || 'Vendedor'}</b><span className="block text-[13px]" style={{ color: C.gris }}>{[s.ruta, fechaCorta(s.fecha)].filter(Boolean).join(' · ')}</span></span>
                <span className="flex flex-wrap items-center gap-2">
                  <b className="tabular-nums">{$(s.valor)}</b>
                  <Boton onClick={() => decidirSobrante(s, true)} disabled={decidiendo === s.despachoId}>A favor del vendedor</Boton>
                  <Boton onClick={() => decidirSobrante(s, false)} disabled={decidiendo === s.despachoId}>Se queda en la empresa</Boton>
                </span>
              </div>
            ))}
          </Tarjeta>
        )}
        <Tarjeta>
          <div className="flex justify-between items-center gap-2 flex-wrap">
            <H2>Liquidación · {nombreMesQ(mes, q).toLowerCase()}</H2>
            {pendientes.length > 0 && usuario.rol === 'admin' && (
              <span className="flex gap-2 flex-wrap">
                <select value={cuentaId} onChange={e => setCuentaId(e.target.value)} aria-label="Cuenta de pago" className="h-[42px] rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo}>
                  <option value="">Pagar desde…</option>
                  {cuentas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
                <label className="flex items-center gap-2 text-[13px] font-bold" style={{ color: C.gris }}>Fecha de pago
                  <CampoFecha value={fechaUsar} max={hoy} onChange={e => setFechaPago(e.target.value)} aria-label="Fecha de pago" className="h-[42px] rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo} /></label>
                <Boton tono="rojo" onClick={pagarTodos} disabled={!!pagando}>{pagando ? 'Pagando…' : `Pagar ${pendientes.length === 1 ? '' : 'a todos '}${$(pendientes.reduce((s, f) => s + f.l.neto, 0))}`}</Boton>
              </span>
            )}
          </div>
          {filas.length === 0 ? <Nota>{inicio && todosActivos.length ? 'Nadie tiene esta quincena en el sistema: es anterior al arranque de la nómina.' : 'Sin empleados activos'}</Nota> : (
            <Tabla columnas={['Empleado', 'Salario', 'Aux. transporte', 'Comisión', 'Horas extra y recargos', 'Propinas y sobrantes', 'Salud y pensión', 'Otras deducciones', 'Neto a pagar']} min={1000}>
              {['mod', 'ventas', 'admin'].map(t => {
                const grupo = filas.filter(f => tipoEmpleado(f.e) === t)
                if (!grupo.length) return null
                return (
                  <Fragment key={t}>
                    <tr><td colSpan={9} className="text-[12px] font-extrabold uppercase tracking-wider" style={{ background: C.fondo, color: C.gris, padding: '6px 8px' }}>{NOMBRE_TIPO[t]}</td></tr>
                    {grupo.map(({ e, l, pago }) => {
                      const v = (k) => pago ? valorPagado(pago, k) : l[k]
                      return (
                        <Fragment key={e.id}>
                          <tr onClick={() => setAbierto(abierto === e.id ? null : e.id)} className="cursor-pointer" style={abierto === e.id ? { background: C.fondo } : {}}>
                            <td style={td(true)}><b>{e.nombre}</b><span className="block text-[12.5px]" style={{ color: C.gris }}>{e.cargo || 'Sin cargo'}{!esCalendario(e) ? ` · ${textoRango(l.desde, l.hasta)}` : ''}{!pago && l.dias < 15 ? ` · ${l.dias} días` : ''}{!pago && l.diasIncapacidad ? ` · ${l.diasIncapacidad} de incapacidad` : ''}</span></td>
                            <td style={td()}>{$(v('salario') + v('incapacidad'))}</td>
                            <td style={td()}>{v('auxilio') ? $(v('auxilio')) : '—'}</td>
                            <td style={td()}>{v('comision') ? $(v('comision')) : '—'}</td>
                            <td style={td()}>{v('horas') ? $(v('horas')) : '—'}</td>
                            <td style={td()}>{v('aFavor') ? $(v('aFavor')) : '—'}</td>
                            <td style={td()}>{$(-(v('salud') + v('pension')))}</td>
                            <td style={td()}>{v('otrosDescuentos') ? $(-v('otrosDescuentos')) : '—'}</td>
                            <td style={td()}><b>{$(pago ? Number(pago.neto_a_pagar) : l.neto)}</b><span className="block mt-1">{pago ? <Pill tono="verde">Pagada {fechaCorta(pago.fecha_pago)}</Pill> : l.neto < 0 ? <Pill tono="rojo">Neto negativo</Pill> : <Pill tono="ambar">Pendiente</Pill>}</span></td>
                          </tr>
                          {abierto === e.id && (
                            <tr><td colSpan={9} style={{ padding: 12, background: C.fondo, borderBottom: `1px solid ${C.linea}` }}>
                              {!pago && usuario.rol === 'admin' && (
                                <AgregarEnNomina e={e} mes={mes} q={q} p={p} usuario={usuario} desde={l.desde} hasta={l.hasta} incapacidades={d.incapacidades}
                                  primas={primasDe(e)} primaValores={primaValores[e.id]} setPrimaValor={(k, v) => setPrimaValores(x => ({ ...x, [e.id]: { ...(x[e.id] || {}), [k]: v } }))} onCambio={cargar} />
                              )}
                              <Detalle l={pago ? null : l} pago={pago} cuotas={cuotas} setCuotas={setCuotas} q={q} sig={sig} moviendo={moviendo}
                                aplazar={usuario.rol === 'admin' && !pago ? (x) => aplazar(e, x) : null} devolver={usuario.rol === 'admin' && !pago ? devolver : null}
                                anular={pago && puedeAnular(usuario) ? (motivo) => anularPago(e, pago, motivo) : null}
                                pagar={usuario.rol === 'admin' && !pago ? async () => { if (await pagar(e, l)) cargar() } : null} pagando={pagando === e.id} />
                            </td></tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </Fragment>
                )
              })}
              <tr>{['Total', $(suma('salario') + suma('incapacidad')), $(suma('auxilio')), $(suma('comision')), $(suma('horas')), $(suma('aFavor')), $(-(suma('salud') + suma('pension'))), $(-suma('otrosDescuentos')), $(filas.reduce((s, f) => s + (f.pago ? Number(f.pago.neto_a_pagar) : f.l.neto), 0))].map((x, i) => <td key={i} style={{ ...td(i === 0), fontWeight: 800, borderBottom: 0, borderTop: `1.5px solid ${C.tinta}` }}>{x}</td>)}</tr>
            </Tabla>
          )}
        </Tarjeta>
        <Tarjeta>
          <div className="flex justify-between items-center gap-2 flex-wrap">
            <H2>Calendario de obligaciones</H2>
            {usuario.rol === 'admin' && !fechas && <Boton onClick={() => setFechas({ dia_pila: String(p.dia_pila), inicio_nomina: p.inicio_nomina || '', ...Object.fromEntries(FECHAS_OBLIGACIONES.map(([k]) => [k, `${hoy.slice(0, 4)}-${p[k]}`])) })}>Editar fechas</Boton>}
          </div>
          {fechas && (
            <div className="rounded-[14px] p-3 flex flex-col gap-2.5" style={{ background: C.fondo }}>
              <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))' }}>
                <label className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }}>Día de pago de la seguridad social
                  <input inputMode="numeric" value={fechas.dia_pila} onChange={e => setFechas({ ...fechas, dia_pila: e.target.value.replace(/\D/g, '').slice(0, 2) })} className={campo} style={campoEstilo} /></label>
                <label className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }}>Nómina en el sistema desde
                  <CampoFecha value={fechas.inicio_nomina} onChange={e => setFechas({ ...fechas, inicio_nomina: e.target.value })} className={campo} style={campoEstilo} /></label>
                {FECHAS_OBLIGACIONES.map(([k, t]) => (
                  <label key={k} className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }}>{t}
                    <CampoFecha value={fechas[k]} onChange={e => setFechas({ ...fechas, [k]: e.target.value })} className={campo} style={campoEstilo} /></label>
                ))}
              </div>
              <div className="flex gap-2 justify-end">
                <Boton onClick={() => setFechas(null)}>Cancelar</Boton>
                <Boton tono="rojo" onClick={async () => {
                  const dia = parseInt(fechas.dia_pila)
                  if (!(dia >= 1 && dia <= 31) || FECHAS_OBLIGACIONES.some(([k]) => !/^\d{4}-\d{2}-\d{2}$/.test(fechas[k] || ''))) { alert('Revise el día de la seguridad social y las fechas.'); return }
                  try {
                    await guardarParametrosParte(getEmpresaId(), { dia_pila: dia, inicio_nomina: fechas.inicio_nomina || '', ...Object.fromEntries(FECHAS_OBLIGACIONES.map(([k]) => [k, fechas[k].slice(5)])) })
                    setFechas(null); recargar?.()
                  } catch (err) { alert('No se pudo guardar: ' + err.message) }
                }}>Guardar fechas</Boton>
              </div>
            </div>
          )}
          {calendario.length === 0 ? <Nota>Sin obligaciones pendientes hasta el 31 de diciembre.</Nota> : calendario.map((o, i) => {
            const dd = Math.round((new Date(o.fecha + 'T12:00:00') - new Date(hoy + 'T12:00:00')) / 864e5)
            return (
              <div key={i} className="grid gap-2.5 items-center pt-2.5" style={{ gridTemplateColumns: 'minmax(0,1fr) auto', borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                <span className="min-w-0"><b>{o.titulo}</b><span className="block text-[13px]" style={{ color: C.gris }}>{o.detalle}</span></span>
                <span className="text-right flex flex-col items-end gap-1"><b className="tabular-nums">{$(o.valor)}</b><Pill tono={dd <= 0 ? 'rojo' : dd <= 7 ? 'ambar' : 'gris'}>{dd === 0 ? 'Hoy' : fechaCorta(o.fecha)}</Pill></span>
              </div>
            )
          })}
          <Nota>Valores estimados</Nota>
        </Tarjeta>
      </>)}
    </div>
  )
}

// Valores de un pago ya registrado con los mismos nombres que la liquidación.
function valorPagado(pago, k) {
  const n = (x) => Number(x || 0)
  return { salario: n(pago.salario_base), incapacidad: n(pago.incapacidad), auxilio: n(pago.auxilio_transporte), comision: n(pago.comision), horas: n(pago.horas_extra), salud: n(pago.deduccion_salud), pension: n(pago.deduccion_pension), otrosDescuentos: n(pago.total_descuentos), aFavor: n(pago.total_a_favor), neto: n(pago.neto_a_pagar) }[k] || 0
}

function Detalle({ l, pago, cuotas, setCuotas, q, sig, moviendo, aplazar, devolver, anular, pagar, pagando }) {
  const det = l || pago?.detalle || {}
  const devengos = det.devengos || [], deducciones = det.deducciones || []
  const [motivo, setMotivo] = useState(null)
  const [anulando, setAnulando] = useState(false)
  const [abiertos, setAbiertos] = useState({}) // grupo de conceptos desplegado
  const Linea = ({ x, signo, mover, sangria }) => (
    <div className={`flex justify-between gap-3 text-sm ${sangria ? 'pl-3' : ''}`} style={sangria ? { color: C.gris, borderLeft: `2px solid ${C.linea}` } : undefined}>
      <span className="min-w-0">{x.concepto}
        {mover && (x.original || x.aplazadoId) && (
          <button type="button" onClick={() => mover([x])} disabled={!!moviendo} className="block text-[12.5px] font-bold underline disabled:opacity-50" style={{ color: C.gris }}>Pasar a la {nombreQCorto(sig.mes, sig.q)}</button>
        )}
      </span>
      <b className="tabular-nums shrink-0">{signo}{$(x.valor)}</b>
    </div>
  )
  const Col = ({ titulo: t, lista, signo, total, mover }) => (
    <div className="flex flex-col gap-1 min-w-0">
      <span className="text-[12px] font-extrabold uppercase tracking-wider" style={{ color: C.gris }}>{t}</span>
      {agruparConceptos(lista).map((g, i) => {
        if (!g.grupo) return <Linea key={i} x={g.items[0]} signo={signo} mover={mover} />
        const k = t + g.grupo, abierto = !!abiertos[k]
        return (
          <div key={i} className="flex flex-col gap-1">
            <button type="button" onClick={() => setAbiertos(a => ({ ...a, [k]: !abierto }))} aria-expanded={abierto} className="flex justify-between gap-3 text-sm text-left">
              <span className="min-w-0">{g.grupo} <span style={{ color: C.gris }}>· {g.items.length} · {abierto ? 'ocultar' : 'ver detalle'}</span></span>
              <b className="tabular-nums shrink-0">{signo}{$(g.valor)}</b>
            </button>
            {abierto && g.items.map((x, j) => <Linea key={j} x={x} signo={signo} mover={mover} sangria />)}
          </div>
        )
      })}
      <div className="flex justify-between gap-3 text-sm pt-1" style={{ borderTop: `1.5px solid ${C.tinta}` }}><b>Total</b><b className="tabular-nums">{signo}{$(total)}</b></div>
      {mover && lista.filter(x => x.original || x.aplazadoId).length > 1 && (
        <div className="flex justify-end pt-1"><Boton onClick={() => mover(lista.filter(x => x.original || x.aplazadoId))} disabled={!!moviendo}>Pasar todos a la {nombreQCorto(sig.mes, sig.q)}</Boton></div>
      )}
    </div>
  )
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <Col titulo="Devengado" lista={devengos} signo="" total={det.totalDevengado ?? det.total_devengado ?? 0} />
        <Col titulo="Deducciones" lista={deducciones} signo="−" total={det.totalDeducciones ?? det.total_deducciones ?? 0} mover={aplazar} />
      </div>
      {l?.pasados?.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] font-extrabold uppercase tracking-wider" style={{ color: C.gris }}>Pasados a otra quincena</span>
          {l.pasados.map(a => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">{a.concepto} ({a.fecha}) <span style={{ color: C.gris }}>· se cobra en la {nombreQCorto(a.a_periodo, a.a_quincena)}</span></span>
              <span className="flex items-center gap-3 shrink-0"><b className="tabular-nums">{$(a.valor)}</b>{devolver && <button type="button" onClick={() => devolver([a])} disabled={!!moviendo} className="text-[13px] font-bold underline disabled:opacity-50" style={{ color: C.gris }}>Cobrar en esta</button>}</span>
            </div>
          ))}
          {devolver && l.pasados.length > 1 && <div className="flex justify-end pt-1"><Boton onClick={() => devolver(l.pasados)} disabled={!!moviendo}>Cobrar todos en esta quincena</Boton></div>}
        </div>
      )}
      {l?.prestamos?.length > 0 && (
        <div className="flex flex-col gap-2">
          {l.prestamos.map(x => (
            <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">Préstamo{x.concepto ? ` ${x.concepto}` : ''} · saldo {$(x.saldo)} · {q === 2 ? 'cuota de este mes' : 'cuota a cobrar en esta quincena'}</span>
              <InputDinero value={cuotas[x.id] ?? (x.sugerida ? String(x.sugerida) : '')} placeholder="$0" onChange={ev => setCuotas({ ...cuotas, [x.id]: ev.target.value })} className={campo} style={{ ...campoEstilo, width: 140 }} />
            </div>
          ))}
        </div>
      )}
      {pagar && <div className="flex justify-end"><Boton tono="rojo" onClick={pagar} disabled={pagando}>{pagando ? 'Pagando…' : `Pagar ${$(l.neto)}`}</Boton></div>}
      {anular && (motivo === null
        ? <div className="flex justify-end"><Boton onClick={() => setMotivo('')}>Anular este pago</Boton></div>
        : (
          <div className="flex flex-col gap-2 rounded-xl p-3" style={{ border: `1.5px solid ${C.linea}`, background: '#fff' }}>
            <span className="text-sm">La plata vuelve a la cuenta, se quitan las cuotas de préstamo de este pago y el empleado queda pendiente para registrarlo de nuevo.</span>
            <input value={motivo} onChange={ev => setMotivo(ev.target.value)} placeholder="Motivo de la anulación" className={campo} style={campoEstilo} />
            <div className="flex gap-2 justify-end">
              <Boton onClick={() => setMotivo(null)}>Cancelar</Boton>
              <Boton tono="alerta" disabled={anulando || !motivo.trim()} onClick={async () => { setAnulando(true); const ok = await anular(motivo.trim()); setAnulando(false); if (ok) setMotivo(null) }}>{anulando ? 'Anulando…' : 'Anular pago'}</Boton>
            </div>
          </div>
        ))}
    </div>
  )
}
