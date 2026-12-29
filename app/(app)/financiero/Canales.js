'use client'
import { useEffect, useState } from 'react'
import { cargarHistoriaCanales, mesAnterior } from '@/lib/finanzas'
import { C, $, titulo } from '../gastos/ui'
import DetalleRenglon, { tieneDetalle } from './DetalleRenglon'

// Cada canal y cada ruta por separado, para no decidir sobre un promedio
// mezclado. La suma de los canales menos los gastos generales da el mismo
// resultado del mes.
const tarjeta = 'bg-white rounded-[18px] p-4 min-w-0'
const porciento = (n) => n == null ? '—' : `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('es-CO', { maximumFractionDigits: 1 })}%`
const nombreMes = (m, largo) => new Date(m + '-15T12:00:00').toLocaleDateString('es-CO', { month: largo ? 'long' : 'short' }).replace('.', '')
const PARTES = [['costo', 'Mercancía', 'var(--rojo)'], ['reparto', 'Reparto y vendedor', '#E9A23B'], ['otros', 'Pérdidas', '#8C877C'], ['deja', 'Utilidad', '#2E5E3A']]
const pctDeja = (x) => x.ventas ? x.deja / x.ventas * 100 : null

function Composicion({ x, alto = 'h-3' }) {
  return (
    <span className={`flex gap-0.5 ${alto} rounded-full overflow-hidden`} role="img" aria-label={`De cada $100 vendidos: ${PARTES.map(([k, n]) => `${n} ${x.ventas ? Math.round(x[k] / x.ventas * 100) : 0}`).join(', ')}`}>
      {PARTES.map(([k, , col]) => <i key={k} style={{ flex: Math.max(0, x[k]) || 0.0001, background: col }} />)}
    </span>
  )
}
const Leyenda = () => (
  <div className="flex gap-x-3.5 gap-y-1 flex-wrap text-[13px]" style={{ color: C.gris }}>
    {PARTES.map(([k, n, col]) => <span key={k} className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-[3px]" style={{ background: col }} />{n}</span>)}
  </div>
)
const Cambio = ({ ahora, antes }) => {
  if (antes == null) return <span style={{ color: C.gris }}>—</span>
  const d = ahora - antes
  return <b className="whitespace-nowrap" style={{ color: d === 0 ? C.gris : d > 0 ? C.verde : C.rojo }}>{d > 0 ? '+' : ''}{$(d)}</b>
}

// Resumen de los tres canales: va en Resultado del mes y encabeza Rutas y canales.
export function ResumenCanales({ canales, anteriores, onVer }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 270px), 1fr))' }}>
        {canales.map(c => {
          const antes = anteriores?.find(x => x.tipo === c.tipo)
          return (
            <section key={c.tipo} className={tarjeta + ' flex flex-col gap-3'} aria-label={`Resultado de ${c.nombre}`}>
              <div className="flex justify-between items-baseline gap-2">
                <h3 className="text-[17px] font-extrabold" style={titulo}>{c.nombre}</h3>
                <span className="text-[13px] tabular-nums" style={{ color: C.gris }}>Ventas <b style={{ color: C.tinta }}>{$(c.ventas)}</b></span>
              </div>
              <div className="flex justify-between items-end gap-2">
                <span><span className="block text-[13px] font-bold" style={{ color: C.gris }}>Utilidad</span><b className="block text-[30px] leading-9 tabular-nums" style={{ ...titulo, color: c.deja < 0 ? C.rojo : C.tinta }}>{$(c.deja)}</b></span>
                <span className="text-[13px] text-right pb-1" style={{ color: C.gris }}><b className="block text-[15px]" style={{ color: C.tinta }}>{porciento(pctDeja(c))}</b>de las ventas</span>
              </div>
              <Composicion x={c} />
              <div className="flex justify-between gap-2 text-[13px] pt-2" style={{ color: C.gris, borderTop: `1px solid ${C.linea}` }}>
                <span>Margen de mercancía <b className="block" style={{ color: C.tinta }}>{porciento(c.pct)}</b></span>
                {antes && <span className="text-right">Frente al mes anterior<span className="block"><Cambio ahora={c.deja} antes={antes.deja} /></span></span>}
              </div>
            </section>
          )
        })}
      </div>
      <div className="flex justify-between items-center gap-3 flex-wrap px-1"><Leyenda />
        {onVer && <button type="button" onClick={onVer} className="rounded-xl min-h-[40px] px-4 text-sm font-bold text-white" style={{ background: C.tinta }}>Ver cada ruta</button>}
      </div>
    </div>
  )
}

const DE_RENGLON = { Ventas: 'dias', 'Mercancía': 'productos', Margen: 'productos', 'Gastos de ruta': 'gastos', Vendedor: 'vendedor', 'Pérdidas': 'perdidas' }

function DetalleRuta({ r, antes: anterior, historia, mes }) {
  const [renglon, setRenglon] = useState(null)
  const [contra, setContra] = useState(null) // mes escogido en las barras; sin escoger, el anterior
  const meses = [...(historia || []).map(h => ({ mes: h.mes, r: h.canales.flatMap(c => c.detalle).find(x => x.id === r.id) })), { mes, r }].filter(x => x.r).sort((a, b) => a.mes.localeCompare(b.mes))
  const elegido = contra && contra !== mes ? meses.find(x => x.mes === contra) : null
  const antes = elegido ? elegido.r : anterior
  const comparado = elegido ? elegido.mes : anterior ? mesAnterior(mes) : null
  const tope = Math.max(1, ...meses.map(x => Math.abs(x.r.deja)))
  const lineas = [['Ventas', r.ventas, antes?.ventas], ['Mercancía', -r.costo, antes && -antes.costo], ['Margen', r.margen, antes?.margen, true],
    ...(r.gastos || antes?.gastos ? [['Gastos de ruta', -r.gastos, antes && -antes.gastos]] : []), ...(r.vendedor || antes?.vendedor ? [['Vendedor', -r.vendedor, antes && -antes.vendedor]] : []),
    ...(r.otros || antes?.otros ? [['Pérdidas', -r.otros, antes && -antes.otros]] : []), ['Utilidad', r.deja, antes?.deja, true]]
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] rounded-2xl p-3.5 mb-2" style={{ background: C.suave }}>
      <div>
        <div className="grid grid-cols-[minmax(0,1fr)_92px_92px] sm:grid-cols-[minmax(0,1fr)_104px_104px] gap-2 text-[12.5px] font-bold pb-1" style={{ color: C.gris }}><span /><span className="text-right first-letter:uppercase">{nombreMes(mes, true)}</span><span className="text-right first-letter:uppercase">{comparado ? nombreMes(comparado, true) : 'Mes anterior'}</span></div>
        {lineas.map(([n, v, a, f]) => {
          const abre = tieneDetalle(r, DE_RENGLON[n]), ab = abre && renglon === n
          const Fila = abre ? 'button' : 'div'
          return (
            <Fila key={n} {...(abre ? { type: 'button', 'aria-expanded': ab, onClick: () => setRenglon(ab ? null : n) } : {})}
              className={`w-full text-left grid grid-cols-[minmax(0,1fr)_92px_92px] sm:grid-cols-[minmax(0,1fr)_104px_104px] gap-2 py-1.5 min-h-[40px] items-center text-[12.5px] sm:text-sm tabular-nums ${abre ? 'hover:bg-white' : ''}`} style={{ borderTop: `1px solid ${C.linea}`, background: ab ? '#fff' : undefined }}>
              <span className={`flex items-center gap-1.5 ${f ? 'font-bold' : ''}`}><svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 transition-transform" style={{ transform: ab ? 'rotate(90deg)' : 'none', visibility: abre ? 'visible' : 'hidden' }}><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>{n}</span>
              <b className="text-right whitespace-nowrap" style={{ color: n === 'Utilidad' && v < 0 ? C.rojo : C.tinta }}>{$(v)}</b><span className="text-right whitespace-nowrap" style={{ color: C.gris }}>{a != null ? $(a) : '—'}</span>
            </Fila>
          )
        })}
        {(r.obsequios > 0 || r.descuentos > 0) && <p className="text-[12.5px] pt-1.5" style={{ color: C.gris }}>Las ventas ya descuentan {[r.obsequios > 0 && `obsequios por ${$(r.obsequios)}`, r.descuentos > 0 && `descuentos por ${$(r.descuentos)}`].filter(Boolean).join(' y ')}</p>}
        {r.sinCosto > 0 && <p className="text-[12.5px] pt-1.5" style={{ color: C.rojo }}>{$(r.sinCosto)} vendidos en productos sin costo registrado</p>}
      </div>
      {renglon && <div className="md:order-last md:col-span-2 min-w-0"><DetalleRenglon cual={DE_RENGLON[renglon]} r={r} antes={antes} mes={nombreMes(mes, true)} mesAntes={comparado ? nombreMes(comparado, true) : 'Anterior'} /></div>}
      <div className="order-first md:order-none flex flex-col gap-2">
        <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Utilidad por mes</span>
        {meses.length < 2 && !historia ? <span className="text-sm" style={{ color: C.gris }}>Cargando…</span> : (
          <div className="flex items-end gap-2 h-full min-h-[130px]">
            {meses.map(x => {
              const actual = x.mes === mes, comp = x.mes === comparado
              return (
                <button key={x.mes} type="button" disabled={actual} aria-pressed={comp} aria-label={actual ? undefined : `Comparar con ${nombreMes(x.mes, true)}`} onClick={() => setContra(x.mes)}
                  className={`flex-1 max-w-[84px] flex flex-col items-center justify-end gap-1 h-full min-w-0 rounded-xl px-1.5 pt-2 pb-1 ${actual ? '' : 'hover:bg-white'}`} style={{ border: `1.5px solid ${comp ? C.tinta : 'transparent'}`, background: comp ? '#fff' : undefined, color: C.tinta }}>
                  <span className="text-[11.5px] font-bold tabular-nums whitespace-nowrap">{(x.r.deja / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 })} M</span>
                  <i className="w-full rounded-t-md" style={{ height: Math.max(4, Math.abs(x.r.deja) / tope * 90), background: x.r.deja < 0 ? C.rojo : actual ? '#2E5E3A' : '#A9BDAE' }} />
                  <span className={`text-[12px] ${comp || actual ? 'font-bold' : ''}`} style={{ color: comp || actual ? C.tinta : C.gris }}>{nombreMes(x.mes)}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export default function RutasCanales({ res, resAnt, mes, empresa }) {
  const [abierta, setAbierta] = useState(null)
  const [historia, setHistoria] = useState(null)
  useEffect(() => {
    let vivo = true
    cargarHistoriaCanales(mes, empresa).then(h => { if (vivo) setHistoria({ mes, filas: h }) }).catch(() => { if (vivo) setHistoria({ mes, filas: [] }) })
    return () => { vivo = false }
  }, [mes, empresa])
  if (!res) return <p className="text-center py-16" style={{ color: C.gris }}>Cargando…</p>
  const canales = res.costo.canales || []
  const anteriores = resAnt?.costo?.canales
  if (!canales.length) return <div className={tarjeta}><p className="text-sm" style={{ color: C.gris }}>Sin ventas registradas en {nombreMes(mes, true)}.</p></div>
  const utilidad = canales.reduce((s, c) => s + c.deja, 0)
  const cols = 'md:grid-cols-[minmax(0,1.5fr)_110px_74px_minmax(90px,1fr)_120px_120px]'
  return (
    <div className="flex flex-col gap-3">
      <ResumenCanales canales={canales} anteriores={anteriores} />
      <div className={tarjeta}>
        <h3 className="text-[17px] font-extrabold pb-2" style={titulo}>Resultado por ruta</h3>
        <div className={`hidden md:grid gap-3 text-[12.5px] font-bold pb-1.5 ${cols}`} style={{ color: C.gris }}><span>Ruta</span><span className="text-right">Ventas</span><span className="text-right">Margen</span><span>Composición</span><span className="text-right">Utilidad</span><span className="text-right">Mes anterior</span></div>
        {canales.map(c => (
          <div key={c.tipo}>
            <div className="text-[13px] font-extrabold pt-3 pb-1.5" style={{ borderTop: `1.5px solid ${C.tinta}` }}>{c.nombre}</div>
            {c.detalle.map(r => {
              const antes = anteriores?.flatMap(x => x.detalle).find(x => x.id === r.id)
              const ab = abierta === r.id
              return (
                <div key={r.id} style={{ borderTop: `1px solid ${C.linea}` }}>
                  <button type="button" aria-expanded={ab} onClick={() => setAbierta(ab ? null : r.id)} className={`w-full text-left py-3 text-sm grid gap-x-3 gap-y-1.5 items-center grid-cols-[minmax(0,1fr)_auto] ${cols}`}>
                    <span className="min-w-0 flex items-center gap-2"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 transition-transform" style={{ transform: ab ? 'rotate(90deg)' : 'none' }}><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg><b className="truncate">{r.nombre}</b></span>
                    <b className="md:hidden tabular-nums text-right" style={{ color: r.deja < 0 ? C.rojo : C.tinta }}>{$(r.deja)}</b>
                    <span className="hidden md:block text-right tabular-nums">{$(r.ventas)}</span>
                    <span className="hidden md:block text-right tabular-nums">{porciento(r.pct)}</span>
                    <span className="col-span-2 md:col-span-1"><Composicion x={r} alto="h-2.5" /></span>
                    <span className="hidden md:block text-right tabular-nums"><b style={{ color: r.deja < 0 ? C.rojo : C.tinta }}>{$(r.deja)}</b><span className="block text-[12px]" style={{ color: C.gris }}>{porciento(pctDeja(r))}</span></span>
                    <span className="hidden md:block text-right tabular-nums"><span style={{ color: C.gris }}>{antes ? $(antes.deja) : '—'}</span>{antes && <span className="block text-[12px]"><Cambio ahora={r.deja} antes={antes.deja} /></span>}</span>
                    <span className="md:hidden text-[12.5px]" style={{ color: C.gris }}>Ventas {$(r.ventas)} · margen {porciento(r.pct)}</span>
                    <span className="md:hidden text-[12.5px] text-right"><Cambio ahora={r.deja} antes={antes?.deja} /></span>
                  </button>
                  {ab && <DetalleRuta r={r} antes={antes} historia={historia?.mes === mes ? historia.filas : null} mes={mes} />}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className={tarjeta + ' flex flex-col'}>
        <h3 className="text-[17px] font-extrabold pb-1" style={titulo}>De los canales al resultado del mes</h3>
        {[...canales.map(c => [`Utilidad de ${c.nombre.toLowerCase()}`, c.deja]), ['Utilidad de los canales', utilidad, true], ['Gastos generales de la empresa', res.resultado - utilidad], ['Resultado del mes', res.resultado, true]].map(([n, v, f]) => (
          <div key={n} className="flex justify-between gap-3 py-2 text-sm" style={{ borderTop: `${f ? 1.5 : 1}px solid ${f ? C.tinta : C.linea}` }}><span className={f ? 'font-bold' : ''}>{n}</span><b className="tabular-nums" style={{ color: v < 0 ? C.rojo : C.tinta }}>{$(v)}</b></div>
        ))}
        <p className="text-[12.5px] pt-1" style={{ color: C.gris }}>Gastos generales: nómina que no es de una ruta, gastos administrativos, intereses y diferencias de inventario</p>
      </div>
    </div>
  )
}
