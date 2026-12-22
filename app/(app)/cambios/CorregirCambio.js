'use client'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import InputDinero from '@/components/InputDinero'

// Corregir un cambio ya registrado (solo Gerencia): tipo, si queda pendiente
// por reponer, cantidad, proveedor y valor. Se deshace lo que hizo el registro
// original (inventario, saldo del proveedor, gasto de pérdida) y se aplica lo
// nuevo; la diferencia queda con su motivo, quién y cuándo en Correcciones.
// Un cambio registrado por error se anula (rpc anular_cambio): queda en 0.
const C = { tinta: '#1C1B19', gris: '#5A5750', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo)' }
const campo = 'w-full min-h-[42px] rounded-xl px-3 text-[14.5px] bg-white border-[1.5px] outline-none'
const $ = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')
const num = (t) => Number(String(t ?? '').replace(',', '.')) || 0

// "mano_a_mano_reponer" es mano a mano que el proveedor debe reponer (Distri).
const claseDe = (n) => n.tipo === 'mano_a_mano' && n.pendiente_reponer ? 'mano_a_mano_reponer' : n.tipo
export const NOMBRE_CLASE = { mano_a_mano: 'Mano a mano', mano_a_mano_reponer: 'Mano a mano · pendiente por reponer', descuenta_proveedor: 'Descuenta al proveedor', perdida_negocio: 'Pérdida del negocio' }
export const corregible = (n) => ['mano_a_mano', 'descuenta_proveedor', 'perdida_negocio'].includes(n.tipo) && !n.repuesto_at && !n.anulado
const deLiquidacion = (n) => n.de_liquidacion || n.motivo === 'Reportado en liquidacion del kiosco'

// Lo que un cambio le hizo a inventario, proveedor y gastos.
function efectos(n, fabricante) {
  const cant = Number(n.cantidad || 0)
  const inv = fabricante ? (n.tipo === 'mano_a_mano' ? cant : 0)
    : n.tipo !== 'mano_a_mano' ? cant : (n.pendiente_reponer && n.momento === 'en_bodega' ? cant : 0)
  return {
    inv,
    descuento: n.tipo === 'descuenta_proveedor' && n.proveedor_id ? { proveedorId: n.proveedor_id, valor: Number(n.valor || 0) } : null,
    gasto: !fabricante && n.tipo === 'perdida_negocio' ? Number(n.valor || 0) : 0,
  }
}

export default function CorregirCambio({ n, producto, proveedores, fabricante, costoUnidad, valorSugerido, usuario, onCerrar, onListo }) {
  const [clase, setClase] = useState(claseDe(n))
  const [cantidad, setCantidad] = useState(String(n.cantidad))
  const [proveedorId, setProveedorId] = useState(n.proveedor_id || producto?.proveedor_id || '')
  const [valor, setValor] = useState(n.valor ? String(n.valor) : '')
  const [destino, setDestino] = useState(n.destino || 'desecho')
  const [motivo, setMotivo] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [anulando, setAnulando] = useState(false)

  const clases = fabricante ? ['mano_a_mano', 'perdida_negocio'] : ['mano_a_mano', 'mano_a_mano_reponer', 'descuenta_proveedor', 'perdida_negocio']
  const tipo = clase === 'mano_a_mano_reponer' ? 'mano_a_mano' : clase
  const pideProveedor = clase === 'mano_a_mano_reponer' || clase === 'descuenta_proveedor'
  const pideValor = !fabricante && (clase === 'descuenta_proveedor' || clase === 'perdida_negocio')
  const cant = num(cantidad)
  const valorNuevo = fabricante ? (tipo === 'perdida_negocio' ? Math.round(cant * (costoUnidad(n.sku, destino) || 0)) || null : null)
    : pideValor ? num(valor) : null
  const nuevo = { ...n, tipo, cantidad: cant, pendiente_reponer: clase === 'mano_a_mano_reponer', proveedor_id: pideProveedor ? proveedorId : null, valor: valorNuevo, destino: fabricante ? destino : n.destino }
  const cambia = ['tipo', 'cantidad', 'pendiente_reponer', 'proveedor_id', 'valor', 'destino'].some(k => String(nuevo[k] ?? '') !== String(n[k] ?? ''))
  const nombreProv = (id) => proveedores.find(p => p.id === id)?.nombre || 'proveedor'
  const resumen = (x) => `${NOMBRE_CLASE[claseDe(x)]} · ${x.cantidad} und${x.proveedor_id ? ' · ' + nombreProv(x.proveedor_id) : ''}${x.valor ? ' · ' + $(x.valor) : ''}`

  const elegirClase = (c) => {
    setClase(c)
    if (!fabricante && (c === 'descuenta_proveedor' || c === 'perdida_negocio') && !valor) setValor(valorSugerido({ ...n, cantidad: cant }))
  }

  const guardar = async () => {
    if (!cambia) { setError('No hay cambios.'); return }
    if (!(cant > 0)) { setError(deLiquidacion(n) ? 'La cantidad debe ser mayor que 0.' : 'Para dejarlo en 0 use Anular cambio.'); return }
    if (pideProveedor && !proveedorId) { setError('Escoja el proveedor.'); return }
    if (pideValor && !(valorNuevo > 0)) { setError('Escriba el valor.'); return }
    if (!motivo.trim()) { setError('Escriba el motivo de la corrección.'); return }
    setGuardando(true); setError('')
    const empresaId = getEmpresaId()
    const antes = efectos(n, fabricante), despues = efectos(nuevo, fabricante)
    const nombre = producto?.nombre || n.sku
    const avisos = []
    try {
      const { error: e1 } = await supabase.from('novedades').update({
        tipo, cantidad: cant, pendiente_reponer: nuevo.pendiente_reponer, proveedor_id: nuevo.proveedor_id, valor: valorNuevo, destino: nuevo.destino, revisado: true,
      }).eq('id', n.id).eq('empresa_id', empresaId)
      if (e1) throw e1

      // Inventario: solo la diferencia, con la fecha del cambio.
      const dif = despues.inv - antes.inv
      if (Math.abs(dif) > 1e-9) {
        const { error: e2 } = await supabase.from('inventario_mov').insert({ empresa_id: empresaId, sku: n.sku, cantidad: Math.abs(dif), fecha: n.fecha, tipo_movimiento: dif > 0 ? 'salida' : 'entrada', referencia: 'Corrección de cambio' })
        if (e2) throw e2
      }

      // Saldo con proveedores: se devuelve el descuento anterior y se aplica el nuevo.
      const ajustes = {}
      if (antes.descuento) ajustes[antes.descuento.proveedorId] = (ajustes[antes.descuento.proveedorId] || 0) + antes.descuento.valor
      if (despues.descuento) ajustes[despues.descuento.proveedorId] = (ajustes[despues.descuento.proveedorId] || 0) - despues.descuento.valor
      for (const [provId, delta] of Object.entries(ajustes)) {
        if (Math.abs(delta) < 1) continue
        const { data: fac } = await supabase.from('facturas_proveedores').select('id, total_pendiente').eq('empresa_id', empresaId).eq('proveedor_id', provId).eq('estado', 'pendiente').limit(1)
        if (fac?.[0]) {
          const { error: e3 } = await supabase.from('facturas_proveedores').update({ total_pendiente: Number(fac[0].total_pendiente) + delta, updated_at: new Date().toISOString() }).eq('id', fac[0].id)
          if (e3) throw e3
        } else if (delta > 0) {
          const { error: e3 } = await supabase.from('facturas_proveedores').insert({ empresa_id: empresaId, proveedor_id: provId, total_pendiente: delta, estado: 'pendiente' })
          if (e3) throw e3
        } else avisos.push(`A ${nombreProv(provId)} no se le debe nada: el descuento de ${$(-delta)} no se pudo aplicar`)
      }

      // Pérdida del negocio en Gastos: se ajusta el gasto que generó el cambio.
      if (Math.abs(despues.gasto - antes.gasto) >= 1) {
        let gastoId = null
        if (antes.gasto > 0) {
          const { data: g } = await supabase.from('gastos_admin').select('id').eq('empresa_id', empresaId).eq('categoria', 'Pérdida por calidad').eq('valor', antes.gasto)
            .ilike('descripcion', `%(${n.sku}) x${Number(n.cantidad)}%`).order('created_at', { ascending: false }).limit(1)
          gastoId = g?.[0]?.id || null
          if (!gastoId) avisos.push('No se encontró el gasto de pérdida original; revíselo en Gastos')
        }
        const descripcion = `${nombre} (${n.sku}) x${cant}${n.motivo ? ' - ' + n.motivo : ''} · corregido`
        if (gastoId && despues.gasto > 0) {
          const { error: e4 } = await supabase.from('gastos_admin').update({ valor: despues.gasto, descripcion }).eq('id', gastoId)
          if (e4) throw e4
        } else if (gastoId) {
          const { error: e4 } = await supabase.from('gastos_admin').delete().eq('id', gastoId)
          if (e4) {
            const { error: e5 } = await supabase.from('gastos_admin').update({ valor: 0, descripcion: descripcion + ' (anulado)' }).eq('id', gastoId)
            if (e5) throw e5
          }
        } else if (despues.gasto > 0) {
          const { error: e4 } = await supabase.from('gastos_admin').insert({ empresa_id: empresaId, fecha: n.fecha, categoria: 'Pérdida por calidad', descripcion, valor: despues.gasto, registrado_por: usuario.nombre })
          if (e4) throw e4
        }
      }

      const { error: e6 } = await supabase.from('correcciones').insert({
        empresa_id: empresaId, tipo: 'cambio', referencia_id: n.id, motivo: motivo.trim(), usuario: usuario.nombre,
        antes: { producto: nombre, resumen: resumen(n), tipo: n.tipo, cantidad: Number(n.cantidad), pendiente_reponer: !!n.pendiente_reponer, proveedor_id: n.proveedor_id, valor: n.valor },
        despues: { producto: nombre, resumen: resumen(nuevo), tipo, cantidad: cant, pendiente_reponer: nuevo.pendiente_reponer, proveedor_id: nuevo.proveedor_id, valor: valorNuevo },
      })
      if (e6) throw e6
      if (avisos.length) alert('La corrección quedó guardada. Revise: ' + avisos.join('; ') + '.')
      onListo()
    } catch (e) {
      setError('No se pudo guardar: ' + (e.message || e))
    }
    setGuardando(false)
  }

  // Anular: la base deshace todo junto (bodega, proveedor, gasto) y deja la fila en 0.
  const anular = async () => {
    if (motivo.trim().length < 5) { setError('Escriba el motivo de la anulación.'); return }
    setGuardando(true); setError('')
    const { data, error: e } = await supabase.rpc('anular_cambio', { p_novedad: n.id, p_motivo: motivo.trim() })
    setGuardando(false)
    if (e) { setError('No se pudo anular: ' + e.message); return }
    if (data?.avisos?.length) alert('El cambio quedó anulado. Revise: ' + data.avisos.join('; ') + '.')
    onListo()
  }

  if (anulando) {
    const e = efectos(n, fabricante)
    const vuelve = [
      e.inv > 0 && `Vuelven ${e.inv} und a bodega`,
      e.descuento?.valor > 0 && `Se le vuelven a deber ${$(e.descuento.valor)} a ${nombreProv(e.descuento.proveedorId)}`,
      e.gasto > 0 && `Se anula el gasto de pérdida de ${$(e.gasto)}`,
      n.pendiente_reponer && 'Deja de estar por reponer',
    ].filter(Boolean)
    return (
      <section className="rounded-2xl p-3 flex flex-col gap-2.5 bg-white mt-2" style={{ boxShadow: `inset 0 0 0 1.5px ${C.linea}` }} aria-label="Anular cambio">
        <b className="text-[15px]">Anular cambio</b>
        <span className="text-[13.5px]">{producto?.nombre || n.sku} · {resumen(n)}</span>
        {vuelve.length > 0 && <ul className="text-[13.5px] flex flex-col gap-0.5" style={{ color: C.gris }}>{vuelve.map(t => <li key={t}>{t}</li>)}</ul>}
        <input value={motivo} onChange={x => setMotivo(x.target.value)} placeholder="Motivo de la anulación" aria-label="Motivo de la anulación" className={campo} style={{ borderColor: C.linea, color: C.tinta }} />
        {error && <b className="text-[13px]" style={{ color: C.rojo }}>{error}</b>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => { setAnulando(false); setError('') }} disabled={guardando} className="min-h-[42px] rounded-xl font-bold" style={{ background: C.suave, color: C.tinta }}>Volver</button>
          <button type="button" onClick={anular} disabled={guardando} className="min-h-[42px] rounded-xl font-bold text-white disabled:opacity-40" style={{ background: 'var(--primario)' }}>{guardando ? 'Anulando…' : 'Anular cambio'}</button>
        </div>
      </section>
    )
  }

  return (
    <section className="rounded-2xl p-3 flex flex-col gap-2.5 bg-white mt-2" style={{ boxShadow: `inset 0 0 0 1.5px ${C.linea}` }} aria-label="Corregir cambio">
      <div className="flex justify-between gap-2 items-center">
        <b className="text-[15px]">Corregir cambio</b>
        <button type="button" onClick={onCerrar} className="rounded-xl min-h-[36px] px-3 text-[13px] font-bold" style={{ background: C.suave }}>Cancelar</button>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tipo de cambio">
        {clases.map(c => (
          <button key={c} type="button" aria-pressed={clase === c} onClick={() => elegirClase(c)} className="px-3 min-h-[36px] rounded-full text-[13px] font-bold"
            style={clase === c ? { background: C.tinta, color: '#fff' } : { background: C.suave, color: C.gris }}>{NOMBRE_CLASE[c]}</button>
        ))}
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }}>Cantidad
          <input inputMode="decimal" value={cantidad} onChange={e => setCantidad(e.target.value)} className={campo} style={{ borderColor: C.linea, color: C.tinta }} /></label>
        {pideProveedor && (
          <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }}>{clase === 'mano_a_mano_reponer' ? 'Proveedor que repone' : 'Proveedor'}
            <select value={proveedorId} onChange={e => setProveedorId(e.target.value)} className={campo} style={{ borderColor: C.linea, color: C.tinta }}>
              <option value="">Escoja el proveedor</option>
              {proveedores.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select></label>
        )}
        {pideValor && (
          <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }}>{clase === 'descuenta_proveedor' ? 'Valor a descontar' : 'Valor de la pérdida'}
            <InputDinero value={valor} onChange={e => setValor(e.target.value)} className={campo} style={{ borderColor: C.linea, color: C.tinta }} /></label>
        )}
        {fabricante && tipo === 'perdida_negocio' && (
          <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }}>Destino
            <select value={destino} onChange={e => setDestino(e.target.value)} className={campo} style={{ borderColor: C.linea, color: C.tinta }}>
              <option value="desecho">Desecho</option><option value="reproceso">Reproceso</option>
            </select></label>
        )}
      </div>
      <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Motivo de la corrección" aria-label="Motivo de la corrección" className={campo} style={{ borderColor: C.linea, color: C.tinta }} />
      {cambia && <span className="text-[12.5px]" style={{ color: C.gris }}>{resumen(n)} → <b style={{ color: C.tinta }}>{resumen(nuevo)}</b></span>}
      {error && <b className="text-[13px]" style={{ color: C.rojo }}>{error}</b>}
      <button type="button" onClick={guardar} disabled={guardando || !cambia} className="min-h-[42px] rounded-xl font-bold text-white disabled:opacity-40" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : 'Guardar corrección'}</button>
      {!deLiquidacion(n) && n.revisado && !n.origen_id && <button type="button" onClick={() => { setAnulando(true); setError('') }} disabled={guardando} className="min-h-[42px] rounded-xl font-bold bg-white" style={{ color: C.rojo, boxShadow: `inset 0 0 0 1.5px ${C.linea}` }}>Anular cambio</button>}
    </section>
  )
}
