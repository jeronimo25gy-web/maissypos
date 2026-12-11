'use client'
// Liquidaciones ya confirmadas que alguien reabrió y volvió a cerrar otro día:
// Gerencia debe revisarlas. Son las que suman en la insignia de Liquidación
// del menú ("liquidaciones corregidas sin revisar"). Aquí se muestran como una
// sola franja que se despliega en filas cortas, para no tapar la bandeja.

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'

const TINTA = '#1C1B19', GRIS = '#5A5750', AMBAR = '#8A5A00', LINEA = '#E3E1D8'
const pesos = (n) => (Number(n) < 0 ? '−' : '') + '$' + Math.abs(Math.round(Number(n) || 0)).toLocaleString('es-CO')
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : ''
const nombreRuta = (d) => d?.rutas?.nombre ? d.rutas.nombre.replace(/^RUTA\s+/i, '') : d?.vendedores?.nombre || 'Ruta'

export default function CorreccionesPorRevisar({ usuario, abrir }) {
  const [lista, setLista] = useState([])
  const [abierta, setAbierta] = useState(false)

  useEffect(() => {
    if (!usuario?.gerencia) return
    let vivo = true
    supabase.from('liquidaciones_reaperturas')
      .select('id, despacho_id, motivo, abierta_por, antes, despues, despachos_encab(fecha, rutas(nombre), vendedores(nombre))')
      .eq('empresa_id', getEmpresaId()).eq('estado', 'cerrada').is('revisada_at', null).eq('mismo_dia', false)
      .order('cerrada_at', { ascending: true })
      .then(({ data }) => { if (vivo) setLista(data || []) })
    return () => { vivo = false }
  }, [usuario?.gerencia])

  if (!usuario?.gerencia || !lista.length) return null
  const propias = lista.filter(r => r.abierta_por === usuario.nombre).length

  return (
    <section className="bg-white rounded-[18px] min-w-0" style={{ color: TINTA }} aria-label="Correcciones por revisar">
      <button type="button" onClick={() => setAbierta(!abierta)} aria-expanded={abierta}
        className="w-full flex items-center justify-between gap-3 px-3.5 min-h-[48px] text-left">
        <span className="min-w-0 text-[14px]">
          <b>{lista.length === 1 ? '1 corrección por revisar' : `${lista.length} correcciones por revisar`}</b>
          <span className="hidden sm:inline" style={{ color: GRIS }}> · liquidaciones reabiertas en otro día</span>
        </span>
        <span className="shrink-0 text-[13px] font-bold" style={{ color: GRIS }}>{abierta ? 'Ocultar' : 'Ver'}</span>
      </button>
      {abierta && (
        <div className="px-3.5 pb-2 flex flex-col">
          {propias > 0 && (
            <span className="text-[12.5px] pb-1.5" style={{ color: GRIS }}>
              {propias === 1 ? 'La marcada con * la reabrió usted' : `Las ${propias} marcadas con * las reabrió usted`}: la revisa otra persona de Gerencia.
            </span>
          )}
          <div className="max-h-[280px] overflow-y-auto flex flex-col">
            {lista.map(r => {
              const d = r.despachos_encab || {}
              const difA = r.antes?.diferencia, difD = r.despues?.diferencia
              const cambioDif = difA != null && difD != null && Math.abs(Number(difA) - Number(difD)) >= 1
              return (
                <button key={r.id} type="button" onClick={() => abrir(r.despacho_id, d.fecha)}
                  className="flex items-center gap-3 py-2 text-left text-[13.5px] min-w-0" style={{ borderTop: `1px solid ${LINEA}` }}>
                  <span className="shrink-0 w-[52px] tabular-nums" style={{ color: GRIS }}>{fechaCorta(d.fecha)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <b>{nombreRuta(d)}</b>
                    <span style={{ color: GRIS }}> · {r.abierta_por || '—'}{r.abierta_por === usuario.nombre ? ' *' : ''} · {r.motivo || 'Sin motivo'}</span>
                  </span>
                  {cambioDif && <span className="shrink-0 hidden sm:inline tabular-nums text-[12.5px]" style={{ color: GRIS }}>{pesos(difA)} → {pesos(difD)}</span>}
                  <span className="shrink-0 text-[15px] font-bold" style={{ color: AMBAR }} aria-hidden="true">›</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
