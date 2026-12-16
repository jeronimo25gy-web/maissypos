'use client'
import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { paginado } from '@/lib/paginar'
import { C, $, titulo, campoEstilo, Boton, Pill } from '../gastos/ui'
import CampoMes from '@/components/CampoMes'

// Cierre de mes: lo que falta para cerrar y el candado. Con el mes cerrado la
// base no deja registrar, cambiar ni borrar plata con fecha de ese mes.
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const mesAnterior = (mes) => { const [y, m] = mes.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}` }
const finDeMes = (mes) => { const [y, m] = mes.split('-').map(Number); return `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }
const nombre = (mes) => `${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`

export default function Cierre({ usuario, onIrACuenta }) {
  const hoy = obtenerFechaActual()
  const [mes, setMes] = useState(mesAnterior(hoy.slice(0, 7)))
  const [d, setD] = useState(null)
  const [guardando, setGuardando] = useState(false)
  const [confirmar, setConfirmar] = useState(null)
  const [error, setError] = useState('')

  const cargar = useCallback(async () => {
    setD(null); setError('')
    const id = getEmpresaId(), desde = `${mes}-01`, hasta = finDeMes(mes)
    const [{ data: cierre }, { data: transf }, { data: desp }, { data: porAprobar }, { data: cuentas }, { data: movs }, { data: arqueos }] = await Promise.all([
      supabase.from('cierres_mes').select('*').eq('empresa_id', id).eq('mes', mes).maybeSingle(),
      supabase.from('transferencias_ruta').select('id, valor').eq('empresa_id', id).eq('estado', 'por_verificar').gte('fecha', desde).lte('fecha', hasta),
      supabase.from('despachos_encab').select('id, fecha, rutas(nombre)').eq('empresa_id', id).eq('estado', 'despachado').gte('fecha', desde).lte('fecha', hasta).order('fecha'),
      supabase.from('despachos_encab').select('id').eq('empresa_id', id).eq('estado', 'por_aprobar').gte('fecha', desde).lte('fecha', hasta),
      supabase.from('cuentas').select('id, nombre, tipo, saldo_inicial').eq('empresa_id', id).eq('estado', true).order('tipo').order('nombre'),
      paginado(() => supabase.from('movimientos_tesoreria').select('cuenta_id, fecha, tipo, monto').eq('empresa_id', id).lte('fecha', hasta)),
      supabase.from('arqueos').select('cuenta_id, fecha, decision, saldo_contado').eq('empresa_id', id).eq('fecha', hasta),
    ])
    const saldos = (cuentas || []).map(c => ({
      ...c,
      saldo: Number(c.saldo_inicial || 0) + (movs || []).filter(m => m.cuenta_id === c.id).reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0),
      arqueo: (arqueos || []).find(a => a.cuenta_id === c.id) || null,
      quieta: !(movs || []).some(m => m.cuenta_id === c.id && m.fecha >= desde),
    }))
    setD({ cierre, transf: transf || [], desp: desp || [], porAprobar: porAprobar || [], saldos, hasta })
  }, [mes])
  useEffect(() => { cargar() }, [cargar])

  const pasos = d ? [
    { ok: d.transf.length === 0, titulo: 'Transferencias del mes verificadas', falta: `${d.transf.length} por verificar · ${$(d.transf.reduce((s, t) => s + Number(t.valor || 0), 0))}`, href: '/cartera', ir: 'Verificar' },
    { ok: d.desp.length === 0 && d.porAprobar.length === 0, titulo: 'Rutas del mes liquidadas', falta: `${d.desp.length + d.porAprobar.length} sin liquidar${d.desp[0] ? ` · la primera del ${d.desp[0].fecha.slice(8)} (${d.desp[0].rutas?.nombre || 'ruta'})` : ''}`, href: '/liquidacion', ir: 'Liquidar' },
    ...d.saldos.map(c => ({ ok: !!c.arqueo || (c.quieta && Math.abs(c.saldo) < 1), titulo: `${c.nombre} arqueada el último día`, falta: `Saldo según el sistema ${$(c.saldo)}`, cuenta: c })),
  ] : []
  const listos = pasos.filter(p => p.ok).length
  const todo = pasos.length > 0 && listos === pasos.length

  const cerrar = async () => {
    setGuardando(true); setError('')
    const { error: e } = await supabase.from('cierres_mes').insert({
      empresa_id: getEmpresaId(), mes, cerrado_por: usuario.nombre,
      resumen: { cuentas: d.saldos.map(c => ({ id: c.id, nombre: c.nombre, saldo: c.saldo })), total: d.saldos.reduce((s, c) => s + c.saldo, 0) },
    })
    if (e) setError('No se pudo cerrar: ' + e.message)
    setGuardando(false); setConfirmar(null); cargar()
  }
  const reabrir = async () => {
    setGuardando(true); setError('')
    const { error: e } = await supabase.from('cierres_mes').delete().eq('id', d.cierre.id)
    if (e) setError('No se pudo reabrir: ' + e.message)
    setGuardando(false); setConfirmar(null); cargar()
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>Cierre de {nombre(mes)}</h2>
        <CampoMes value={mes} max={hoy.slice(0, 7)} onChange={e => e.target.value && setMes(e.target.value)} aria-label="Mes" className="h-10 rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo} />
      </div>
      {!d ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p> : (
        <>
          {d.cierre ? (
            <div className="bg-white rounded-[18px] p-4 flex flex-wrap justify-between items-center gap-3">
              <div className="flex flex-col gap-1">
                <span><Pill tono="verde">Mes cerrado</Pill></span>
                <span className="text-[14px]">Cerrado por <b>{d.cierre.cerrado_por}</b> el {new Date(d.cierre.created_at).toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })}. No se puede registrar, cambiar ni borrar plata con fecha de {nombre(mes)}.</span>
              </div>
              {usuario.gerencia && (confirmar === 'reabrir'
                ? <span className="flex gap-2 flex-wrap"><Boton tono="alerta" onClick={reabrir} disabled={guardando}>Sí, reabrir {NOMBRE_MES[Number(mes.slice(5, 7)) - 1]}</Boton><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton></span>
                : <Boton onClick={() => setConfirmar('reabrir')}>Reabrir el mes</Boton>)}
            </div>
          ) : (
            <div className="bg-white rounded-[18px] p-4 flex flex-col gap-1">
              <div className="flex justify-between items-baseline gap-2 flex-wrap">
                <b className="text-[16px]">Lista para cerrar</b>
                <span className="text-[14px] tabular-nums" style={{ color: todo ? C.verde : C.gris }}><b>{listos}</b> de {pasos.length} listos</span>
              </div>
              <div className="h-2 rounded-full overflow-hidden mt-1" style={{ background: C.suave }}><div className="h-full rounded-full" style={{ width: `${pasos.length ? listos / pasos.length * 100 : 0}%`, background: todo ? C.verde : C.tinta }} /></div>
            </div>
          )}

          <div className="bg-white rounded-[18px] p-4 flex flex-col">
            {pasos.map((p, i) => (
              <div key={i} className="flex justify-between items-center gap-3 py-2.5 flex-wrap" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                <span className="flex items-start gap-3 min-w-0">
                  <span aria-hidden="true" className="mt-1 w-3 h-3 rounded-full shrink-0" style={p.ok ? { background: C.verde } : { boxShadow: `inset 0 0 0 2px ${C.rojo}` }} />
                  <span className="min-w-0 leading-tight"><b className="text-[14.5px]">{p.titulo}</b>
                    <span className="block text-[13px]" style={{ color: p.ok ? C.gris : C.rojo }}>{p.ok ? (p.cuenta ? (p.cuenta.arqueo ? `${p.cuenta.arqueo.decision === 'cuadra' ? 'Cuadró' : 'Ajustada'} · ${$(p.cuenta.saldo)}` : 'Sin movimientos en el mes') : 'Listo') : p.falta}</span></span>
                </span>
                {!p.ok && !d.cierre && (p.href ? <Link href={p.href} className="rounded-xl min-h-[38px] px-4 text-sm font-bold inline-flex items-center" style={{ background: C.suave }}>{p.ir}</Link>
                  : <Boton onClick={() => onIrACuenta?.(p.cuenta.id, d.hasta)}>Arquear</Boton>)}
              </div>
            ))}
          </div>

          <div className="bg-white rounded-[18px] p-4 flex flex-col gap-1">
            <b className="text-[16px] pb-1">Saldos al {Number(d.hasta.slice(8))} de {NOMBRE_MES[Number(mes.slice(5, 7)) - 1]}</b>
            {(d.cierre?.resumen?.cuentas || d.saldos).map(c => (
              <div key={c.id} className="flex justify-between gap-3 py-1.5 text-[14px]" style={{ borderTop: `1px solid ${C.linea}` }}><span className="min-w-0">{c.nombre}</span><b className="tabular-nums">{$(c.saldo)}</b></div>
            ))}
            <div className="flex justify-between gap-3 pt-2 text-[15px]" style={{ borderTop: `1.5px solid ${C.tinta}` }}><b>Total</b><b className="tabular-nums">{$((d.cierre?.resumen?.cuentas || d.saldos).reduce((s, c) => s + Number(c.saldo || 0), 0))}</b></div>
          </div>

          {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
          {!d.cierre && (usuario.gerencia ? (
            confirmar === 'cerrar'
              ? <div className="bg-white rounded-[18px] p-4 flex flex-wrap gap-2 items-center justify-between">
                  <span className="text-[14px]">Con {nombre(mes)} cerrado nadie podrá registrar, cambiar ni borrar plata con fecha de ese mes.</span>
                  <span className="flex gap-2"><Boton tono="rojo" onClick={cerrar} disabled={guardando}>{guardando ? 'Cerrando…' : 'Cerrar el mes'}</Boton><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton></span>
                </div>
              : <Boton tono="rojo" className="self-start min-h-[46px]" disabled={!todo} onClick={() => setConfirmar('cerrar')}>{todo ? `Cerrar ${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]}` : `Faltan ${pasos.length - listos} para cerrar`}</Boton>
          ) : <span className="text-[13.5px]" style={{ color: C.gris }}>Gerencia cierra el mes cuando todo esté listo.</span>)}
        </>
      )}
    </div>
  )
}
