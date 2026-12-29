'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { conAuxilio, conPrestaciones, dias360 } from '@/lib/nomina'
import { subirSoporte, verSoporte } from '@/lib/soportes'
import InputDinero from '@/components/InputDinero'
import CampoFecha from '@/components/CampoFecha'
import CuentasPago from '@/components/CuentasPago'
import { partesNuevas, salidasDe, textoCuentas, enviarPago, cuentasDeRegistros } from '@/lib/cuentas-varias'
import { C, $, titulo, campo, campoEstilo, Campo, Boton, Pill, Tarjeta, H2, Nota } from '../gastos/ui'

// Cesantías, intereses y vacaciones que se le pagan al empleado durante el año
// o al terminar el contrato.
//   cesantías  = base mensual × días / 360 (salario, auxilio y promedio variable)
//   intereses  = cesantías × días × 12% / 360
//   vacaciones = (salario + comisiones promedio) × días / 720 (sin auxilio)
// El valor se puede corregir. Los días arrancan después de lo último pagado.
// No es gasto en Finanzas: ya se provisiona con cada nómina; aquí solo sale la
// plata de la cuenta. Lo pagado se resta de lo que vence en enero y febrero.
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
const siguiente = (f) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.toLocaleDateString('en-CA') }
const mayor = (l) => l.filter(Boolean).sort().at(-1) || null
const MOTIVOS = ['Vivienda: compra, mejora o remodelación', 'Educación', 'Vacaciones', 'Terminación del contrato']
const CONCEPTOS = [['cesantias', 'Cesantías'], ['intereses', 'Intereses de cesantías'], ['vacaciones', 'Vacaciones']]

export default function Prestaciones({ base, usuario }) {
  const hoy = obtenerFechaActual()
  const { empleados, cuentas, p } = base
  const activos = empleados.filter(e => e.activo && conPrestaciones(e))
  const [pagos, setPagos] = useState(null)
  const [variable, setVariable] = useState({})
  const [empId, setEmpId] = useState('')
  const [f, setF] = useState({})
  const [partes, setPartes] = useState(() => partesNuevas())
  const [confirmar, setConfirmar] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [anulando, setAnulando] = useState(null)
  const [motivoAnular, setMotivoAnular] = useState('')
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')

  const cargar = useCallback(async () => {
    const id = getEmpresaId(), año = obtenerFechaActual().slice(0, 4)
    const [{ data: ps, error: e1 }, { data: nom }] = await Promise.all([
      supabase.from('nomina_prestaciones').select('*, cuentas(nombre)').eq('empresa_id', id).order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(200),
      supabase.from('nomina_pagos').select('empleado_id, periodo, comision, horas_extra').eq('empresa_id', id).gte('periodo', `${año}-01`),
    ])
    if (e1) setError('No se pudieron cargar los pagos: ' + e1.message)
    // Promedio mensual de comisiones y de horas extra entre los meses con nómina.
    const v = {}
    ;(nom || []).forEach(x => { const a = (v[x.empleado_id] = v[x.empleado_id] || { com: 0, he: 0, meses: new Set() }); a.com += Number(x.comision || 0); a.he += Number(x.horas_extra || 0); a.meses.add(x.periodo) })
    setVariable(Object.fromEntries(Object.entries(v).map(([k, a]) => [k, { com: a.com / a.meses.size, he: a.he / a.meses.size }])))
    const de = await cuentasDeRegistros('nomina', (ps || []).map(x => x.id)).catch(() => ({}))
    setPagos((ps || []).map(x => ({ ...x, salidas: de[x.id] || [] })))
  }, [])
  useEffect(() => { cargar() }, [cargar])

  if (!pagos) return <p className="text-sm py-10 text-center" style={{ color: C.gris }}>{error || 'Cargando…'}</p>

  const e = activos.find(x => x.id === empId)
  const set = (k, v) => { setF(a => ({ ...a, [k]: v })); setConfirmar(false); setError('') }
  const escoger = (id) => { setEmpId(id); setF({ fecha: hoy, incluye: {} }); setPartes(x => partesNuevas(x[0].cuentaId)); setConfirmar(false); setError(''); setAviso('') }

  let c = null
  if (e) {
    const suyos = pagos.filter(x => x.empleado_id === e.id && !x.anulado)
    const var_ = variable[e.id] || { com: 0, he: 0 }
    const sal = Number(e.salario_base || 0), aux = conAuxilio(e, sal, p) ? Number(p.auxilio_transporte || 0) : 0
    const cesDesde = f.cesDesde || mayor([`${hoy.slice(0, 4)}-01-01`, e.fecha_inicio, ...suyos.filter(x => x.ces_hasta).map(x => siguiente(x.ces_hasta))])
    const vacDesde = f.vacDesde || mayor([e.fecha_inicio || `${hoy.slice(0, 4)}-01-01`, ...suyos.filter(x => x.vac_hasta).map(x => siguiente(x.vac_hasta))])
    const corte = f.fecha || hoy
    const cesHasta = f.cesHasta || corte, vacHasta = f.vacHasta || corte
    const cesDias = Math.max(0, dias360(cesDesde, cesHasta)), vacDias = Math.max(0, dias360(vacDesde, vacHasta))
    const cesBase = Math.round(sal + aux + var_.com + var_.he), vacBase = Math.round(sal + var_.com)
    const calc = { cesantias: Math.round(cesBase * cesDias / 360) }
    const cesValor = f.cesantias != null && f.cesantias !== '' ? Number(f.cesantias) : calc.cesantias
    calc.intereses = Math.round(cesValor * cesDias * 0.12 / 360)
    calc.vacaciones = Math.round(vacBase * vacDias / 720)
    const valor = Object.fromEntries(CONCEPTOS.map(([k]) => [k, !f.incluye?.[k] ? 0 : f[k] != null && f[k] !== '' ? Number(f[k]) || 0 : calc[k]]))
    c = { cesDesde, vacDesde, cesHasta, vacHasta, cesDias, vacDias, cesBase, vacBase, calc, valor, total: valor.cesantias + valor.intereses + valor.vacaciones }
  }
  const motivo = f.motivo === 'otro' ? (f.motivoOtro || '').trim() : f.motivo || ''

  const revisar = () => {
    if (!c.total) return setError('Escoja qué se le pagó.')
    if ((c.valor.cesantias || c.valor.intereses) && c.cesHasta < c.cesDesde) return setError('En cesantías, la fecha final va antes que la inicial.')
    if (c.valor.vacaciones && c.vacHasta < c.vacDesde) return setError('En vacaciones, la fecha final va antes que la inicial.')
    try { if (!salidasDe(partes, c.total).length) return setError('Escoja la cuenta de donde salió la plata.') } catch (err) { return setError(err.message) }
    if (!motivo) return setError('Escoja el motivo.')
    setError(''); setConfirmar(true)
  }
  const pagar = async () => {
    setGuardando(true); setError('')
    try {
      const fecha = f.fecha || hoy, salidas = salidasDe(partes, c.total)
      const datos = { ...c.valor, ces_desde: c.cesDesde, ces_hasta: c.cesHasta, ces_base: c.cesBase, vac_desde: c.vacDesde, vac_hasta: c.vacHasta, vac_base: c.vacBase }
      await enviarPago({
        tipo: 'prestaciones', usuario: usuario.nombre, datos: [e.id, fecha, salidas, datos, motivo, f.foto && [f.foto.name, f.foto.size]],
        armar: async () => [{ op: 'prestaciones', empleado_id: e.id, fecha, datos, motivo, soporte: f.foto ? await subirSoporte(f.foto, 'prestaciones') : null, cuentas: salidas.map(s => ({ cuenta_id: s.cuentaId, monto: s.monto })) }],
      })
      setAviso(`Pago registrado: ${$(c.total)} a ${e.nombre}.`)
      setEmpId(''); setF({}); setPartes(partesNuevas()); await cargar()
    } catch (err) { setError(err.message || String(err)) }
    setConfirmar(false); setGuardando(false)
  }
  const anular = async (x) => {
    setGuardando(true); setError('')
    const { error: e1 } = await supabase.rpc('anular_prestaciones', { p_id: x.id, p_motivo: motivoAnular })
    setGuardando(false)
    if (e1) { setError(e1.message); return }
    setAnulando(null); setMotivoAnular(''); setAviso('Pago anulado: el valor volvió a cada cuenta.'); cargar()
  }

  return (
    <div className="flex flex-col gap-4">
      <Tarjeta>
        <H2>Pagar cesantías, intereses o vacaciones</H2>
        <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))' }}>
          <Campo etiqueta="Empleado">
            <select value={empId} onChange={x => escoger(x.target.value)} className={campo} style={campoEstilo}>
              <option value="">Escoger empleado</option>
              {activos.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select>
          </Campo>
          {e && <Campo etiqueta="Fecha de pago"><CampoFecha value={f.fecha || hoy} max={hoy} onChange={x => x.target.value && set('fecha', x.target.value)} className={campo} style={campoEstilo} /></Campo>}
        </div>

        {e && (
          <>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Qué se paga">
              {CONCEPTOS.map(([k, n]) => {
                const si = !!f.incluye?.[k]
                return <button key={k} type="button" aria-pressed={si} onClick={() => set('incluye', { ...f.incluye, [k]: !si })} className="rounded-full min-h-[40px] px-4 text-[14px] font-bold"
                  style={si ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave, color: C.gris }}>{n}</button>
              })}
            </div>
            {(f.incluye?.cesantias || f.incluye?.intereses) && (
              <Bloque titulo="Cesantías" base={`Base ${$(c.cesBase)} al mes · ${c.cesDias} días`}>
                <Campo etiqueta="Desde"><CampoFecha value={c.cesDesde} onChange={x => x.target.value && set('cesDesde', x.target.value)} className={campo} style={campoEstilo} /></Campo>
                <Campo etiqueta="Hasta"><CampoFecha value={c.cesHasta} max={hoy} onChange={x => x.target.value && set('cesHasta', x.target.value)} className={campo} style={campoEstilo} /></Campo>
                {f.incluye.cesantias && <Valor etiqueta="Valor de cesantías" k="cesantias" f={f} c={c} set={set} />}
                {f.incluye.intereses && <Valor etiqueta="Valor de intereses" k="intereses" f={f} c={c} set={set} />}
              </Bloque>
            )}
            {f.incluye?.vacaciones && (
              <Bloque titulo="Vacaciones" base={`Base ${$(c.vacBase)} al mes · ${c.vacDias} días`}>
                <Campo etiqueta="Desde"><CampoFecha value={c.vacDesde} onChange={x => x.target.value && set('vacDesde', x.target.value)} className={campo} style={campoEstilo} /></Campo>
                <Campo etiqueta="Hasta"><CampoFecha value={c.vacHasta} max={hoy} onChange={x => x.target.value && set('vacHasta', x.target.value)} className={campo} style={campoEstilo} /></Campo>
                <Valor etiqueta="Valor de vacaciones" k="vacaciones" f={f} c={c} set={set} />
              </Bloque>
            )}
            <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))' }}>
              <Campo etiqueta="Motivo">
                <select value={f.motivo || ''} onChange={x => set('motivo', x.target.value)} className={campo} style={campoEstilo}>
                  <option value="">Escoger motivo</option>
                  {MOTIVOS.map(m => <option key={m} value={m}>{m}</option>)}
                  <option value="otro">Otro</option>
                </select>
              </Campo>
              {f.motivo === 'otro' && <Campo etiqueta="Cuál"><input value={f.motivoOtro || ''} onChange={x => set('motivoOtro', x.target.value)} className={campo} style={campoEstilo} /></Campo>}
              <Campo etiqueta="Soporte (solicitud o recibo firmado)">
                <input type="file" accept="image/*,application/pdf" onChange={x => set('foto', x.target.files?.[0] || null)} className={campo + ' py-2 text-[13px]'} style={campoEstilo} />
              </Campo>
            </div>
            <div className="max-w-[520px]"><CuentasPago cuentas={cuentas} partes={partes} onPartes={x => { setPartes(x); setConfirmar(false); setError('') }} total={c.total} disabled={guardando} /></div>
            <div className="flex justify-between items-center gap-3 flex-wrap rounded-xl p-3" style={{ background: C.suave }}>
              {confirmar
                ? <span className="text-[14px]">Salen <b>{$(c.total)}</b> de {textoCuentas(salidasDe(partes, c.total), cuentas)} el {fechaCorta(f.fecha || hoy)} para {e.nombre}.</span>
                : <span><span className="block text-[13px] font-bold" style={{ color: C.gris }}>Total pagado</span><b className="text-[24px] leading-tight tabular-nums" style={titulo}>{$(c.total)}</b></span>}
              <span className="flex gap-2 flex-wrap">
                {confirmar && <Boton onClick={() => setConfirmar(false)}>Cancelar</Boton>}
                <Boton tono="rojo" onClick={confirmar ? pagar : revisar} disabled={guardando || !c.total}>{guardando ? 'Guardando…' : confirmar ? 'Confirmar pago' : 'Registrar pago'}</Boton>
              </span>
            </div>
          </>
        )}
        {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
        {aviso && <b className="text-[14px]" style={{ color: C.verde }}>{aviso}</b>}
      </Tarjeta>

      <Tarjeta>
        <H2>Pagos registrados</H2>
        {pagos.length === 0 && <Nota>Sin pagos de cesantías, intereses ni vacaciones</Nota>}
        {pagos.map((x, i) => (
          <div key={x.id} data-fila className="flex flex-col gap-2 pt-3" style={{ borderTop: i ? `1px solid ${C.linea}` : 0, opacity: x.anulado ? 0.65 : 1 }}>
            <div className="flex justify-between items-start gap-3 flex-wrap">
              <span className="min-w-0 leading-tight"><b className="text-[15px]">{empleados.find(y => y.id === x.empleado_id)?.nombre || 'Empleado'}</b>
                <span className="block text-[13px]" style={{ color: C.gris }}>{fechaCorta(x.fecha)} · {textoCuentas(x.salidas, cuentas) || x.cuentas?.nombre} · {x.motivo} · {x.registrado_por}</span></span>
              <span className="flex items-center gap-2">{x.anulado && <Pill tono="rojo">Anulado</Pill>}<b className="text-[19px] tabular-nums" style={titulo}>{$(x.valor)}</b></span>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13.5px] tabular-nums">
              {CONCEPTOS.filter(([k]) => Number(x[k]) > 0).map(([k, n]) => <span key={k}><span style={{ color: C.gris }}>{n}</span> <b>{$(x[k])}</b></span>)}
              {x.ces_desde && <span style={{ color: C.gris }}>Cesantías del {fechaCorta(x.ces_desde)} al {fechaCorta(x.ces_hasta)}</span>}
              {x.vac_desde && <span style={{ color: C.gris }}>Vacaciones del {fechaCorta(x.vac_desde)} al {fechaCorta(x.vac_hasta)}</span>}
            </div>
            {x.anulado ? <Nota>Anulado por {x.anulado_por}: {x.anulado_motivo}</Nota> : anulando === x.id ? (
              <div className="flex gap-2 flex-wrap">
                <input value={motivoAnular} onChange={y => setMotivoAnular(y.target.value)} placeholder="Motivo de la anulación" aria-label="Motivo de la anulación" className={campo + ' flex-1 !min-w-[200px]'} style={campoEstilo} />
                <Boton tono="alerta" onClick={() => anular(x)} disabled={guardando || motivoAnular.trim().length < 10}>Anular pago</Boton>
                <Boton onClick={() => { setAnulando(null); setMotivoAnular('') }}>Cancelar</Boton>
              </div>
            ) : (
              <div className="flex gap-2 flex-wrap">
                {x.soporte_url && <Boton onClick={async () => { const u = await verSoporte(x.soporte_url); if (u) window.open(u, '_blank') }}>Ver soporte</Boton>}
                {usuario.gerencia && <Boton onClick={() => { setAnulando(x.id); setMotivoAnular('') }}>Anular</Boton>}
              </div>
            )}
          </div>
        ))}
      </Tarjeta>
    </div>
  )
}

function Bloque({ titulo: t, base, children }) {
  return (
    <div className="rounded-xl p-3 flex flex-col gap-2.5" style={{ border: `1.5px solid ${C.linea}` }}>
      <div className="flex justify-between gap-2 flex-wrap items-baseline"><b className="text-[15px]">{t}</b><span className="text-[13px] tabular-nums" style={{ color: C.gris }}>{base}</span></div>
      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))' }}>{children}</div>
    </div>
  )
}

function Valor({ etiqueta, k, f, c, set }) {
  const editado = f[k] != null && f[k] !== '' && Number(f[k]) !== c.calc[k]
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <Campo etiqueta={etiqueta}><InputDinero value={f[k] ?? String(c.calc[k])} onChange={x => set(k, x.target.value)} className={campo} style={campoEstilo} /></Campo>
      {editado && <button type="button" onClick={() => set(k, null)} className="self-start text-[12.5px] font-bold underline underline-offset-4" style={{ color: C.tinta }}>Usar el cálculo: {$(c.calc[k])}</button>}
    </div>
  )
}
