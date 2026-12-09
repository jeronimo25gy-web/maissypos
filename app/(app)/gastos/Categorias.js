'use client'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { CLASIFICACION } from '@/lib/gastos'
import { C, Boton, campo, campoEstilo, Campo } from './ui'

// Categorías de gastos de la empresa activa: crear, renombrar, clasificar
// (para Costos y Finanzas) y desactivar, con selectores.
// "Es de un vehículo": al registrar el gasto se escoge el carro y suma a su costo en Vehículos.
export function OpcionVehiculo({ valor, onCambio }) {
  return (
    <button type="button" role="switch" aria-checked={!!valor} onClick={() => onCambio(!valor)}
      className="self-start flex items-center gap-2.5 rounded-xl px-3 min-h-[42px] text-[14px] font-bold bg-white"
      style={valor ? { color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { color: C.gris, boxShadow: `inset 0 0 0 1.5px ${C.linea}` }}>
      <span className="relative w-8 h-[18px] rounded-full shrink-0" style={{ background: valor ? C.tinta : C.linea }}>
        <span className="absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all" style={{ left: valor ? 16 : 2 }} />
      </span>
      Es de un vehículo
    </button>
  )
}

const opcionesDe = (produce) => Object.entries(CLASIFICACION).filter(([k]) => produce || k !== 'cif')

export function SelectClasificacion({ valor, onCambio, produce, disabled, ...props }) {
  return (
    <select value={valor || ''} disabled={disabled} onChange={e => onCambio(e.target.value)} className={campo} style={campoEstilo} {...props}>
      <option value="">Sin clasificar</option>
      {opcionesDe(produce).map(([k, c]) => <option key={k} value={k}>{c.nombre}</option>)}
    </select>
  )
}

// Clasificar una categoría que está sin clasificar (desde el registro de un gasto).
export function ClasificarCategoria({ cat, alCambiar, produce }) {
  const [ocupado, setOcupado] = useState(false)
  if (!cat) return null
  const cambiar = async (k) => {
    if (!k) return
    setOcupado(true)
    const { error } = await supabase.from('categorias_gasto').update({ tipo_costo: k }).eq('id', cat.id)
    setOcupado(false)
    if (error) { alert('No se pudo clasificar: ' + error.message); return }
    alCambiar()
  }
  return <SelectClasificacion valor={cat.tipo_costo} onCambio={cambiar} produce={produce} disabled={ocupado} aria-label={`Clasificación de ${cat.nombre}`} />
}

// Crear una categoría con su clasificación (la clasificación es obligatoria).
export function NuevaCategoria({ cats, produce, onCreada, onCancelar }) {
  const [nombre, setNombre] = useState('')
  const [clase, setClase] = useState('')
  const [deVehiculo, setDeVehiculo] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState('')
  const crear = async () => {
    const n = nombre.trim()
    if (!n) { setError('Escriba el nombre.'); return }
    if (!clase) { setError('Escoja la clasificación.'); return }
    const igual = cats.find(c => c.nombre.toLowerCase() === n.toLowerCase())
    if (igual) { setError(igual.estado ? 'Esa categoría ya existe.' : 'Esa categoría existe desactivada; actívela en Categorías.'); return }
    setOcupado(true); setError('')
    const { error: e } = await supabase.from('categorias_gasto').insert({ empresa_id: getEmpresaId(), nombre: n, tipo: 'admin', estado: true, tipo_costo: clase, de_vehiculo: deVehiculo })
    setOcupado(false)
    if (e) { setError('No se pudo crear: ' + e.message); return }
    setNombre(''); setClase(''); setDeVehiculo(false)
    onCreada?.(n)
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-2 items-end grid-cols-1 min-[480px]:grid-cols-2">
        <Campo etiqueta="Nueva categoría">
          <input value={nombre} onChange={e => setNombre(e.target.value)} onKeyDown={e => e.key === 'Enter' && crear()} placeholder="Nombre" className={campo} style={campoEstilo} autoFocus />
        </Campo>
        <Campo etiqueta="Clasificación"><SelectClasificacion valor={clase} onCambio={setClase} produce={produce} /></Campo>
        <span className="min-[480px]:col-span-2 flex"><OpcionVehiculo valor={deVehiculo} onCambio={setDeVehiculo} /></span>
        <span className="flex gap-2 min-[480px]:col-span-2">
          <Boton tono="tinta" onClick={crear} disabled={ocupado}>{ocupado ? 'Creando…' : 'Crear'}</Boton>
          {onCancelar && <Boton onClick={onCancelar}>Cancelar</Boton>}
        </span>
      </div>
      {error && <b className="text-[13px]" style={{ color: C.rojo }}>{error}</b>}
    </div>
  )
}

// Selector de categorías: se escoge una y se edita en una sola línea.
export function EditorCategorias({ cats, alCambiar, produce, uso = {} }) {
  const [selId, setSelId] = useState('')
  const [f, setF] = useState(null)
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState('')
  const activas = cats.filter(c => c.estado), inactivas = cats.filter(c => !c.estado)
  const sel = cats.find(c => c.id === selId)
  const escoger = (id) => {
    setSelId(id); setError('')
    const c = cats.find(x => x.id === id)
    setF(c ? { nombre: c.nombre, tipo_costo: c.tipo_costo || '', estado: c.estado, de_vehiculo: !!c.de_vehiculo } : null)
  }
  const cambio = sel && f && (f.nombre.trim() !== sel.nombre || (f.tipo_costo || null) !== (sel.tipo_costo || null) || f.estado !== sel.estado || f.de_vehiculo !== !!sel.de_vehiculo)
  const guardar = async () => {
    if (!f.nombre.trim()) { setError('Escriba el nombre.'); return }
    setOcupado(true); setError('')
    try {
      if (f.nombre.trim() !== sel.nombre) {
        const { error: e } = await supabase.rpc('renombrar_categoria_gasto', { p_id: sel.id, p_nombre: f.nombre.trim() })
        if (e) throw e
      }
      if ((f.tipo_costo || null) !== (sel.tipo_costo || null) || f.estado !== sel.estado || f.de_vehiculo !== !!sel.de_vehiculo) {
        const { error: e } = await supabase.from('categorias_gasto').update({ tipo_costo: f.tipo_costo || null, estado: f.estado, de_vehiculo: f.de_vehiculo }).eq('id', sel.id)
        if (e) throw e
      }
      setSelId(''); setF(null)
      await alCambiar()
    } catch (e) { setError(e.message || String(e)) }
    setOcupado(false)
  }
  return (
    <div className="flex flex-col gap-2.5">
      <select value={selId} onChange={e => escoger(e.target.value)} aria-label="Categoría" className={campo} style={campoEstilo}>
        <option value="">{`Categorías (${activas.length})`}</option>
        <option value="__nueva">Nueva categoría…</option>
        <optgroup label="Activas">
          {activas.map(c => <option key={c.id} value={c.id}>{c.nombre}{c.de_vehiculo ? ' · vehículo' : ''}{c.tipo_costo ? '' : ' · sin clasificar'}</option>)}
        </optgroup>
        {inactivas.length > 0 && <optgroup label="Desactivadas">{inactivas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</optgroup>}
      </select>
      {selId === '__nueva' && <NuevaCategoria cats={cats} produce={produce} onCancelar={() => escoger('')} onCreada={async () => { escoger(''); await alCambiar() }} />}
      {sel && f && (
        <div className="flex flex-col gap-2">
          <div className="grid gap-2 items-end grid-cols-1 min-[480px]:grid-cols-3">
            <Campo etiqueta="Nombre"><input value={f.nombre} onChange={e => setF({ ...f, nombre: e.target.value })} className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Clasificación"><SelectClasificacion valor={f.tipo_costo} onCambio={v => setF({ ...f, tipo_costo: v })} produce={produce} /></Campo>
            <Campo etiqueta="Estado">
              <select value={f.estado ? 'si' : 'no'} onChange={e => setF({ ...f, estado: e.target.value === 'si' })} className={campo} style={campoEstilo}>
                <option value="si">Activa</option><option value="no">Desactivada</option>
              </select>
            </Campo>
            <span className="min-[480px]:col-span-3 flex"><OpcionVehiculo valor={f.de_vehiculo} onCambio={v => setF({ ...f, de_vehiculo: v })} /></span>
            <span className="flex gap-2 min-[480px]:col-span-3">
              <Boton tono="tinta" onClick={guardar} disabled={ocupado || !cambio}>{ocupado ? 'Guardando…' : 'Guardar'}</Boton>
              <Boton onClick={() => escoger('')}>Cerrar</Boton>
            </span>
          </div>
          <span className="text-[12.5px]" style={{ color: C.gris }}>
            {f.tipo_costo ? CLASIFICACION[f.tipo_costo]?.nota : 'Sin clasificar: Finanzas la cuenta como gasto administrativo'}
            {uso[sel.nombre] ? ` · ${uso[sel.nombre]} ${uso[sel.nombre] === 1 ? 'gasto' : 'gastos'} en el mes; si cambia el nombre, cambian con ella` : ''}
          </span>
          {error && <b className="text-[13px]" style={{ color: C.rojo }}>{error}</b>}
        </div>
      )}
    </div>
  )
}
