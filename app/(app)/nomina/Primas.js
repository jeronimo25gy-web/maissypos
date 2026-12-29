'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { primaDe, tienePrima, semestrePrima } from '@/lib/nomina'
import InputDinero from '@/components/InputDinero'
import CampoFecha from '@/components/CampoFecha'
import CuentasPago from '@/components/CuentasPago'
import { partesNuevas, salidasDe, repartirEn, textoCuentas, pasoSalidas, enviarPago, cuentasDeRegistros } from '@/lib/cuentas-varias'
import { C, $, titulo, campo, campoEstilo, Campo, Boton, Pill } from '../gastos/ui'

// Prima de servicios (art. 306 C.S.T.): un mes de salario por año, pagado en
// dos mitades (30 de junio y 20 de diciembre). Por empleado:
//   valor = base mensual × días trabajados en el semestre / 360
// La base es el salario más el auxilio de transporte, más el promedio mensual
// de lo variable (comisiones y horas extra) pagado en el semestre. Días y base
// se pueden corregir antes de pagar. Se puede pagar por abonos: cada abono es
// una fila con lo que salió ese día y el saldo es el total menos lo abonado.
// No es gasto en Finanzas: ya se provisiona
// con cada nómina; aquí solo sale la plata de la cuenta.
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
const NOMBRE = { 1: 'Primer semestre', 2: 'Segundo semestre' }

export default function Primas({ base, usuario }) {
  const hoy = obtenerFechaActual()
  const añoHoy = Number(hoy.slice(0, 4)), semHoy = Number(hoy.slice(5, 7)) <= 6 ? 1 : 2
  // Semestre anterior, actual y siguiente (para adelantar prima).
  const opciones = [semHoy === 2 ? [añoHoy, 1] : [añoHoy - 1, 2], [añoHoy, semHoy], semHoy === 1 ? [añoHoy, 2] : [añoHoy + 1, 1]]
  const [sel, setSel] = useState(`${añoHoy}-${semHoy}`)
  const [año, sem] = sel.split('-').map(Number)
  const { ini, fin } = semestrePrima(año, sem)
  const limite = `${año}-${sem === 1 ? (base?.p?.fecha_prima_1 || '06-30') : (base?.p?.fecha_prima_2 || '12-20')}`
  const [pagadas, setPagadas] = useState(null)
  const [variable, setVariable] = useState({})
  const [ajustes, setAjustes] = useState({})
  const [guardados, setGuardados] = useState({})
  const [marcados, setMarcados] = useState({})
  const [partes, setPartes] = useState(() => partesNuevas())
  const [fecha, setFecha] = useState(hoy)
  const [guardando, setGuardando] = useState(false)
  const [confirmar, setConfirmar] = useState(false)
  const [anulando, setAnulando] = useState(null)
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')

  const cargar = useCallback(async () => {
    const id = getEmpresaId()
    const [{ data: ps }, { data: pagos }, { data: gs }] = await Promise.all([
      supabase.from('nomina_primas').select('*, cuentas(nombre)').eq('empresa_id', id).eq('anio', año).eq('semestre', sem).eq('anulado', false).order('fecha').order('created_at'),
      supabase.from('nomina_pagos').select('empleado_id, periodo, comision, horas_extra').eq('empresa_id', id).gte('periodo', ini.slice(0, 7)).lte('periodo', fin.slice(0, 7)),
      supabase.from('nomina_primas_ajustes').select('*').eq('empresa_id', id).eq('anio', año).eq('semestre', sem),
    ])
    setGuardados(Object.fromEntries((gs || []).map(g => [g.empleado_id, g])))
    // Promedio mensual de lo variable: lo pagado en el semestre entre los meses con nómina.
    const v = {}
    ;(pagos || []).forEach(p => {
      const x = (v[p.empleado_id] = v[p.empleado_id] || { total: 0, meses: new Set() })
      x.total += Number(p.comision || 0) + Number(p.horas_extra || 0); x.meses.add(p.periodo)
    })
    setVariable(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.meses.size ? x.total / x.meses.size : 0])))
    // De qué cuentas salió cada abono; el que va en la nómina, de las de ese pago.
    const de = await cuentasDeRegistros('nomina', (ps || []).map(x => x.nomina_pago_id || x.id)).catch(() => ({}))
    setPagadas((ps || []).map(x => ({ ...x, salidas: de[x.nomina_pago_id || x.id] || [] })))
  }, [año, sem, ini, fin])
  useEffect(() => { setPagadas(null); setAjustes({}); setMarcados({}); setConfirmar(false); setAviso(''); cargar() }, [cargar])

  if (!base || !pagadas) return <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>
  const p = base.p
  const abonosDe = {}
  pagadas.forEach(x => { (abonosDe[x.empleado_id] = abonosDe[x.empleado_id] || []).push(x) })
  const filas = base.empleados.filter(e => e.activo && tienePrima(e, fin)).map(e => {
    const { sal, aux, varProm, desde, dias: diasCalc } = primaDe(e, p, variable[e.id], ini, fin)
    const abonos = abonosDe[e.id] || []
    const ultimo = abonos[abonos.length - 1]
    // Con abonos ya hechos, la base y los días son los del último abono (así el saldo no cambia solo).
    // Lo corregido y guardado manda; si no, lo del último abono; si no, el cálculo.
    const g = guardados[e.id]
    const diasDef = g?.dias != null ? Number(g.dias) : ultimo ? Number(ultimo.dias) : diasCalc
    const baseDef = g?.base_mensual != null ? Number(g.base_mensual) : ultimo ? Number(ultimo.base_mensual) : sal + aux + varProm
    const a = ajustes[e.id] || {}
    const dias = a.dias != null && a.dias !== '' ? Math.max(0, Math.min(180, parseInt(a.dias) || 0)) : diasDef
    const baseMes = a.base != null && a.base !== '' ? Number(a.base) || 0 : baseDef
    const total = Math.round(baseMes * dias / 360)
    const abonado = abonos.reduce((s, x) => s + Number(x.valor || 0), 0)
    const saldo = Math.max(0, total - abonado)
    const pagar = a.pagar != null && a.pagar !== '' ? Math.min(saldo, Number(a.pagar) || 0) : saldo
    // Los campos se muestran según el saldo sin ajustes: si dependieran de lo que se
    // está escribiendo, al borrar la base el total queda en 0 y los campos desaparecen.
    const editable = Math.round(baseDef * diasDef / 360) - abonado > 0 || ajustes[e.id] != null
    // Cambió la base o los días frente a lo que hay guardado: falta guardar.
    const sinGuardar = baseMes !== baseDef || dias !== diasDef
    return { e, g, sal, aux, varProm, desde, dias, diasCalc, diasDef, baseDef, baseMes, total, abonos, abonado, saldo, pagar, editable, sinGuardar, pagada: abonos.length > 0 && saldo === 0 && !editable, sinIngreso: !e.fecha_inicio }
  })
  const porPagar = filas.filter(f => f.saldo > 0)
  const escogidas = porPagar.filter(f => marcados[f.e.id] === true && f.pagar > 0)
  const totalEscogido = escogidas.reduce((s, f) => s + f.pagar, 0)
  const totalPagado = pagadas.reduce((s, x) => s + Number(x.valor || 0), 0)
  const conAbonos = new Set(pagadas.map(x => x.empleado_id)).size
  const setAjuste = (id, k, v) => { setAjustes({ ...ajustes, [id]: { ...(ajustes[id] || {}), [k]: v } }); setConfirmar(false) }
  const etiqueta = `${NOMBRE[sem].toLowerCase()} ${año}`
  const sinAjuste = (id, ...ks) => { const a = { ...(ajustes[id] || {}) }; ks.forEach(k => delete a[k]); return a }

  // Guarda la base y los días que se ven para ese empleado y semestre.
  const guardarAjuste = async (f) => {
    const { error: e1 } = await supabase.from('nomina_primas_ajustes').upsert({
      empresa_id: getEmpresaId(), empleado_id: f.e.id, anio: año, semestre: sem, base_mensual: f.baseMes, dias: f.dias, usuario: usuario.nombre, updated_at: new Date().toISOString(),
    }, { onConflict: 'empresa_id,empleado_id,anio,semestre' })
    return e1
  }
  const guardar = async (f) => {
    setGuardando(true); setError('')
    const e1 = await guardarAjuste(f)
    setGuardando(false)
    if (e1) { setError('No se pudo guardar: ' + e1.message); return }
    setAjustes({ ...ajustes, [f.e.id]: sinAjuste(f.e.id, 'base', 'dias') })
    cargar()
  }
  const volverAlCalculo = async (f) => {
    setGuardando(true); setError('')
    const { error: e1 } = await supabase.from('nomina_primas_ajustes').delete().eq('id', f.g.id)
    setGuardando(false)
    if (e1) { setError('No se pudo quitar la corrección: ' + e1.message); return }
    setAjustes({ ...ajustes, [f.e.id]: sinAjuste(f.e.id, 'base', 'dias') })
    cargar()
  }

  // Lo escogido por cuenta, o el aviso de lo que falta.
  const salidasEscogidas = () => {
    const l = salidasDe(partes, totalEscogido)
    if (!l.length) throw new Error('Escoja de qué cuenta sale la plata.')
    return l
  }
  // Todos los empleados escogidos en un solo envío: quedan todos pagados o ninguno.
  const pagar = async () => {
    if (!escogidas.length) { setError('No hay empleados escogidos.'); return }
    setGuardando(true); setError('')
    try {
      const id = getEmpresaId(), reparto = repartirEn(salidasEscogidas(), escogidas.map(f => f.pagar))
      for (const f of escogidas.filter(x => x.sinGuardar)) {
        const e1 = await guardarAjuste(f)
        if (e1) throw new Error(`No se guardó la base de ${f.e.nombre} y no se pagó nada: ${e1.message}`)
      }
      const pasos = escogidas.flatMap((f, i) => [
        { op: 'crear', tabla: 'nomina_primas', como: `p${i}`, filas: [{
          empresa_id: id, empleado_id: f.e.id, anio: año, semestre: sem, desde: f.desde, hasta: fin, dias: f.dias, base_mensual: f.baseMes, valor: f.pagar,
          cuenta_id: reparto[i][0].cuentaId, fecha, registrado_por: usuario.nombre,
        }] },
        pasoSalidas(reparto[i], { total: f.pagar, fecha, concepto: `Prima de servicios ${etiqueta} - ${f.e.nombre}${f.pagar < f.saldo || f.abonos.length ? ' (abono)' : ''}`, tipo: 'nomina', referencia: `{{p${i}.id}}` }),
      ])
      await enviarPago({ tipo: 'primas', usuario: usuario.nombre, datos: pasos, armar: () => pasos })
      setAviso(`Prima pagada o abonada a ${escogidas.length} ${escogidas.length === 1 ? 'empleado' : 'empleados'}: ${$(totalEscogido)}.`)
      setAjustes({}); setMarcados({}); setPartes(partesNuevas(partes[0].cuentaId)); setConfirmar(false)
      cargar()
    } catch (e) { setError(e.message) }
    setGuardando(false)
  }

  const anular = async (x) => {
    setGuardando(true); setError('')
    try {
      await enviarPago({ tipo: 'anular_prima', usuario: usuario.nombre, datos: [x.id], armar: () => [
        { op: 'cambiar', tabla: 'nomina_primas', donde: { id: x.id, anulado: false }, valores: { anulado: true, anulado_por: usuario.nombre }, minimo: 1, aviso: 'Ese pago ya estaba anulado.' },
        { op: 'quitar', tabla: 'movimientos_tesoreria', donde: { referencia_tipo: 'nomina', referencia_id: x.id } },
      ] })
    } catch (e) { setError(e.message) }
    setGuardando(false); setAnulando(null); cargar()
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0" style={titulo}>Prima de servicios · {NOMBRE[sem].toLowerCase()} {año}</h2>
        <div className="flex gap-1 rounded-full p-1 bg-white" role="group" aria-label="Semestre">
          {opciones.map(([y, s]) => (
            <button key={`${y}-${s}`} type="button" aria-pressed={sel === `${y}-${s}`} onClick={() => setSel(`${y}-${s}`)} className="rounded-full min-h-[36px] px-3.5 text-[13.5px] font-bold"
              style={sel === `${y}-${s}` ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { color: C.gris }}>{s === 1 ? '1er' : '2º'} semestre {y}</button>
          ))}
        </div>
      </div>

      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))' }}>
        <Cifra rotulo="Por pagar" valor={$(porPagar.reduce((s, f) => s + f.saldo, 0))} nota={`${porPagar.length} ${porPagar.length === 1 ? 'empleado' : 'empleados'}`} />
        <Cifra rotulo="Ya pagada" valor={$(totalPagado)} nota={`${conAbonos} ${conAbonos === 1 ? 'empleado' : 'empleados'} · ${pagadas.length} ${pagadas.length === 1 ? 'pago' : 'pagos'}`} />
        <Cifra rotulo="Fecha límite" valor={fechaCorta(limite)} nota={limite < hoy && porPagar.length ? 'Vencida' : limite >= hoy ? `Faltan ${Math.round((new Date(limite + 'T12:00:00') - new Date(hoy + 'T12:00:00')) / 864e5)} días` : 'Al día'} rojo={limite < hoy && porPagar.length > 0} />
      </div>

      <div className="bg-white rounded-[18px] p-4 flex flex-col">
        {filas.length === 0 && <span className="text-[14px] py-2" style={{ color: C.gris }}>Ningún empleado con prestaciones en este semestre</span>}
        {filas.map((f, i) => {
          const marcado = f.saldo > 0 && marcados[f.e.id] === true
          return (
            <div key={f.e.id} data-fila className="py-3 flex flex-col gap-2" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
              <div className="flex justify-between items-start gap-3 flex-wrap">
                <label className="flex items-start gap-3 min-w-0 cursor-pointer">
                  {f.editable && <input type="checkbox" checked={marcado} onChange={e => { setMarcados({ ...marcados, [f.e.id]: e.target.checked }); setConfirmar(false) }} className="mt-1 w-5 h-5 shrink-0 accent-[#1C1B19]" aria-label={`Pagar a ${f.e.nombre}`} />}
                  <span className="min-w-0 leading-tight"><b className="text-[15px]">{f.e.nombre}</b>
                    <span className="block text-[12.5px]" style={{ color: C.gris }}>{f.e.cargo || 'Empleado'} · desde {fechaCorta(f.desde)}{f.sinIngreso ? ' (sin fecha de ingreso)' : ''}</span></span>
                </label>
                <span className="text-right">
                  <b className="text-[20px] tabular-nums" style={titulo}>{$(f.total)}</b>
                  <span className="block">{f.pagada ? <Pill tono="verde">Pagada</Pill> : f.abonado > 0 ? <Pill tono="ambar">Debe {$(f.saldo)}</Pill> : <Pill tono={limite < hoy ? 'rojo' : 'ambar'}>Por pagar</Pill>}</span>
                </span>
              </div>
              {f.abonos.map(x => (
                <div key={x.id} className="flex justify-between gap-2 flex-wrap text-[13px]" style={{ color: C.gris }}>
                  <span><b style={{ color: C.tinta }}>{$(x.valor)}</b> el {fechaCorta(x.fecha)} · {x.nomina_pago_id ? 'con la nómina, desde' : 'desde'} {textoCuentas(x.salidas, base.cuentas, !x.nomina_pago_id) || x.cuentas?.nombre || 'cuenta'} · {x.registrado_por}</span>
                  {x.nomina_pago_id ? <span className="text-[12.5px]">Se anula anulando ese pago de nómina</span> : usuario.gerencia && (anulando === x.id
                    ? <span className="flex gap-2"><Boton tono="alerta" onClick={() => anular(x)} disabled={guardando}>Sí, anular</Boton><Boton onClick={() => setAnulando(null)}>Cancelar</Boton></span>
                    : <button type="button" onClick={() => setAnulando(x.id)} className="text-[13px] font-bold underline underline-offset-4" style={{ color: C.tinta }}>Anular</button>)}
                </div>
              ))}
              {f.editable && (
                <div className="grid gap-2 items-end" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))' }}>
                  {!f.abonos.length && <>
                    <Dato rotulo="Salario" valor={$(f.sal)} />
                    <Dato rotulo="Auxilio de transporte" valor={f.aux ? $(f.aux) : '—'} />
                    <Dato rotulo="Promedio variable" valor={f.varProm ? $(f.varProm) : '—'} />
                  </>}
                  <Campo etiqueta="Base mensual"><InputDinero value={ajustes[f.e.id]?.base ?? String(f.baseDef)} onChange={e => setAjuste(f.e.id, 'base', e.target.value)} className={campo} style={campoEstilo} /></Campo>
                  <Campo etiqueta={`Días (de ${f.diasCalc})`}><input inputMode="numeric" value={ajustes[f.e.id]?.dias ?? String(f.diasDef)} onChange={e => setAjuste(f.e.id, 'dias', e.target.value.replace(/\D/g, ''))} className={campo} style={campoEstilo} /></Campo>
                  <Campo etiqueta={f.abonado ? `Pagar ahora (debe ${$(f.saldo)})` : 'Pagar ahora'}><InputDinero value={ajustes[f.e.id]?.pagar ?? String(f.saldo)} onChange={e => setAjuste(f.e.id, 'pagar', e.target.value)} className={campo} style={campoEstilo} /></Campo>
                </div>
              )}
              {(f.sinGuardar || f.g) && (
                <div className="flex items-center gap-3 flex-wrap text-[13px]" style={{ color: C.gris }}>
                  {f.sinGuardar
                    ? <>
                        <span>Base o días cambiados sin guardar</span>
                        <Boton tono="tinta" onClick={() => guardar(f)} disabled={guardando}>Guardar</Boton>
                        <button type="button" onClick={() => setAjustes({ ...ajustes, [f.e.id]: sinAjuste(f.e.id, 'base', 'dias') })} className="font-bold underline underline-offset-4" style={{ color: C.tinta }}>Descartar</button>
                      </>
                    : <>
                        <span>Corregido por {f.g.usuario || 'sin usuario'} el {fechaCorta(f.g.updated_at.slice(0, 10))}</span>
                        <button type="button" onClick={() => volverAlCalculo(f)} disabled={guardando} className="font-bold underline underline-offset-4" style={{ color: C.tinta }}>Volver al cálculo</button>
                      </>}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {porPagar.length > 0 && (
        <div className="bg-white rounded-[18px] p-4 flex flex-col gap-3">
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
            <CuentasPago cuentas={base.cuentas} partes={partes} onPartes={x => { setPartes(x); setError(''); setConfirmar(false) }} total={totalEscogido} disabled={guardando} />
            <Campo etiqueta="Fecha de pago"><CampoFecha value={fecha} max={hoy} onChange={e => e.target.value && setFecha(e.target.value)} className={campo} style={campoEstilo} /></Campo>
          </div>
          {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
          {confirmar ? (
            <div className="flex flex-wrap gap-2 items-center justify-between rounded-xl p-3" style={{ background: C.suave }}>
              <span className="text-[14px]">Sale {$(totalEscogido)} de {textoCuentas(salidasDe(partes, totalEscogido), base.cuentas)} el {fechaCorta(fecha)} para {escogidas.length} {escogidas.length === 1 ? 'empleado' : 'empleados'}.</span>
              <span className="flex gap-2"><Boton tono="rojo" onClick={pagar} disabled={guardando}>{guardando ? 'Pagando…' : 'Confirmar pago'}</Boton><Boton onClick={() => setConfirmar(false)}>Cancelar</Boton></span>
            </div>
          ) : (
            <Boton tono="rojo" className="self-start min-h-[46px]" disabled={!escogidas.length} onClick={() => { try { salidasEscogidas(); setError(''); setConfirmar(true) } catch (e) { setError(e.message) } }}>
              {escogidas.length ? `Pagar a ${escogidas.length} ${escogidas.length === 1 ? 'empleado' : 'empleados'} · ${$(totalEscogido)}` : 'Marque a quién va a pagar'}
            </Boton>
          )}
        </div>
      )}
      {aviso && <b className="text-[14px]" style={{ color: C.verde }}>{aviso}</b>}
    </div>
  )
}

function Cifra({ rotulo, valor, nota, rojo }) {
  return (
    <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-1 min-w-0">
      <span className="text-[13px] font-bold" style={{ color: C.gris }}>{rotulo}</span>
      <span className="cifra-caja"><b className="cifra leading-tight tabular-nums" style={{ ...titulo, color: rojo ? C.rojo : C.tinta, '--cifra-max': '24px' }}>{valor}</b></span>
      {nota && <span className="text-[13px]" style={{ color: rojo ? C.rojo : C.gris }}>{nota}</span>}
    </div>
  )
}

function Dato({ rotulo, valor }) {
  return <div className="flex flex-col gap-1 min-w-0"><span className="text-[13px] font-bold" style={{ color: C.gris }}>{rotulo}</span><b className="h-11 flex items-center tabular-nums text-[15px]">{valor}</b></div>
}
