'use client'
import { useState, useEffect, useMemo, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { PageHeader } from '@/components/ui'
import { cargarRegistro, correrValidaciones, cargarRevisiones, revisar, respaldoDe, RESPALDOS, CONTRA, VALIDACIONES, MODULOS_AUDITORIA } from '@/lib/auditoria'

// Auditoría: lo que Gerencia tiene por revisar (cambios de todos los módulos
// con quién y por qué, y hallazgos de los controles), el historial de lo ya
// revisado y el diseño del módulo. Solo Gerencia.
const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const pesos = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')
const plural = (n, uno, varios) => `${n.toLocaleString('es-CO')} ${n === 1 ? uno : varios}`
const cuando = (f) => new Date(f).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).replace('.', '')
const restar = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA') }
const input = 'w-full min-h-[44px] rounded-xl px-3 text-[15px] bg-white border-[1.5px] outline-none'
const pill = (texto, color, fondo) => <span className="inline-block text-[12px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ color, background: fondo }}>{texto}</span>
const chip = (activo, onClick, contenido, key) => (
  <button key={key} type="button" onClick={onClick} aria-pressed={activo} className="shrink-0 px-3 min-h-[36px] rounded-full text-[13px] font-bold whitespace-nowrap"
    style={activo ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: '#fff', color: C.gris }}>{contenido}</button>
)
const DIAS = 90
const PESTANAS = [['revisar', 'Por revisar'], ['historial', 'Historial'], ['arquitectura', 'Diseño del módulo']]

// Un cambio está revisado si su última revisión lo dice, o si la reapertura
// ya se revisó en Liquidación.
const estaRevisado = (clave, rev, e) => rev?.vigente[clave]?.estado === 'revisado' || (!rev?.vigente[clave] && !!e?.revisadoPor)
const resumenCambio = (e) => [e.contexto, ...(e.cambios || []).map(c => `${c.que} ${c.antes} → ${c.despues}`)].filter(Boolean).join(' · ')

export default function Auditoria() {
  const router = useRouter()
  const hoy = obtenerFechaActual()
  const [usuario, setUsuario] = useState(null)
  const [pestana, setPestana] = useState('revisar')
  const [registro, setRegistro] = useState(null)
  const [valid, setValid] = useState(null)
  const [rev, setRev] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const u = JSON.parse(localStorage.getItem('maissy_usuario') || 'null')
    if (!u) { router.push('/entrar'); return }
    if (!u.gerencia) { router.push('/ejecutivo'); return }
    setUsuario(u)
  }, [router])

  const recargarRevisiones = useCallback(() => cargarRevisiones(getEmpresaId()).then(setRev).catch(e => setError(e.message)), [])

  useEffect(() => {
    if (!usuario) return
    const empresaId = getEmpresaId()
    recargarRevisiones()
    // Primero se cruza todo y después se muestra: así la lista solo trae lo que
    // de verdad hay que mirar.
    const reg = cargarRegistro(empresaId, restar(hoy, DIAS))
    Promise.all([reg, correrValidaciones(empresaId, hoy, reg)])
      .then(([r, v]) => { setRegistro(r.map(e => ({ ...e, respaldo: respaldoDe(e, v) }))); setValid(v) })
      .catch(e => setError(e.message))
  }, [usuario, hoy, recargarRevisiones])

  // Marca o devuelve; refresca sin recargar todo.
  const marcar = async (items, estado, nota) => {
    await revisar(getEmpresaId(), items, estado, nota)
    await recargarRevisiones()
  }

  if (!usuario) return null
  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader title="Auditoría" />
      <div className="p-4 max-w-5xl mx-auto flex flex-col gap-4">
        <div className="flex gap-1 bg-white rounded-full p-1 self-start max-w-full overflow-x-auto" role="tablist">
          {PESTANAS.map(([v, t]) => (
            <button key={v} type="button" role="tab" aria-selected={pestana === v} onClick={() => setPestana(v)} className="px-4 min-h-[38px] rounded-full text-[13.5px] font-bold whitespace-nowrap"
              style={pestana === v ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>{t}</button>
          ))}
        </div>
        {error && <div className="rounded-2xl px-4 py-3 text-sm font-bold" style={{ background: C.rojoF, color: C.rojo }}>No se pudo cargar: {error}</div>}
        {pestana === 'revisar' && <PorRevisar registro={registro} valid={valid} rev={rev} marcar={marcar} />}
        {pestana === 'historial' && <Historial registro={registro} rev={rev} marcar={marcar} />}
        {pestana === 'arquitectura' && <Arquitectura />}
      </div>
    </div>
  )
}

// Caja para la nota y el botón de marcar revisado (uno o varios).
function BotonRevisar({ texto, onRevisar, compacto }) {
  const [abierto, setAbierto] = useState(false)
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [err, setErr] = useState('')
  const hacer = async () => {
    setGuardando(true); setErr('')
    try { await onRevisar(nota.trim()); setAbierto(false); setNota('') } catch (e) { setErr(e.message) }
    setGuardando(false)
  }
  if (!abierto) return (
    <button type="button" onClick={() => setAbierto(true)} className={`shrink-0 rounded-lg font-bold ${compacto ? 'px-3 min-h-[34px] text-[12.5px]' : 'px-4 min-h-[40px] text-[13.5px]'}`} style={{ background: C.suave, color: C.tinta }}>{texto}</button>
  )
  return (
    <div className="flex flex-col gap-1.5 w-full">
      <div className="flex gap-2">
        <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Nota (opcional)" className={input + ' min-h-[38px] text-[14px]'} style={{ borderColor: C.linea }} autoFocus
          onKeyDown={e => { if (e.key === 'Enter') hacer() }} />
        <button type="button" onClick={hacer} disabled={guardando} className="shrink-0 px-4 min-h-[38px] rounded-lg text-[13px] font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : 'Confirmar'}</button>
        <button type="button" onClick={() => setAbierto(false)} className="shrink-0 px-3 min-h-[38px] rounded-lg text-[13px] font-bold" style={{ background: C.suave }}>Cancelar</button>
      </div>
      {err && <b className="text-[12.5px]" style={{ color: C.rojo }}>{err}</b>}
    </div>
  )
}

// ── Por revisar ─────────────────────────────────────────────────────────
function PorRevisar({ registro, valid, rev, marcar }) {
  const [modulo, setModulo] = useState('')
  const [soloFaltas, setSoloFaltas] = useState(false)
  const [abierta, setAbierta] = useState(null)
  const [ver, setVer] = useState(25)
  if (!registro || !rev) return <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>

  const sinRevisar = registro.filter(e => !estaRevisado(e.id, rev, e))
  const pendientes = sinRevisar.filter(e => !e.respaldo)
  const comprobados = sinRevisar.filter(e => e.respaldo)
  const falta = (e) => e.calidad !== 'ok' || !e.persona
  const lista = pendientes.filter(e => (!modulo || e.modulo === modulo) && (!soloFaltas || falta(e)))
  const porModulo = pendientes.reduce((m, e) => { m[e.modulo] = (m[e.modulo] || 0) + 1; return m }, {})
  const conFalta = pendientes.filter(falta).length

  // Controles: los hallazgos revisables salen hasta que se revisan; los que
  // son un estado (transferencias, faltantes, inventario) se apagan solos.
  const controles = valid ? VALIDACIONES.filter(v => v.id !== 'motivos').map(v => {
    const r = valid[v.id] || { hallazgos: [] }
    const hall = r.hallazgos.filter(h => !h.clave || !estaRevisado(h.clave, rev))
    return { ...v, r, hall, valor: hall.reduce((s, h) => s + Math.abs(h.valor || 0), 0) }
  }) : []
  const activos = controles.filter(c => c.hall.length || c.r.error)
  const cuadran = controles.filter(c => !c.hall.length && !c.r.error)
  const valorPorRevisar = activos.filter(c => c.id !== 'faltantes').reduce((s, c) => s + c.valor, 0)
  const itemsDe = (l) => l.map(e => ({ fuente: 'registro', clave: e.id, titulo: `${e.accion} · ${e.persona || 'sin responsable'} · ${resumenCambio(e)}`.slice(0, 300) }))

  const dato = (et, va, color) => (
    <div className="flex flex-col"><span className="text-[12.5px] font-bold" style={{ color: C.gris }}>{et}</span>
      <span className="font-extrabold text-[22px] tabular-nums leading-tight" style={{ ...titulo, color: color || C.tinta }}>{va}</span></div>
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-white rounded-[18px] p-3.5 grid grid-cols-3 gap-3">
        {dato('Cambios por revisar', pendientes.length.toLocaleString('es-CO'), pendientes.length ? C.tinta : C.verde)}
        {dato('Controles con hallazgos', valid ? `${activos.length} de ${controles.length}` : '…', activos.length ? C.rojo : C.verde)}
        {dato('Valor por revisar', valid ? pesos(valorPorRevisar) : '…', valorPorRevisar ? C.rojo : null)}
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="font-extrabold text-[19px]" style={titulo}>Controles</h2>
        {!valid && <p className="text-sm py-4" style={{ color: C.gris }}>Revisando…</p>}
        {activos.map(c => {
          const ab = abierta === c.id
          const grave = c.aviso === 'inmediato'
          const revisables = c.hall.filter(h => h.clave)
          return (
            <article key={c.id} className="bg-white rounded-[18px] p-3.5 flex flex-col gap-2">
              <button type="button" onClick={() => setAbierta(ab ? null : c.id)} className="flex gap-3 items-center text-left w-full">
                <i className="w-1.5 self-stretch rounded-full shrink-0" style={{ background: c.r.error ? C.gris : grave ? C.rojo : '#F2B21B' }} aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <b className="text-[15px] leading-tight block">{c.nombre}</b>
                  <span className="text-[12.5px]" style={{ color: C.gris }}>{c.r.error ? 'No se pudo revisar' : plural(c.hall.length, 'hallazgo', 'hallazgos')} · {c.modulos}</span>
                </div>
                {c.valor >= 1 && <b className="tabular-nums text-[16px] shrink-0" style={{ color: grave ? C.rojo : C.tinta }}>{pesos(c.valor)}</b>}
                <span className="text-[12.5px] font-bold shrink-0" style={{ color: C.gris }}>{ab ? 'Ocultar' : 'Ver'}</span>
              </button>
              {ab && (
                <div>
                  {c.hall.slice(0, 40).map((h, i) => (
                    <div key={h.clave || i} className="py-2 flex flex-wrap gap-x-3 gap-y-1.5 items-center text-[13px]" style={{ borderTop: `1px solid ${C.linea}` }}>
                      <span className="flex-1 min-w-[200px] leading-snug"><b>{h.titulo}</b><span className="block" style={{ color: C.gris }}>{h.detalle}</span></span>
                      {h.valor != null && Math.abs(h.valor) >= 1 && <b className="shrink-0 tabular-nums">{pesos(h.valor)}</b>}
                      {h.clave && <BotonRevisar compacto texto="Revisado" onRevisar={(nota) => marcar([{ fuente: 'validacion', clave: h.clave, titulo: `${c.nombre} · ${h.titulo} · ${h.detalle}`.slice(0, 300) }], 'revisado', nota)} />}
                    </div>
                  ))}
                  {c.hall.length > 40 && <p className="text-[12.5px] pt-2" style={{ color: C.gris, borderTop: `1px solid ${C.linea}` }}>Y {c.hall.length - 40} más.</p>}
                  {!revisables.length && <p className="text-[12.5px] pt-2" style={{ color: C.gris, borderTop: `1px solid ${C.linea}` }}>Sale de aquí cuando se resuelva en su módulo.</p>}
                  {revisables.length > 1 && <div className="pt-2" style={{ borderTop: `1px solid ${C.linea}` }}><BotonRevisar texto={`Marcar revisados los ${revisables.length}`} onRevisar={(nota) => marcar(revisables.map(h => ({ fuente: 'validacion', clave: h.clave, titulo: `${c.nombre} · ${h.titulo}`.slice(0, 300) })), 'revisado', nota)} /></div>}
                </div>
              )}
            </article>
          )
        })}
        {valid && cuadran.length > 0 && (
          <p className="text-[13px] px-1" style={{ color: C.gris }}><b style={{ color: C.verde }}>Cuadran:</b> {cuadran.map(c => c.nombre).join(' · ')}</p>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2 justify-between items-end">
          <h2 className="font-extrabold text-[19px]" style={titulo}>Cambios por revisar</h2>
          {lista.length > 0 && <BotonRevisar texto={`Marcar revisados los ${Math.min(lista.length, 500)}${modulo || soloFaltas ? ' filtrados' : ''}`} onRevisar={(nota) => marcar(itemsDe(lista.slice(0, 500)), 'revisado', nota)} />}
        </div>
        {pendientes.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {chip(!modulo && !soloFaltas, () => { setModulo(''); setSoloFaltas(false) }, 'Todos', 't')}
            {conFalta > 0 && chip(soloFaltas, () => setSoloFaltas(!soloFaltas), <>Sin motivo o responsable <span className="opacity-70">{conFalta}</span></>, 'f')}
            {Object.entries(porModulo).sort((a, b) => b[1] - a[1]).map(([k, n]) => chip(modulo === k, () => setModulo(modulo === k ? '' : k), <>{MODULOS_AUDITORIA[k]} <span className="opacity-70">{n}</span></>, k))}
          </div>
        )}
        {lista.length === 0
          ? <p className="text-sm py-8 text-center bg-white rounded-[18px]" style={{ color: C.gris }}>{pendientes.length ? 'Nada coincide con el filtro.' : 'No hay cambios por revisar.'}</p>
          : (
            <div className="bg-white rounded-[18px] px-3.5">
              {lista.slice(0, ver).map((e, i) => (
                <article key={e.id} className="py-2.5 flex flex-wrap gap-x-3 gap-y-1.5 items-center" style={{ borderTop: i ? `1px solid ${C.linea}` : 'none' }} data-fila>
                  <div className="flex-1 min-w-[220px] flex flex-col gap-0.5">
                    <div className="flex flex-wrap gap-x-2 items-baseline">
                      <b className="text-[14.5px] leading-tight">{e.accion}</b>
                      <span className="text-[12.5px]" style={{ color: C.gris }}>{MODULOS_AUDITORIA[e.modulo]} · {cuando(e.fecha)}</span>
                    </div>
                    <span className="text-[13px] leading-snug" style={{ color: C.gris }}><b style={{ color: e.persona ? C.tinta : C.rojo }}>{e.persona || 'Sin responsable'}</b>{resumenCambio(e) ? ` · ${resumenCambio(e)}` : ''}</span>
                    <span className="text-[13px] flex flex-wrap gap-1.5 items-center">
                      {e.motivo && <i>&ldquo;{e.motivo}&rdquo;</i>}
                      {e.calidad === 'sin' && pill('Sin motivo', C.rojo, C.rojoF)}
                      {e.calidad === 'debil' && pill('Motivo insuficiente', C.ambar, C.ambarF)}
                    </span>
                  </div>
                  {e.valor != null && Math.abs(e.valor) >= 1 && <b className="shrink-0 tabular-nums text-[14.5px]">{pesos(e.valor)}</b>}
                  <BotonRevisar compacto texto="Revisado" onRevisar={(nota) => marcar(itemsDe([e]), 'revisado', nota)} />
                  {CONTRA[e.modulo] && <span className="basis-full text-[12.5px]" style={{ color: C.gris }}>Se compara con: <b style={{ color: C.tinta }}>{CONTRA[e.modulo][0]}</b> · <Link href={CONTRA[e.modulo][1]} className="font-bold underline underline-offset-2">Abrir {MODULOS_AUDITORIA[e.modulo]}</Link></span>}
                </article>
              ))}
              {lista.length > ver && <button type="button" onClick={() => setVer(ver + 50)} className="w-full py-3 text-[13.5px] font-bold" style={{ borderTop: `1px solid ${C.linea}` }}>Ver más ({lista.length - ver})</button>}
            </div>
          )}
      </section>

      {comprobados.length > 0 && <Comprobados lista={comprobados} />}
    </div>
  )
}

// Lo que el sistema ya respaldó: se puede abrir, no hay que revisarlo.
function Comprobados({ lista }) {
  const [abierto, setAbierto] = useState(null)
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-extrabold text-[19px]" style={titulo}>Sin revisión pendiente · {lista.length.toLocaleString('es-CO')}</h2>
      <div className="bg-white rounded-[18px] px-3.5">
        {Object.entries(RESPALDOS).map(([k, nombre]) => [k, nombre, lista.filter(e => e.respaldo.tipo === k)]).filter(([, , l]) => l.length).map(([k, nombre, l], i) => (
          <div key={k} style={{ borderTop: i ? `1px solid ${C.linea}` : 'none' }}>
            <button type="button" aria-expanded={abierto === k} onClick={() => setAbierto(abierto === k ? null : k)} className="w-full flex justify-between items-center gap-3 py-3 text-left text-[14px]">
              <span className="min-w-0 font-bold">{nombre}</span><b className="tabular-nums shrink-0">{l.length.toLocaleString('es-CO')}</b>
            </button>
            {abierto === k && (
              <div className="pb-2">
                {l.slice(0, 40).map(e => (
                  <div key={e.id} className="py-2 text-[13px] leading-snug" style={{ borderTop: `1px solid ${C.linea}` }}>
                    <b>{e.accion}</b> <span style={{ color: C.gris }}>· {cuando(e.fecha)} · {e.persona || 'Sin responsable'}{resumenCambio(e) ? ` · ${resumenCambio(e)}` : ''}</span>
                    {k !== 'antes' && <span className="block" style={{ color: C.verde }}>{e.respaldo.texto}</span>}
                  </div>
                ))}
                {l.length > 40 && <p className="text-[12.5px] py-2 m-0" style={{ color: C.gris, borderTop: `1px solid ${C.linea}` }}>Y {l.length - 40} más.</p>}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

// ── Historial ───────────────────────────────────────────────────────────
function Historial({ registro, rev, marcar }) {
  const [busqueda, setBusqueda] = useState('')
  const [persona, setPersona] = useState('')
  const [ver, setVer] = useState(40)
  const detalle = useMemo(() => Object.fromEntries((registro || []).map(e => [e.id, e])), [registro])
  if (!rev) return <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>

  // Lo revisado vigente, más las reaperturas revisadas en Liquidación.
  const revisados = Object.values(rev.vigente).filter(r => r.estado === 'revisado')
  const deLiquidacion = (registro || []).filter(e => e.revisadoPor && !rev.vigente[e.id])
    .map(e => ({ id: e.id, clave: e.id, titulo: `${e.accion} · ${resumenCambio(e)}`, revisado_por: e.revisadoPor, created_at: e.revisadoAt || e.fecha, nota: 'Revisada en Liquidación', origen: true }))
  const todos = [...revisados, ...deLiquidacion].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  const porPersona = todos.reduce((m, r) => { m[r.revisado_por] = (m[r.revisado_por] || 0) + 1; return m }, {})
  const q = busqueda.trim().toLowerCase()
  const lista = todos.filter(r => (!persona || r.revisado_por === persona) && (!q || [r.titulo, r.nota, r.revisado_por, detalle[r.clave]?.motivo].join(' ').toLowerCase().includes(q)))

  return (
    <div className="flex flex-col gap-3">
      <input type="search" value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar en lo revisado…" className={input} style={{ borderColor: C.linea, color: C.tinta }} />
      {Object.keys(porPersona).length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {chip(!persona, () => setPersona(''), 'Todos', 't')}
          {Object.entries(porPersona).map(([k, n]) => chip(persona === k, () => setPersona(persona === k ? '' : k), <>Revisado por {k} <span className="opacity-70">{n}</span></>, k))}
        </div>
      )}
      {lista.length === 0
        ? <p className="text-sm py-8 text-center bg-white rounded-[18px]" style={{ color: C.gris }}>{todos.length ? 'Nada coincide con la búsqueda.' : 'Aún no hay nada revisado.'}</p>
        : (
          <div className="bg-white rounded-[18px] px-3.5">
            {lista.slice(0, ver).map((r, i) => {
              const e = detalle[r.clave]
              return (
                <article key={r.id} className="py-2.5 flex flex-wrap gap-x-3 gap-y-1.5 items-center" style={{ borderTop: i ? `1px solid ${C.linea}` : 'none' }} data-fila>
                  <div className="flex-1 min-w-[220px] flex flex-col gap-0.5">
                    <b className="text-[14px] leading-snug">{e ? e.accion : r.titulo}</b>
                    {e && <span className="text-[12.5px] leading-snug" style={{ color: C.gris }}>{e.persona || 'Sin responsable'} · {cuando(e.fecha)}{resumenCambio(e) ? ` · ${resumenCambio(e)}` : ''}{e.motivo ? ` · "${e.motivo}"` : ''}</span>}
                    <span className="text-[12.5px]"><b>Revisado por {r.revisado_por}</b> <span style={{ color: C.gris }}>· {cuando(r.created_at)}{r.nota ? ` · ${r.nota}` : ''}</span></span>
                  </div>
                  {!r.origen && <button type="button" onClick={() => marcar([{ fuente: e ? 'registro' : 'validacion', clave: r.clave, titulo: r.titulo }], 'pendiente', 'Devuelto a por revisar')} className="shrink-0 px-3 min-h-[34px] rounded-lg text-[12.5px] font-bold" style={{ background: C.suave }}>Devolver a por revisar</button>}
                </article>
              )
            })}
            {lista.length > ver && <button type="button" onClick={() => setVer(ver + 60)} className="w-full py-3 text-[13.5px] font-bold" style={{ borderTop: `1px solid ${C.linea}` }}>Ver más ({lista.length - ver})</button>}
          </div>
        )}
    </div>
  )
}

// ── Arquitectura ────────────────────────────────────────────────────────
function Arquitectura() {
  const caja = (n, t, items, oscuro) => (
    <div className="rounded-[18px] p-3.5 flex flex-col gap-2 min-w-0" style={oscuro ? { background: C.tinta, color: '#fff' } : { background: '#fff' }}>
      <span className="text-[12px] font-bold" style={{ color: oscuro ? '#F2B21B' : C.gris }}>{n}</span>
      <h3 className="font-extrabold text-[17px] leading-tight" style={titulo}>{t}</h3>
      <ul className="flex flex-col gap-1.5 text-[13px] leading-snug">{items.map((x, i) => <li key={i} className="flex gap-2"><i className="w-1 shrink-0 rounded-full" style={{ background: oscuro ? '#F2B21B' : C.linea }} />{x}</li>)}</ul>
    </div>
  )
  const flecha = <div className="hidden lg:grid place-items-center text-[22px] font-bold" style={{ color: C.gris }} aria-hidden="true">→</div>
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 lg:grid-cols-[1fr_24px_1fr_24px_1fr_24px_1fr] items-stretch">
        {caja('1 · Origen', 'Todos los módulos', ['Corregir, anular, reabrir, ajustar, cambiar precios, cerrar créditos', 'Cada pantalla pide el motivo antes de guardar', 'El cambio viaja con la sesión del usuario'])}
        {flecha}
        {caja('2 · Base de datos', 'Bitácora obligatoria', ['Regla en la base: todo cambio posterior al registro original exige motivo y responsable, o se rechaza', 'El responsable sale de la sesión, no de un texto que escriba la pantalla', 'Guarda cómo estaba y cómo quedó', 'Solo se agrega: nadie edita ni borra la bitácora'], true)}
        {flecha}
        {caja('3 · Validaciones', 'Controles entre módulos', ['Programadas en la base (cada 15 minutos, cada hora o diarias)', 'Despacho contra liquidación, caja, inventario, cartera, nómina', 'Cada hallazgo queda abierto hasta que Gerencia lo marque revisado o resuelto'])}
        {flecha}
        {caja('4 · Alertas', 'Avisos en el celular', ['La base envía el aviso apenas ocurre, sin depender de que alguien abra el sistema', 'Solo a Gerencia y a quien ve esa empresa', 'Al tocarlo se abre la pantalla que corresponde', 'Las transferencias sin verificar van en un solo aviso cada mañana'])}
      </div>

      <section className="bg-white rounded-[18px] p-3.5">
        <h3 className="font-extrabold text-[17px] mb-2" style={titulo}>Reglas</h3>
        <ol className="grid gap-2 md:grid-cols-2 text-[13.5px]">
          {[
            'Todo cambio realizado después del registro original debe tener motivo y registrar quién lo hace. Sin eso, la base no lo guarda.',
            'Motivo mínimo de 10 caracteres y que diga qué pasó (no se aceptan "J", "Yo" ni "Error").',
            'Las correcciones de dinero o inventario se hacen por funciones de la base que hacen todo en un solo paso: si una parte falla, no se guarda ninguna.',
            'La bitácora no se puede editar ni borrar, ni siquiera por Gerencia.',
            'Cada empresa ve solo su bitácora; Gerencia ve las dos.',
            'Los avisos llegan solo a los equipos que cada persona activó, y se pueden recibir sin cifras.',
          ].map((r, i) => <li key={i} className="flex gap-3"><b className="w-6 h-6 rounded-full shrink-0 grid place-items-center text-[12px] text-white" style={{ background: C.tinta }}>{i + 1}</b><span className="leading-snug">{r}</span></li>)}
        </ol>
      </section>

      <div className="grid gap-3 md:grid-cols-3">
        {[
          ['auditoria_registro', 'Bitácora', 'fecha, empresa, módulo, tabla, registro, acción, antes, después, motivo, responsable (de la sesión)'],
          ['auditoria_hallazgos', 'Hallazgos', 'validación, fecha, detalle, valor, estado (abierto, revisado, resuelto), quién lo revisó y nota'],
          ['avisos_dispositivos', 'Equipos con avisos', 'persona, equipo, avisos que recibe, valor mínimo de gasto, último envío y último error'],
        ].map(([t, n, c]) => (
          <div key={t} className="bg-white rounded-[18px] p-3.5 flex flex-col gap-1">
            <b className="text-[15px]">{n}</b>
            <code className="text-[12px]" style={{ color: C.gris }}>{t}</code>
            <span className="text-[13px] leading-snug">{c}</span>
          </div>
        ))}
      </div>

      <section className="bg-white rounded-[18px] p-3.5 grid gap-3 md:grid-cols-2">
        <div>
          <h3 className="font-extrabold text-[17px] mb-1.5" style={titulo}>Envío</h3>
          <p className="text-[13.5px] leading-snug">El aviso sale de la base de datos directo al celular, sin costo por mensaje. Cada persona de Gerencia escoge cuáles recibe en Configuración, Avisos en el celular.</p>
        </div>
        <div>
          <h3 className="font-extrabold text-[17px] mb-1.5" style={titulo}>Orden de construcción</h3>
          <ol className="flex flex-col gap-1.5 text-[13.5px]">
            {[
              ['Bitácora en 20 tablas de dinero e inventario; motivo obligatorio en Despacho y Liquidación cerradas', 'En funcionamiento'],
              ['Motivo obligatorio en Caja, Cartera, Compras, Inventario, Nómina y Precios, módulo por módulo', 'En curso'],
              ['Validaciones programadas y hallazgos con estado', 'Pendiente'],
              ['Avisos en el celular en tiempo real', 'En funcionamiento'],
            ].map(([p, e], i) => (
              <li key={i} className="flex gap-3"><b className="tabular-nums shrink-0" style={{ color: C.gris }}>Fase {i + 1}</b><span className="leading-snug">{p} <span style={{ color: C.gris }}>· {e}</span></span></li>
            ))}
          </ol>
        </div>
      </section>
    </div>
  )
}
