'use client'
// Liquidaciones ya confirmadas que alguien reabrió y volvió a cerrar otro día:
// Gerencia debe revisarlas. Son las que suman en la insignia de Liquidación
// del menú ("liquidaciones corregidas sin revisar"). Se muestran como una sola
// franja que se despliega: "Por revisar", con su botón de Visto para que dejen
// de sumar, e "Historial" con las ya revisadas. Quien reabrió una liquidación
// no puede dar por vista su propia corrección: la revisa otra persona.

import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { invalidarPendientes } from '@/lib/pendientes'

const TINTA = '#1C1B19', GRIS = '#5A5750', AMBAR = '#8A5A00', LINEA = '#E3E1D8', SUAVE = '#F3F1EA'
const pesos = (n) => (Number(n) < 0 ? '−' : '') + '$' + Math.abs(Math.round(Number(n) || 0)).toLocaleString('es-CO')
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : ''
const diaCorto = (t) => t ? new Date(t).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : ''
const nombreRuta = (d) => d?.rutas?.nombre ? d.rutas.nombre.replace(/^RUTA\s+/i, '') : d?.vendedores?.nombre || 'Ruta'
const CAMPOS = 'id, despacho_id, motivo, abierta_por, revisada_por, revisada_at, antes, despues, despachos_encab(fecha, rutas(nombre), vendedores(nombre))'

export default function CorreccionesPorRevisar({ usuario, abrir }) {
  const [pendientes, setPendientes] = useState([])
  const [historial, setHistorial] = useState([])
  const [abierta, setAbierta] = useState(false)
  const [pestana, setPestana] = useState('pendientes')
  const [marcando, setMarcando] = useState(false)

  const cargar = useCallback(async () => {
    if (!usuario?.gerencia) return
    const base = () => supabase.from('liquidaciones_reaperturas').select(CAMPOS)
      .eq('empresa_id', getEmpresaId()).eq('estado', 'cerrada').eq('mismo_dia', false)
    const [{ data: p }, { data: h }] = await Promise.all([
      base().is('revisada_at', null).order('cerrada_at', { ascending: true }),
      base().not('revisada_at', 'is', null).order('revisada_at', { ascending: false }).limit(30),
    ])
    setPendientes(p || [])
    setHistorial(h || [])
  }, [usuario?.gerencia])
  useEffect(() => { cargar() }, [cargar])

  if (!usuario?.gerencia || (!pendientes.length && !historial.length)) return null
  const puedeVer = (r) => r.abierta_por !== usuario.nombre
  const mias = pendientes.filter(r => !puedeVer(r)).length
  const ajenas = pendientes.filter(puedeVer)

  const marcarVistas = async (lista) => {
    if (!lista.length || marcando) return
    if (lista.length > 1 && !window.confirm(`¿Marcar ${lista.length} correcciones como revisadas? Dejarán de contar en Liquidación y pasarán al historial.`)) return
    setMarcando(true)
    const errores = (await Promise.all(lista.map(r => supabase.rpc('revisar_reapertura', { p_id: r.id, p_usuario: usuario?.nombre || null })))).filter(x => x.error)
    setMarcando(false)
    if (errores.length) alert(errores[0].error.message)
    invalidarPendientes()
    window.dispatchEvent(new Event('maissy:pendientes'))
    cargar()
  }

  const fila = (r, extra) => {
    const d = r.despachos_encab || {}
    const difA = r.antes?.diferencia, difD = r.despues?.diferencia
    const cambioDif = difA != null && difD != null && Math.abs(Number(difA) - Number(difD)) >= 1
    return (
      <div key={r.id} className="flex items-center gap-2 py-1.5 min-w-0" style={{ borderTop: `1px solid ${LINEA}` }}>
        <button type="button" onClick={() => abrir(r.despacho_id, d.fecha)} className="flex items-center gap-3 min-w-0 flex-1 text-left text-[13.5px] min-h-[36px]">
          <span className="shrink-0 w-[52px] tabular-nums" style={{ color: GRIS }}>{fechaCorta(d.fecha)}</span>
          <span className="min-w-0 flex-1 truncate">
            <b>{nombreRuta(d)}</b>
            <span style={{ color: GRIS }}> · {r.abierta_por || '—'} · {r.motivo || 'Sin motivo'}</span>
          </span>
          {cambioDif && <span className="shrink-0 hidden md:inline tabular-nums text-[12.5px]" style={{ color: GRIS }}>{pesos(difA)} → {pesos(difD)}</span>}
        </button>
        {extra}
      </div>
    )
  }

  const pill = (id, texto) => (
    <button type="button" role="tab" aria-selected={pestana === id} onClick={() => setPestana(id)}
      className="px-3 min-h-[30px] rounded-full text-[12.5px] font-bold" style={pestana === id ? { background: TINTA, color: '#fff' } : { background: SUAVE, color: TINTA }}>{texto}</button>
  )

  return (
    <section className="bg-white rounded-[18px] min-w-0" style={{ color: TINTA }} aria-label="Correcciones de liquidaciones">
      <button type="button" onClick={() => setAbierta(!abierta)} aria-expanded={abierta}
        className="w-full flex items-center justify-between gap-3 px-3.5 min-h-[48px] text-left">
        <span className="min-w-0 text-[14px]">
          {pendientes.length
            ? <b>{pendientes.length === 1 ? '1 corrección por revisar' : `${pendientes.length} correcciones por revisar`}</b>
            : <b style={{ color: GRIS }}>Correcciones al día</b>}
          <span className="hidden sm:inline" style={{ color: GRIS }}> · liquidaciones reabiertas en otro día</span>
        </span>
        <span className="shrink-0 text-[13px] font-bold" style={{ color: GRIS }}>{abierta ? 'Ocultar' : 'Ver'}</span>
      </button>
      {abierta && (
        <div className="px-3.5 pb-2.5 flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 flex-wrap" role="tablist">
            <div className="flex gap-1.5">
              {pill('pendientes', `Por revisar (${pendientes.length})`)}
              {pill('historial', 'Historial')}
            </div>
            {pestana === 'pendientes' && ajenas.length > 1 && (
              <button type="button" onClick={() => marcarVistas(ajenas)} disabled={marcando} className="text-[12.5px] font-bold rounded-lg px-3 min-h-[30px] disabled:opacity-50" style={{ background: SUAVE, color: TINTA }}>
                {marcando ? 'Marcando…' : `Marcar todas como vistas (${ajenas.length})`}
              </button>
            )}
          </div>
          {pestana === 'pendientes' && (
            <>
              {mias > 0 && <span className="text-[12.5px]" style={{ color: GRIS }}>{mias === 1 ? 'Una la reabrió usted' : `${mias} las reabrió usted`}: esas las marca como vistas otra persona de Gerencia.</span>}
              {!pendientes.length && <span className="text-[13px] py-1" style={{ color: GRIS }}>No hay correcciones por revisar.</span>}
              <div className="max-h-[280px] overflow-y-auto flex flex-col">
                {pendientes.map(r => fila(r, puedeVer(r)
                  ? <button type="button" onClick={() => marcarVistas([r])} disabled={marcando} className="shrink-0 text-[12.5px] font-bold rounded-lg px-3 min-h-[30px] disabled:opacity-50" style={{ background: SUAVE, color: TINTA }}>Visto</button>
                  : <span className="shrink-0 text-[12px] px-1" style={{ color: AMBAR }}>Otra persona</span>))}
              </div>
            </>
          )}
          {pestana === 'historial' && (
            <>
              {!historial.length && <span className="text-[13px] py-1" style={{ color: GRIS }}>Aún no hay correcciones revisadas.</span>}
              <div className="max-h-[280px] overflow-y-auto flex flex-col">
                {historial.map(r => fila(r, <span className="shrink-0 text-[12px] text-right" style={{ color: GRIS }}>{r.revisada_por || '—'} · {diaCorto(r.revisada_at)}</span>))}
              </div>
              {historial.length >= 30 && <span className="text-[12px]" style={{ color: GRIS }}>Se muestran las 30 más recientes. Cada liquidación guarda su historial completo.</span>}
            </>
          )}
        </div>
      )}
    </section>
  )
}
