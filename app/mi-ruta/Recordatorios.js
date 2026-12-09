'use client'
// Recordatorios del vendedor en Mi ruta: lo que no se le puede olvidar en la calle
// ("llevar cambio de $50.000 a la panadería", "cobrar el viernes a Doña Rosa").
// Los anota el vendedor o se los deja la oficina desde Rutas. Si van ligados a un
// cliente, salen también en su tarjeta del rutero. Sin fecha, salen hasta que se
// marquen como hechos.
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import BuscarCliente from '@/components/BuscarCliente'
import CampoFecha from '@/components/CampoFecha'

const TINTA = '#1C1B19', GRIS = '#5A5750', FONDO = '#F3F1EA', LINEA = '#E3E1D8'
const AMBAR = '#8A5A00', AMBAR_FONDO = '#FFF4CC', ROJO = '#C41230', ROJO_FONDO = '#FBE9E9'
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const fechaCorta = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric' })

const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000)
// Fecha del proximo dia de ruta del cliente (desde mañana), segun sus dias en el rutero.
const proximaVisita = (diasSemana, hoy) => {
  if (!diasSemana?.length) return null
  for (let n = 1; n <= 14; n++) { const f = sumarDias(hoy, n); if (diasSemana.includes(new Date(f + 'T12:00:00').getDay())) return f }
  return null
}

export async function cargarRecordatorios(vendedorId) {
  const hoy = obtenerFechaActual()
  const [{ data: pend }, { data: hechos }] = await Promise.all([
    supabase.from('recordatorios_ruta').select('id, texto, fecha, cliente_id, de_oficina, creado_por, created_at, clientes(nombre)')
      .eq('vendedor_id', vendedorId).is('hecho_at', null).eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }),
    supabase.from('recordatorios_ruta').select('id, texto, fecha, cliente_id, de_oficina, hecho_at, clientes(nombre)')
      .eq('vendedor_id', vendedorId).gte('hecho_at', hoy + 'T00:00:00-05:00').eq('empresa_id', getEmpresaId())
      .order('hecho_at', { ascending: false }),
  ])
  return { pendientes: pend || [], hechosHoy: hechos || [] }
}

// Lo que toca hoy: atrasados, los de hoy y los que no tienen fecha.
export const tocaHoy = (r, hoy = obtenerFechaActual()) => !r.fecha || r.fecha <= hoy

export async function marcarHecho(r, usuario, hecho = true) {
  const { error } = await supabase.from('recordatorios_ruta')
    .update(hecho ? { hecho_at: new Date().toISOString(), hecho_por: usuario?.nombre || null } : { hecho_at: null, hecho_por: null })
    .eq('id', r.id).eq('empresa_id', getEmpresaId())
  if (error) alert('No se pudo guardar: ' + error.message)
  return !error
}

export function BloqueFecha({ fecha, hoy }) {
  const atrasado = fecha && fecha < hoy
  const esHoy = fecha === hoy
  const estilo = atrasado ? { background: ROJO_FONDO, color: ROJO } : esHoy ? { background: '#F2B21B', color: TINTA } : { background: FONDO, color: fecha ? TINTA : GRIS }
  const d = fecha ? new Date(fecha + 'T12:00:00') : null
  return (
    <div className="w-[52px] h-[56px] rounded-xl flex flex-col items-center justify-center shrink-0 leading-none" style={estilo} aria-hidden="true">
      {d ? <>
        <span className="text-[11px] font-bold uppercase tracking-wide">{d.toLocaleDateString('es-CO', { weekday: 'short' }).replace('.', '')}</span>
        <span className="font-extrabold text-[22px] tabular-nums mt-0.5" style={titulo}>{d.getDate()}</span>
      </> : <span className="text-[11px] font-bold text-center px-1">Sin<br />fecha</span>}
    </div>
  )
}

function Fila({ r, hoy, onHecho, conCliente = true }) {
  const atrasado = r.fecha && r.fecha < hoy
  const faltan = r.fecha && r.fecha > hoy ? diasEntre(hoy, r.fecha) : 0
  const estado = atrasado ? `Atrasado ${diasEntre(r.fecha, hoy) === 1 ? '1 día' : diasEntre(r.fecha, hoy) + ' días'}`
    : r.fecha === hoy ? 'Hoy' : faltan === 1 ? 'Mañana' : faltan > 1 ? `En ${faltan} días` : 'Hasta que lo haga'
  return (
    <div className="flex items-center gap-3 p-2.5 rounded-2xl" style={{ background: '#fff', border: `1px solid ${atrasado ? '#F0C4C4' : LINEA}` }}>
      <BloqueFecha fecha={r.fecha} hoy={hoy} />
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <p className="text-[15px] font-bold leading-snug" style={{ color: TINTA }}>{r.texto}</p>
        <p className="text-[12px] leading-snug" style={{ color: atrasado ? ROJO : GRIS }}>
          <span className="font-bold">{estado}</span>
          {conCliente && <> · {r.clientes?.nombre || 'De la ruta'}</>}
          {r.de_oficina && <span className="font-bold" style={{ color: AMBAR }}> · De la oficina</span>}
        </p>
      </div>
      <button onClick={() => onHecho(r)} className="min-h-[44px] px-3.5 rounded-xl font-bold text-[13px] shrink-0" style={{ background: FONDO, color: TINTA }}>Hecho</button>
    </div>
  )
}

// Tarjeta del Inicio.
export function TarjetaRecordatorios({ pendientes, hechosHoy, onNuevo, onHecho, onDeshacer }) {
  const hoy = obtenerFechaActual()
  const [verProximos, setVerProximos] = useState(false)
  const [verHechos, setVerHechos] = useState(false)
  const atrasados = pendientes.filter(r => r.fecha && r.fecha < hoy)
  const deHoy = pendientes.filter(r => r.fecha === hoy)
  const sinFecha = pendientes.filter(r => !r.fecha)
  const proximos = pendientes.filter(r => r.fecha && r.fecha > hoy)
  const ahora = [...atrasados, ...deHoy, ...sinFecha]
  const cifra = (n, label, color, fondo) => (
    <div className="rounded-xl px-2 py-2.5 flex flex-col items-center gap-0.5" style={{ background: fondo }}>
      <span className="font-extrabold text-[24px] leading-none tabular-nums" style={{ ...titulo, color: n ? color : GRIS }}>{n}</span>
      <span className="text-[12px] font-bold" style={{ color: n ? color : GRIS }}>{label}</span>
    </div>
  )
  return (
    <section className="bg-white rounded-[20px] p-3.5 flex flex-col gap-3" style={{ boxShadow: '0 6px 18px rgba(28,27,25,.06)' }} aria-label="Recordatorios">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: AMBAR_FONDO }} aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={TINTA} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-extrabold text-[18px] leading-tight" style={titulo}>Recordatorios</p>
          <p className="text-[13px]" style={{ color: GRIS }}>{ahora.length === 0 ? 'Nada pendiente para hoy' : `${ahora.length} por hacer hoy`}</p>
        </div>
        <button onClick={onNuevo} className="min-h-[44px] px-4 rounded-xl font-bold text-sm text-white shrink-0" style={{ background: TINTA }}>Anotar</button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {cifra(atrasados.length, atrasados.length === 1 ? 'Atrasado' : 'Atrasados', ROJO, atrasados.length ? ROJO_FONDO : FONDO)}
        {cifra(deHoy.length + sinFecha.length, 'Para hoy', TINTA, deHoy.length + sinFecha.length ? AMBAR_FONDO : FONDO)}
        {cifra(proximos.length, 'Próximos', TINTA, FONDO)}
      </div>
      {ahora.length > 0 && <div className="flex flex-col gap-2">{ahora.map(r => <Fila key={r.id} r={r} hoy={hoy} onHecho={onHecho} />)}</div>}
      {proximos.length > 0 && (
        <>
          <button onClick={() => setVerProximos(!verProximos)} className="flex justify-between items-center pt-2.5 text-[13px] font-bold text-left" style={{ borderTop: `1px solid ${LINEA}`, color: GRIS }} aria-expanded={verProximos}>
            <span>Próximos días · {proximos.length}</span><span>{verProximos ? 'Ocultar' : 'Ver'}</span>
          </button>
          {verProximos && <div className="flex flex-col gap-2">{proximos.map(r => <Fila key={r.id} r={r} hoy={hoy} onHecho={onHecho} />)}</div>}
        </>
      )}
      {hechosHoy.length > 0 && (
        <>
          <button onClick={() => setVerHechos(!verHechos)} className="flex justify-between items-center pt-2.5 text-[13px] font-bold text-left" style={{ borderTop: `1px solid ${LINEA}`, color: GRIS }} aria-expanded={verHechos}>
            <span>Hechos hoy · {hechosHoy.length}</span><span>{verHechos ? 'Ocultar' : 'Ver'}</span>
          </button>
          {verHechos && hechosHoy.map(r => (
            <div key={r.id} className="flex items-center gap-3">
              <p className="flex-1 min-w-0 text-[14px] line-through truncate" style={{ color: GRIS }}>{r.texto}</p>
              <button onClick={() => onDeshacer(r)} className="min-h-[36px] text-[13px] font-bold shrink-0" style={{ color: GRIS }}>Deshacer</button>
            </div>
          ))}
        </>
      )}
    </section>
  )
}

// Dentro de la tarjeta abierta del cliente en el rutero.
export function RecordatoriosCliente({ lista, onHecho, onNuevo }) {
  const hoy = obtenerFechaActual()
  if (!lista.length) return <button onClick={onNuevo} className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: FONDO, color: TINTA }}>Anotar recordatorio</button>
  return (
    <div className="rounded-xl p-3 flex flex-col" style={{ background: AMBAR_FONDO }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-bold" style={{ color: AMBAR }}>Recordar con este cliente</span>
        <button onClick={onNuevo} className="min-h-[36px] px-3 rounded-lg font-bold text-[13px] bg-white" style={{ color: TINTA }}>Anotar</button>
      </div>
      <div className="flex flex-col gap-2 pt-2">{lista.map(r => <Fila key={r.id} r={r} hoy={hoy} onHecho={onHecho} conCliente={false} />)}</div>
    </div>
  )
}

// Hoja para anotar un recordatorio.
export function NuevoRecordatorio({ inicial, clientes, vendedor, usuario, onCerrar, onGuardado, deOficina = false }) {
  const hoy = obtenerFechaActual()
  const [texto, setTexto] = useState('')
  const [fecha, setFecha] = useState(inicial?.fecha === undefined ? hoy : inicial.fecha)
  const [clienteId, setClienteId] = useState(inicial?.cliente?.id || '')
  const [conCliente, setConCliente] = useState(!!inicial?.cliente)
  const [visita, setVisita] = useState(null) // proxima visita del cliente escogido
  const [otra, setOtra] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const fijo = !!inicial?.cliente
  const elegido = (on) => on ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { background: FONDO, color: TINTA }

  useEffect(() => {
    setVisita(null)
    if (!clienteId) return
    supabase.from('rutero').select('dia_semana').eq('cliente_id', clienteId).eq('empresa_id', getEmpresaId())
      .then(({ data }) => setVisita(proximaVisita((data || []).map(x => x.dia_semana), hoy)))
  }, [clienteId])

  const opciones = [
    { f: hoy, nombre: 'Hoy' },
    { f: sumarDias(hoy, 1), nombre: 'Mañana' },
    visita && { f: visita, nombre: 'Próxima visita' },
    { f: sumarDias(hoy, 8), nombre: 'En 8 días' },
    { f: sumarDias(hoy, 15), nombre: 'En 15 días' },
    { f: sumarDias(hoy, 30), nombre: 'En un mes' },
  ].filter(Boolean).filter((o, i, a) => a.findIndex(x => x.f === o.f) === i)
  const enOpciones = fecha === null || opciones.some(o => o.f === fecha)

  const guardar = async () => {
    if (!texto.trim()) { setError('Escriba qué hay que recordar'); return }
    if (conCliente && !clienteId) { setError('Escoja el cliente o marque De la ruta'); return }
    if (fecha && fecha < hoy) { setError('La fecha no puede ser anterior a hoy'); return }
    setGuardando(true); setError('')
    const { error: e } = await supabase.from('recordatorios_ruta').insert({
      empresa_id: getEmpresaId(), vendedor_id: vendedor.id, cliente_id: clienteId || null,
      texto: texto.trim(), fecha: fecha || null, de_oficina: deOficina, creado_por: usuario?.nombre || null,
    })
    setGuardando(false)
    if (e) { setError('No se pudo guardar: ' + e.message); return }
    onGuardado()
  }

  return (
    <div className="fixed inset-0 z-30 flex items-end sm:items-center justify-center" style={{ background: 'rgba(28,27,25,.45)' }} onClick={() => !guardando && onCerrar()}>
      <div role="dialog" aria-modal="true" aria-label="Anotar recordatorio" onClick={e => e.stopPropagation()}
        className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3.5 max-h-[92vh] overflow-y-auto" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
        <p className="font-extrabold text-xl" style={titulo}>{deOficina ? `Recordatorio para ${vendedor.nombre}` : 'Anotar recordatorio'}</p>
        {fijo && <p className="text-sm -mt-2" style={{ color: GRIS }}>{inicial.cliente.nombre}</p>}
        <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={3} autoFocus aria-label="Qué hay que recordar"
          placeholder="Traer una arepa de chócolo, llevar cambio, cobrar el saldo, revisar la llanta..."
          className="w-full border-2 rounded-xl px-3 py-2.5 text-base bg-white focus:outline-none focus:border-[#1C1B19] resize-none" style={{ borderColor: LINEA }} />
        {!fijo && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-[13px] font-bold mb-1.5" style={{ color: GRIS }}>¿De qué es?</legend>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => { setConCliente(false); setClienteId('') }} aria-pressed={!conCliente} className="min-h-[48px] rounded-xl font-bold text-sm" style={elegido(!conCliente)}>De la ruta</button>
              <button type="button" onClick={() => setConCliente(true)} aria-pressed={conCliente} className="min-h-[48px] rounded-xl font-bold text-sm" style={elegido(conCliente)}>De un cliente</button>
            </div>
            {conCliente && <BuscarCliente clientes={clientes} value={clienteId} onChange={(id) => setClienteId(id)} placeholder="Buscar cliente de la ruta" />}
          </fieldset>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="text-[13px] font-bold mb-1.5" style={{ color: GRIS }}>¿Para cuándo?</legend>
          <div className="grid grid-cols-3 gap-2">
            {opciones.map(o => (
              <button key={o.nombre} type="button" onClick={() => { setFecha(o.f); setOtra(false) }} aria-pressed={fecha === o.f && !otra}
                className="min-h-[54px] rounded-xl font-bold text-[13px] leading-tight px-1" style={elegido(fecha === o.f && !otra)}>
                {o.nombre}<br /><span className="font-normal text-[11px]">{fechaCorta(o.f)}</span>
              </button>
            ))}
            <button type="button" onClick={() => { setFecha(null); setOtra(false) }} aria-pressed={fecha === null}
              className="min-h-[54px] rounded-xl font-bold text-[13px] leading-tight px-1" style={elegido(fecha === null)}>
              Sin fecha<br /><span className="font-normal text-[11px]">hasta que lo haga</span>
            </button>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[12px] font-bold" style={{ color: GRIS }}>Otra fecha</span>
            <CampoFecha value={otra || !enOpciones ? fecha || '' : ''} min={hoy}
              onChange={e => { if (e.target.value) { setFecha(e.target.value); setOtra(true) } }}
              className="w-full border-2 rounded-xl px-3 min-h-[48px] text-base bg-white"
              style={otra || !enOpciones ? { borderColor: TINTA } : { borderColor: LINEA }} />
          </div>
        </fieldset>
        {error && <p className="text-sm font-bold" style={{ color: ROJO }}>{error}</p>}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button onClick={onCerrar} className="min-h-[52px] rounded-2xl font-bold border-2" style={{ borderColor: LINEA }}>Cancelar</button>
          <button onClick={guardar} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold text-white disabled:opacity-50 bg-brand">{guardando ? 'Guardando...' : 'Guardar'}</button>
        </div>
      </div>
    </div>
  )
}
