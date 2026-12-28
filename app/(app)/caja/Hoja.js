'use client'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { moverPlata } from '@/lib/finanzas'
import { registrarGasto, registrarSeguridadSocial, nombreMes, mesAnterior } from '@/lib/salidas'
import { registrarPagoObligacion, interesSugerido, mesesSinPagar, nombreMesCorto } from '@/lib/obligaciones'
import { TIPO_MOVIMIENTO } from '@/lib/tesoreria-tipos'
import { CLASIFICACION } from '@/lib/gastos'
import InputDinero from '@/components/InputDinero'
import CampoFecha from '@/components/CampoFecha'
import { C, $, titulo, campo, campoEstilo, Campo, Boton } from '../gastos/ui'
import { NuevaCategoria } from '../gastos/Categorias'
import PorPagar from './PorPagar'
import CampoMes from '@/components/CampoMes'

// Hoja del día de una cuenta, como la lleva la auxiliar en su Excel: saldo
// anterior, lo que entró, lo que salió, cuánto debería haber y el conteo.
const BILLETES = [100000, 50000, 20000, 10000, 5000, 2000]
const MONEDAS = [1000, 500, 200, 100, 50]
const TIPO = TIPO_MOVIMIENTO
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const fechaLarga = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })
const hora = (t) => t ? new Date(t).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }) : ''

export default function Hoja({ cuenta, datos, fecha, setFecha, usuario, onCambio, onGasto }) {
  const hoy = obtenerFechaActual()
  const efectivo = cuenta.tipo === 'efectivo'
  const [conteo, setConteo] = useState({})
  const [banco, setBanco] = useState('')
  const [decision, setDecision] = useState('')
  const [motivo, setMotivo] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [accion, setAccion] = useState(null)
  const [aviso, setAviso] = useState('')
  useEffect(() => { setConteo({}); setBanco(''); setDecision(''); setMotivo(''); setError(''); setAccion(null); setAviso('') }, [cuenta.id, fecha])

  const signo = (m) => (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0)
  const anterior = Number(cuenta.saldo_inicial || 0) + cuenta.movs.filter(m => m.fecha < fecha).reduce((s, m) => s + signo(m), 0)
  const delDia = cuenta.movs.filter(m => m.fecha === fecha).sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''))
  const entradas = delDia.filter(m => m.tipo === 'entrada'), salidas = delDia.filter(m => m.tipo !== 'entrada')
  const totalE = entradas.reduce((s, m) => s + Number(m.monto || 0), 0), totalS = salidas.reduce((s, m) => s + Number(m.monto || 0), 0)
  const deberia = anterior + totalE - totalS
  const arqueosDia = datos.arqueos.filter(a => a.cuenta_id === cuenta.id && a.fecha === fecha)
  const encargado = datos.empleados.find(e => e.id === cuenta.responsable_empleado_id)

  const totalConteo = [...BILLETES, ...MONEDAS].reduce((s, d) => s + d * (parseInt(conteo[d]) || 0), 0)
  const escrito = efectivo ? Object.values(conteo).some(v => v !== '' && v != null) : banco !== ''
  const contado = efectivo ? totalConteo : Number(banco || 0)
  const dif = escrito ? contado - deberia : 0
  const cuadra = escrito && Math.abs(dif) < 1

  const guardarArqueo = async () => {
    if (!escrito) { setError(efectivo ? 'Escriba cuántos billetes y monedas hay.' : 'Escriba el saldo que muestra el banco.'); return }
    const dec = cuadra ? 'cuadra' : decision
    if (!dec) { setError('Escoja qué hacer con la diferencia.'); return }
    if (dec === 'ajuste' && !motivo.trim()) { setError('Escriba el motivo del ajuste.'); return }
    setGuardando(true); setError('')
    const empresaId = getEmpresaId()
    try {
      const detalle = efectivo ? Object.fromEntries(Object.entries(conteo).filter(([, v]) => parseInt(v) > 0).map(([d, v]) => [d, parseInt(v)])) : null
      const { data: arq, error: e1 } = await supabase.from('arqueos').insert({
        empresa_id: empresaId, cuenta_id: cuenta.id, fecha, saldo_sistema: deberia, saldo_contado: contado, diferencia: cuadra ? 0 : dif,
        decision: dec, empleado_id: dec === 'cargo' ? encargado.id : null, motivo: motivo.trim() || null, usuario: usuario.nombre, conteo: detalle,
      }).select('id').single()
      if (e1) throw e1
      if (dec === 'cargo' || dec === 'ajuste') {
        const { error: e2 } = await supabase.from('movimientos_tesoreria').insert({
          empresa_id: empresaId, cuenta_id: cuenta.id, fecha, tipo: dif > 0 ? 'entrada' : 'salida', monto: Math.abs(dif),
          concepto: dec === 'cargo' ? `Faltante de arqueo cargado a ${encargado.nombre}` : `Ajuste de arqueo: ${motivo.trim()}`, referencia_tipo: 'arqueo', referencia_id: arq.id,
        })
        if (e2) throw e2
      }
      if (dec === 'cargo') {
        const { error: e3 } = await supabase.from('nomina_novedades').insert({
          empresa_id: encargado.empresa_id, empleado_id: encargado.id, periodo: fecha.slice(0, 7), quincena: Number(fecha.slice(8, 10)) <= 15 ? 1 : 2,
          tipo: 'descuento', concepto: `Faltante arqueo ${cuenta.nombre} ${fecha}${motivo.trim() ? ` · ${motivo.trim()}` : ''}`, valor: Math.abs(dif), registrado_por: usuario.nombre,
        })
        if (e3) throw e3
      }
      setConteo({}); setBanco(''); setDecision(''); setMotivo('')
      setAviso(dec === 'cuadra' ? 'Arqueo guardado: la cuenta cuadra.' : dec === 'revision' ? `Arqueo guardado en revisión: ${$(Math.abs(dif))} por explicar. El saldo del sistema no cambió.` : `Arqueo guardado con diferencia de ${$(dif)}.`)
      await onCambio()
    } catch (e) { setError('No se pudo guardar: ' + (e.message || e)) }
    setGuardando(false)
  }

  const otras = datos.proveedores.filter(p => p.empresa_grupo_id)
  const grupo = [...new Map(otras.map(p => [p.empresa_grupo_id, p])).values()]
  const nombreEmpresa = (id) => (datos.empresas.find(e => e.id === id)?.nombre || '').replace(/ SAS$/i, '')
  const acciones = [
    ['gasto', 'Gasto'], ['cuota', 'Cuota de obligación'], ['seguridad', 'Seguridad social'], ['proveedor', 'Pago a proveedor'],
    ...grupo.map(p => ['otra:' + p.id, `Pago por ${nombreEmpresa(p.empresa_grupo_id) || p.nombre}`]),
    ['prestamo', 'Préstamo o anticipo'], ['traslado', 'Traslado'], ['retiro', 'Retiro de socio'],
  ]
  // Pagar algo de la lista del mes: abre el registro con sus datos y esta cuenta.
  const pagar = (item) => {
    setAviso('')
    if (item.tipo === 'programado') setAccion({ id: 'gasto', pre: { categoria: item.ref.categoria, nota: item.ref.nombre, valor: item.ref.valor_variable ? '' : String(item.ref.valor), programadoId: item.ref.id } })
    else if (item.tipo === 'cuota') setAccion({ id: 'cuota', pre: { obligacionId: item.ref.id } })
    else if (item.tipo === 'pila') setAccion({ id: 'seguridad', pre: { periodo: item.ref.periodo } })
    setTimeout(() => document.getElementById('registro-caja')?.scrollIntoView({ block: 'center' }), 120)
  }

  return (
    <section className="flex flex-col gap-3" aria-label={`Hoja del día de ${cuenta.nombre}`}>
      <div id="hoja-cuenta" className="bg-white rounded-[18px] p-4 flex flex-col gap-3 scroll-mt-28">
        <div className="flex flex-wrap justify-between items-center gap-2">
          <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>{cuenta.nombre} · {fechaLarga(fecha)}</h2>
          <div className="flex items-center gap-1.5 flex-wrap">
            <Boton onClick={() => setFecha(sumarDias(fecha, -1))} aria-label="Día anterior">Anterior</Boton>
            <CampoFecha value={fecha} max={hoy} onChange={e => e.target.value && setFecha(e.target.value)} className={campo + ' !w-[190px]'} style={campoEstilo} aria-label="Día" />
            <Boton onClick={() => setFecha(sumarDias(fecha, 1))} disabled={fecha >= hoy} aria-label="Día siguiente">Siguiente</Boton>
            {fecha !== hoy && <Boton onClick={() => setFecha(hoy)}>Hoy</Boton>}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Registrar en esta cuenta">
          {acciones.map(([id, n]) => (
            <button key={id} type="button" aria-pressed={accion?.id === id} onClick={() => { setAviso(''); setAccion(accion?.id === id ? null : { id, pre: {} }) }}
              className="rounded-full min-h-[38px] px-3.5 text-[13.5px] font-bold"
              style={accion?.id === id ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave, color: C.tinta }}>+ {n}</button>
          ))}
        </div>
        {accion && <Accion key={accion.id + JSON.stringify(accion.pre)} tipo={accion.id} pre={accion.pre} onMasOpciones={onGasto} onRecargar={onCambio} cuenta={cuenta} datos={datos} fecha={fecha} usuario={usuario} nombreEmpresa={nombreEmpresa}
          onCerrar={() => setAccion(null)} onListo={async (t) => { setAccion(null); setAviso(t); await onCambio() }} />}
        {aviso && <b className="text-[14px]" style={{ color: C.verde }}>{aviso}</b>}
      </div>

      <div className="grid gap-3 items-start" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))' }}>
        <div className="bg-white rounded-[18px] p-4 flex flex-col gap-4 min-w-0">
          <div className="grid grid-cols-2 gap-2">
            <Cifra rotulo="Saldo anterior" valor={$(anterior)} />
            <Cifra rotulo="Entró" valor={(totalE ? '+' : '') + $(totalE)} nota={`${entradas.length} ${entradas.length === 1 ? 'movimiento' : 'movimientos'}`} />
            <Cifra rotulo="Salió" valor={(totalS ? '−' : '') + $(totalS)} nota={`${salidas.length} ${salidas.length === 1 ? 'movimiento' : 'movimientos'}`} />
            <Cifra rotulo="Debería haber" valor={$(deberia)} oscura rojo={deberia < 0} />
          </div>
          {entradas.length > 0 && <Lista titulo="Entradas" movs={entradas} total={totalE} />}
          {salidas.length > 0 && <Lista titulo="Salidas" movs={salidas} total={totalS} />}
          {delDia.length === 0 && <span className="text-[13.5px]" style={{ color: C.gris }}>Sin movimientos este día</span>}
        </div>

        <div className="bg-white rounded-[18px] p-4 flex flex-col gap-3 min-w-0">
          <div className="flex justify-between items-baseline gap-2 flex-wrap">
            <h3 className="text-[18px] font-extrabold m-0" style={titulo}>{efectivo ? 'Arqueo de efectivo' : 'Cuadre con el banco'}</h3>
            <span className="text-[13px]" style={{ color: C.gris }}>{encargado ? `Encargado: ${encargado.nombre}` : 'Sin encargado asignado'}</span>
          </div>
          {arqueosDia.map(a => (
            <div key={a.id} className="rounded-xl px-3 py-2 text-[13.5px] flex justify-between gap-2 flex-wrap" style={{ background: a.decision === 'cuadra' ? C.verdeF : C.ambarF }}>
              <span><b>{a.decision === 'cuadra' ? 'Cuadró' : a.decision === 'cargo' ? 'Faltante cargado al encargado' : a.decision === 'revision' ? `En revisión, ${a.diferencia < 0 ? 'faltan' : 'sobran'} ${$(Math.abs(a.diferencia))}` : 'Ajustada'}</b> · {efectivo ? 'contado' : 'banco'} {$(a.saldo_contado)}{a.motivo ? ` · ${a.motivo}` : ''}</span>
              <span style={{ color: C.gris }}>{a.usuario} {hora(a.created_at)}</span>
            </div>
          ))}
          {efectivo ? (
            <div className="flex flex-col gap-1">
              <Denominaciones titulo="Billetes" lista={BILLETES} conteo={conteo} setConteo={(c) => { setConteo(c); setDecision('') }} />
              <Denominaciones titulo="Monedas" lista={MONEDAS} conteo={conteo} setConteo={(c) => { setConteo(c); setDecision('') }} />
            </div>
          ) : (
            <Campo etiqueta="Saldo que muestra el banco al final del día">
              <InputDinero value={banco} onChange={e => { setBanco(e.target.value); setDecision('') }} placeholder="$" className={campo + ' text-[18px] font-extrabold'} style={campoEstilo} />
            </Campo>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl p-3" style={{ background: C.suave }}><span className="block text-[12.5px] font-bold" style={{ color: C.gris }}>{efectivo ? 'Contado' : 'Banco'}</span><b className="text-[20px] tabular-nums" style={titulo}>{escrito ? $(contado) : '—'}</b></div>
            <div className="rounded-xl p-3" style={{ background: !escrito ? C.suave : cuadra ? C.verdeF : dif < 0 ? C.rojoF : C.ambarF }}>
              <span className="block text-[12.5px] font-bold" style={{ color: C.gris }}>Diferencia</span>
              <b className="text-[20px] tabular-nums" style={{ ...titulo, color: !escrito ? C.gris : cuadra ? C.verde : dif < 0 ? C.rojo : C.ambar }}>{!escrito ? '—' : cuadra ? 'Cuadra' : `${dif < 0 ? 'Falta' : 'Sobra'} ${$(Math.abs(dif))}`}</b>
            </div>
          </div>
          {escrito && !cuadra && (
            <div className="flex flex-col gap-2">
              <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }} role="radiogroup" aria-label="Qué hacer con la diferencia">
                <button type="button" role="radio" aria-checked={decision === 'revision'} onClick={() => setDecision('revision')} className="rounded-xl px-3 py-2 text-left min-h-[56px]"
                  style={decision === 'revision' ? { background: '#fff', boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave }}>
                  <b className="block text-[14px]">Dejar en revisión</b><span className="text-[12px]" style={{ color: C.gris }}>El saldo no cambia</span>
                </button>
                {dif < 0 && (
                  <button type="button" role="radio" aria-checked={decision === 'cargo'} disabled={!encargado} onClick={() => setDecision('cargo')} className="rounded-xl px-3 py-2 text-left min-h-[56px] disabled:opacity-40"
                    style={decision === 'cargo' ? { background: '#fff', boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave }}>
                    <b className="block text-[14px]">{encargado ? `Cargar a ${encargado.nombre}` : 'Cargar al encargado'}</b><span className="text-[12px]" style={{ color: C.gris }}>Descuento en su nómina</span>
                  </button>
                )}
                <button type="button" role="radio" aria-checked={decision === 'ajuste'} onClick={() => setDecision('ajuste')} className="rounded-xl px-3 py-2 text-left min-h-[56px]"
                  style={decision === 'ajuste' ? { background: '#fff', boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave }}>
                  <b className="block text-[14px]">Ajustar la cuenta</b><span className="text-[12px]" style={{ color: C.gris }}>Queda con lo {efectivo ? 'contado' : 'del banco'}</span>
                </button>
              </div>
              <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder={decision === 'ajuste' ? 'Motivo del ajuste' : 'Nota (opcional)'} aria-label="Motivo" className={campo} style={campoEstilo} />
            </div>
          )}
          {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
          <button type="button" onClick={guardarArqueo} disabled={guardando || !escrito} className="min-h-[46px] rounded-xl font-bold text-white disabled:opacity-40" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : efectivo ? 'Guardar arqueo' : 'Guardar cuadre'}</button>
        </div>
      </div>
      {datos.salidas && <PorPagar salidas={datos.salidas} cuenta={cuenta} datos={datos} usuario={usuario} onPagar={pagar} onCambio={onCambio} />}
    </section>
  )
}

function Cifra({ rotulo, valor, nota, oscura, rojo }) {
  return (
    <div className="rounded-[14px] p-3 flex flex-col gap-0.5 min-w-0" style={oscura ? { background: C.tinta, color: '#fff' } : { background: C.suave }}>
      <span className="text-[12.5px] font-bold" style={{ color: oscura ? 'rgba(255,255,255,.72)' : C.gris }}>{rotulo}</span>
      <span className="cifra-caja"><b className="cifra leading-tight tabular-nums" style={{ ...titulo, color: rojo ? '#FF8A80' : undefined, '--cifra-max': '22px' }}>{valor}</b></span>
      {nota && <span className="text-[12px]" style={{ color: oscura ? 'rgba(255,255,255,.72)' : C.gris }}>{nota}</span>}
    </div>
  )
}

function Lista({ titulo: t, movs, total }) {
  const [todas, setTodas] = useState(false)
  const vista = todas ? movs : movs.slice(0, 8)
  return (
    <div className="flex flex-col">
      <div className="flex justify-between items-baseline gap-2 pb-1" style={{ borderBottom: `1.5px solid ${C.tinta}` }}>
        <b className="text-[14px]">{t}</b><b className="tabular-nums text-[15px]">{t === 'Salidas' && total ? '−' : ''}{$(total)}</b>
      </div>
      {vista.map(m => (
        <div key={m.id} className="flex justify-between gap-3 py-1.5 text-[13.5px]" style={{ borderBottom: `1px solid ${C.linea}` }}>
          <span className="min-w-0 leading-tight break-words">{m.concepto}<span className="block text-[12px]" style={{ color: C.gris }}>{TIPO[m.referencia_tipo] || 'Movimiento'}</span></span>
          <span className="tabular-nums shrink-0 font-semibold">{$(m.monto)}</span>
        </div>
      ))}
      {movs.length > 8 && <button type="button" onClick={() => setTodas(!todas)} className="self-start mt-1 rounded-lg min-h-[34px] px-3 text-[13px] font-bold" style={{ background: C.suave }}>{todas ? 'Ver menos' : `Ver las ${movs.length}`}</button>}
    </div>
  )
}

function Denominaciones({ titulo: t, lista, conteo, setConteo }) {
  return (
    <div className="flex flex-col">
      <b className="text-[13px] uppercase tracking-wide pb-1" style={{ color: C.gris }}>{t}</b>
      {lista.map(d => {
        const n = parseInt(conteo[d]) || 0
        return (
          <label key={d} className="grid grid-cols-[88px_minmax(0,1fr)_auto] gap-2 items-center py-1" style={{ borderBottom: `1px solid ${C.linea}` }}>
            <b className="tabular-nums text-[14px]">{$(d)}</b>
            <input inputMode="numeric" value={conteo[d] ?? ''} onChange={e => setConteo({ ...conteo, [d]: e.target.value.replace(/\D/g, '') })} placeholder="0" aria-label={`Cantidad de ${$(d)}`}
              className="h-10 rounded-lg px-3 text-[15px] font-semibold bg-white outline-none w-full max-w-[120px] tabular-nums" style={campoEstilo} />
            <span className="tabular-nums text-[14px] text-right min-w-[96px]" style={{ color: n ? C.tinta : C.gris }}>{$(n * d)}</span>
          </label>
        )
      })}
    </div>
  )
}

// Registros rápidos desde la hoja: salen de esta cuenta con la fecha de la hoja.
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0 }
function Accion({ tipo, pre = {}, cuenta, datos, fecha, usuario, nombreEmpresa, onCerrar, onListo, onMasOpciones, onRecargar }) {
  const obligaciones = datos.salidas?.obligaciones || []
  const sugerirCuota = (id) => {
    const o = obligaciones.find(x => x.id === id)
    if (!o) return { capital: '', intereses: '' }
    const intereses = interesSugerido(o), total = Number(o.cuota) || 0
    return { capital: total ? String(Math.max(0, Math.min(total - intereses, o.saldo))) : '', intereses: String(intereses) }
  }
  const [f, setF] = useState(() => ({
    valor: pre.valor || '', nota: pre.nota || '', proveedorId: '', empleadoId: '', cuotas: '1', destino: '', socio: '',
    categoria: pre.categoria || '', vehiculoId: '', programadoId: pre.programadoId || null, foto: null,
    obligacionId: pre.obligacionId || '', ...(pre.obligacionId ? sugerirCuota(pre.obligacionId) : { capital: '', intereses: '' }),
    periodo: pre.periodo || mesAnterior(fecha.slice(0, 7)), planilla: '',
  }))
  const [creandoCat, setCreandoCat] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const otra = tipo.startsWith('otra:') ? datos.proveedores.find(p => p.id === tipo.slice(5)) : null
  const valor = tipo === 'cuota' ? num(f.capital) + num(f.intereses) : parseFloat(f.valor) || 0
  const empresaId = getEmpresaId()
  const provSel = datos.proveedores.find(p => p.id === f.proveedorId)
  const oblSel = obligaciones.find(o => o.id === f.obligacionId)
  const catSel = datos.cats.find(c => c.nombre === f.categoria)
  const pilaPagada = (datos.salidas?.pila.pagos || []).filter(x => x.periodo === f.periodo)

  const guardar = async () => {
    if (!(valor > 0)) { setError('Escriba el valor.'); return }
    setGuardando(true); setError('')
    try {
      if (tipo === 'gasto') {
        if (!f.categoria) throw new Error('Escoja la categoría.')
        if (catSel?.de_vehiculo && (datos.vehiculos || []).length && !f.vehiculoId) throw new Error('Escoja el vehículo.')
        const veh = catSel?.de_vehiculo ? (datos.vehiculos || []).find(v => v.id === f.vehiculoId) : null
        await registrarGasto({ fecha, categoria: f.categoria, descripcion: f.nota.trim(), valor, cuentaId: cuenta.id, vehiculoId: veh?.id || null, rutaId: veh?.ruta_id || null, programadoId: f.programadoId, foto: f.foto, usuario: usuario.nombre })
        await onListo(`Gasto registrado: ${f.categoria}${f.nota.trim() ? ' · ' + f.nota.trim() : ''}, ${$(valor)}.`)
      } else if (tipo === 'cuota') {
        if (!oblSel) throw new Error('Escoja la obligación.')
        const capital = num(f.capital), intereses = num(f.intereses)
        if (capital > oblSel.saldo + 0.5) throw new Error(`El capital no puede pasar del saldo de ${$(oblSel.saldo)}.`)
        await registrarPagoObligacion(oblSel, { fecha, capital, intereses, cuentaId: cuenta.id, usuario: usuario.nombre })
        await onListo(`Cuota de ${nombreMesCorto(mesesSinPagar(oblSel, fecha)[0] || fecha.slice(0, 7))} de ${oblSel.entidad} registrada: ${$(valor)} (capital ${$(capital)}, intereses ${$(intereses)}).`)
      } else if (tipo === 'seguridad') {
        if (!/^\d{4}-\d{2}$/.test(f.periodo)) throw new Error('Escoja el mes que cubre la planilla.')
        await registrarSeguridadSocial({ periodo: f.periodo, fecha, valor, cuentaId: cuenta.id, planilla: f.planilla.trim(), notas: f.nota.trim(), usuario: usuario.nombre })
        await onListo(`Seguridad social de ${nombreMes(f.periodo)} registrada: ${$(valor)}.`)
      } else if (tipo === 'proveedor' || otra) {
        const prov = otra || provSel
        if (!prov) throw new Error('Escoja el proveedor.')
        if (otra && !f.nota.trim()) throw new Error('Escriba qué se pagó por la otra empresa.')
        const { error } = await supabase.rpc('abonar_proveedor', { p_proveedor_id: prov.id, p_valor: valor, p_cuenta_id: cuenta.id, p_fecha: fecha, p_nota: f.nota.trim(), p_usuario: usuario.nombre, p_compra_ids: null })
        if (error) throw error
        await onListo(otra ? `Pago por ${nombreEmpresa(otra.empresa_grupo_id)} registrado: ${$(valor)} se descuentan de la cuenta con ${otra.nombre}.` : `Pago a ${prov.nombre} registrado: ${$(valor)}.`)
      } else if (tipo === 'prestamo') {
        const emp = datos.empleados.find(e => e.id === f.empleadoId)
        if (!emp) throw new Error('Escoja el empleado.')
        const cuotas = Math.max(1, parseInt(f.cuotas) || 1)
        const { error } = await supabase.from('nomina_prestamos').insert({ empresa_id: empresaId, empleado_id: emp.id, fecha, monto: valor, num_cuotas: cuotas, valor_cuota: Math.ceil(valor / cuotas / 100) * 100, concepto: f.nota.trim() || (cuotas === 1 ? 'Anticipo' : 'Préstamo'), cuenta_id: cuenta.id, registrado_por: usuario.nombre })
        if (error) throw error
        const { error: e2 } = await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuenta.id, fecha, tipo: 'salida', monto: valor, concepto: `Préstamo a ${emp.nombre}${f.nota.trim() ? ' - ' + f.nota.trim() : ''}`, referencia_tipo: 'prestamo_empleado', referencia_id: null })
        if (e2) throw new Error('El préstamo quedó registrado, pero no la salida de la cuenta: ' + e2.message)
        await onListo(`Préstamo a ${emp.nombre} registrado: ${$(valor)} en ${cuotas} ${cuotas === 1 ? 'cuota' : 'cuotas'}.`)
      } else if (tipo === 'traslado') {
        const dest = datos.cuentas.find(c => c.id === f.destino)
        if (!dest) throw new Error('Escoja a qué cuenta va la plata.')
        await moverPlata({ origen: cuenta.id, destino: dest.id, monto: valor, fecha, usuario: usuario.nombre, nombreOrigen: cuenta.nombre, nombreDestino: dest.nombre })
        await onListo(`Traslado registrado: ${$(valor)} de ${cuenta.nombre} a ${dest.nombre}.`)
      } else if (tipo === 'retiro') {
        if (!f.socio.trim()) throw new Error('Escriba a nombre de quién sale.')
        const { error } = await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuenta.id, fecha, tipo: 'salida', monto: valor, concepto: `Retiro de socio: ${f.socio.trim()}${f.nota.trim() ? ' - ' + f.nota.trim() : ''}`, referencia_tipo: 'retiro_socios', referencia_id: null })
        if (error) throw error
        await onListo(`Retiro de ${f.socio.trim()} registrado: ${$(valor)}.`)
      }
    } catch (e) { setError(e.message || String(e)) }
    setGuardando(false)
  }

  const titulos = { gasto: f.programadoId ? `Pago de ${f.nota || 'gasto programado'}` : 'Gasto', cuota: 'Cuota de obligación', seguridad: 'Seguridad social', proveedor: 'Pago a proveedor', prestamo: 'Préstamo o anticipo a empleado', traslado: 'Traslado a otra cuenta', retiro: 'Retiro de socio' }
  const etiquetaNota = otra ? 'Qué se pagó' : tipo === 'gasto' ? 'Descripción' : 'Nota'
  return (
    <div id="registro-caja" className="rounded-[16px] p-3.5 flex flex-col gap-3" style={{ background: C.fondo }}>
      <b className="text-[15px]">{otra ? `Pago por ${nombreEmpresa(otra.empresa_grupo_id)} desde ${cuenta.nombre}` : `${titulos[tipo]} desde ${cuenta.nombre}`}</b>
      <div className="grid gap-2 grid-cols-1 min-[480px]:grid-cols-2 min-[480px]:[&>*:last-child:nth-child(odd)]:col-span-2">
        {tipo === 'gasto' && (
          <Campo etiqueta="Categoría">
            <select value={creandoCat ? '__nueva' : f.categoria} onChange={e => { if (e.target.value === '__nueva') { setCreandoCat(true); return } setCreandoCat(false); setF({ ...f, categoria: e.target.value }) }} className={campo} style={campoEstilo}>
              <option value="">Escoger</option>
              {datos.cats.filter(c => c.estado || c.nombre === f.categoria).map(c => <option key={c.id} value={c.nombre}>{c.nombre}</option>)}
              <option value="__nueva">Nueva categoría…</option>
            </select>
          </Campo>
        )}
        {tipo === 'gasto' && catSel?.de_vehiculo && (datos.vehiculos || []).length > 0 && (
          <Campo etiqueta="Vehículo">
            <select value={f.vehiculoId} onChange={set('vehiculoId')} className={campo} style={campoEstilo}>
              <option value="">Escoger</option>
              {datos.vehiculos.map(v => <option key={v.id} value={v.id}>{v.placa}{v.marca ? ` · ${v.marca}` : ''}</option>)}
            </select>
          </Campo>
        )}
        {tipo === 'cuota' && (
          <div className="min-[480px]:col-span-2"><Campo etiqueta="Obligación">
            <select value={f.obligacionId} onChange={e => setF({ ...f, obligacionId: e.target.value, ...sugerirCuota(e.target.value) })} className={campo} style={campoEstilo}>
              <option value="">Escoger</option>
              {obligaciones.map(o => <option key={o.id} value={o.id}>{o.entidad}{o.descripcion ? ` · ${o.descripcion}` : ''} · debe {$(o.saldo)}</option>)}
            </select>
          </Campo></div>
        )}
        {tipo === 'seguridad' && (
          <Campo etiqueta="Mes que cubre">
            <CampoMes value={f.periodo} max={fecha.slice(0, 7)} onChange={set('periodo')} className={campo} style={campoEstilo} />
          </Campo>
        )}
        {tipo === 'proveedor' && (
          <Campo etiqueta="Proveedor">
            <select value={f.proveedorId} onChange={set('proveedorId')} className={campo} style={campoEstilo}>
              <option value="">Escoger</option>
              {datos.proveedores.filter(p => !p.empresa_grupo_id).sort((a, b) => b.saldo - a.saldo || a.nombre.localeCompare(b.nombre)).map(p => <option key={p.id} value={p.id}>{p.nombre}{p.saldo > 0 ? ` · se le debe ${$(p.saldo)}` : ''}</option>)}
            </select>
          </Campo>
        )}
        {tipo === 'prestamo' && (
          <>
            <Campo etiqueta="Empleado">
              <select value={f.empleadoId} onChange={set('empleadoId')} className={campo} style={campoEstilo}>
                <option value="">Escoger</option>
                {datos.empleados.filter(e => e.activo).map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}
              </select>
            </Campo>
            <Campo etiqueta="Cuotas"><input inputMode="numeric" value={f.cuotas} onChange={e => setF({ ...f, cuotas: e.target.value.replace(/\D/g, '') })} className={campo} style={campoEstilo} /></Campo>
          </>
        )}
        {tipo === 'traslado' && (
          <Campo etiqueta="Va para">
            <select value={f.destino} onChange={set('destino')} className={campo} style={campoEstilo}>
              <option value="">Escoger cuenta</option>
              {datos.cuentas.filter(c => c.id !== cuenta.id).map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </Campo>
        )}
        {tipo === 'retiro' && <Campo etiqueta="A nombre de"><input value={f.socio} onChange={set('socio')} className={campo} style={campoEstilo} /></Campo>}
        {tipo === 'cuota' ? (
          <>
            <Campo etiqueta="Capital"><InputDinero value={f.capital} onChange={set('capital')} placeholder="$" className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Intereses"><InputDinero value={f.intereses} onChange={set('intereses')} placeholder="$" className={campo} style={campoEstilo} /></Campo>
          </>
        ) : <Campo etiqueta="Valor"><InputDinero value={f.valor} onChange={set('valor')} placeholder="$" className={campo} style={campoEstilo} /></Campo>}
        {tipo === 'seguridad' && <Campo etiqueta="Número de planilla"><input value={f.planilla} onChange={set('planilla')} placeholder="Opcional" className={campo} style={campoEstilo} /></Campo>}
        {tipo !== 'cuota' && <Campo etiqueta={etiquetaNota}><input value={f.nota} onChange={set('nota')} placeholder={otra ? 'Nómina de un empleado, EPM, maíz…' : tipo === 'gasto' ? 'Factura, proveedor o detalle' : 'Opcional'} className={campo} style={campoEstilo} /></Campo>}
      </div>
      {tipo === 'gasto' && creandoCat && <NuevaCategoria cats={datos.cats} produce={datos.produce} onCancelar={() => setCreandoCat(false)} onCreada={async (n) => { setCreandoCat(false); setF(x => ({ ...x, categoria: n })); await onRecargar() }} />}
      {tipo === 'gasto' && catSel && <span className="text-[13px]" style={{ color: C.gris }}>{catSel.tipo_costo ? `${CLASIFICACION[catSel.tipo_costo]?.nombre}: ${CLASIFICACION[catSel.tipo_costo]?.nota.toLowerCase()}` : 'Categoría sin clasificar: clasifíquela en Gastos, Categorías'}</span>}
      {tipo === 'cuota' && oblSel && <span className="text-[13px]" style={{ color: C.gris }}>Cuota de {nombreMesCorto(mesesSinPagar(oblSel, fecha)[0] || fecha.slice(0, 7))} · total {$(valor)} · solo los intereses son gasto; el capital baja la deuda a {$(Math.max(0, oblSel.saldo - num(f.capital)))}</span>}
      {tipo === 'seguridad' && <span className="text-[13px]" style={{ color: C.gris }}>{pilaPagada.length ? `Ya se registró ${$(pilaPagada.reduce((s, x) => s + Number(x.valor || 0), 0))} de ${nombreMes(f.periodo)}` : datos.salidas?.pila.estimado ? `Según la nómina, cerca de ${$(datos.salidas.pila.estimado)}` : ''}{(pilaPagada.length || datos.salidas?.pila.estimado) ? ' · ' : ''}No es gasto: ya está en el costo de la nómina</span>}
      {otra && <span className="text-[13px]" style={{ color: C.gris }}>{otra.saldo > 0 ? `Hoy se le debe a ${otra.nombre} ${$(otra.saldo)}` : otra.saldo < 0 ? `${otra.nombre} debe ${$(-otra.saldo)} a esta empresa` : `Cuenta con ${otra.nombre} en cero`}</span>}
      {tipo === 'proveedor' && provSel && <span className="text-[13px]" style={{ color: C.gris }}>{provSel.saldo > 0 ? `Saldo por pagar: ${$(provSel.saldo)}` : 'Sin saldo por pagar'}</span>}
      {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
      <div className="flex gap-2 flex-wrap items-center">
        <Boton tono="tinta" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : valor > 0 ? `Registrar ${$(valor)}` : 'Registrar'}</Boton>
        <Boton onClick={onCerrar}>Cancelar</Boton>
        {tipo === 'gasto' && (
          <label className="rounded-xl min-h-[42px] px-4 text-sm font-bold flex items-center cursor-pointer" style={{ background: f.foto ? C.verdeF : C.suave, color: f.foto ? C.verde : C.tinta }}>
            {f.foto ? 'Soporte adjunto' : 'Adjuntar soporte'}
            <input type="file" accept="image/*" className="hidden" onChange={e => setF({ ...f, foto: e.target.files?.[0] || null })} />
          </label>
        )}
        {tipo === 'gasto' && !f.programadoId && <button type="button" onClick={onMasOpciones} className="text-[13px] font-bold underline-offset-2 hover:underline" style={{ color: C.gris }}>Ruta, carro o pago mensual</button>}
      </div>
    </div>
  )
}
