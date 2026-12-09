'use client'
// Recordatorios de la ruta vistos desde la oficina: los que la oficina le deja al
// vendedor (le salen en Mi ruta como "De la oficina") y los que él mismo anotó,
// con lo que ya hizo y cuándo.
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { paginado } from '../../../lib/paginar'
import { NuevoRecordatorio, BloqueFecha } from '../../mi-ruta/Recordatorios'

const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: '#F3F1EA', linea: '#E3E1D8', rojo: '#C41230', rojoF: '#FBE9E9', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000)
const cuandoHecho = (iso) => new Date(iso).toLocaleString('es-CO', { weekday: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function RecordatoriosRuta({ rutaId, usuario }) {
  const hoy = obtenerFechaActual()
  const [vendedores, setVendedores] = useState([])
  const [vendedorId, setVendedorId] = useState('')
  const [clientes, setClientes] = useState([])
  const [pendientes, setPendientes] = useState([])
  const [hechos, setHechos] = useState([])
  const [nuevo, setNuevo] = useState(false)
  const [quitar, setQuitar] = useState(null)
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    if (!rutaId) return
    const empresaId = getEmpresaId()
    setVendedorId(''); setPendientes([]); setHechos([])
    Promise.all([
      supabase.from('vendedores').select('id, nombre').eq('ruta_id', rutaId).eq('estado', true).eq('empresa_id', empresaId).order('nombre'),
      paginado(() => supabase.from('clientes').select('id, nombre, telefono, direccion, apto, edificio, barrio').eq('ruta_id', rutaId).eq('estado', true).eq('empresa_id', empresaId).order('nombre')),
    ]).then(([{ data: v }, { data: cl }]) => {
      setVendedores(v || [])
      setVendedorId(v?.[0]?.id || '')
      setClientes(cl || [])
      if (!v?.length) setCargando(false)
    })
  }, [rutaId])

  const cargar = async () => {
    if (!vendedorId) return
    setCargando(true)
    const empresaId = getEmpresaId()
    const sel = 'id, texto, fecha, cliente_id, de_oficina, creado_por, created_at, hecho_at, hecho_por, clientes(nombre)'
    const [{ data: p }, { data: h }] = await Promise.all([
      supabase.from('recordatorios_ruta').select(sel).eq('vendedor_id', vendedorId).is('hecho_at', null).eq('empresa_id', empresaId)
        .order('fecha', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }),
      supabase.from('recordatorios_ruta').select(sel).eq('vendedor_id', vendedorId).gte('hecho_at', sumarDias(hoy, -6) + 'T00:00:00-05:00').eq('empresa_id', empresaId)
        .order('hecho_at', { ascending: false }),
    ])
    setPendientes(p || []); setHechos(h || []); setCargando(false)
  }
  useEffect(() => { cargar() }, [vendedorId])

  const marcar = async (r, hecho) => {
    const { error } = await supabase.from('recordatorios_ruta')
      .update(hecho ? { hecho_at: new Date().toISOString(), hecho_por: usuario?.nombre || 'Oficina' } : { hecho_at: null, hecho_por: null })
      .eq('id', r.id).eq('empresa_id', getEmpresaId())
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    cargar()
  }
  const borrar = async (r) => {
    const { error } = await supabase.from('recordatorios_ruta').delete().eq('id', r.id).eq('empresa_id', getEmpresaId())
    setQuitar(null)
    if (error) { alert('No se pudo quitar: ' + error.message); return }
    cargar()
  }

  const vendedor = vendedores.find(v => v.id === vendedorId)
  const atrasados = pendientes.filter(r => r.fecha && r.fecha < hoy).length
  const deOficina = pendientes.filter(r => r.de_oficina).length

  if (!cargando && !vendedores.length) return <div className="p-6 text-center"><b>Esta ruta no tiene vendedor asignado</b></div>

  const kpi = (rotulo, valor, tono) => (
    <div className="rounded-[16px] p-3.5 flex flex-col gap-1" style={{ background: C.fondo }}>
      <span className="text-[12px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>{rotulo}</span>
      <span className="font-extrabold text-[28px] leading-none tabular-nums" style={{ ...titulo, color: tono && valor ? tono : C.tinta }}>{valor}</span>
    </div>
  )

  const estadoDe = (r) => {
    if (r.fecha && r.fecha < hoy) { const n = diasEntre(r.fecha, hoy); return [`Atrasado ${n === 1 ? '1 día' : n + ' días'}`, C.rojo] }
    if (r.fecha === hoy) return ['Hoy', C.tinta]
    if (!r.fecha) return ['Hasta que lo haga', C.gris]
    const n = diasEntre(hoy, r.fecha)
    return [n === 1 ? 'Mañana' : `En ${n} días`, C.gris]
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2.5 flex-wrap items-center">
        {vendedores.length > 1 && (
          <div className="flex gap-1 rounded-full p-1 flex-wrap" style={{ background: C.fondo }} role="group" aria-label="Vendedor">
            {vendedores.map(v => <button key={v.id} type="button" aria-pressed={v.id === vendedorId} onClick={() => setVendedorId(v.id)} className="rounded-full min-h-[36px] px-3.5 text-[13.5px] font-bold"
              style={v.id === vendedorId ? { background: '#fff', boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { color: C.gris }}>{v.nombre}</button>)}
          </div>
        )}
        {vendedores.length === 1 && <span className="font-bold px-1">{vendedor?.nombre}</span>}
        <button type="button" onClick={() => setNuevo(true)} disabled={!vendedor} className="ml-auto min-h-[44px] px-4 rounded-xl font-bold text-sm text-white disabled:opacity-40" style={{ background: C.tinta }}>Dejar recordatorio</button>
      </div>

      <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
        {kpi('Pendientes', pendientes.length)}
        {kpi('Atrasados', atrasados, C.rojo)}
        {kpi('De la oficina', deOficina)}
        {kpi('Hechos en 7 días', hechos.length, C.verde)}
      </div>

      <div className="grid gap-3 xl:grid-cols-[3fr_2fr] items-start">
        <section className="rounded-[18px] p-3.5 flex flex-col gap-2 min-w-0" style={{ border: `1px solid ${C.linea}` }} aria-label="Pendientes">
          <p className="font-extrabold text-[17px]" style={titulo}>Pendientes</p>
          {cargando ? <p className="text-sm py-4" style={{ color: C.gris }}>Cargando...</p>
            : pendientes.length === 0 ? <p className="text-sm py-4" style={{ color: C.gris }}>Sin recordatorios pendientes</p>
            : pendientes.map(r => {
              const [estado, color] = estadoDe(r)
              return (
                <div key={r.id} className="flex items-center gap-3 p-2.5 rounded-2xl flex-wrap sm:flex-nowrap" style={{ border: `1px solid ${r.fecha && r.fecha < hoy ? '#F0C4C4' : C.linea}` }}>
                  <BloqueFecha fecha={r.fecha} hoy={hoy} />
                  <div className="flex-1 min-w-[180px] flex flex-col gap-1">
                    <p className="text-[15px] font-bold leading-snug">{r.texto}</p>
                    <p className="text-[12.5px] leading-snug" style={{ color: C.gris }}>
                      <b style={{ color }}>{estado}</b> · {r.clientes?.nombre || 'De la ruta'} · {r.de_oficina ? <b style={{ color: C.ambar }}>Lo dejó {r.creado_por || 'la oficina'}</b> : 'Lo anotó el vendedor'}
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0 ml-auto">
                    {quitar === r.id ? <>
                      <button onClick={() => setQuitar(null)} className="min-h-[40px] px-3 rounded-xl font-bold text-[13px]" style={{ background: C.fondo }}>No</button>
                      <button onClick={() => borrar(r)} className="min-h-[40px] px-3 rounded-xl font-bold text-[13px]" style={{ background: C.rojoF, color: C.rojo }}>Sí, quitar</button>
                    </> : <>
                      {r.de_oficina && <button onClick={() => setQuitar(r.id)} className="min-h-[40px] px-3 rounded-xl font-bold text-[13px]" style={{ color: C.gris }}>Quitar</button>}
                      <button onClick={() => marcar(r, true)} className="min-h-[40px] px-3.5 rounded-xl font-bold text-[13px]" style={{ background: C.fondo }}>Hecho</button>
                    </>}
                  </div>
                </div>
              )
            })}
        </section>

        <section className="rounded-[18px] p-3.5 flex flex-col gap-2 min-w-0" style={{ border: `1px solid ${C.linea}` }} aria-label="Hechos en los últimos 7 días">
          <p className="font-extrabold text-[17px]" style={titulo}>Hechos en 7 días</p>
          {hechos.length === 0 ? <p className="text-sm py-4" style={{ color: C.gris }}>Ninguno todavía</p>
            : hechos.map(r => (
              <div key={r.id} className="flex items-start gap-3 py-2" style={{ borderTop: `1px solid ${C.linea}` }}>
                <span className="w-2 h-2 rounded-full mt-2 shrink-0" style={{ background: C.verde }} aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <p className="text-[14px] font-bold leading-snug">{r.texto}</p>
                  <p className="text-[12.5px]" style={{ color: C.gris }}>
                    {cuandoHecho(r.hecho_at)} · {r.hecho_por || 'vendedor'}{r.fecha && r.hecho_at.slice(0, 10) > r.fecha ? <b style={{ color: C.rojo }}> · tarde</b> : null}
                  </p>
                </div>
                <button onClick={() => marcar(r, false)} className="min-h-[36px] text-[13px] font-bold shrink-0" style={{ color: C.gris }}>Deshacer</button>
              </div>
            ))}
        </section>
      </div>

      {nuevo && vendedor && (
        <NuevoRecordatorio inicial={{}} clientes={clientes} vendedor={vendedor} usuario={usuario} deOficina
          onCerrar={() => setNuevo(false)} onGuardado={() => { setNuevo(false); cargar() }} />
      )}
    </div>
  )
}
