'use client'
// Avisos sueltos (alertas_admin) del módulo abierto: los mismos que cuentan en
// la insignia del menú y en la campanita, ahora visibles dentro del módulo con
// su botón de "Visto". Antes solo salían en la campanita y el módulo abría
// vacío aunque el menú dijera 9 (descuadres de liquidaciones ya corregidas).

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { ALERTAS, ALERTAS_CUBIERTAS, marcarAlertaVista } from '@/lib/pendientes'
import { cargarMisTareas } from '@/lib/tareas-rol'

const TINTA = '#1C1B19', GRIS = '#5A5750'

export const avisarPendientes = () => window.dispatchEvent(new Event('maissy:pendientes'))

export default function AvisosModulo() {
  return <><TareasModulo /><AvisosSueltos /></>
}

// Las tareas que cuenta la insignia del módulo, dichas ahí mismo y con el
// enlace a la lista exacta: el número del menú siempre tiene explicación.
function TareasModulo() {
  const pathname = usePathname()
  const ruta = '/' + (pathname || '').split('/').filter(Boolean)[0]
  const [tareas, setTareas] = useState([])
  useEffect(() => {
    let vivo = true, u = null
    const leer = () => {
      try { u = JSON.parse(localStorage.getItem('maissy_usuario') || 'null') } catch { u = null }
      const empresaId = getEmpresaId()
      if (!empresaId || !u || !['admin', 'auxiliar'].includes(u.rol) || ['/tareas', '/ejecutivo'].includes(ruta)) return
      cargarMisTareas(empresaId, u).then(l => vivo && setTareas(l.filter(t => !t.alertaId && t.href.split('?')[0] === ruta))).catch(() => {})
    }
    leer()
    window.addEventListener('maissy:pendientes', leer)
    return () => { vivo = false; window.removeEventListener('maissy:pendientes', leer) }
  }, [ruta])
  if (!tareas.length) return null
  // Dentro del mismo módulo la página no se vuelve a montar: se le avisa el destino.
  const ir = (href) => setTimeout(() => window.dispatchEvent(new CustomEvent('maissy:navegar', { detail: href })), 0)
  return (
    <section className="bg-white rounded-2xl px-4 py-1.5 flex flex-col" style={{ color: TINTA }} aria-label="Tareas de este módulo">
      {tareas.map((t, i) => (
        <div key={t.clave} className="flex items-center justify-between gap-3 py-1.5" style={{ borderTop: i ? '1px solid #E3E1D8' : 0 }}>
          <span className="min-w-0 text-[13.5px] leading-snug flex items-baseline gap-2.5"><i className="w-2 h-2 rounded-full shrink-0" style={{ background: t.prioridad === 'alta' ? 'var(--rojo)' : t.prioridad === 'hoy' ? 'var(--acento)' : '#8C877C' }} /><b>{t.titulo}</b></span>
          <Link href={t.href} onClick={() => ir(t.href)} className="shrink-0 text-[13px] font-bold underline underline-offset-4">Ver</Link>
        </div>
      ))}
    </section>
  )
}

function AvisosSueltos() {
  const pathname = usePathname()
  const ruta = '/' + (pathname || '').split('/').filter(Boolean)[0]
  // Las ventas anuladas ya tienen su propia lista en Rutas (Tickets anulados).
  const tipos = Object.entries(ALERTAS).filter(([t, m]) => m.href === ruta && !ALERTAS_CUBIERTAS.includes(t) && t !== 'venta_anulada').map(([t]) => t)
  const clave = tipos.join(',')
  const [avisos, setAvisos] = useState([])
  const [verTodos, setVerTodos] = useState(false)

  const cargar = useCallback(async () => {
    const empresaId = getEmpresaId()
    let u = null
    try { u = JSON.parse(localStorage.getItem('maissy_usuario') || 'null') } catch { u = null }
    const puede = clave && empresaId && u && ['admin', 'auxiliar'].includes(u.rol)
    const { data } = puede
      ? await supabase.from('alertas_admin').select('id, tipo, mensaje, created_at')
        .eq('empresa_id', empresaId).eq('leida', false).in('tipo', clave.split(',')).order('created_at', { ascending: false }).limit(50)
      : { data: [] }
    setAvisos(data || [])
  }, [clave])
  useEffect(() => { cargar() }, [cargar, pathname])

  if (!avisos.length) return null
  const visto = async (ids) => {
    await Promise.all(ids.map(id => marcarAlertaVista(id)))
    setAvisos(prev => prev.filter(a => !ids.includes(a.id)))
    avisarPendientes()
  }
  const lista = verTodos ? avisos : avisos.slice(0, 3)
  const hora = (f) => new Date(f).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

  return (
    <section className="rounded-2xl px-4 py-3 flex flex-col gap-2" style={{ background: '#FFF4CC', color: TINTA }} aria-label="Avisos del módulo">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <b className="text-[14.5px]">{avisos.length === 1 ? '1 aviso' : `${avisos.length} avisos`}</b>
        {avisos.length > 1 && (
          <button type="button" onClick={() => visto(avisos.map(a => a.id))} className="text-[13px] font-bold rounded-lg px-3 min-h-[32px] bg-white" style={{ color: TINTA }}>Marcar todos como vistos</button>
        )}
      </div>
      {lista.map(a => (
        <div key={a.id} className="flex items-start justify-between gap-3 py-1" style={{ borderTop: '1px solid rgba(28,27,25,.08)' }}>
          <span className="min-w-0 text-[13.5px] leading-snug">{a.mensaje}<span className="block text-[12px]" style={{ color: GRIS }}>{hora(a.created_at)}</span></span>
          <button type="button" onClick={() => visto([a.id])} className="shrink-0 text-[12.5px] font-bold rounded-lg px-3 min-h-[30px] bg-white" style={{ color: TINTA }}>Visto</button>
        </div>
      ))}
      {avisos.length > 3 && (
        <button type="button" onClick={() => setVerTodos(!verTodos)} className="self-start text-[13px] font-bold" style={{ color: GRIS }}>{verTodos ? 'Ver menos' : `Ver los ${avisos.length}`}</button>
      )}
    </section>
  )
}
