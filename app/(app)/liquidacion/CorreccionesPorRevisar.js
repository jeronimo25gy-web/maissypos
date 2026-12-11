'use client'
// Liquidaciones ya confirmadas que alguien reabrió y volvió a cerrar otro día:
// Gerencia debe revisarlas. Son las que suman en la insignia de Liquidación
// del menú ("liquidaciones corregidas sin revisar"), y antes solo se veían
// entrando liquidación por liquidación.

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'

const TINTA = '#1C1B19', GRIS = '#5A5750', AMBAR = '#8A5A00', AMBAR_F = '#FFF4CC', LINEA = '#E3E1D8'
const pesos = (n) => (Number(n) < 0 ? '−' : '') + '$' + Math.abs(Math.round(Number(n) || 0)).toLocaleString('es-CO')
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' }) : ''
const cuando = (t) => t ? new Date(t).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
const nombreRuta = (d) => d?.rutas?.nombre ? d.rutas.nombre.replace(/^RUTA\s+/i, '') : d?.vendedores?.nombre || 'Ruta'

export default function CorreccionesPorRevisar({ usuario, abrir }) {
  const [lista, setLista] = useState([])
  const [verTodas, setVerTodas] = useState(false)

  useEffect(() => {
    if (!usuario?.gerencia) return
    let vivo = true
    supabase.from('liquidaciones_reaperturas')
      .select('id, despacho_id, motivo, abierta_por, abierta_at, cerrada_por, cerrada_at, antes, despues, despachos_encab(fecha, rutas(nombre), vendedores(nombre))')
      .eq('empresa_id', getEmpresaId()).eq('estado', 'cerrada').is('revisada_at', null).eq('mismo_dia', false)
      .order('cerrada_at', { ascending: true })
      .then(({ data }) => { if (vivo) setLista(data || []) })
    return () => { vivo = false }
  }, [usuario?.gerencia])

  if (!usuario?.gerencia || !lista.length) return null
  const propias = lista.filter(r => r.abierta_por === usuario.nombre).length
  const visibles = verTodas ? lista : lista.slice(0, 5)

  return (
    <section className="rounded-[18px] px-4 py-3.5 flex flex-col gap-2" style={{ background: AMBAR_F, color: TINTA }} aria-label="Correcciones por revisar">
      <div className="flex flex-col gap-0.5">
        <b className="text-[15.5px]">{lista.length === 1 ? '1 liquidación corregida por revisar' : `${lista.length} liquidaciones corregidas por revisar`}</b>
        <span className="text-[13px] leading-snug" style={{ color: GRIS }}>
          Fueron reabiertas y confirmadas de nuevo en otro día. Son las que se cuentan en Liquidación en el menú. Abra cada una para ver qué cambió y marcarla como revisada.
          {propias > 0 && ` ${propias === 1 ? 'Una la reabrió' : `${propias} las reabrió`} usted, así que debe revisarlas otra persona de Gerencia.`}
        </span>
      </div>
      {visibles.map(r => {
        const d = r.despachos_encab || {}
        const difA = r.antes?.diferencia, difD = r.despues?.diferencia
        const cambioDif = difA != null && difD != null && Math.abs(Number(difA) - Number(difD)) >= 1
        const esPropia = r.abierta_por === usuario.nombre
        return (
          <div key={r.id} className="flex items-start justify-between gap-3 pt-2" style={{ borderTop: `1px solid ${LINEA}` }}>
            <span className="min-w-0 text-[13.5px] leading-snug">
              <b className="block text-[14.5px]">{nombreRuta(d)} · {fechaCorta(d.fecha)}</b>
              <span className="block" style={{ color: GRIS }}>{d.vendedores?.nombre ? `${d.vendedores.nombre} · ` : ''}Reabierta por {r.abierta_por || '—'} el {cuando(r.abierta_at)}</span>
              <span className="block">Motivo: {r.motivo || '—'}</span>
              {cambioDif && <span className="block" style={{ color: GRIS }}>Diferencia: {pesos(difA)} → <b>{pesos(difD)}</b></span>}
              {esPropia && <span className="block text-[12.5px] font-bold" style={{ color: AMBAR }}>La revisa otra persona de Gerencia</span>}
            </span>
            <button type="button" onClick={() => abrir(r.despacho_id, d.fecha)} className="shrink-0 text-[13px] font-bold rounded-lg px-3 min-h-[34px] bg-white" style={{ color: TINTA }}>Ver cambios</button>
          </div>
        )
      })}
      {lista.length > 5 && (
        <button type="button" onClick={() => setVerTodas(!verTodas)} className="self-start text-[13px] font-bold" style={{ color: GRIS }}>{verTodas ? 'Ver menos' : `Ver las ${lista.length}`}</button>
      )}
    </section>
  )
}
