'use client'
import { useState, useEffect, useCallback, useMemo } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { paginado } from '@/lib/paginar'
import { calidadMotivo } from '@/lib/auditoria'
import { tipoMovimiento } from '@/lib/tesoreria-tipos'
import { nuevoLibro, agregarTabla, guardarLibro } from '@/lib/excel'
import { cargarCierre, compararGrupo, cargarEstado, guardarMarcas, aceptarDiferencia, enviarAGerencia, devolverARevision, cerrarMes, reabrirMes, SECCIONES, MARCAS, SOPORTES, NOMBRE_MES, nombreMes, finDeMes } from '@/lib/cierre-mes'
import { C, $, titulo, campoEstilo, Boton, Pill, Kpi, Kpis, Tarjeta, Segmento } from '../gastos/ui'
import CampoMes from '@/components/CampoMes'

// Cierre de mes con revisión previa. Tres etapas:
// 1. Revisión: cada partida que mueve plata o deuda se marca Revisado,
//    Repetido o Mal clasificado, con responsable. Los pasos previos
//    (transferencias, rutas liquidadas, arqueos) y la comparación entre
//    empresas tienen que estar listos.
// 2. Aprobación: Gerencia revisa el resumen y aprueba.
// 3. Cerrado: candado en la base; reabrir exige motivo.
const mesAnterior = (mes) => { const [y, m] = mes.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}` }
const fechaHora = (t) => t ? new Date(t).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
const diaMes = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })
const POR_PAGINA = 40

export default function Cierre({ usuario, onIrACuenta }) {
  const hoy = obtenerFechaActual()
  const empresaId = getEmpresaId()
  const [mes, setMes] = useState(mesAnterior(hoy.slice(0, 7)))
  const [d, setD] = useState(null)
  const [rev, setRev] = useState(null)
  const [grupo, setGrupo] = useState(null)
  const [estado, setEstado] = useState({ marcas: {}, flujo: 'revision' })
  const [guardando, setGuardando] = useState(false)
  const [vista, setVista] = useState('pendientes')
  const [seccion, setSeccion] = useState('todas')
  const [buscar, setBuscar] = useState('')
  const [mostrar, setMostrar] = useState(POR_PAGINA)
  const [error, setError] = useState('')
  const [confirmar, setConfirmar] = useState(null)
  const [motivo, setMotivo] = useState('')

  const cargar = useCallback(async () => {
    setD(null); setRev(null); setGrupo(null); setError('')
    setEstado({ marcas: {}, flujo: 'revision' })
    const desde = `${mes}-01`, hasta = finDeMes(mes)
    const [{ data: cierre }, { data: transf }, { data: desp }, { data: porAprobar }, { data: cuentas }, { data: movs }, { data: arqueos }] = await Promise.all([
      supabase.from('cierres_mes').select('*').eq('empresa_id', empresaId).eq('mes', mes).maybeSingle(),
      supabase.from('transferencias_ruta').select('id, valor').eq('empresa_id', empresaId).eq('estado', 'por_verificar').gte('fecha', desde).lte('fecha', hasta),
      supabase.from('despachos_encab').select('id, fecha, rutas(nombre)').eq('empresa_id', empresaId).eq('estado', 'despachado').gte('fecha', desde).lte('fecha', hasta).order('fecha'),
      supabase.from('despachos_encab').select('id').eq('empresa_id', empresaId).eq('estado', 'por_aprobar').gte('fecha', desde).lte('fecha', hasta),
      supabase.from('cuentas').select('id, nombre, tipo, saldo_inicial').eq('empresa_id', empresaId).eq('estado', true).order('tipo').order('nombre'),
      paginado(() => supabase.from('movimientos_tesoreria').select('cuenta_id, fecha, tipo, monto').eq('empresa_id', empresaId).lte('fecha', hasta)),
      supabase.from('arqueos').select('cuenta_id, fecha, decision, saldo_contado').eq('empresa_id', empresaId).eq('fecha', hasta),
    ])
    const saldos = (cuentas || []).map(c => ({
      ...c,
      saldo: Number(c.saldo_inicial || 0) + (movs || []).filter(m => m.cuenta_id === c.id).reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0),
      arqueo: (arqueos || []).find(a => a.cuenta_id === c.id && a.decision !== 'revision') || null,
      quieta: !(movs || []).some(m => m.cuenta_id === c.id && m.fecha >= desde),
    }))
    setD({ cierre, transf: transf || [], desp: desp || [], porAprobar: porAprobar || [], saldos, hasta })
    cargarEstado(empresaId, mes).then(setEstado).catch(e => setError('No se pudo leer la revisión: ' + e.message))
    cargarCierre(empresaId, mes).then(setRev).catch(e => setError('No se pudieron leer las partidas: ' + e.message))
    compararGrupo(empresaId).then(setGrupo).catch(() => setGrupo({ error: 'No se pudo comparar' }))
  }, [mes, empresaId])
  useEffect(() => { cargar() }, [cargar])
  const cambiarVista = (v) => { setVista(v); setMostrar(POR_PAGINA) }
  const cambiarSeccion = (v) => { setSeccion(v); setMostrar(POR_PAGINA) }
  const cambiarBuscar = (v) => { setBuscar(v); setMostrar(POR_PAGINA) }

  const marcas = useMemo(() => estado.marcas || {}, [estado])
  const partidas = useMemo(() => rev?.partidas || [], [rev])
  const recargarEstado = () => cargarEstado(empresaId, mes).then(setEstado).catch(e => setError('No se pudo leer la revisión: ' + e.message))
  // Se marca en pantalla de una vez y se guarda en la base; si falla, se vuelve a leer.
  const marcarVarias = (claves, marca, nota = '') => {
    setEstado(e => {
      const m = { ...(e.marcas || {}) }
      claves.forEach(clave => { if (!marca) delete m[clave]; else m[clave] = { estado: marca, nota, responsable: usuario.nombre, at: new Date().toISOString() } })
      return { ...e, marcas: m }
    })
    guardarMarcas(empresaId, mes, claves, marca, nota).catch(e => { setError('No se guardó la revisión: ' + e.message); recargarEstado() })
  }
  const marcar = (clave, marca, nota = '') => marcarVarias([clave], marca, nota)

  const cuenta = useMemo(() => {
    // Lo que el sistema ya respalda no espera revisión.
    const sinMarca = partidas.filter(p => !marcas[p.clave] && !p.soporte)
    return {
      total: partidas.length,
      grupos: new Set(sinMarca.map(p => p.grupo.clave)).size,
      comprobadas: partidas.filter(p => !marcas[p.clave] && p.soporte).length,
      revisadas: partidas.filter(p => marcas[p.clave]?.estado === 'revisado').length,
      pendientes: sinMarca.length,
      conAlerta: sinMarca.filter(p => p.alertas.length).length,
      problemas: partidas.filter(p => ['repetido', 'mal_clasificado'].includes(marcas[p.clave]?.estado)).length,
      salidas: partidas.filter(p => p.sentido === 'salida').reduce((s, p) => s + p.valor, 0),
    }
  }, [partidas, marcas])
  const vistas = [
    ['pendientes', `Por revisar · ${cuenta.grupos}`], ['comprobadas', `No requieren revisión · ${cuenta.comprobadas}`], ['revisadas', `Revisadas · ${cuenta.revisadas}`],
    ['problemas', `Repetidas o mal clasificadas · ${cuenta.problemas}`], ['todas', `Todas · ${cuenta.total}`],
  ]

  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    return partidas.filter(p => {
      const m = marcas[p.clave]?.estado
      if (vista === 'pendientes' && (m || p.soporte)) return false
      if (vista === 'comprobadas' && (m || !p.soporte)) return false
      if (vista === 'revisadas' && m !== 'revisado') return false
      if (vista === 'problemas' && !['repetido', 'mal_clasificado'].includes(m)) return false
      if (seccion !== 'todas' && p.seccion !== seccion) return false
      if (q && ![p.tipo, p.detalle, p.cuenta, p.ruta, p.persona, p.vehiculo, String(Math.abs(p.valor))].some(t => String(t || '').toLowerCase().includes(q))) return false
      return true
    })
  }, [partidas, marcas, vista, seccion, buscar])
  const porSeccion = useMemo(() => Object.fromEntries(Object.keys(SECCIONES).map(k => [k, partidas.filter(p => p.seccion === k && !marcas[p.clave] && !p.soporte).length])), [partidas, marcas])
  // Por revisar se agrupa por tercero: primero lo que tiene alerta, luego lo de más valor.
  const grupos = useMemo(() => {
    if (vista !== 'pendientes') return []
    const g = {}
    visibles.forEach(p => { const x = (g[p.grupo.clave] = g[p.grupo.clave] || { ...p.grupo, items: [] }); x.items.push(p) })
    return Object.values(g).map(x => ({ ...x, alertas: x.items.filter(p => p.alertas.length).length, valor: x.items.reduce((s, p) => s + Math.abs(p.valor), 0) }))
      .sort((a, b) => (b.alertas > 0) - (a.alertas > 0) || b.valor - a.valor)
  }, [visibles, vista])

  // Comparación entre empresas: si no coinciden, solo Gerencia deja pasar con motivo.
  const difGrupo = (grupo?.filas || []).filter(f => Math.abs(f.diferencia) >= 1)
  const grupoOk = !!grupo && !grupo.error && (difGrupo.length === 0 || calidadMotivo(estado.motivoGrupo?.texto) === 'ok')

  const pasos = d ? [
    { ok: d.transf.length === 0, titulo: 'Transferencias del mes verificadas', falta: `${d.transf.length} por verificar · ${$(d.transf.reduce((s, t) => s + Number(t.valor || 0), 0))}`, href: '/cartera', ir: 'Verificar' },
    { ok: d.desp.length === 0 && d.porAprobar.length === 0, titulo: 'Rutas del mes liquidadas y aprobadas', falta: `${d.desp.length + d.porAprobar.length} sin liquidar o sin aprobar${d.desp[0] ? ` · la primera del ${d.desp[0].fecha.slice(8)} (${d.desp[0].rutas?.nombre || 'ruta'})` : ''}`, href: '/liquidacion', ir: 'Liquidar' },
    ...d.saldos.map(c => ({ ok: !!c.arqueo || (c.quieta && Math.abs(c.saldo) < 1), titulo: `${c.nombre} arqueada el último día`, falta: `Saldo según el sistema ${$(c.saldo)}`, cuenta: c })),
    { ok: !!rev && cuenta.pendientes === 0, titulo: 'Partidas del mes revisadas', falta: rev ? `${cuenta.grupos} por comparar con su soporte${cuenta.conAlerta ? ` · ${cuenta.conAlerta} con alerta` : ''}` : 'Leyendo partidas', ancla: 'partidas' },
    { ok: !!rev && cuenta.problemas === 0, titulo: 'Repetidos y mal clasificados corregidos', falta: `${cuenta.problemas} por corregir en su módulo`, ancla: 'partidas', vista: 'problemas' },
    { ok: grupoOk, titulo: 'Saldos entre empresas iguales', falta: !grupo ? 'Comparando' : grupo.error ? 'Sin acceso a las dos empresas: Gerencia hace la comparación' : `${difGrupo.length} diferencia${difGrupo.length === 1 ? '' : 's'} sin motivo de Gerencia`, ancla: 'grupo' },
  ] : []
  const listos = pasos.filter(p => p.ok).length
  const todo = pasos.length > 0 && listos === pasos.length
  const flujo = d?.cierre ? 'cerrado' : estado.flujo || 'revision'

  const accion = async (fn, despues) => {
    setGuardando(true); setError('')
    try { await fn(); setMotivo(''); setConfirmar(null); await (despues ? despues() : recargarEstado()) }
    catch (e) { setError(e.message) }
    finally { setGuardando(false) }
  }
  const enviar = () => accion(() => enviarAGerencia(empresaId, mes))
  const devolver = () => accion(() => devolverARevision(empresaId, mes, motivo.trim()))
  const resumen = () => ({
    cuentas: d.saldos.map(c => ({ id: c.id, nombre: c.nombre, saldo: c.saldo })), total: d.saldos.reduce((s, c) => s + c.saldo, 0),
    revision: { partidas: cuenta.total, revisadas: cuenta.revisadas, comprobadas: cuenta.comprobadas, problemas: cuenta.problemas, salidas: cuenta.salidas },
    grupo: (grupo?.filas || []).map(f => ({ paga: f.paga, cobra: f.cobra, segunPaga: f.segunPaga, segunCobra: f.segunCobra, diferencia: f.diferencia })),
  })
  const cerrar = () => accion(() => cerrarMes(empresaId, mes, resumen()), cargar)
  const reabrir = () => accion(() => reabrirMes(empresaId, mes, motivo.trim()), cargar)
  const decidirGrupo = (texto) => accion(() => aceptarDiferencia(empresaId, mes, texto))

  const exportar = async () => {
    const libro = await nuevoLibro()
    const empresa = (typeof window !== 'undefined' && localStorage.getItem('maissy_empresa_nombre')) || ''
    agregarTabla(libro, 'Partidas', {
      encabezado: { titulo: `Cierre de ${nombreMes(mes)}${empresa ? ' · ' + empresa : ''}`, subtitulo: `${cuenta.total} partidas · ${cuenta.comprobadas} no requieren revisión · ${cuenta.revisadas} revisadas` },
      columnas: [
        { titulo: 'Fecha', tipo: 'fecha' }, { titulo: 'Sección' }, { titulo: 'Tipo' }, { titulo: 'Detalle', ancho: 44 }, { titulo: 'Cuenta u origen' },
        { titulo: 'Ruta' }, { titulo: 'Persona' }, { titulo: 'Placa' }, { titulo: 'Valor', tipo: 'pesos' }, { titulo: 'Alertas', ancho: 48 },
        { titulo: 'Revisión', lista: [...Object.values(MARCAS).map(m => m.nombre), 'No requiere revisión'] }, { titulo: 'Nota', ancho: 36 }, { titulo: 'Responsable' },
      ],
      filas: partidas.map(p => {
        const m = marcas[p.clave]
        return [p.fecha, SECCIONES[p.seccion], p.tipo, p.detalle, p.cuenta, p.ruta || '', p.persona || '', p.vehiculo || '', p.sentido === 'salida' ? -p.valor : p.valor,
          [...(p.rutina ? ['Rutina'] : []), ...p.alertas.map(a => a.texto)].join(' · '), m ? MARCAS[m.estado].nombre : p.soporte ? 'No requiere revisión' : '', m?.nota || (m ? '' : p.soporte?.texto || `Comparar con: ${p.grupo.contra}`), m?.responsable || '']
      }),
    })
    if (grupo?.filas?.length) agregarTabla(libro, 'Entre empresas', {
      encabezado: { titulo: 'Lo que se deben las empresas del grupo', subtitulo: 'Saldos de hoy según cada empresa' },
      columnas: [{ titulo: 'Debe' }, { titulo: 'A' }, { titulo: 'Según quien debe', tipo: 'pesos' }, { titulo: 'Según quien cobra', tipo: 'pesos' }, { titulo: 'Diferencia', tipo: 'pesos' }],
      filas: grupo.filas.map(f => [f.paga, f.cobra, f.segunPaga, f.segunCobra, f.diferencia]),
    })
    if (rev?.automaticos?.length) agregarTabla(libro, 'Otros pasos', {
      encabezado: { titulo: 'Movimientos que se revisan en otros pasos', subtitulo: 'Liquidaciones, transferencias, ventas y abonos de cartera' },
      columnas: [{ titulo: 'Tipo' }, { titulo: 'Sentido' }, { titulo: 'Cantidad', tipo: 'entero' }, { titulo: 'Total', tipo: 'pesos' }],
      filas: rev.automaticos.map(a => [a.nombre || tipoMovimiento(a.tipo), a.sentido === 'entrada' ? 'Entrada' : 'Salida', a.n, a.total]),
    })
    await guardarLibro(libro, `Cierre ${nombreMes(mes)}.xlsx`)
  }

  const agrupada = vista === 'pendientes' || vista === 'comprobadas'
  const irA = (ancla, v) => { if (v) { cambiarVista(v); setSeccion('todas') } setTimeout(() => document.getElementById('cierre-' + ancla)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>Cierre de {nombreMes(mes)}</h2>
        <span className="flex gap-2 flex-wrap">
          <CampoMes value={mes} max={hoy.slice(0, 7)} onChange={e => e.target.value && (setMes(e.target.value), setMostrar(POR_PAGINA))} aria-label="Mes" className="h-10 rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo} />
          <Boton tono="blanco" onClick={exportar} disabled={!rev}>Exportar Excel</Boton>
        </span>
      </div>

      {error && <div className="rounded-[14px] px-4 py-3 text-[14px] font-semibold" role="alert" style={{ background: C.rojoF, color: C.rojo }}>{error}</div>}
      {!d ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p> : (
        <>
          <Etapas flujo={flujo} />

          <Kpis>
            <Kpi rotulo="Por revisar" valor={rev ? cuenta.grupos : '…'} nota={rev ? `${cuenta.pendientes} partidas agrupadas por proveedor, empleado o gasto` : 'Leyendo'} />
            <Kpi rotulo="No requieren revisión" valor={rev ? cuenta.comprobadas : '…'} nota={rev ? `de ${cuenta.total} partidas del mes` : ''} />
            <Kpi rotulo="Con alerta" valor={rev ? cuenta.conAlerta : '…'} rojo={cuenta.conAlerta > 0} nota="Posibles repetidos, valores altos o sin salida de plata" />
            <Kpi rotulo="Repetidas o mal clasificadas" valor={rev ? cuenta.problemas : '…'} rojo={cuenta.problemas > 0} nota="Se corrigen en su módulo antes de cerrar" />
          </Kpis>

          <Tarjeta>
            <div className="flex justify-between items-baseline gap-2 flex-wrap">
              <b className="text-[16px]">Antes de cerrar</b>
              <span className="text-[14px] tabular-nums" style={{ color: todo ? C.verde : C.gris }}><b>{listos}</b> de {pasos.length} listos</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: C.suave }}><div className="h-full rounded-full" style={{ width: `${pasos.length ? listos / pasos.length * 100 : 0}%`, background: todo ? C.verde : C.tinta }} /></div>
            <div className="flex flex-col">
              {pasos.map((p, i) => (
                <div key={i} className="flex justify-between items-center gap-3 py-2.5 flex-wrap" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                  <span className="flex items-start gap-3 min-w-0">
                    <span aria-hidden="true" className="mt-1 w-3 h-3 rounded-full shrink-0" style={p.ok ? { background: C.verde } : { boxShadow: `inset 0 0 0 2px ${C.rojo}` }} />
                    <span className="min-w-0 leading-tight"><b className="text-[14.5px]">{p.titulo}</b>
                      <span className="block text-[13px]" style={{ color: p.ok ? C.gris : C.rojo }}>{p.ok ? (p.cuenta ? (p.cuenta.arqueo ? `${p.cuenta.arqueo.decision === 'cuadra' ? 'Cuadró' : 'Ajustada'} · ${$(p.cuenta.saldo)}` : 'Sin movimientos en el mes') : 'Listo') : p.falta}</span></span>
                  </span>
                  {!p.ok && flujo !== 'cerrado' && (p.href ? <Link href={p.href} className="rounded-xl min-h-[38px] px-4 text-sm font-bold inline-flex items-center" style={{ background: C.suave }}>{p.ir}</Link>
                    : p.cuenta ? <Boton onClick={() => onIrACuenta?.(p.cuenta.id, d.hasta)}>Arquear</Boton>
                    : p.ancla ? <Boton onClick={() => irA(p.ancla, p.vista)}>Ver</Boton> : null)}
                </div>
              ))}
            </div>
          </Tarjeta>

          <Grupo grupo={grupo} difGrupo={difGrupo} estado={estado} decidir={decidirGrupo} guardando={guardando} usuario={usuario} cerrado={flujo !== 'revision'} />

          <section id="cierre-partidas" className="bg-white rounded-[18px] p-4 flex flex-col gap-3 min-w-0 scroll-mt-4">
            <div className="flex justify-between items-baseline gap-2 flex-wrap">
              <b className="text-[16px]">Partidas del mes</b>
              {rev && <span className="text-[13px]" style={{ color: C.gris }}>Gastos desde {$(rev.revisarDesde)} se revisan con factura · <Link href="/configuracion" className="font-bold underline underline-offset-2">Cambiar</Link></span>}
            </div>
            {!rev ? <p className="text-sm py-8 text-center" style={{ color: C.gris }}>Leyendo las partidas del mes…</p> : (
              <>
                <div className="hidden sm:block"><Segmento etiqueta="Vista" valor={vista} onCambio={cambiarVista} opciones={vistas} /></div>
                <select value={vista} onChange={e => cambiarVista(e.target.value)} aria-label="Vista" className="sm:hidden h-10 rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo}>
                  {vistas.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                </select>
                <div className="flex gap-2 flex-wrap items-center">
                  <select value={seccion} onChange={e => cambiarSeccion(e.target.value)} aria-label="Sección" className="h-10 rounded-xl px-3 text-sm font-bold bg-white" style={campoEstilo}>
                    <option value="todas">Todas las secciones</option>
                    {Object.entries(SECCIONES).map(([k, n]) => <option key={k} value={k}>{n}{porSeccion[k] ? ` · ${porSeccion[k]} por revisar` : ''}</option>)}
                  </select>
                  <input value={buscar} onChange={e => cambiarBuscar(e.target.value)} placeholder="Buscar concepto, persona, placa o valor" aria-label="Buscar partida"
                    className="h-10 rounded-xl px-3 text-sm bg-white flex-1 min-w-[200px]" style={campoEstilo} />
                </div>
                {visibles.length === 0 && <p className="text-sm py-6 text-center" style={{ color: C.gris }}>{vista === 'pendientes' && cuenta.total ? 'No quedan partidas por revisar en esta vista.' : 'No hay partidas en esta vista.'}</p>}
                {vista === 'pendientes' && <div className="flex flex-col">{grupos.map((g, i) => <GrupoRevision key={g.clave} g={g} primera={i === 0} marcas={marcas} marcar={marcar} marcarVarias={marcarVarias} bloqueada={flujo !== 'revision'} />)}</div>}
                {vista === 'comprobadas' && <Comprobadas lista={visibles} />}
                <div className="flex flex-col">
                  {!agrupada && visibles.slice(0, mostrar).map((p, i) => <Partida key={p.clave} p={p} marca={marcas[p.clave]} marcar={marcar} primera={i === 0} bloqueada={flujo !== 'revision'} />)}
                </div>
                {!agrupada && visibles.length > mostrar && <Boton className="self-center" onClick={() => setMostrar(m => m + POR_PAGINA)}>Ver {Math.min(POR_PAGINA, visibles.length - mostrar)} más de {visibles.length - mostrar}</Boton>}
              </>
            )}
          </section>

          {rev?.automaticos?.length > 0 && (
            <Tarjeta>
              <div className="flex flex-col gap-0.5">
                <b className="text-[16px]">Se revisan en otros pasos</b>
                <span className="text-[13px]" style={{ color: C.gris }}>Se cuadran en la liquidación de cada ruta, en la verificación de transferencias y en el arqueo de cada cuenta.</span>
              </div>
              <div className="grid gap-x-6" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))' }}>
                {rev.automaticos.map(a => (
                  <div key={a.tipo + a.sentido} className="flex justify-between gap-3 py-2 text-[14px]" style={{ borderTop: `1px solid ${C.linea}` }}>
                    <span className="min-w-0">{a.nombre || tipoMovimiento(a.tipo)} <span style={{ color: C.gris }}>· {a.n} {a.sentido === 'entrada' ? 'entradas' : 'salidas'}</span></span>
                    <b className="tabular-nums">{a.sentido === 'entrada' ? '+' : '−'}{$(a.total)}</b>
                  </div>
                ))}
              </div>
            </Tarjeta>
          )}

          <Tarjeta>
            <b className="text-[16px]">Saldos al {Number(d.hasta.slice(8))} de {NOMBRE_MES[Number(mes.slice(5, 7)) - 1]}</b>
            <div className="flex flex-col">
              {(d.cierre?.resumen?.cuentas || d.saldos).map(c => (
                <div key={c.id} className="flex justify-between gap-3 py-1.5 text-[14px]" style={{ borderTop: `1px solid ${C.linea}` }}><span className="min-w-0">{c.nombre}</span><b className="tabular-nums">{$(c.saldo)}</b></div>
              ))}
              <div className="flex justify-between gap-3 pt-2 text-[15px]" style={{ borderTop: `1.5px solid ${C.tinta}` }}><b>Total</b><b className="tabular-nums">{$((d.cierre?.resumen?.cuentas || d.saldos).reduce((s, c) => s + Number(c.saldo || 0), 0))}</b></div>
            </div>
          </Tarjeta>

          <Aprobacion flujo={flujo} todo={todo} faltan={pasos.length - listos} estado={estado} usuario={usuario} mes={mes} cuenta={cuenta} cierre={d.cierre}
            enviar={enviar} devolver={devolver} cerrar={cerrar} reabrir={reabrir} guardando={guardando} confirmar={confirmar} setConfirmar={setConfirmar} motivo={motivo} setMotivo={setMotivo} />
        </>
      )}
    </div>
  )
}

function Etapas({ flujo }) {
  const orden = ['revision', 'por_aprobar', 'cerrado']
  const actual = orden.indexOf(flujo)
  const nombres = ['Revisión de partidas', 'Aprobación de Gerencia', 'Mes cerrado']
  return (
    <ol className="grid grid-cols-3 gap-2 m-0 p-0 list-none" aria-label="Etapas del cierre">
      {nombres.map((n, i) => (
        <li key={n} className="bg-white rounded-[16px] px-3 py-2.5 flex flex-col gap-0.5 min-w-0" aria-current={i === actual ? 'step' : undefined}
          style={i === actual ? { boxShadow: `inset 0 0 0 2px ${C.tinta}` } : undefined}>
          <span className="text-[12px] font-bold uppercase tracking-wide" style={{ color: C.gris }}>Etapa {i + 1}</span>
          <b className="text-[14px] leading-tight" style={{ color: i <= actual ? C.tinta : C.gris }}>{n}</b>
          <span className="text-[12.5px]" style={{ color: i < actual ? C.verde : C.gris }}>{i < actual ? 'Terminada' : i === actual ? 'En curso' : 'Pendiente'}</span>
        </li>
      ))}
    </ol>
  )
}

function Grupo({ grupo, difGrupo, estado, decidir, guardando, usuario, cerrado }) {
  const [texto, setTexto] = useState('')
  if (!grupo) return <Tarjeta><b className="text-[16px]">Saldos entre empresas</b><span className="text-sm" style={{ color: C.gris }}>Comparando…</span></Tarjeta>
  const aceptado = estado.motivoGrupo
  return (
    <section id="cierre-grupo" className="bg-white rounded-[18px] p-4 flex flex-col gap-3 min-w-0 scroll-mt-4">
      <div className="flex justify-between items-baseline gap-2 flex-wrap">
        <b className="text-[16px]">Saldos entre empresas hoy</b>
        {grupo.filas?.length > 0 && (difGrupo.length ? <Pill tono="rojo">No coinciden</Pill> : <Pill tono="verde">Coinciden</Pill>)}
      </div>
      {grupo.error ? <span className="text-[14px]" style={{ color: C.gris }}>Este usuario no ve las dos empresas. La comparación la hace Gerencia.</span>
        : !grupo.filas?.length ? <span className="text-[14px]" style={{ color: C.gris }}>No hay saldos pendientes entre las empresas del grupo.</span> : (
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
          {grupo.filas.map(f => (
            <div key={f.paga + f.cobra} className="rounded-[14px] p-3 flex flex-col gap-1.5" style={{ boxShadow: `inset 0 0 0 1.5px ${Math.abs(f.diferencia) >= 1 ? C.rojo : C.linea}` }}>
              <b className="text-[14.5px]">{f.paga} le debe a {f.cobra}</b>
              <Fila t={`Según ${f.paga} (Compras)`} v={$(f.segunPaga)} />
              <Fila t={`Según ${f.cobra} (Cartera)`} v={$(f.segunCobra)} />
              <div className="flex justify-between gap-3 pt-1.5 text-[14px]" style={{ borderTop: `1.5px solid ${C.tinta}` }}><b>Diferencia</b><b className="tabular-nums" style={{ color: Math.abs(f.diferencia) >= 1 ? C.rojo : C.verde }}>{$(f.diferencia)}</b></div>
            </div>
          ))}
        </div>
      )}
      {difGrupo.length > 0 && (aceptado ? (
        <div className="rounded-[14px] px-3 py-2.5 text-[13.5px] flex flex-wrap justify-between gap-2 items-center" style={{ background: C.suave }}>
          <span className="min-w-0"><b>Aceptada por {aceptado.por}</b> el {fechaHora(aceptado.at)}: {aceptado.texto}</span>
          {usuario.gerencia && !cerrado && <Boton tono="blanco" disabled={guardando} onClick={() => decidir(null)}>Quitar</Boton>}
        </div>
      ) : usuario.gerencia ? (
        <div className="flex flex-col gap-2">
          <span className="text-[13.5px]" style={{ color: C.gris }}>El mes no se cierra con una diferencia entre empresas, salvo que Gerencia la acepte con un motivo que explique de dónde sale.</span>
          <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={2} placeholder="Motivo de la diferencia (por ejemplo, el doble descuento del EPM queda como saldo de arranque de 2027)"
            className="w-full rounded-xl px-3 py-2 text-[14px] bg-white" style={campoEstilo} aria-label="Motivo de la diferencia entre empresas" />
          <span className="flex gap-2 flex-wrap items-center">
            <Boton tono="tinta" disabled={calidadMotivo(texto) !== 'ok' || cerrado || guardando} onClick={() => { decidir(texto.trim()); setTexto('') }}>Aceptar la diferencia</Boton>
            {texto && calidadMotivo(texto) !== 'ok' && <span className="text-[13px]" style={{ color: C.rojo }}>Escriba un motivo que explique la diferencia.</span>}
          </span>
        </div>
      ) : <span className="text-[13.5px]" style={{ color: C.rojo }}>Hay diferencia entre las empresas. Gerencia debe aceptarla con un motivo antes de cerrar.</span>)}
    </section>
  )
}

const Fila = ({ t, v }) => <div className="flex justify-between gap-3 text-[14px]"><span className="min-w-0" style={{ color: C.gris }}>{t}</span><b className="tabular-nums">{v}</b></div>

// Un proveedor, un empleado o un gasto: el total del mes, contra qué se compara
// y un solo botón cuando coincide. Las partidas con alerta se deciden aparte.
function GrupoRevision({ g, primera, marcas, marcar, marcarVarias, bloqueada }) {
  const [abierto, setAbierto] = useState(false)
  const una = g.items.length === 1
  if (una) return <Partida p={g.items[0]} marca={marcas[g.items[0].clave]} marcar={marcar} primera={primera} bloqueada={bloqueada} contra={g.contra} />
  const suma = (f) => g.items.filter(f).reduce((s, p) => s + Math.abs(p.valor), 0)
  const compras = g.items.filter(p => p.clave.startsWith('compra:')), cruces = g.items.filter(p => p.clave.startsWith('cruce:')), pagos = g.items.filter(p => p.clave.startsWith('mov:'))
  const partes = g.clave.startsWith('prov:') ? [['compra', 'compras', compras], ['pago', 'pagos', pagos], ['cruce o abono sin salida de caja', 'cruces o abonos sin salida de caja', cruces]].filter(([, , l]) => l.length).map(([u, n, l]) => `${l.length} ${l.length === 1 ? u : n} ${$(suma(p => l.includes(p)))}`) : [`${g.items.length} partidas`]
  const sinAlerta = g.items.filter(p => !p.alertas.length)
  return (
    <div className="py-3 flex flex-col gap-2" style={{ borderTop: primera ? 0 : `1px solid ${C.linea}` }}>
      <div className="grid gap-x-4 gap-y-2 items-start md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex flex-col gap-1 min-w-0">
          <b className="text-[15px]">{g.titulo}</b>
          <span className="text-[13.5px] tabular-nums">{partes.join(' · ')}</span>
          <span className="text-[12.5px]" style={{ color: C.gris }}>Se compara con: <b style={{ color: C.tinta }}>{g.contra}</b></span>
          {g.alertas > 0 && <span className="text-[13px] font-semibold" style={{ color: C.rojo }}>{g.alertas === 1 ? '1 partida con alerta' : `${g.alertas} partidas con alerta`}</span>}
        </div>
        <div className="flex flex-col gap-2 md:items-end">
          {partes.length === 1 && <b className="text-[17px] tabular-nums" style={titulo}>{$(g.valor)}</b>}
          <span className="flex gap-2 flex-wrap">
            <Boton tono="blanco" onClick={() => setAbierto(!abierto)}>{abierto ? 'Ocultar' : 'Ver partidas'}</Boton>
            {!bloqueada && sinAlerta.length > 0 && <Boton tono="tinta" onClick={() => marcarVarias(sinAlerta.map(p => p.clave), 'revisado', `Comparado con: ${g.contra.toLowerCase()}`)}>{g.alertas ? `Coinciden las ${sinAlerta.length} sin alerta` : 'Coincide'}</Boton>}
          </span>
        </div>
      </div>
      {abierto && <div className="rounded-[14px] px-3" style={{ background: C.fondo }}>{g.items.map((p, i) => <Partida key={p.clave} p={p} marca={marcas[p.clave]} marcar={marcar} primera={i === 0} bloqueada={bloqueada} />)}</div>}
    </div>
  )
}

// Lo que ya tiene respaldo, por razón. Se abre para mirar, no hay que marcarlo.
function Comprobadas({ lista }) {
  const [abierto, setAbierto] = useState(null)
  return (
    <div className="flex flex-col">
      {Object.entries(SOPORTES).map(([k, n]) => [k, n, lista.filter(p => p.soporte?.tipo === k)]).filter(([, , l]) => l.length).map(([k, n, l], i) => (
        <div key={k} style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
          <button type="button" aria-expanded={abierto === k} onClick={() => setAbierto(abierto === k ? null : k)} className="w-full flex justify-between gap-3 py-3 text-left text-[14.5px]">
            <span className="min-w-0"><b>{n}</b> <span style={{ color: C.gris }}>· {l.length}</span></span><b className="tabular-nums shrink-0">{$(l.reduce((s, p) => s + Math.abs(p.valor), 0))}</b>
          </button>
          {abierto === k && <div className="rounded-[14px] px-3 mb-3" style={{ background: C.fondo }}>{l.map((p, j) => <Partida key={p.clave} p={p} primera={j === 0} bloqueada />)}</div>}
        </div>
      ))}
    </div>
  )
}

function Partida({ p, marca, marcar, primera, bloqueada, contra }) {
  const [abierta, setAbierta] = useState(null)
  const [nota, setNota] = useState(marca?.nota || '')
  const signo = p.sentido === 'salida' ? '−' : p.valor > 0 && p.sentido === 'entrada' ? '+' : ''
  const meta = [p.cuenta, p.ruta, p.persona, p.vehiculo ? `Placa ${p.vehiculo}` : null, p.registradoPor ? `Registró ${p.registradoPor}` : null].filter(Boolean)
  const pedirNota = abierta || (marca && marca.estado !== 'revisado' && !marca.nota)
  const elegir = (m) => {
    if (bloqueada) return
    if (marca?.estado === m) { marcar(p.clave, null); setAbierta(null); return }
    if (m === 'revisado') { marcar(p.clave, 'revisado'); setAbierta(null) } else { setAbierta(m); setNota(marca?.nota || '') }
  }
  return (
    <div className="py-3 grid gap-x-4 gap-y-2 items-start md:grid-cols-[minmax(0,1fr)_auto]" style={{ borderTop: primera ? 0 : `1px solid ${C.linea}` }}>
      <div className="flex flex-col gap-1 min-w-0">
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-[12.5px] font-bold tabular-nums" style={{ color: C.gris }}>{diaMes(p.fecha)}</span>
          <b className="text-[14.5px]">{p.tipo}</b>
          <span className="text-[12px] font-bold" style={{ color: C.gris }}>{SECCIONES[p.seccion]}</span>
          {p.rutina && <Pill>Rutina</Pill>}
        </span>
        {p.detalle && <span className="text-[14px] break-words">{p.detalle}</span>}
        {meta.length > 0 && <span className="text-[12.5px]" style={{ color: C.gris }}>{meta.join(' · ')}</span>}
        {contra && <span className="text-[12.5px]" style={{ color: C.gris }}>Se compara con: <b style={{ color: C.tinta }}>{contra}</b></span>}
        {p.alertas.map((a, i) => (
          <span key={i} className="text-[13px] font-semibold" style={{ color: a.tipo === 'repetido' || a.tipo === 'alto' ? C.rojo : C.ambar }}>{a.texto}</span>
        ))}
        {marca && (
          <span className="text-[12.5px]" style={{ color: C.gris }}>
            <Pill tono={MARCAS[marca.estado].tono}>{MARCAS[marca.estado].nombre}</Pill> <span className="ml-1">{marca.responsable} · {fechaHora(marca.at)}{marca.nota ? ` · ${marca.nota}` : ''}</span>
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2 md:items-end">
        <b className="text-[17px] tabular-nums md:text-right" style={{ ...titulo, color: p.valor < 0 ? C.verde : C.tinta }}>{signo}{$(Math.abs(p.valor))}</b>
        {!bloqueada && (
          <div className="flex gap-1 flex-wrap" role="group" aria-label="Revisión de la partida">
            {Object.entries(MARCAS).map(([k, m]) => {
              const activo = marca?.estado === k || abierta === k
              return <button key={k} type="button" aria-pressed={activo} onClick={() => elegir(k)} className="rounded-full min-h-[34px] px-3 text-[13px] font-bold"
                style={activo ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave, color: C.gris }}>{m.nombre}</button>
            })}
          </div>
        )}
      </div>
      {pedirNota && !bloqueada && (
        <div className="md:col-span-2 flex flex-col gap-2 rounded-[14px] p-3" style={{ background: C.suave }}>
          <span className="text-[13px] font-bold">{abierta === 'repetido' || marca?.estado === 'repetido' ? '¿Con cuál partida está repetida?' : '¿Dónde debería ir?'}</span>
          <input value={nota} onChange={e => setNota(e.target.value)} className="h-10 rounded-xl px-3 text-[14px] bg-white" style={campoEstilo} aria-label="Nota de la revisión"
            placeholder={abierta === 'repetido' ? 'Por ejemplo: es la misma gasolina de la liquidación de Yeimer del 4-nov' : 'Por ejemplo: es un préstamo, no un gasto administrativo'} />
          <span className="flex gap-2 flex-wrap items-center">
            <Boton tono="tinta" disabled={nota.trim().length < 6} onClick={() => { marcar(p.clave, abierta || marca.estado, nota.trim()); setAbierta(null) }}>Guardar</Boton>
            <Boton tono="blanco" onClick={() => { setAbierta(null); if (marca && !marca.nota) marcar(p.clave, null) }}>Cancelar</Boton>
            {p.corregirEn && <Link href={p.corregirEn} className="text-[13px] font-bold underline underline-offset-2">Corregir en su módulo</Link>}
          </span>
        </div>
      )}
    </div>
  )
}

function Aprobacion({ flujo, todo, faltan, estado, usuario, mes, cuenta, cierre, enviar, devolver, cerrar, reabrir, guardando, confirmar, setConfirmar, motivo, setMotivo }) {
  const mesN = NOMBRE_MES[Number(mes.slice(5, 7)) - 1]
  if (flujo === 'cerrado') return (
    <Tarjeta>
      <span><Pill tono="verde">Mes cerrado</Pill></span>
      <span className="text-[14px]">Cerrado por <b>{cierre.cerrado_por}</b> el {new Date(cierre.created_at).toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })}. No se puede registrar, cambiar ni borrar plata con fecha de {mesN}.</span>
      {usuario.gerencia && (confirmar === 'reabrir' ? (
        <div className="flex flex-col gap-2">
          <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2} placeholder="Motivo para reabrir el mes" className="w-full rounded-xl px-3 py-2 text-[14px]" style={campoEstilo} aria-label="Motivo para reabrir" />
          <span className="flex gap-2"><Boton tono="alerta" disabled={calidadMotivo(motivo) !== 'ok' || guardando} onClick={reabrir}>Reabrir {mesN}</Boton><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton></span>
          <span className="text-[13px]" style={{ color: C.gris }}>El motivo queda en Auditoría con su nombre.</span>
        </div>
      ) : <Boton className="self-start" onClick={() => setConfirmar('reabrir')}>Reabrir el mes</Boton>)}
    </Tarjeta>
  )
  if (flujo === 'por_aprobar') return (
    <Tarjeta>
      <div className="flex justify-between items-baseline gap-2 flex-wrap">
        <b className="text-[16px]">Aprobación de Gerencia</b>
        <Pill tono="ambar">Por aprobar</Pill>
      </div>
      <span className="text-[14px]">Enviado por <b>{estado.enviado?.por}</b> el {fechaHora(estado.enviado?.at)}. {cuenta.revisadas} partidas revisadas y {cuenta.comprobadas} que no requieren revisión{estado.motivoGrupo ? '; diferencia entre empresas aceptada con motivo' : ''}.</span>
      {usuario.gerencia ? (confirmar === 'devolver' ? (
        <div className="flex flex-col gap-2">
          <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2} placeholder="Qué falta revisar" className="w-full rounded-xl px-3 py-2 text-[14px]" style={campoEstilo} aria-label="Motivo para devolver a revisión" />
          <span className="flex gap-2"><Boton tono="tinta" disabled={calidadMotivo(motivo) !== 'ok' || guardando} onClick={devolver}>Devolver a revisión</Boton><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton></span>
        </div>
      ) : confirmar === 'cerrar' ? (
        <div className="flex flex-col gap-2">
          <span className="text-[14px]">Después de cerrar nadie registra, cambia ni borra plata, compras, cartera ni nómina con fecha de {mesN}. Solo Gerencia lo reabre, con motivo.</span>
          <span className="flex gap-2"><Boton tono="rojo" disabled={guardando} onClick={cerrar}>Sí, cerrar {mesN}</Boton><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton></span>
        </div>
      ) : (
        <span className="flex gap-2 flex-wrap items-center">
          <Boton tono="rojo" onClick={() => setConfirmar('cerrar')}>Aprobar y cerrar {mesN}</Boton>
          <Boton onClick={() => setConfirmar('devolver')}>Devolver a revisión</Boton>
        </span>
      )) : <span className="text-[13.5px]" style={{ color: C.gris }}>Gerencia aprueba y cierra el mes.</span>}
    </Tarjeta>
  )
  return (
    <Tarjeta>
      <b className="text-[16px]">Enviar a Gerencia</b>
      {estado.devuelto && <span className="text-[13.5px]" style={{ color: C.rojo }}>Devuelto por {estado.devuelto.por} el {fechaHora(estado.devuelto.at)}: {estado.devuelto.motivo}</span>}
      <span className="text-[14px]" style={{ color: C.gris }}>Cuando todo esté listo, quien revisó envía el mes a Gerencia. Gerencia aprueba y pone el candado: después nadie registra, cambia ni borra plata, compras, cartera ni nómina con fecha de {mesN}.</span>
      <Boton tono="tinta" className="self-start min-h-[46px]" disabled={!todo || guardando} onClick={enviar}>{todo ? `Enviar ${mesN} a Gerencia` : `Faltan ${faltan} para enviar`}</Boton>
    </Tarjeta>
  )
}
