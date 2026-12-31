'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { paginado } from '@/lib/paginar'
import CampoFecha from '@/components/CampoFecha'
import InputDinero from '@/components/InputDinero'
import Exportar from '@/components/Exportar'
import CuentasPago from '@/components/CuentasPago'
import { partesNuevas, salidasDe, textoCuentas, cuentasDeRegistros } from '@/lib/cuentas-varias'
import { retomar, enviarFuncion } from '@/lib/operacion'
import { puedeAnular } from '@/lib/permisos'
import { invalidarPendientes } from '@/lib/pendientes'
import { reporteEntreEmpresas } from '@/lib/reporte-entre-empresas'
import { quincenaDe, finDe, nombreQuincena } from '@/lib/quincenas'
import { C, $, fechaCorta, Kpi, Kpis, Tarjeta, H2, Nota, Boton, campo, campoEstilo, Campo, Segmento, Pill } from '../gastos/ui'

// Cuentas con las otras empresas del grupo. Dos deudas que no se mezclan:
// - Producto: créditos de esta cartera y lo pendiente en Compras.
// - Compras de empleados y pagos por cuenta (deudas_entre_empresas): una cuenta
//   por quincena, porque así se descuentan en la nómina.
const TIPO = { consumo_empleado: 'Compra de empleado', pago_por_cuenta: 'Pago por cuenta de la otra', otro: 'Otra' }
const partir = (c) => { const [quien, resto] = (c || '').split(' compró '); return resto ? { quien, que: resto.replace(/, descontado en su nómina$/, '').replace(/ en [^(]+\(/, ' (') } : { quien: 'Otros conceptos', que: c } }

export default function EntreEmpresas({ usuario, producto, debemosProducto, onCambio, children }) {
  const yo = getEmpresaId()
  const hoy = obtenerFechaActual()
  const [lista, setLista] = useState(null)
  const [empresas, setEmpresas] = useState([])
  const [deudaDe, setDeudaDe] = useState({}) // lo que cada empresa del grupo nos debe por producto, según sus Compras
  const [abierta, setAbierta] = useState(null)
  const [persona, setPersona] = useState(null)
  const [cuadre, setCuadre] = useState(null) // { clave, modo: 'cruce' | 'pago', partes, nota, fecha }
  const [cuentasPlata, setCuentasPlata] = useState([])
  const [porPago, setPorPago] = useState({}) // cuentas de cada pago ya registrado, por pago_id
  const [anulando, setAnulando] = useState(null) // { pago, motivo }
  const [form, setForm] = useState(null)
  const [verPagadas, setVerPagadas] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const esAdmin = usuario?.rol === 'admin'

  const cargar = useCallback(async () => {
    const [{ data }, { data: emps }, { data: suyas }, { data: ctas }] = await Promise.all([
      paginado(() => supabase.from('deudas_entre_empresas').select('*').or(`acreedora_id.eq.${yo},deudora_id.eq.${yo}`).neq('estado', 'anulada').order('fecha', { ascending: false })),
      supabase.from('empresas').select('id, nombre').eq('activo', true).order('nombre'),
      supabase.from('facturas_proveedores').select('empresa_id, total_pendiente, proveedores!inner(empresa_grupo_id)').eq('estado', 'pendiente').eq('proveedores.empresa_grupo_id', yo),
      supabase.from('cuentas').select('id, nombre').eq('empresa_id', yo).eq('estado', true).order('tipo').order('nombre'),
    ])
    setCuentasPlata(ctas || [])
    setPorPago(await cuentasDeRegistros('interempresa', (data || []).map(d => d.pago_id), ['salida', 'entrada']).catch(() => ({})))
    setDeudaDe((suyas || []).reduce((m, f) => { m[f.empresa_id] = (m[f.empresa_id] || 0) + Number(f.total_pendiente); return m }, {}))
    setLista(data || [])
    setEmpresas((emps || []).filter(e => !usuario?.empresas || usuario.empresas.includes(e.id)))
  }, [yo, usuario])
  useEffect(() => { cargar() }, [cargar])
  if (!lista) return <Nota>Cargando…</Nota>

  const nombre = (id) => (empresas.find(e => e.id === id)?.nombre || 'Otra empresa').replace(/ SAS$/i, '')
  const signo = (d) => (d.acreedora_id === yo ? 1 : -1) * Number(d.valor)
  const pendientes = lista.filter(d => d.estado === 'pendiente')
  const aFavor = pendientes.filter(d => d.acreedora_id === yo).reduce((s, d) => s + Number(d.valor), 0)
  const enContra = pendientes.filter(d => d.deudora_id === yo).reduce((s, d) => s + Number(d.valor), 0)
  const nosDeben = producto + aFavor, debemos = (debemosProducto || 0) + enContra, neto = nosDeben - debemos
  const desglose = (p, c) => [p > 0 && `Producto ${$(p)}`, c > 0 && `${p > 0 ? 'compras' : 'Compras'} y otros ${$(c)}`].filter(Boolean).join(' · ') || 'Nada pendiente'

  // Una cuenta por empresa y quincena, la más antigua primero: es la que falta
  // cuadrar. Se puede cuadrar desde su último día; lo que se compre después
  // queda pendiente aparte. Cada pago ya registrado va en su propio renglón.
  const porQuincena = (l) => Object.values(l.reduce((m, d) => {
    const otra = d.acreedora_id === yo ? d.deudora_id : d.acreedora_id, q = quincenaDe(d.fecha), clave = `${otra}|${q}|${d.pago_id || ''}`
    const x = (m[clave] = m[clave] || { clave, otra, q, pago: d.pago_id, items: [], neto: 0, cerrada: finDe(q) <= hoy })
    x.items.push(d); x.neto += signo(d)
    return m
  }, {})).sort((a, b) => a.q.localeCompare(b.q))
  const cuentas = porQuincena(pendientes), cuadradas = porQuincena(lista.filter(d => d.estado === 'pagada')).reverse()
  const porCuadrar = cuentas.filter(c => c.cerrada)

  // Un solo envío: cierra las deudas y mueve la plata de la cuenta, todo o nada.
  const registrarPago = async (c) => {
    const entra = c.neto > 0, valor = Math.abs(c.neto), ids = c.items.map(d => d.id).sort()
    let salidas = []
    if (valor > 0.5) {
      try { salidas = salidasDe(cuadre.partes, valor, { entra }) } catch (e) { alert(e.message); return }
      if (!salidas.length) { alert(entra ? 'Escoja a qué cuenta entró la plata.' : 'Escoja de qué cuenta salió la plata.'); return }
    }
    const datos = {
      p_empresa: yo, p_ids: ids, p_neto: c.neto, p_cuentas: salidas.map(s => ({ cuenta_id: s.cuentaId, monto: s.monto })),
      p_fecha: cuadre.fecha, p_periodo: nombreQuincena(c.q), p_nota: cuadre.nota.trim() || null,
    }
    const firma = JSON.stringify(datos)
    setGuardando(true)
    const r = (await retomar('pago_grupo', firma)) || await enviarFuncion({ tipo: 'pago_grupo', firma, funcion: 'pagar_deudas_grupo', datos })
    setGuardando(false)
    if (!r.ok) { alert(r.mensaje); if (!r.corte) cargar(); return }
    invalidarPendientes(); setCuadre(null); cargar()
  }
  const anularPago = async () => {
    setGuardando(true)
    const { error } = await supabase.rpc('anular_pago_grupo', { p_pago: anulando.pago, p_motivo: anulando.motivo.trim() })
    setGuardando(false)
    if (error) { alert('No se pudo anular: ' + error.message); return }
    invalidarPendientes(); setAnulando(null); cargar()
  }
  // "Salió de CAJA GENERAL el 31 dic"; desde la otra empresa dice de cuál.
  const textoPago = (c) => {
    const l = porPago[c.pago]
    if (!l?.length) return null
    return `${l[0].entra ? 'Entró a' : 'Salió de'} ${textoCuentas(l)}${l[0].empresaId !== yo ? ` (${nombre(l[0].empresaId)})` : ''} el ${fechaCorta(c.items[0].pagada_at)}`
  }
  const descontar = async (c) => {
    setGuardando(true)
    const { error } = await supabase.rpc('cuadrar_deudas_grupo', { p_ids: c.items.map(d => d.id), p_neto: Math.abs(c.neto), p_periodo: nombreQuincena(c.q) })
    setGuardando(false)
    if (error) { alert('No se pudo descontar: ' + error.message); return }
    invalidarPendientes(); setCuadre(null); cargar(); onCambio?.()
  }
  const reporte = (l) => reporteEntreEmpresas(l, { yo, nombre })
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

  const personasDe = (c) => Object.values(c.items.reduce((m, d) => {
    const { quien, que } = partir(d.concepto), x = (m[quien] = m[quien] || { quien, total: 0, items: [] })
    x.total += signo(d); x.items.push({ ...d, que })
    return m
  }, {})).sort((a, b) => Math.abs(b.total) - Math.abs(a.total))

  return (
    <div className="flex flex-col gap-4">
      <Kpis>
        <Kpi rotulo="Nos deben" valor={$(nosDeben)} nota={desglose(producto, aFavor)} />
        <Kpi rotulo="Les debemos" valor={debemosProducto == null ? '…' : $(debemos)} rojo={debemos > 0} nota={desglose(debemosProducto || 0, enContra)} />
        <Kpi rotulo="Neto" valor={debemosProducto == null ? '…' : $(Math.abs(neto))} rojo={neto < 0} nota={neto > 0 ? 'A favor de esta empresa' : neto < 0 ? 'A favor de la otra empresa' : 'A paz y salvo'} />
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
          <span className="flex items-center gap-2 flex-wrap"><H2>Compras de empleados y pagos por cuenta</H2>{porCuadrar.length > 0 && <Pill tono="ambar">{porCuadrar.length} por cuadrar</Pill>}</span>
          <span className="flex gap-2 flex-wrap items-center">{cuentas.length > 1 && <Exportar etiqueta="Reporte de todo" armar={() => reporte(cuentas)} />}
          {esAdmin && !form && <Boton onClick={() => setForm({ sentido: 'nos_deben', otra: '', tipo: 'otro', fecha: hoy, valor: '', concepto: '' })}>+ Deuda</Boton>}</span>
        </div>
        {cuentas.length === 0 && <Nota>Todo está cuadrado.</Nota>}
        <div className="flex flex-col">
          {cuentas.map(c => {
            const ab = abierta === c.clave, cu = cuadre?.clave === c.clave ? cuadre : null
            const base = c.neto > 0 ? debemosProducto || 0 : deudaDe[c.otra] || 0, alcanza = c.neto !== 0 && base >= Math.abs(c.neto)
            return (
              <div key={c.clave} style={{ borderTop: `1px solid ${C.linea}` }}>
                <div className="flex items-center gap-x-3 gap-y-2 flex-wrap py-3">
                  <button type="button" aria-expanded={ab} onClick={() => { setAbierta(ab ? null : c.clave); setPersona(null) }} className="flex-1 min-w-[190px] text-left flex items-center gap-2.5 min-h-[44px]">
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 transition-transform" style={{ transform: ab ? 'rotate(90deg)' : 'none' }}><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    <span className="min-w-0"><b className="block text-[15px]">{nombreQuincena(c.q)}</b><span className="block text-[12.5px]" style={{ color: C.gris }}>{nombre(c.otra)} · {c.items.length} {c.items.length === 1 ? 'compra' : 'compras'}{c.cerrada ? '' : ' · en curso'}</span></span>
                  </button>
                  <span className="text-right tabular-nums"><b className="block text-[16px]" style={{ color: c.neto >= 0 ? C.verde : C.rojo }}>{$(Math.abs(c.neto))}</b><span className="block text-[12.5px]" style={{ color: C.gris }}>{c.neto >= 0 ? 'Nos deben' : 'Les debemos'}</span></span>
                  <Exportar etiqueta="Reporte" armar={() => reporte([c])} />
                  {esAdmin && c.cerrada && !cu && <Boton tono="tinta" onClick={() => setCuadre({ clave: c.clave, modo: alcanza ? 'cruce' : 'pago', partes: partesNuevas(), nota: '', fecha: hoy })}>Cuadrar</Boton>}
                </div>
                {cu && (
                  <div className="rounded-2xl p-3.5 mb-3 flex flex-col gap-3" style={{ background: C.suave }}>
                    {alcanza && <Segmento etiqueta="Cómo se cuadra" opciones={[['cruce', c.neto > 0 ? 'Descontar de lo que les debemos' : 'Descontar de lo que nos deben'], ['pago', 'Ya se pagó']]} valor={cu.modo} onCambio={v => setCuadre({ ...cu, modo: v })} />}
                    {cu.modo === 'cruce' ? (
                      <div className="bg-white rounded-xl p-3 text-[14px] tabular-nums">
                        {[[c.neto > 0 ? 'Hoy le debemos en producto' : 'Hoy nos debe en producto', base], [`Compras del ${nombreQuincena(c.q)}`, -Math.abs(c.neto)]].map(([n, v]) => <div key={n} className="flex justify-between gap-3 py-1.5" style={{ borderBottom: `1px solid ${C.linea}` }}><span>{n}</span><span className="whitespace-nowrap">{$(v)}</span></div>)}
                        <div className="flex justify-between gap-3 pt-2 font-bold"><span>{c.neto > 0 ? 'Queda por pagarle a' : 'Queda por cobrarle a'} {nombre(c.otra)}</span><span className="whitespace-nowrap">{$(base - Math.abs(c.neto))}</span></div>
                      </div>
                    ) : (
                      <>
                        {Math.abs(c.neto) > 0.5 && <CuentasPago entra={c.neto > 0} cuentas={cuentasPlata} partes={cu.partes} onPartes={partes => setCuadre({ ...cu, partes })} total={Math.abs(c.neto)} disabled={guardando} />}
                        <div className="grid gap-2 max-w-[640px]" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                          <Campo etiqueta="Fecha"><CampoFecha value={cu.fecha} max={hoy} onChange={e => setCuadre({ ...cu, fecha: e.target.value })} className={campo} style={campoEstilo} /></Campo>
                          <Campo etiqueta="Nota (opcional)"><input value={cu.nota} maxLength={200} onChange={e => setCuadre({ ...cu, nota: e.target.value })} className={campo} style={campoEstilo} /></Campo>
                        </div>
                      </>
                    )}
                    <div className="flex gap-2 justify-end flex-wrap"><Boton tono="blanco" onClick={() => setCuadre(null)}>Cancelar</Boton><Boton tono="rojo" disabled={guardando} onClick={() => cu.modo === 'cruce' ? descontar(c) : registrarPago(c)}>{cu.modo === 'cruce' ? `Descontar ${$(Math.abs(c.neto))}` : Math.abs(c.neto) <= 0.5 ? 'Guardar' : `${c.neto > 0 ? 'Recibir' : 'Pagar'} ${$(Math.abs(c.neto))}`}</Boton></div>
                  </div>
                )}
                {ab && (
                  <div className="rounded-2xl px-3.5 py-1.5 mb-3" style={{ background: C.suave }}>
                    {personasDe(c).map((p, i) => {
                      const pa = persona === p.quien
                      return (
                        <div key={p.quien} style={{ borderTop: i ? `1px solid ${C.linea}` : undefined }}>
                          <button type="button" aria-expanded={pa} onClick={() => setPersona(pa ? null : p.quien)} className="w-full text-left flex justify-between items-center gap-3 min-h-[44px] text-[14px]">
                            <span className="min-w-0">{p.quien}<span className="block text-[12.5px]" style={{ color: C.gris }}>{p.items.length} {p.items.length === 1 ? 'compra' : 'compras'}{p.total < 0 ? ' · les debemos' : ''}</span></span>
                            <b className="tabular-nums" style={{ color: p.total < 0 ? C.rojo : C.tinta }}>{$(p.total)}</b>
                          </button>
                          {pa && <div className="bg-white rounded-xl px-3 mb-2">{p.items.map((d, j) => (
                            <div key={d.id} className="flex justify-between items-start gap-3 py-2 text-[13.5px]" style={{ borderTop: j ? `1px solid ${C.linea}` : undefined }}>
                              <span className="min-w-0">{d.que}<span className="block text-[12.5px]" style={{ color: C.gris }}>{fechaCorta(d.fecha)}{d.tipo !== 'consumo_empleado' ? ` · ${TIPO[d.tipo]}` : ''}{d.registrado_por ? ` · ${d.registrado_por}` : ''}</span></span>
                              <span className="text-right shrink-0"><b className="block tabular-nums">{$(signo(d))}</b>{esAdmin && d.tipo !== 'consumo_empleado' && <button type="button" onClick={() => anular(d)} className="text-[12.5px] font-bold underline" style={{ color: C.gris }}>Anular</button>}</span>
                            </div>
                          ))}</div>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </Tarjeta>

      <Tarjeta>
        <H2>Producto</H2>
        {children}
        {debemosProducto > 0 && <div className="flex justify-between items-center gap-3 flex-wrap text-[15px]"><span>Le debemos por compras de producto</span><span className="flex items-center gap-3"><b className="tabular-nums" style={{ color: C.rojo }}>{$(debemosProducto)}</b><a href="/compras" className="inline-flex items-center h-10 rounded-xl px-4 text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Pagar en Compras</a></span></div>}
        {!producto && !debemosProducto && <Nota>Nada pendiente.</Nota>}
      </Tarjeta>

      {cuadradas.length > 0 && (
        <Tarjeta>
          <div className="flex justify-between gap-2 items-center"><H2>Cuadradas</H2><Boton onClick={() => setVerPagadas(!verPagadas)}>{verPagadas ? 'Ocultar' : 'Ver'}</Boton></div>
          {verPagadas && cuadradas.map(c => (
            <div key={c.clave} className="flex items-center gap-3 flex-wrap py-2.5 text-[14px]" style={{ borderTop: `1px solid ${C.linea}` }}>
              <span className="flex-1 min-w-[190px]"><b className="block">{nombreQuincena(c.q)}</b><span className="block text-[12.5px]" style={{ color: C.gris }}>{nombre(c.otra)} · {[textoPago(c), ...new Set(c.items.map(d => d.nota_pago))].filter(Boolean).join(' · ')}</span></span>
              <b className="tabular-nums">{$(Math.abs(c.neto))}</b>
              <Exportar etiqueta="Reporte" armar={() => reporte([c])} />
              {c.pago && puedeAnular(usuario) && (porPago[c.pago]?.[0]?.empresaId || yo) === yo && anulando?.pago !== c.pago && <Boton tono="blanco" onClick={() => setAnulando({ pago: c.pago, motivo: '' })}>Anular</Boton>}
              {anulando?.pago === c.pago && c.pago && (
                <div className="w-full flex gap-2 flex-wrap">
                  <input value={anulando.motivo} onChange={e => setAnulando({ ...anulando, motivo: e.target.value })} placeholder="Motivo de la anulación" aria-label="Motivo de la anulación" className={campo + ' flex-1 !min-w-[200px]'} style={campoEstilo} />
                  <Boton tono="alerta" onClick={anularPago} disabled={guardando || anulando.motivo.trim().length < 10}>Anular pago</Boton>
                  <Boton tono="blanco" onClick={() => setAnulando(null)}>Cancelar</Boton>
                </div>
              )}
            </div>
          ))}
        </Tarjeta>
      )}
    </div>
  )
}
