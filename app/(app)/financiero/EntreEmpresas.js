'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { paginado } from '@/lib/paginar'
import CampoFecha from '@/components/CampoFecha'
import InputDinero from '@/components/InputDinero'
import { C, $, fechaCorta, Kpi, Kpis, Tarjeta, H2, Nota, Boton, campo, campoEstilo, Campo, Segmento } from '../gastos/ui'

// Deudas entre las empresas del grupo que no son venta de producto (esa va en
// Cartera): compras de empleados descontadas en su nómina, pagos hechos por
// cuenta de la otra empresa y otras, cada una con su concepto.
const TIPO = { consumo_empleado: 'Compra de empleado', pago_por_cuenta: 'Pago por cuenta de la otra', otro: 'Otra' }

export default function EntreEmpresas({ usuario }) {
  const yo = getEmpresaId()
  const hoy = obtenerFechaActual()
  const [lista, setLista] = useState(null)
  const [empresas, setEmpresas] = useState([])
  const [marcadas, setMarcadas] = useState(new Set())
  const [pago, setPago] = useState(null) // { nota, fecha }
  const [form, setForm] = useState(null)
  const [verPagadas, setVerPagadas] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const esAdmin = usuario?.rol === 'admin'

  const cargar = useCallback(async () => {
    const [{ data }, { data: emps }] = await Promise.all([
      paginado(() => supabase.from('deudas_entre_empresas').select('*').or(`acreedora_id.eq.${yo},deudora_id.eq.${yo}`).neq('estado', 'anulada').order('fecha', { ascending: false })),
      supabase.from('empresas').select('id, nombre').eq('activo', true).order('nombre'),
    ])
    setLista(data || [])
    setEmpresas((emps || []).filter(e => !usuario?.empresas || usuario.empresas.includes(e.id)))
  }, [yo, usuario])
  useEffect(() => { cargar() }, [cargar])
  if (!lista) return <Nota>Cargando…</Nota>

  const nombre = (id) => (empresas.find(e => e.id === id)?.nombre || 'Otra empresa').replace(/ SAS$/i, '')
  const pendientes = lista.filter(d => d.estado === 'pendiente')
  const nosDeben = pendientes.filter(d => d.acreedora_id === yo).reduce((s, d) => s + Number(d.valor), 0)
  const debemos = pendientes.filter(d => d.deudora_id === yo).reduce((s, d) => s + Number(d.valor), 0)
  const neto = nosDeben - debemos
  const otras = [...new Set(pendientes.map(d => d.acreedora_id === yo ? d.deudora_id : d.acreedora_id))]
  const pagadas = lista.filter(d => d.estado === 'pagada').slice(0, 60)

  const alternar = (id) => setMarcadas(m => { const n = new Set(m); n.has(id) ? n.delete(id) : n.add(id); return n })
  const marcarPagadas = async () => {
    if (!pago.nota.trim()) { alert('Escriba cómo se pagó (efectivo, transferencia, cruce…).'); return }
    setGuardando(true)
    const { error } = await supabase.from('deudas_entre_empresas').update({ estado: 'pagada', pagada_at: `${pago.fecha}T12:00:00-05:00`, pagada_por: usuario?.nombre || null, nota_pago: pago.nota.trim() })
      .in('id', [...marcadas]).eq('estado', 'pendiente')
    setGuardando(false)
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    setMarcadas(new Set()); setPago(null); cargar()
  }
  const crear = async () => {
    const valor = Number(form.valor)
    if (!form.otra || !form.concepto.trim() || !(valor > 0)) { alert('Escoja la otra empresa y escriba el concepto y el valor.'); return }
    setGuardando(true)
    const { error } = await supabase.from('deudas_entre_empresas').insert({
      acreedora_id: form.sentido === 'nos_deben' ? yo : form.otra, deudora_id: form.sentido === 'nos_deben' ? form.otra : yo,
      fecha: form.fecha, tipo: form.tipo, concepto: form.concepto.trim(), valor, registrado_por: usuario?.nombre || null,
    })
    setGuardando(false)
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    setForm(null); cargar()
  }
  const anular = async (d) => {
    if (!confirm(`¿Anular "${d.concepto}" por ${$(d.valor)}?`)) return
    const { error } = await supabase.from('deudas_entre_empresas').update({ estado: 'anulada', pagada_por: usuario?.nombre || null }).eq('id', d.id).eq('estado', 'pendiente')
    if (error) { alert('No se pudo anular: ' + error.message); return }
    cargar()
  }
  const totalMarcado = pendientes.filter(d => marcadas.has(d.id)).reduce((s, d) => s + (d.acreedora_id === yo ? 1 : -1) * Number(d.valor), 0)

  return (
    <div className="flex flex-col gap-4">
      <Kpis>
        <Kpi rotulo="Nos deben" valor={$(nosDeben)} nota={pendientes.filter(d => d.acreedora_id === yo).length + ' pendientes'} />
        <Kpi rotulo="Les debemos" valor={$(debemos)} rojo={debemos > 0} nota={pendientes.filter(d => d.deudora_id === yo).length + ' pendientes'} />
        <Kpi rotulo="Neto" valor={$(Math.abs(neto))} rojo={neto < 0} nota={neto > 0 ? 'A favor de esta empresa' : neto < 0 ? 'A favor de la otra empresa' : 'A paz y salvo'} />
      </Kpis>

      {form && (
        <Tarjeta>
          <H2>Nueva deuda entre empresas</H2>
          <Segmento etiqueta="Quién debe" opciones={[['nos_deben', 'La otra empresa nos debe'], ['debemos', 'Le debemos a la otra']]} valor={form.sentido} onCambio={v => setForm({ ...form, sentido: v })} />
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
            <Campo etiqueta="Otra empresa"><select value={form.otra} onChange={e => setForm({ ...form, otra: e.target.value })} className={campo} style={campoEstilo}><option value="">Escoja</option>{empresas.filter(e => e.id !== yo).map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></Campo>
            <Campo etiqueta="Tipo"><select value={form.tipo} onChange={e => setForm({ ...form, tipo: e.target.value })} className={campo} style={campoEstilo}>{Object.entries(TIPO).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></Campo>
            <Campo etiqueta="Fecha"><CampoFecha value={form.fecha} max={hoy} onChange={e => setForm({ ...form, fecha: e.target.value })} className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Valor"><InputDinero value={form.valor} onChange={e => setForm({ ...form, valor: e.target.value })} className={campo} style={campoEstilo} /></Campo>
          </div>
          <Campo etiqueta="Concepto"><input value={form.concepto} onChange={e => setForm({ ...form, concepto: e.target.value })} placeholder="Qué es y por qué se debe" className={campo} style={campoEstilo} /></Campo>
          <div className="flex gap-2 justify-end"><Boton tono="blanco" onClick={() => setForm(null)}>Cancelar</Boton><Boton tono="rojo" onClick={crear} disabled={guardando}>Guardar</Boton></div>
        </Tarjeta>
      )}

      <Tarjeta>
        <div className="flex justify-between gap-2 items-center flex-wrap">
          <H2>Pendientes</H2>
          <span className="flex gap-2 flex-wrap">
            {esAdmin && marcadas.size > 0 && !pago && <Boton tono="tinta" onClick={() => setPago({ nota: '', fecha: hoy })}>Marcar pagadas ({marcadas.size}) · {$(Math.abs(totalMarcado))}</Boton>}
            {esAdmin && !form && <Boton tono="rojo" onClick={() => setForm({ sentido: 'nos_deben', otra: '', tipo: 'otro', fecha: hoy, valor: '', concepto: '' })}>+ Deuda</Boton>}
          </span>
        </div>
        {pago && (
          <div className="grid gap-2 items-end" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
            <Campo etiqueta="Cómo se pagó"><input value={pago.nota} onChange={e => setPago({ ...pago, nota: e.target.value })} placeholder="Efectivo, transferencia, cruce…" className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Fecha"><CampoFecha value={pago.fecha} max={hoy} onChange={e => setPago({ ...pago, fecha: e.target.value })} className={campo} style={campoEstilo} /></Campo>
            <div className="flex gap-2"><Boton tono="blanco" onClick={() => setPago(null)}>Cancelar</Boton><Boton tono="rojo" onClick={marcarPagadas} disabled={guardando}>Guardar</Boton></div>
          </div>
        )}
        {pendientes.length === 0 && <Nota>No hay deudas pendientes entre empresas.</Nota>}
        {otras.map(otra => {
          const suyas = pendientes.filter(d => d.acreedora_id === otra || d.deudora_id === otra)
          const n = suyas.reduce((s, d) => s + (d.acreedora_id === yo ? 1 : -1) * Number(d.valor), 0)
          return (
            <div key={otra} className="flex flex-col">
              <div className="flex justify-between gap-2 items-center flex-wrap py-2" style={{ borderBottom: `2px solid ${C.tinta}` }}>
                <b className="text-[16px]">{nombre(otra)}</b>
                <span className="flex gap-2 items-center flex-wrap">
                  <b className="tabular-nums" style={{ color: n >= 0 ? C.verde : C.rojo }}>{n >= 0 ? `Nos debe ${$(n)}` : `Le debemos ${$(-n)}`}</b>
                  {esAdmin && <Boton onClick={() => { setMarcadas(new Set(suyas.map(d => d.id))); setPago({ nota: '', fecha: hoy }) }}>Marcar todas pagadas</Boton>}
                </span>
              </div>
              {suyas.map(d => {
                const aFavor = d.acreedora_id === yo
                return (
                  <label key={d.id} className="flex gap-3 items-start py-2.5 cursor-pointer" style={{ borderBottom: `1px solid ${C.linea}` }}>
                    {esAdmin && <input type="checkbox" checked={marcadas.has(d.id)} onChange={() => alternar(d.id)} className="w-4 h-4 mt-1 shrink-0" style={{ accentColor: C.tinta }} />}
                    <span className="flex-1 min-w-0 text-[14px]">
                      <span className="block">{d.concepto}</span>
                      <span className="block text-[12.5px]" style={{ color: C.gris }}>{fechaCorta(d.fecha)} · {TIPO[d.tipo]}{d.registrado_por ? ` · ${d.registrado_por}` : ''}</span>
                    </span>
                    <span className="text-right shrink-0">
                      <b className="block tabular-nums" style={{ color: aFavor ? C.verde : C.rojo }}>{aFavor ? '' : '−'}{$(d.valor)}</b>
                      {esAdmin && d.tipo !== 'consumo_empleado' && <button type="button" onClick={(e) => { e.preventDefault(); anular(d) }} className="text-[12.5px] font-bold underline" style={{ color: C.gris }}>Anular</button>}
                    </span>
                  </label>
                )
              })}
            </div>
          )
        })}
      </Tarjeta>

      {pagadas.length > 0 && (
        <Tarjeta>
          <div className="flex justify-between gap-2 items-center"><H2>Pagadas</H2><Boton onClick={() => setVerPagadas(!verPagadas)}>{verPagadas ? 'Ocultar' : `Ver ${pagadas.length}`}</Boton></div>
          {verPagadas && pagadas.map(d => (
            <div key={d.id} className="flex justify-between gap-3 py-2 text-[13.5px]" style={{ borderBottom: `1px solid ${C.linea}` }}>
              <span className="min-w-0">{d.concepto}<span className="block text-[12.5px]" style={{ color: C.gris }}>{fechaCorta(d.fecha)} · pagada {fechaCorta(d.pagada_at)} · {d.nota_pago}</span></span>
              <b className="tabular-nums shrink-0">{$(d.valor)}</b>
            </div>
          ))}
        </Tarjeta>
      )}
    </div>
  )
}
