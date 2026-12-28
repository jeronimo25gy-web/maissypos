'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { BILLETES, MONEDAS, sumaConteo, diasSinCerrar, cargarCierres, cerrarMostrador, explicarCierre, recibirCierre } from '@/lib/cierre-mostrador'
import InputDinero from '@/components/InputDinero'
import CampoFecha from '@/components/CampoFecha'
import { C, $, titulo, campo, campoEstilo, Campo, Boton, Pill, Tarjeta, H2, Nota } from '../gastos/ui'

// Cierre diario del mostrador: se cuenta el efectivo sin ver lo esperado; al
// guardar aparece si cuadra. Gerencia confirma lo que recibió y el dinero pasa
// a la caja general. Todo se valida en la base (0189).
const fechaLarga = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })
const textoDif = (d) => Number(d) === 0 ? 'Cuadra' : `${Number(d) < 0 ? 'Falta' : 'Sobra'} ${$(Math.abs(d))}`

export default function CierreDia({ usuario }) {
  const hoy = obtenerFechaActual()
  const [d, setD] = useState(null)
  const [fecha, setFecha] = useState(hoy)
  const [conteo, setConteo] = useState({})
  const [contando, setContando] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [recibo, setRecibo] = useState(null) // { id, valor, cuenta, nota }
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const cargar = useCallback(async () => {
    const id = getEmpresaId()
    try {
      const [{ data: emp, error: e1 }, { data: cuentas, error: e2 }, cierres] = await Promise.all([
        supabase.from('empresas').select('id, nombre, cierre_mostrador_desde').eq('id', id).maybeSingle(),
        supabase.from('cuentas').select('id, nombre, mostrador').eq('empresa_id', id).eq('tipo', 'efectivo').eq('estado', true).order('nombre'),
        cargarCierres(id),
      ])
      if (e1 || e2) throw new Error((e1 || e2).message)
      const sin = await diasSinCerrar(emp)
      setD({ emp, caja: (cuentas || []).find(c => c.mostrador), destinos: (cuentas || []).filter(c => !c.mostrador), cierres, sin })
      return sin
    } catch (e) { setError('No fue posible cargar el cierre: ' + e.message); setD({ cierres: [], sin: [], destinos: [] }); return [] }
  }, [])
  useEffect(() => { cargar().then(sin => { if (sin.length) setFecha(sin[0]) }) }, [cargar])
  useEffect(() => { setConteo({}); setMotivo(''); setContando(false); setError('') }, [fecha])

  if (!d) return <Nota>Cargando…</Nota>
  const cierre = d.cierres.find(c => c.fecha === fecha)
  const contado = sumaConteo(conteo)
  const dif = Number(cierre?.diferencia || 0)
  const tono = dif === 0 ? [C.verdeF, C.verde] : dif < 0 ? [C.rojoF, C.rojo] : [C.ambarF, C.ambar]
  const mostrarConteo = !cierre || contando
  const porRecibir = d.cierres.filter(c => !c.recibido_at)
  const hacer = async (fn) => {
    setGuardando(true); setError('')
    try { await fn(); await cargar() } catch (e) { setError(e.message) }
    setGuardando(false)
  }
  const guardar = () => {
    if (!Object.values(conteo).some(v => v !== '') && !confirm('No escribió billetes ni monedas. ¿Cerrar el día con $0 en efectivo?')) return
    hacer(async () => { await cerrarMostrador(getEmpresaId(), fecha, conteo); setConteo({}); setContando(false); setMotivo('') })
  }
  const abrirRecibo = (c) => setRecibo({ id: c.id, contado: Number(c.contado), valor: String(Number(c.contado)), cuenta: d.destinos.length === 1 ? d.destinos[0].id : d.destinos.find(x => /general/i.test(x.nombre))?.id || '', nota: '' })
  const confirmarRecibo = () => {
    if (!recibo.cuenta) { setError('Escoja la caja que recibe el efectivo.'); return }
    hacer(async () => { await recibirCierre(recibo.id, Number(recibo.valor) || 0, recibo.cuenta, recibo.nota.trim()); setRecibo(null) })
  }
  const Fila = (den) => {
    const n = parseInt(conteo[den]) || 0
    return (
      <label key={den} className="grid grid-cols-[76px_72px_minmax(0,1fr)] gap-3 items-center py-1.5" style={{ borderTop: `1px solid ${C.linea}` }}>
        <b className="tabular-nums text-[15px]">{$(den)}</b>
        <input inputMode="numeric" value={conteo[den] ?? ''} onFocus={e => e.target.select()} onChange={e => setConteo({ ...conteo, [den]: e.target.value.replace(/\D/g, '').slice(0, 6) })} placeholder="0" aria-label={`Cantidad de ${$(den)}`} className={campo + ' tabular-nums text-center !px-1'} style={{ ...campoEstilo, borderColor: n ? C.tinta : C.linea }} />
        <span className="tabular-nums text-[15px] text-right" style={{ color: n ? C.tinta : C.gris, fontWeight: n ? 700 : 400 }}>{n ? $(n * den) : '—'}</span>
      </label>
    )
  }
  const parcial = (dens) => dens.reduce((t, x) => t + x * (parseInt(conteo[x]) || 0), 0)
  const Grupo = (nombre, dens) => (
    <div className="min-w-0">
      <div className="flex justify-between items-baseline pb-1.5"><b className="text-[14px]">{nombre}</b><span className="text-[13px] tabular-nums" style={{ color: C.gris }}>{$(parcial(dens))}</span></div>
      {dens.map(Fila)}
    </div>
  )

  if (!d.caja) return <Tarjeta><H2>Cierre del día</H2><Nota>Esta empresa no tiene una caja de efectivo de mostrador. Se define en Maestros, Cuentas.</Nota></Tarjeta>
  return (
    <div className="flex flex-col gap-4">
      {d.sin.length > 0 && (
        <div className="rounded-2xl px-4 py-3 flex flex-wrap items-center gap-2 text-[14px]" style={{ background: C.rojoF, color: C.rojo }}>
          <b className="mr-1">Días sin cerrar</b>
          {d.sin.map(f => <button key={f} type="button" onClick={() => setFecha(f)} aria-pressed={fecha === f} className="rounded-full px-3 min-h-[36px] text-[13px] font-bold bg-white" style={{ color: C.tinta, boxShadow: fecha === f ? `inset 0 0 0 2px ${C.tinta}` : 'none' }}>{fechaLarga(f)}</button>)}
        </div>
      )}
      <div className="grid gap-4 items-start lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Tarjeta>
          <div className="flex justify-between items-center gap-2 flex-wrap">
            <H2>Cierre del día</H2>
            <CampoFecha value={fecha} max={hoy} onChange={e => e.target.value && setFecha(e.target.value)} className={campo + ' !w-[180px]'} style={campoEstilo} aria-label="Día del cierre" />
          </div>
          <span className="text-[14px] first-letter:uppercase" style={{ color: C.gris }}>{fechaLarga(fecha)} · {d.caja.nombre}</span>
          {mostrarConteo ? (
            <>
              <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">{Grupo('Billetes', BILLETES)}{Grupo('Monedas', MONEDAS)}</div>
              {error && !recibo && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
              <div className="rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3" style={{ background: C.tinta, color: '#fff' }}>
                <span><span className="block text-[13px] font-bold" style={{ color: '#C9C5BA' }}>Total contado</span><b className="block text-[32px] leading-9 tabular-nums" style={titulo}>{$(contado)}</b></span>
                <span className="flex gap-2 flex-wrap">
                  {contando && <Boton tono="blanco" onClick={() => setContando(false)}>Cancelar</Boton>}
                  <Boton tono="rojo" onClick={guardar} disabled={guardando} className="!min-h-[48px] !px-6 !text-[15px]">{guardando ? 'Guardando…' : 'Cerrar el día'}</Boton>
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-2xl p-4 flex justify-between items-end gap-3 flex-wrap" style={{ background: tono[0], color: tono[1] }}>
                <span><span className="block text-[13px] font-bold">Resultado del cierre</span><b className="block text-[32px] leading-9 tabular-nums" style={titulo}>{textoDif(cierre.diferencia)}</b></span>
                <span className="text-[13px] font-bold">{cierre.recibido_at ? 'Recibido' : 'Por recibir'}</span>
              </div>
              <div className="flex flex-col text-[15px] tabular-nums">
                {[['Contado', cierre.contado], ['Ventas en efectivo del día', cierre.esperado], ...(Number(cierre.otras) ? [[`De ${d.emp?.nombre || 'la empresa'}`, cierre.esperado - cierre.otras, true], ['De otra empresa del grupo', cierre.otras, true]] : [])].map(([n, v, sub]) => (
                  <div key={n} className={'flex justify-between gap-3 py-2 ' + (sub ? 'pl-4 text-[14px]' : 'font-bold')} style={{ borderTop: `1px solid ${C.linea}`, color: sub ? C.gris : C.tinta }}><span>{n}</span><span>{$(v)}</span></div>
                ))}
              </div>
              {cierre.motivo && <span className="text-[14px]"><b>Motivo:</b> {cierre.motivo}</span>}
              {Number(cierre.diferencia) !== 0 && !cierre.motivo && !cierre.recibido_at && (
                <div className="flex flex-col gap-2">
                  <Campo etiqueta="Motivo de la diferencia"><input value={motivo} onChange={e => setMotivo(e.target.value)} className={campo} style={campoEstilo} /></Campo>
                  <Boton tono="tinta" onClick={() => hacer(async () => { await explicarCierre(cierre.id, motivo); setMotivo('') })} disabled={guardando || motivo.trim().length < 5}>Guardar motivo</Boton>
                </div>
              )}
              {error && !recibo && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
              <span className="text-[13px]" style={{ color: C.gris }}>{cierre.usuario}{cierre.conteos_previos?.length ? ` · ${cierre.conteos_previos.length + 1} conteos` : ''}{cierre.recibido_at ? ` · recibió ${cierre.recibido_por}` : ''}</span>
              {!cierre.recibido_at && <div><Boton tono="blanco" onClick={() => { setConteo({}); setContando(true) }}>Volver a contar</Boton></div>}
            </>
          )}
        </Tarjeta>

        <div className="flex flex-col gap-4 min-w-0"><Tarjeta>
          <H2>Efectivo por recibir</H2>
          {porRecibir.length === 0 && <Nota>Sin efectivo pendiente de recibir</Nota>}
          {porRecibir.map((c, i) => (
            <div key={c.id} className="flex flex-col gap-2 py-2.5" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
              <div className="flex justify-between gap-3 items-start">
                <span className="min-w-0"><b className="block first-letter:uppercase">{fechaLarga(c.fecha)}</b><span className="text-[13px]" style={{ color: C.gris }}>{c.usuario}{c.motivo ? ` · ${c.motivo}` : ''}</span></span>
                <span className="text-right shrink-0"><b className="block text-[18px] tabular-nums" style={titulo}>{$(c.contado)}</b><Pill tono={Number(c.diferencia) === 0 ? 'verde' : Number(c.diferencia) < 0 ? 'rojo' : 'ambar'}>{textoDif(c.diferencia)}</Pill></span>
              </div>
              {usuario?.gerencia && recibo?.id !== c.id && <div><Boton tono="tinta" onClick={() => { setError(''); abrirRecibo(c) }}>Confirmar recibo</Boton></div>}
              {recibo?.id === c.id && (
                <div className="rounded-xl p-3 flex flex-col gap-2" style={{ background: C.suave }}>
                  <Campo etiqueta="Valor recibido"><InputDinero value={recibo.valor} onChange={e => setRecibo({ ...recibo, valor: e.target.value })} className={campo} style={campoEstilo} /></Campo>
                  <Campo etiqueta="Pasa a"><select value={recibo.cuenta} onChange={e => setRecibo({ ...recibo, cuenta: e.target.value })} className={campo} style={campoEstilo}><option value="">Escoja la caja</option>{d.destinos.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></Campo>
                  {(Number(recibo.valor) || 0) !== recibo.contado && <Campo etiqueta="Nota de la diferencia con lo contado"><input value={recibo.nota} onChange={e => setRecibo({ ...recibo, nota: e.target.value })} className={campo} style={campoEstilo} /></Campo>}
                  {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
                  <div className="flex gap-2 justify-end flex-wrap"><Boton tono="blanco" onClick={() => { setRecibo(null); setError('') }}>Cancelar</Boton><Boton tono="rojo" onClick={confirmarRecibo} disabled={guardando}>{guardando ? 'Guardando…' : 'Confirmar recibo'}</Boton></div>
                </div>
              )}
            </div>
          ))}
        </Tarjeta>
        <Tarjeta>
          <H2>Últimos cierres</H2>
          {d.cierres.filter(c => c.recibido_at).length === 0 && <Nota>Sin cierres recibidos</Nota>}
          {d.cierres.filter(c => c.recibido_at).slice(0, 10).map((c, i) => (
            <button key={c.id} type="button" onClick={() => setFecha(c.fecha)} className="flex justify-between gap-3 py-2 text-left text-[14px]" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
              <span className="first-letter:uppercase min-w-0">{fechaLarga(c.fecha)}<span className="block text-[12.5px]" style={{ color: C.gris }}>Recibió {c.recibido_por}</span></span>
              <span className="text-right"><b className="block tabular-nums">{$(c.valor_recibido)}</b><span className="text-[12.5px]" style={{ color: Number(c.valor_recibido) === Number(c.esperado) ? C.verde : C.rojo }}>{textoDif(Number(c.valor_recibido) - Number(c.esperado))}</span></span>
            </button>
          ))}
        </Tarjeta></div>
      </div>
    </div>
  )
}
