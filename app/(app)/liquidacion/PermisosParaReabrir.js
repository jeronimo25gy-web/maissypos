'use client'
// Permisos para reabrir liquidaciones ya confirmadas: los pide Administración
// desde la liquidación y los responde Gerencia. Antes solo se veían entrando a
// cada liquidación; aquí salen todos en la bandeja, con quién lo pide y por qué,
// para aprobarlos o rechazarlos sin buscarlos. Tocar la fila abre la liquidación.

import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { invalidarPendientes } from '@/lib/pendientes'
import { puedeAnular } from '@/lib/permisos'

const TINTA = '#1C1B19', GRIS = '#5A5750', AMBAR = '#8A5A00', AMBAR_F = '#FFF4CC', LINEA = 'rgba(28,27,25,.08)'
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : ''
const hora = (t) => t ? new Date(t).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
const nombreRuta = (d) => d?.rutas?.nombre ? d.rutas.nombre.replace(/^RUTA\s+/i, '') : d?.vendedores?.nombre || 'Ruta'
const CAMPOS = 'id, despacho_id, motivo, solicitado_por, created_at, despachos_encab(fecha, rutas(nombre), vendedores(nombre))'

export default function PermisosParaReabrir({ usuario, abrir }) {
  const [lista, setLista] = useState([])
  const [respondiendo, setRespondiendo] = useState(null)
  const gerencia = puedeAnular(usuario)

  const cargar = useCallback(async () => {
    if (!gerencia) return
    const { data } = await supabase.from('liquidaciones_reaperturas').select(CAMPOS)
      .eq('empresa_id', getEmpresaId()).eq('estado', 'solicitada').order('created_at', { ascending: true })
    setLista(data || [])
  }, [gerencia])
  useEffect(() => {
    cargar()
    window.addEventListener('maissy:pendientes', cargar)
    return () => window.removeEventListener('maissy:pendientes', cargar)
  }, [cargar])

  if (!gerencia || !lista.length) return null

  const responder = async (r, aprobar) => {
    if (respondiendo) return
    if (!aprobar && !window.confirm(`¿Rechazar la solicitud de ${r.solicitado_por || 'Administración'}?`)) return
    setRespondiendo(r.id)
    const { error } = await supabase.rpc('responder_reapertura', { p_id: r.id, p_aprobar: aprobar, p_usuario: usuario?.nombre || null })
    setRespondiendo(null)
    if (error) alert(error.message)
    invalidarPendientes()
    window.dispatchEvent(new Event('maissy:pendientes'))
  }

  return (
    <section id="permisos-reabrir" className="rounded-[18px] px-3.5 py-3 flex flex-col gap-1.5 min-w-0 scroll-mt-24" style={{ background: AMBAR_F, color: TINTA }} aria-label="Permisos para reabrir liquidaciones">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <b className="text-[14.5px]">{lista.length === 1 ? '1 permiso para reabrir una liquidación' : `${lista.length} permisos para reabrir liquidaciones`}</b>
        <span className="text-[12.5px]" style={{ color: GRIS }}>Al aprobar, quien lo pidió puede reabrirla y corregirla.</span>
      </div>
      {lista.map(r => {
        const d = r.despachos_encab || {}
        return (
          <div key={r.id} className="flex items-center gap-2 py-1.5 flex-wrap sm:flex-nowrap" style={{ borderTop: `1px solid ${LINEA}` }}>
            <button type="button" onClick={() => abrir(r.despacho_id, d.fecha)} className="min-w-0 flex-1 text-left text-[13.5px] leading-snug min-h-[40px]">
              <b>{nombreRuta(d)} del {fechaCorta(d.fecha)}</b>
              <span style={{ color: AMBAR }}> · {r.solicitado_por || 'Administración'}: {r.motivo || 'Sin motivo'}</span>
              <span className="block text-[12px]" style={{ color: GRIS }}>Pedido el {hora(r.created_at)} · Tocar para ver la liquidación</span>
            </button>
            <span className="flex gap-2 shrink-0 ml-auto">
              <button type="button" onClick={() => responder(r, false)} disabled={!!respondiendo} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold bg-white disabled:opacity-50">Rechazar</button>
              <button type="button" onClick={() => responder(r, true)} disabled={!!respondiendo} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold text-white disabled:opacity-50" style={{ background: TINTA }}>{respondiendo === r.id ? 'Guardando…' : 'Aprobar'}</button>
            </span>
          </div>
        )
      })}
    </section>
  )
}
