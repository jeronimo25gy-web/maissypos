'use client'
import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { nombreQuincena, nombreMesQ, textoRango, esCalendario, obligaciones, cargarAdelantos, NOMBRE_TIPO, tipoEmpleado, guardarParametrosParte, rangoQuincena } from '@/lib/nomina'
import CampoFecha from '@/components/CampoFecha'
import InputDinero from '@/components/InputDinero'
import CuentasPago from '@/components/CuentasPago'
import { partesNuevas, salidasDe, repartirEn, textoCuentas, pasoSalidas, enviarPago } from '@/lib/cuentas-varias'
import { cargarDescuentos, cargarComisionPorRuta, cargarPrestamos, liquidar, rangoTodos, cargarAFavor, cargarAplazados, claveDescuento, siguienteQuincena, nombreQCorto, agruparConceptos, cargarPrimas, saldoPrima, cargarPrestamosPasados } from './datos'
import AgregarEnNomina from './AgregarEnNomina'
import { puedeAnular } from '@/lib/permisos'
import { C, $, fechaCorta, Pill, Kpi, Kpis, Tarjeta, H2, Nota, Boton, campo, campoEstilo, Campo, Segmento, Tabla, td, Aviso } from '../gastos/ui'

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
  const [pasan, setPasan] = useState({}) // préstamo -> true: su cuota se cobra en la quincena siguiente
  const [primaValores, setPrimaValores] = useState({}) // empleado -> { 'año-sem': valor } prima incluida en la nómina
  // De qué cuentas sale la nómina de todos y, si alguien se paga distinto, la suya.
  const [partes, setPartes] = useState(() => partesNuevas())
  const [partesEmpleado, setPartesEmpleado] = useState({})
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
    const [{ data: pagos }, { data: novedades }, { data: incapacidades }, prestamos, automaticos, comisionPorRuta, aFavor, aplazados, primasSem, adelantos, prestamosPasados] = await Promise.all([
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
      cargarPrestamosPasados(mes, q),
    ])
    // Pagos de esta quincena; un pago mensual anterior cubre las dos.
    const pagado = {}
    ;(pagos || []).forEach(x => { if (x.quincena === q || x.quincena == null) pagado[x.empleado_id] = x })
    if (otraQuincena) { setCuotas({}); setPasan({}); setPrimaValores({}); setPartes(x => x.length > 1 ? partesNuevas() : x); setPartesEmpleado({}) }
    cargadaPara.current = `${mes}-${q}`
    setD({ pagado, novedades: novedades || [], incapacidades: incapacidades || [], prestamos, automaticos, comisionPorRuta, aFavor, aplazados, primasSem, adelantos, prestamosPasados })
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
  const ctx = d && { mes, q, p, novedades: d.novedades, incapacidades: d.incapacidades, automaticos: d.automaticos, comisionPorRuta: d.comisionPorRuta, vendedores, prestamos: d.prestamos, cuotasEditadas: cuotas, aFavor: d.aFavor.porEmpleado, aplazados: d.aplazados, primas: primasIncluidas, prestamosPasados: d.prestamosPasados }
  const filas = d ? activos.map(e => ({ e, l: liquidar(e, ctx), pago: d.pagado[e.id] })) : []
  const suma = (k) => filas.reduce((s, f) => s + (f.pago ? valorPagado(f.pago, k) : f.l[k]), 0)
  const pendientes = filas.filter(f => !f.pago && f.l.dias > 0)
  const hoy = obtenerFechaActual()
  // Fecha de pago: la más próxima entre los empleados pendientes.
  const fPago = (pendientes.length ? pendientes : filas).map(f => f.l.hasta).sort()[0] || `${mes}-15`
  const faltan = Math.round((new Date(fPago + 'T12:00:00') - new Date(hoy + 'T12:00:00')) / 864e5)
  const hasta90 = new Date(Date.now() + 90 * 864e5).toLocaleDateString('en-CA')
  const calendario = obligaciones(todosActivos, p, hoy, hasta90, null, d?.adelantos)
  // Una quincena del mes pasado que se paga este mes lleva la fecha de hoy: el mes
  // pasado puede estar cerrado y su caja ya está arqueada.
  const fechaPorDefecto = fPago < hoy && fPago.slice(0, 7) === hoy.slice(0, 7) ? fPago : hoy
  const fechaUsar = fechaPago && fechaPago <= hoy ? fechaPago : fechaPorDefecto

  const partesPara = (e) => partesEmpleado[e.id] || partesNuevas(partes.length === 1 ? partes[0].cuentaId : '')
  const totalPendiente = pendientes.reduce((s, f) => s + f.l.neto, 0)

  // Todo lo que deja el pago de un empleado: el registro, la prima y las cuotas
  // que van en él, lo descontado, lo que se le debía y la salida de cada cuenta.
  const pasosPago = (e, l, salidas, k) => {
    const empresaId = getEmpresaId(), fecha = fechaUsar, id = `{{${k}.id}}`
    const cambio = `Los datos de ${e.nombre} cambiaron mientras se pagaba. Actualice la pantalla y revise.`
    const marcar = (tabla, ids, de, valores) => ids.map(x => ({ op: 'cambiar', tabla, donde: { id: x, ...de }, valores: { ...valores, nomina_pago_id: id }, minimo: 1, aviso: cambio }))
    const prestamosAplicados = l.prestamos.filter(x => x.cuota > 0).map(x => ({ prestamo_id: x.id, concepto: x.concepto || 'Préstamo', cuota: x.cuota, numero: x.numeroCuota, num_cuotas: x.num_cuotas, saldo_despues: Math.max(0, x.saldo - x.cuota) }))
    const recobros = {}
    l.tramos.filter(t => t.recobro > 0).forEach(t => { recobros[t.id] = (recobros[t.id] || 0) + t.recobro })
    return [
      { op: 'crear', tabla: 'nomina_pagos', como: k, filas: [{
        empresa_id: empresaId, empleado_id: e.id, periodo: mes, quincena: q,
        salario_base: l.salario, auxilio_transporte: l.auxilio, horas_extra: l.horas, incapacidad: l.incapacidad, incapacidad_recobro: l.recobro,
        deduccion_salud: l.salud, deduccion_pension: l.pension, total_descuentos: l.otrosDescuentos,
        total_bonificaciones: l.bonificaciones, total_a_favor: l.aFavor, comision: l.comision, neto_a_pagar: l.neto,
        detalle_descuentos: l.deducciones.filter(x => !x.aporte).map(x => ({ tipo: x.concepto, fecha, valor: x.valor })),
        detalle: { devengos: l.devengos, deducciones: l.deducciones.map(({ concepto, valor }) => ({ concepto, valor })), prestamos: prestamosAplicados, prestamos_pasados: l.prestamos.filter(x => pasan[x.id] && !x.cuota).map(x => ({ prestamo_id: x.id, a_periodo: sig.mes, a_quincena: sig.q })), tramos: l.tramos.filter(t => t.recobro > 0).map(t => ({ id: t.id, recobro: t.recobro })), total_devengado: l.totalDevengado, total_deducciones: l.totalDeducciones, dias: l.dias, desde: l.desde, hasta: l.hasta },
        cuenta_id: salidas[0]?.cuentaId || null, fecha_pago: `${fecha}T12:00:00-05:00`,
      }] },
      // Prima pagada con la nómina: queda como abono en Primas, ligado a este pago.
      { op: 'crear', tabla: 'nomina_primas', filas: (l.primas || []).map(x => ({
        empresa_id: empresaId, empleado_id: e.id, anio: x.anio, semestre: x.semestre, desde: x.desde, hasta: x.fin, dias: x.dias, base_mensual: x.base, valor: x.valor,
        cuenta_id: salidas[0]?.cuentaId || null, fecha, registrado_por: usuario.nombre, nomina_pago_id: id,
      })) },
      { op: 'crear', tabla: 'nomina_prestamos_abonos', filas: prestamosAplicados.map(x => ({ empresa_id: empresaId, prestamo_id: x.prestamo_id, periodo: mes, fecha, valor: x.cuota, origen: 'nomina', nomina_pago_id: id, registrado_por: usuario.nombre })) },
      ...prestamosAplicados.filter(x => x.saldo_despues <= 0.5).map(x => ({ op: 'cambiar', tabla: 'nomina_prestamos', donde: { id: x.prestamo_id, estado: 'activo' }, valores: { estado: 'pagado' }, minimo: 1, aviso: cambio })),
      // Lo que debe devolver la EPS o ARL queda por cobrar en cada incapacidad.
      ...Object.entries(recobros).map(([inc, valor]) => {
        const antes = d.incapacidades.find(x => x.id === inc)?.valor_recobro ?? null
        return { op: 'cambiar', tabla: 'nomina_incapacidades', donde: { id: inc, valor_recobro: antes }, valores: { valor_recobro: Number(antes || 0) + valor }, minimo: 1, aviso: cambio }
      }),
      ...marcar('nomina_a_favor', l.devengos.filter(x => x.aFavorId).map(x => x.aFavorId), { estado: 'pendiente' }, { estado: 'pagado' }),
      ...marcar('transferencias_ruta', l.deducciones.filter(x => x.transferenciaId).map(x => x.transferenciaId), { estado: 'cargada' }, { estado: 'descontada' }),
      ...marcar('cargos_empleado', l.deducciones.filter(x => x.cargoId).map(x => x.cargoId), { estado: 'cargado' }, { estado: 'descontado' }),
      ...marcar('nomina_aplazados', l.deducciones.filter(x => x.aplazadoId).map(x => x.aplazadoId), {}, {}),
      pasoSalidas(salidas, { total: l.neto, fecha, concepto: `Nómina ${textoRango(l.desde, l.hasta)}${l.prima ? ' y prima' : ''} - ${e.nombre}`, tipo: 'nomina', referencia: id }),
    ].filter(Boolean)
  }

  // Paga a uno o a todos en un solo envío: quedan todos pagados o ninguno. Con
  // varias cuentas, cada empleado sale de la primera que alcance y sigue con la otra.
  const pagarLista = async (lista, suyas, texto) => {
    const negativo = lista.find(f => f.l.neto < 0)
    if (negativo) { alert(`El neto de ${negativo.e.nombre} da negativo (${$(negativo.l.neto)}). Ajuste la cuota del préstamo o los descuentos.`); return }
    const total = lista.reduce((s, f) => s + f.l.neto, 0)
    try {
      const salidas = salidasDe(suyas, total)
      if (!salidas.length) throw new Error('Seleccione la cuenta desde la que se paga la nómina.')
      if (!confirm(`¿Pagar ${texto} por ${$(total)} con fecha ${fechaCorta(fechaUsar)}?${salidas.length > 1 ? ` Sale de ${textoCuentas(salidas, cuentas)}.` : ''}`)) return
      const reparto = repartirEn(salidas, lista.map(f => f.l.neto))
      const pasos = lista.flatMap((f, i) => pasosPago(f.e, f.l, reparto[i], `p${i}`))
      setPagando(lista.length > 1 ? 'todos' : lista[0].e.id)
      await enviarPago({ tipo: 'nomina', usuario: usuario.nombre, datos: pasos, armar: () => pasos })
      setPartes(x => x.length > 1 ? partesNuevas() : x); setPartesEmpleado({})
      cargar()
    } catch (err) { alert(err.message) }
    setPagando(null)
  }
  const pagar = (e, l) => pagarLista([{ e, l }], partesPara(e), `la nómina de ${e.nombre} (${textoRango(l.desde, l.hasta)})`)
  const pagarTodos = () => pagarLista(pendientes, partes, `la nómina de ${pendientes.length === 1 ? pendientes[0].e.nombre : `${pendientes.length} empleados`} (${nombreMesQ(mes, q).toLowerCase()})`)
  // Pasa un descuento de la operación a la quincena siguiente, o lo devuelve.
  const sig = siguienteQuincena(mes, q)
  const [moviendo, setMoviendo] = useState(null)
  // La cuota de un solo préstamo: no se cobra aquí y sale en la siguiente. Se
  // anota al pagar esta quincena.
  const pasarPrestamo = (id, pasa) => {
    setPasan(x => ({ ...x, [id]: pasa }))
    setCuotas(x => { const c = { ...x }; if (pasa) c[id] = '0'; else delete c[id]; return c })
  }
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
          <H2>Liquidación · {nombreMesQ(mes, q).toLowerCase()}</H2>
          {pendientes.length > 0 && usuario.rol === 'admin' && (
            <div className="flex flex-wrap gap-x-4 gap-y-3 items-start">
              <div className="flex-1 min-w-[min(100%,300px)] sm:max-w-[520px]"><CuentasPago cuentas={cuentas} partes={partes} onPartes={setPartes} total={totalPendiente} etiqueta="Pagar desde" disabled={!!pagando} /></div>
              <div className="w-full sm:w-[200px]"><Campo etiqueta="Fecha de pago"><CampoFecha value={fechaUsar} max={hoy} onChange={e => setFechaPago(e.target.value)} aria-label="Fecha de pago" className={campo} style={campoEstilo} /></Campo></div>
              <Boton tono="rojo" className="w-full sm:w-auto sm:mt-[23px] !min-h-[44px]" onClick={pagarTodos} disabled={!!pagando}>{pagando ? 'Pagando…' : `Pagar ${pendientes.length === 1 ? '' : 'a todos '}${$(totalPendiente)}`}</Boton>
            </div>
          )}
          {filas.length === 0 ? <Nota>{inicio && todosActivos.length ? 'Nadie tiene esta quincena en el sistema: es anterior al arranque de la nómina.' : 'Sin empleados activos'}</Nota> : (
            <div className="@container min-w-0"><Tabla columnas={['Empleado', 'Salario', 'Aux. transporte', 'Comisión', 'Horas extra y recargos', 'Propinas y sobrantes', 'Salud y pensión', 'Otras deducciones', 'Neto a pagar']} min={1000}>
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
                              {/* El detalle ocupa lo que se ve, aunque la tabla sea más ancha. */}
                              <div className="sticky left-3" style={{ width: 'calc(100cqw - 24px)' }}>
                              {!pago && usuario.rol === 'admin' && (
                                <AgregarEnNomina e={e} mes={mes} q={q} p={p} usuario={usuario} desde={l.desde} hasta={l.hasta} incapacidades={d.incapacidades}
                                  primas={primasDe(e)} primaValores={primaValores[e.id]} setPrimaValor={(k, v) => setPrimaValores(x => ({ ...x, [e.id]: { ...(x[e.id] || {}), [k]: v } }))} onCambio={cargar} />
                              )}
                              <Detalle l={pago ? null : l} pago={pago} cuotas={cuotas} setCuotas={setCuotas} pasan={pasan} pasarPrestamo={usuario.rol === 'admin' && !pago ? pasarPrestamo : null} q={q} sig={sig} moviendo={moviendo}
                                aplazar={usuario.rol === 'admin' && !pago ? (x) => aplazar(e, x) : null} devolver={usuario.rol === 'admin' && !pago ? devolver : null}
                                anular={pago && puedeAnular(usuario) ? (motivo) => anularPago(e, pago, motivo) : null}
                                pagar={usuario.rol === 'admin' && !pago ? () => pagar(e, l) : null} pagando={!!pagando}
                                cuentas={cuentas} partes={partesPara(e)} setPartes={x => setPartesEmpleado(y => ({ ...y, [e.id]: x }))} />
                              </div>
                            </td></tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </Fragment>
                )
              })}
              <tr>{['Total', $(suma('salario') + suma('incapacidad')), $(suma('auxilio')), $(suma('comision')), $(suma('horas')), $(suma('aFavor')), $(-(suma('salud') + suma('pension'))), $(-suma('otrosDescuentos')), $(filas.reduce((s, f) => s + (f.pago ? Number(f.pago.neto_a_pagar) : f.l.neto), 0))].map((x, i) => <td key={i} style={{ ...td(i === 0), fontWeight: 800, borderBottom: 0, borderTop: `1.5px solid ${C.tinta}` }}>{x}</td>)}</tr>
            </Tabla></div>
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

function Detalle({ l, pago, cuotas, setCuotas, pasan, pasarPrestamo, q, sig, moviendo, aplazar, devolver, anular, pagar, pagando, cuentas, partes, setPartes }) {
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
              <span className="min-w-0">Préstamo{x.concepto && !/^pr[eé]stamo$/i.test(x.concepto.trim()) ? ` ${x.concepto}` : ''} del {fechaCorta(x.fecha)} · saldo {$(x.saldo)} · {q === 2 ? 'cuota de este mes' : 'cuota a cobrar en esta quincena'}
                {x.cuota > 0 && pasarPrestamo && <button type="button" onClick={() => pasarPrestamo(x.id, true)} className="block font-bold underline" style={{ color: C.gris }}>Pasar a la {nombreQCorto(sig.mes, sig.q)}</button>}
                {pasan[x.id] && !x.cuota && pasarPrestamo && <span className="block" style={{ color: C.gris }}>Se cobra en la {nombreQCorto(sig.mes, sig.q)} · <button type="button" onClick={() => pasarPrestamo(x.id, false)} className="font-bold underline">Cobrar en esta</button></span>}
              </span>
              <InputDinero value={cuotas[x.id] ?? (x.sugerida ? String(x.sugerida) : '')} placeholder="$0" onChange={ev => setCuotas({ ...cuotas, [x.id]: ev.target.value })} className={campo} style={{ ...campoEstilo, width: 140 }} />
            </div>
          ))}
        </div>
      )}
      {pagar && (
        <div className="flex flex-wrap gap-x-4 gap-y-3 items-start justify-end">
          <div className="flex-1 min-w-[min(100%,300px)] sm:max-w-[520px]"><CuentasPago cuentas={cuentas} partes={partes} onPartes={setPartes} total={l.neto} etiqueta="Pagar desde" disabled={pagando} /></div>
          <Boton tono="rojo" className="w-full sm:w-auto sm:mt-[23px] !min-h-[44px]" onClick={pagar} disabled={pagando}>{pagando ? 'Pagando…' : `Pagar ${$(l.neto)}`}</Boton>
        </div>
      )}
      {anular && (motivo === null
        ? <div className="flex justify-end"><Boton onClick={() => setMotivo('')}>Anular este pago</Boton></div>
        : (
          <div className="flex flex-col gap-2 rounded-xl p-3" style={{ border: `1.5px solid ${C.linea}`, background: '#fff' }}>
            <span className="text-sm">La plata vuelve a cada cuenta de donde salió, se quitan las cuotas de préstamo de este pago y el empleado queda pendiente para registrarlo de nuevo.</span>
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
