'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { invalidarPendientes } from '@/lib/pendientes'
import { PageHeader } from '@/components/ui'
import { puedeAnular } from '@/lib/permisos'
import { paginado, enTrozos } from '@/lib/paginar'

// Ajustes de inventario: las diferencias de los conteos esperan aprobacion.
// Se aprueban de a una (o con la cantidad corregida y una nota) o todas las de
// un mismo conteo de una vez. Cada una dice cuanto vale y de donde sale lo que
// esperaba el sistema. Un faltante que la empresa no asume se aprueba y se
// carga a un empleado al costo (cargos_empleado): sale como descuento en su
// próxima nómina y en Finanzas deja de contar como pérdida.
const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const $ = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' }) : ''
const tarjeta = 'bg-white rounded-[18px] p-3.5 min-w-0'
const campo = 'w-full rounded-xl px-3 min-h-[42px] text-[14.5px] bg-white border outline-none focus:border-[#1C1B19]'
// Nombre corto de un empleado: el del vendedor si tiene, o nombre y primer apellido.
const corto = (e) => { if (e?.vendedores?.nombre) return e.vendedores.nombre; const w = String(e?.nombre || '').split(' ').filter(Boolean); return w.length >= 4 ? `${w[0]} ${w[2]}` : w.slice(0, 2).join(' ') }
// Un despacho corregido después del conteo explica parte del faltante: esas
// unidades salieron en la ruta y la corrección ya las descontó de bodega. Si el
// ajuste también las descuenta, salen dos veces (24 dic: faltaban 5 Chocolo
// Abuelo y 2 habían salido en Residencial 1 sin registrar). Devuelve
// { idDivergencia: { cantidad, donde } } con lo que todavía falta reconocer.
async function aparecidasEnDespacho(empresaId, divergencias) {
  const conFalta = divergencias.filter(d => d.diferencia < 0 && d.estado !== 'rechazado')
  if (!conFalta.length) return {}
  const desde = conFalta.reduce((m, d) => d.created_at < m ? d.created_at : m, conFalta[0].created_at)
  const { data: movs } = await paginado(() => supabase.from('inventario_mov').select('id, sku, cantidad, tipo_movimiento, referencia, created_at')
    .eq('empresa_id', empresaId).like('referencia', 'Corrección de despacho%').gte('created_at', desde))
  const skus = [...new Set((movs || []).map(m => m.sku))].filter(k => conFalta.some(d => d.sku === k))
  if (!skus.length) return {}
  // Cada corrección le corresponde al último conteo hecho antes de ella.
  const partes = await Promise.all(enTrozos(skus).map(t => paginado(() => supabase.from('conteo_fisico').select('id, sku, created_at').eq('empresa_id', empresaId).in('sku', t).gte('created_at', desde))))
  if (partes.some(x => x.error)) return {}
  const conteos = partes.flatMap(x => x.data)
  const out = {}
  conFalta.forEach(d => {
    const t = new Date(d.created_at)
    const siguiente = conteos.filter(c => c.sku === d.sku && new Date(c.created_at) > t).reduce((m, c) => !m || new Date(c.created_at) < m ? new Date(c.created_at) : m, null)
    const suyos = (movs || []).filter(m => m.sku === d.sku && new Date(m.created_at) > t && (!siguiente || new Date(m.created_at) < siguiente))
    const neto = suyos.reduce((s, m) => s + (m.tipo_movimiento === 'salida' ? 1 : -1) * Number(m.cantidad || 0), 0)
    const reconocidas = d.estado === 'aprobado' ? (d.cantidad_corregida ?? d.cantidad_fisica) - d.cantidad_fisica : 0
    const cantidad = Math.min(neto, Math.abs(d.diferencia)) - reconocidas
    if (cantidad > 0) out[d.id] = { cantidad, donde: [...new Set(suyos.filter(m => m.tipo_movimiento === 'salida').map(m => String(m.referencia).replace(/^Corrección de despacho · /, '').replace(/ \d{4}-\d{2}-\d{2}$/, '')))].join(', ') }
  })
  return out
}
const pill = (texto, color, fondo) => <span className="inline-flex items-center text-[12px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap" style={{ color, background: fondo }}>{texto}</span>

export default function AjustesInventario() {
  const [usuario, setUsuario] = useState(null)
  const [vista, setVista] = useState('pendientes')
  const [divergencias, setDivergencias] = useState([])
  const [productos, setProductos] = useState({})
  const [cargando, setCargando] = useState(true)
  const [netoMes, setNetoMes] = useState(0)
  const [abierto, setAbierto] = useState(null) // { id, modo: 'corregir' | 'rechazar' }
  const [cantidadCorregida, setCantidadCorregida] = useState('')
  const [nota, setNota] = useState('')
  const [procesando, setProcesando] = useState(null)
  const [auditPor, setAuditPor] = useState({})
  const [verHistorial, setVerHistorial] = useState(null)
  const [rechazoGrupo, setRechazoGrupo] = useState(null) // clave del grupo
  const [error, setError] = useState('')
  const [empleados, setEmpleados] = useState([])
  const [cargos, setCargos] = useState({}) // divergencia_id -> [cargo]
  const [cargo, setCargo] = useState({ empleadoId: '', cantidad: '', conAparecidas: false, aparecieron: '', motivo: '' })
  const [aparecidas, setAparecidas] = useState({}) // divergencia_id -> { cantidad, donde }
  const [anulando, setAnulando] = useState(null) // { id, motivo }
  const [reajuste, setReajuste] = useState(null) // { id, cantidad, motivo }: Gerencia corrige uno ya resuelto
  const router = useRouter()

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (!parsed.puede_aprobar_inventario) { router.push('/despacho'); return }
    setUsuario(parsed)
    supabase.from('productos').select('sku, nombre, costo_compra, precio_venta').eq('empresa_id', getEmpresaId())
      .then(({ data }) => setProductos(Object.fromEntries((data || []).map(p => [p.sku, p]))))
    supabase.from('empleados').select('id, nombre, vendedor_id, vendedores(nombre)').eq('empresa_id', getEmpresaId()).eq('activo', true).order('nombre')
      .then(({ data }) => setEmpleados(data || []))
  }, [])
  useEffect(() => { if (usuario) cargar() }, [vista, usuario])

  const costo = (sku, d) => Number(d?.desglose?.costo || productos[sku]?.costo_compra || productos[sku]?.precio_venta || 0)
  const nombre = (sku) => productos[sku]?.nombre || sku

  const cargar = async () => {
    setCargando(true)
    const empresaId = getEmpresaId()
    let q = supabase.from('divergencias_inventario').select('*').eq('empresa_id', empresaId)
    q = vista === 'pendientes' ? q.eq('estado', 'pendiente') : q.in('estado', ['aprobado', 'rechazado'])
    const hoy = obtenerFechaActual()
    const [{ data }, { data: mes }, { data: cargosMes }] = await Promise.all([
      q.order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(300),
      supabase.from('divergencias_inventario').select('sku, cantidad_sistema, cantidad_fisica, cantidad_corregida, desglose').eq('estado', 'aprobado').gte('fecha', hoy.slice(0, 7) + '-01').eq('empresa_id', empresaId),
      supabase.from('cargos_empleado').select('valor, divergencias_inventario!inner(fecha)').eq('empresa_id', empresaId).eq('origen', 'faltante_inventario').neq('estado', 'anulado').gte('divergencias_inventario.fecha', hoy.slice(0, 7) + '-01'),
    ])
    setDivergencias(data || [])
    setAparecidas(await aparecidasEnDespacho(empresaId, data || []))
    const ids = (data || []).filter(d => d.estado === 'aprobado').map(d => d.id)
    const { data: cs } = ids.length ? await supabase.from('cargos_empleado').select('id, divergencia_id, valor, cantidad, estado, motivo_anulacion, empleados(nombre, vendedores(nombre))').in('divergencia_id', ids) : { data: [] }
    setCargos((cs || []).reduce((m, c) => { (m[c.divergencia_id] ||= []).push(c); return m }, {}))
    const recuperado = (cargosMes || []).reduce((s, c) => s + Number(c.valor || 0), 0)
    setNetoMes((mes || []).reduce((s, d) => s + ((d.cantidad_corregida ?? d.cantidad_fisica) - d.cantidad_sistema) * Number(d.desglose?.costo || 0), 0) + recuperado)
    setCargando(false)
    setAbierto(null)
  }

  const resolverAlertaConteo = async (empresaId, fecha) => {
    const { data: quedan } = await supabase.from('divergencias_inventario').select('id').eq('empresa_id', empresaId).eq('fecha', fecha).eq('estado', 'pendiente')
    if ((quedan || []).length > 0) return
    await supabase.from('alertas_admin').update({ leida: true }).eq('empresa_id', empresaId).eq('tipo', 'descuadre_conteo').eq('leida', false).ilike('mensaje', `%${fecha}%`)
  }

  const motivoAparecidas = (d) => aparecidas[d.id] ? `Salieron en ${aparecidas[d.id].donde} y no estaban registradas en el despacho` : ''
  // Aprobar un faltante sin volver a descontar lo que ya salió en un despacho corregido.
  const aprobarContado = (d) => aparecidas[d.id] ? aprobar(d, d.cantidad_fisica + aparecidas[d.id].cantidad, motivoAparecidas(d)) : aprobar(d, d.cantidad_fisica, null)
  const aprobar = async (d, cantidadReal, motivo) => {
    const { error: e } = await supabase.rpc('aprobar_divergencia_inventario', {
      p_divergencia_id: d.id, p_cantidad_real: cantidadReal, p_motivo_ajuste: motivo || null, p_usuario_nombre: usuario.nombre,
    })
    return e
  }
  const rechazar = async (d, motivo) => {
    const { error: e } = await supabase.rpc('rechazar_divergencia_inventario', { p_divergencia_id: d.id, p_motivo_rechazo: motivo || null, p_usuario_nombre: usuario.nombre })
    return e
  }

  const aprobarUna = async (d) => {
    setProcesando(d.id); setError('')
    const e = await aprobarContado(d)
    if (e) setError('No se pudo aprobar: ' + e.message)
    else await resolverAlertaConteo(getEmpresaId(), d.fecha)
    setProcesando(null); invalidarPendientes(); cargar()
  }
  const confirmarCorreccion = async (d) => {
    const real = parseFloat(cantidadCorregida)
    if (isNaN(real) || real < 0) { setError('Escribe la cantidad real.'); return }
    if (real !== d.cantidad_fisica && !nota.trim()) { setError('Cambiaste la cantidad: escribe en la nota por qué, para que quede en el historial.'); return }
    setProcesando(d.id); setError('')
    const e = await aprobar(d, real, nota)
    if (e) setError('No se pudo aprobar: ' + e.message)
    else await resolverAlertaConteo(getEmpresaId(), d.fecha)
    setProcesando(null); invalidarPendientes(); cargar()
  }
  const confirmarRechazo = async (d) => {
    setProcesando(d.id); setError('')
    const e = await rechazar(d, nota)
    if (e) setError('No se pudo rechazar: ' + e.message)
    else await resolverAlertaConteo(getEmpresaId(), d.fecha)
    setProcesando(null); invalidarPendientes(); cargar()
  }
  const confirmarCargo = async (d) => {
    const cant = parseFloat(cargo.cantidad)
    if (!cargo.empleadoId) { setError('Escoja a quién se le carga.'); return }
    const apar = parseFloat(cargo.aparecieron) || 0
    const queda = faltaAhora(d) - apar
    if (apar < 0 || queda <= 0) { setError(`No queda faltante para cargar. Si aparecieron todas, use “Corregir”.`); return }
    if (isNaN(cant) || cant <= 0 || cant > queda) { setError(`La cantidad a cargar no puede pasar de ${queda}.`); return }
    if (apar > 0 && !cargo.motivo.trim()) { setError('Escriba dónde aparecieron las unidades.'); return }
    if (d.estado === 'aprobado' && !cargo.motivo.trim()) { setError('Escriba el motivo del cargo.'); return }
    setProcesando(d.id); setError('')
    const { error: e } = await supabase.rpc('cargar_faltante_inventario', { p_divergencia_id: d.id, p_empleado_id: cargo.empleadoId, p_cantidad: cant, p_aparecieron: apar, p_motivo: cargo.motivo.trim() || null })
    if (e) { setError('No se pudo cargar: ' + e.message); setProcesando(null); return }
    setAuditPor(prev => { const n = { ...prev }; delete n[d.id]; return n })
    await resolverAlertaConteo(getEmpresaId(), d.fecha)
    setProcesando(null); invalidarPendientes(); cargar()
  }
  const anularCargo = async () => {
    if (!anulando?.motivo?.trim()) { setError('Escriba por qué se anula el cargo.'); return }
    setProcesando(anulando.id); setError('')
    const { error: e } = await supabase.rpc('anular_cargo_empleado', { p_cargo_id: anulando.id, p_motivo: anulando.motivo.trim(), p_usuario: usuario.nombre })
    if (e) setError('No se pudo anular: ' + e.message)
    else setAuditPor({})
    setProcesando(null); setAnulando(null); cargar()
  }
  // Lo que quedó en bodega con la decisión tomada: aprobado = lo contado (o lo
  // corregido); rechazado = lo que esperaba el sistema.
  const quedo = (d) => d.estado === 'aprobado' ? (d.cantidad_corregida ?? d.cantidad_fisica) : d.cantidad_sistema
  // Unidades que siguen faltando: por aprobar, lo que dice el conteo; aprobado, lo que quedó.
  const faltaAhora = (d) => d.cantidad_sistema - (d.estado === 'pendiente' ? d.cantidad_fisica : quedo(d))
  const tieneCargo = (d) => (cargos[d.id] || []).some(c => c.estado !== 'anulado')
  const abrirCargo = (d) => {
    const apar = aparecidas[d.id]?.cantidad || 0
    setReajuste(null); setAnulando(null); setError('')
    setAbierto({ id: d.id, modo: 'cargar' })
    setCargo({ empleadoId: '', cantidad: String(Math.max(faltaAhora(d) - apar, 0)), conAparecidas: apar > 0, aparecieron: apar ? String(apar) : '', motivo: motivoAparecidas(d) })
  }
  // La parte de "Aparecieron" se abre solo cuando hace falta; al cerrarla se
  // vuelve a cargar todo el faltante.
  const alternarAparecidas = (d) => {
    const abrir = !cargo.conAparecidas
    const apar = abrir ? (aparecidas[d.id]?.cantidad || 0) : 0
    setCargo(c => ({ ...c, conAparecidas: abrir, aparecieron: apar ? String(apar) : '', cantidad: String(Math.max(faltaAhora(d) - apar, 0)), motivo: abrir ? (c.motivo || motivoAparecidas(d)) : (c.motivo === motivoAparecidas(d) ? '' : c.motivo) }))
  }
  const confirmarReajuste = async (d) => {
    const real = parseFloat(reajuste.cantidad)
    if (isNaN(real) || real < 0) { setError('Escriba la cantidad real.'); return }
    if (d.estado === 'aprobado' && real === quedo(d)) { setError(`Ya quedó en ${real}.`); return }
    if (!reajuste.motivo.trim()) { setError('Escriba el motivo de la corrección.'); return }
    setProcesando(d.id); setError('')
    const { error: e } = await supabase.rpc('corregir_divergencia_inventario', { p_divergencia_id: d.id, p_cantidad_real: real, p_motivo: reajuste.motivo.trim() })
    if (e) { setError('No se pudo corregir: ' + e.message); setProcesando(null); return }
    setAuditPor(prev => { const n = { ...prev }; delete n[d.id]; return n })
    setProcesando(null); setReajuste(null); cargar()
  }
  const grupoEntero = async (lista, accion, motivo) => {
    setProcesando('grupo'); setError('')
    const fallos = []
    for (const d of lista) {
      const e = accion === 'aprobar' ? await aprobarContado(d) : await rechazar(d, motivo)
      if (e) fallos.push(`${nombre(d.sku)}: ${e.message}`)
    }
    await resolverAlertaConteo(getEmpresaId(), lista[0].fecha)
    if (fallos.length) setError('Algunas no se pudieron guardar: ' + fallos.join('; '))
    setProcesando(null); setRechazoGrupo(null); setNota(''); invalidarPendientes(); cargar()
  }

  const abrirHistorial = async (d) => {
    if (verHistorial === d.id) { setVerHistorial(null); return }
    setVerHistorial(d.id)
    if (!auditPor[d.id]) {
      const { data } = await supabase.from('audit_ajustes_inventario').select('*').eq('divergencia_id', d.id).order('created_at', { ascending: true })
      setAuditPor(prev => ({ ...prev, [d.id]: data || [] }))
    }
  }

  if (!usuario) return null

  const pendientes = vista === 'pendientes' ? divergencias : []
  const faltante = pendientes.filter(d => d.diferencia < 0)
  const sobrante = pendientes.filter(d => d.diferencia > 0)
  const valorDe = (lista) => lista.reduce((s, d) => s + Math.abs(d.diferencia) * costo(d.sku, d), 0)
  const grupos = Object.values(divergencias.reduce((m, d) => {
    const k = d.fecha + '|' + (d.registrado_por || '')
    ;(m[k] = m[k] || { clave: k, fecha: d.fecha, quien: d.registrado_por, items: [] }).items.push(d)
    return m
  }, {}))

  const cadena = (d) => {
    const g = d.desglose
    if (!g || g.conteo_anterior == null) return null
    const partes = [g.fecha_conteo ? `conteo del ${fechaCorta(g.fecha_conteo)} (${g.conteo_anterior})` : `sin conteo previo (${g.conteo_anterior})`]
    if (g.entradas) partes.push(`+ entradas (${g.entradas})`)
    if (g.devuelto) partes.push(`+ devuelto de rutas (${g.devuelto})`)
    if (g.despachado) partes.push(`− despachos (${g.despachado})`)
    if (g.salidas) partes.push(`− otras salidas (${g.salidas})`)
    // Ajustes ya aprobados (conteos anteriores, correcciones): sin ellos la suma no cerraba.
    if (g.ajustes) partes.push(`${g.ajustes > 0 ? '+' : '−'} ajustes aprobados (${Math.abs(g.ajustes)})`)
    return `Esperaba ${d.cantidad_sistema} = ${partes.join(' ')}. ${d.diferencia < 0 ? '' : ''}`
  }

  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader title="Ajustes de inventario" />
      <div className="p-4 max-w-5xl mx-auto flex flex-col gap-4">
        {vista === 'pendientes' && (
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {[
              ['Por aprobar', String(pendientes.length), grupos.length ? `De ${grupos.length} conteo${grupos.length === 1 ? '' : 's'}` : 'Nada pendiente', pendientes.length ? C.rojo : null],
              ['Faltante', $(valorDe(faltante)), `${faltante.length} producto${faltante.length === 1 ? '' : 's'}`],
              ['Sobrante', $(valorDe(sobrante)), `${sobrante.length} producto${sobrante.length === 1 ? '' : 's'}`],
              ['Neto del mes', (netoMes < 0 ? '−' : '') + $(Math.abs(netoMes)), 'Aprobados, menos lo cargado'],
            ].map(([et, va, sub, color]) => (
              <div key={et} className={tarjeta + ' flex flex-col gap-0.5'}>
                <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>{et}</span>
                <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: color || C.tinta }}>{va}</span>
                <span className="text-[12.5px]" style={{ color: C.gris }}>{sub}</span>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-1 bg-white rounded-full p-1 self-start" role="tablist">
          {[['pendientes', 'Por aprobar'], ['historial', 'Historial']].map(([v, t]) => (
            <button key={v} role="tab" aria-selected={vista === v} onClick={() => setVista(v)} className="px-4 min-h-[38px] rounded-full text-[13.5px] font-bold"
              style={vista === v ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>{t}</button>
          ))}
        </div>
        {error && <div className="rounded-2xl px-3.5 py-3 text-[14px] font-bold" style={{ background: C.rojoF, color: C.rojo }}>{error}</div>}

        {cargando ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>
          : grupos.length === 0 ? <div className={tarjeta + ' text-center py-8'}><b>{vista === 'pendientes' ? 'Nada por aprobar.' : 'Todavía no hay ajustes resueltos.'}</b></div>
            : grupos.map(g => (
              <section key={g.clave} className={tarjeta + ' flex flex-col'}>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                  <h3 className="font-extrabold text-[17px]" style={titulo}>Conteo del {fechaCorta(g.fecha)}{g.quien ? ` · ${g.quien}` : ''}</h3>
                  {vista === 'pendientes' && g.items.length > 1 && (rechazoGrupo === g.clave ? (
                    <span className="flex flex-wrap gap-2 items-center w-full sm:w-auto">
                      <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Motivo del rechazo (opcional)" className={campo + ' sm:w-64'} style={{ borderColor: C.linea }} />
                      <button onClick={() => { setRechazoGrupo(null); setNota('') }} className="px-3 min-h-[40px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Cancelar</button>
                      <button onClick={() => grupoEntero(g.items, 'rechazar', nota)} disabled={procesando === 'grupo'} className="px-3 min-h-[40px] rounded-xl text-[13px] font-bold disabled:opacity-50" style={{ background: C.suave }}>Rechazar las {g.items.length}</button>
                    </span>
                  ) : (
                    <span className="flex gap-2">
                      <button onClick={() => { setRechazoGrupo(g.clave); setNota('') }} className="px-3 min-h-[40px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Rechazar todo</button>
                      <button onClick={() => grupoEntero(g.items, 'aprobar')} disabled={procesando === 'grupo'} className="px-4 min-h-[40px] rounded-xl text-[13px] font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{procesando === 'grupo' ? 'Guardando…' : `Aprobar las ${g.items.length}`}</button>
                    </span>
                  ))}
                </div>
                {g.items.map((d, i) => {
                  const falta = d.diferencia < 0
                  const valor = Math.abs(d.diferencia) * costo(d.sku, d)
                  const modo = abierto?.id === d.id ? abierto.modo : null
                  const texto = cadena(d)
                  return (
                    <div key={d.id} className="py-3 flex flex-col gap-2" style={{ borderTop: `1px solid ${C.linea}` }}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0"><b className="block leading-tight">{nombre(d.sku)}</b><span className="text-[13px]" style={{ color: C.gris }}>Contó {d.cantidad_fisica} · esperaba {d.cantidad_sistema}{vista === 'historial' ? ` · quedó ${quedo(d)}` : ''}</span></span>
                        <span className="flex flex-wrap items-center gap-2 justify-end">
                          {vista === 'pendientes' && pill(`${falta ? 'Faltan' : 'Sobran'} ${Math.abs(d.diferencia)}${valor ? ` · ${$(valor)}` : ''}`, falta ? C.rojo : C.ambar, falta ? C.rojoF : C.ambarF)}
                          {vista === 'historial' && (() => {
                            // Lo que de verdad se movió en el inventario con la decisión tomada.
                            const mov = quedo(d) - d.cantidad_sistema
                            const v = Math.abs(mov) * costo(d.sku, d)
                            return mov === 0 ? pill('Sin ajuste', C.gris, C.suave)
                              : pill(`${mov < 0 ? 'Salieron' : 'Entraron'} ${Math.abs(mov)}${v ? ` · ${mov < 0 ? '−' : '+'}${$(v)}` : ''}`, mov < 0 ? C.rojo : C.verde, mov < 0 ? C.rojoF : C.verdeF)
                          })()}
                          {vista === 'pendientes' && !modo && <>
                            <button onClick={() => aprobarUna(d)} disabled={!!procesando} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold disabled:opacity-50" style={{ background: C.verdeF, color: C.verde }}>{procesando === d.id ? '…' : 'Aprobar'}</button>
                            {falta && empleados.length > 0 && <button onClick={() => abrirCargo(d)} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.rojoF, color: C.rojo }}>Cargar a un empleado</button>}
                            <button onClick={() => { setAbierto({ id: d.id, modo: 'corregir' }); setCantidadCorregida(String(d.cantidad_fisica + (aparecidas[d.id]?.cantidad || 0))); setNota(motivoAparecidas(d)) }} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Corregir</button>
                            <button onClick={() => { setAbierto({ id: d.id, modo: 'rechazar' }); setNota('') }} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Rechazar</button>
                          </>}
                          {vista === 'historial' && (d.estado === 'aprobado' ? pill('Aprobado', C.verde, C.verdeF) : pill('Rechazado', C.gris, C.suave))}
                          {vista === 'historial' && !modo && d.estado === 'aprobado' && puedeAnular(usuario) && reajuste?.id !== d.id && faltaAhora(d) - (aparecidas[d.id]?.cantidad || 0) > 0 && empleados.length > 0 && !tieneCargo(d) && (
                            <button onClick={() => abrirCargo(d)} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.rojoF, color: C.rojo }}>Cargar a un empleado</button>
                          )}
                          {vista === 'historial' && !modo && puedeAnular(usuario) && reajuste?.id !== d.id && !tieneCargo(d) && (
                            <button onClick={() => { setAbierto(null); setReajuste({ id: d.id, cantidad: String(quedo(d) + (aparecidas[d.id]?.cantidad || 0)), motivo: motivoAparecidas(d) }); setError('') }} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Corregir</button>
                          )}
                        </span>
                      </div>
                      {texto && <p className="text-[12.5px] rounded-xl px-3 py-2" style={{ background: C.fondo, color: C.gris }}>{texto}</p>}
                      {aparecidas[d.id] && <p className="text-[12.5px] rounded-xl px-3 py-2 font-bold" style={{ background: C.ambarF, color: C.ambar }}>
                        Después del conteo se corrigió un despacho: {aparecidas[d.id].cantidad} de las que faltaban {aparecidas[d.id].cantidad === 1 ? 'salió' : 'salieron'} en {aparecidas[d.id].donde}. El faltante real es {faltaAhora(d) - aparecidas[d.id].cantidad}.{vista === 'historial' ? (tieneCargo(d) ? ' Anule el cargo para corregirlo.' : ' Hoy están descontadas dos veces de la bodega.') : ''}
                      </p>}
                      {vista === 'historial' && d.cantidad_corregida != null && d.cantidad_corregida !== d.cantidad_fisica && <p className="text-[12.5px]" style={{ color: C.verde }}>Se corrigió a {d.cantidad_corregida}{d.motivo_ajuste ? ` · ${d.motivo_ajuste}` : ''}</p>}
                      {vista === 'historial' && d.motivo_rechazo && <p className="text-[12.5px]" style={{ color: C.gris }}>Motivo: {d.motivo_rechazo}</p>}
                      {reajuste?.id === d.id && (() => {
                        const real = parseFloat(reajuste.cantidad)
                        const mueve = isNaN(real) ? 0 : real - quedo(d)
                        return (
                          <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
                            <p className="text-[12.5px]" style={{ color: C.gris }}>Quedó en {quedo(d)}{d.estado === 'rechazado' ? ' (rechazado)' : ''}. Escriba la cantidad que realmente había en bodega ese día.</p>
                            <div className="flex flex-wrap gap-1.5">
                              {[...new Set([d.cantidad_sistema, d.cantidad_fisica])].map(v => (
                                <button key={v} onClick={() => setReajuste(r => ({ ...r, cantidad: String(v) }))} className="px-3 min-h-[36px] rounded-full text-[13px] font-bold border"
                                  style={parseFloat(reajuste.cantidad) === v ? { background: C.tinta, color: '#fff', borderColor: C.tinta } : { background: '#fff', borderColor: C.linea }}>{v === d.cantidad_sistema ? `Lo esperado (${v})` : `Lo contado (${v})`}</button>
                              ))}
                            </div>
                            <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Cantidad real
                              <input type="number" min="0" step="any" value={reajuste.cantidad} onChange={e => setReajuste(r => ({ ...r, cantidad: e.target.value }))} className={campo + ' font-bold mt-1'} style={{ borderColor: C.linea }} />
                            </label>
                            <input value={reajuste.motivo} onChange={e => setReajuste(r => ({ ...r, motivo: e.target.value }))} placeholder="Motivo de la corrección (obligatorio)" className={campo} style={{ borderColor: C.linea }} />
                            {mueve !== 0 && <p className="text-[12.5px] font-bold" style={{ color: C.tinta }}>{mueve > 0 ? 'Entran' : 'Salen'} {Math.abs(mueve)} del inventario{costo(d.sku, d) ? ` · ${$(Math.abs(mueve) * costo(d.sku, d))}` : ''}</p>}
                            <div className="flex gap-2">
                              <button onClick={() => setReajuste(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
                              <button onClick={() => confirmarReajuste(d)} disabled={procesando === d.id} className="flex-1 min-h-[42px] rounded-xl font-bold text-white disabled:opacity-50" style={{ background: C.tinta }}>{procesando === d.id ? 'Guardando…' : 'Guardar corrección'}</button>
                            </div>
                          </div>
                        )
                      })()}
                      {modo === 'corregir' && (
                        <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
                          <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Cantidad real que queda en bodega
                            <input type="number" min="0" value={cantidadCorregida} onChange={e => setCantidadCorregida(e.target.value)} className={campo + ' font-bold mt-1'} style={{ borderColor: C.linea }} />
                          </label>
                          <input value={nota} onChange={e => setNota(e.target.value)} placeholder={parseFloat(cantidadCorregida) !== d.cantidad_fisica ? 'Por qué se corrige (obligatorio)' : 'Nota (opcional)'} className={campo} style={{ borderColor: C.linea }} />
                          <div className="flex gap-2">
                            <button onClick={() => setAbierto(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
                            <button onClick={() => confirmarCorreccion(d)} disabled={procesando === d.id} className="flex-1 min-h-[42px] rounded-xl font-bold disabled:opacity-50" style={{ background: C.verdeF, color: C.verde }}>{procesando === d.id ? 'Guardando…' : 'Aprobar con esta cantidad'}</button>
                          </div>
                        </div>
                      )}
                      {modo === 'cargar' && (() => {
                        const cant = parseFloat(cargo.cantidad) || 0
                        const apar = parseFloat(cargo.aparecieron) || 0
                        const queda = faltaAhora(d) - apar
                        const pideMotivo = cargo.conAparecidas || d.estado === 'aprobado'
                        const quien = empleados.find(e => e.id === cargo.empleadoId)
                        return (
                          <div className="rounded-2xl p-3 flex flex-col gap-2.5" style={{ background: C.fondo }}>
                            <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>A quién se le carga</span>
                            <div className="flex flex-wrap gap-1.5">
                              {empleados.map(e => (
                                <button key={e.id} onClick={() => setCargo(c => ({ ...c, empleadoId: e.id }))} className="px-3 min-h-[36px] rounded-full text-[13px] font-bold border"
                                  style={cargo.empleadoId === e.id ? { background: C.tinta, color: '#fff', borderColor: C.tinta } : { background: '#fff', borderColor: C.linea }}>{corto(e)}</button>
                              ))}
                            </div>
                            <button type="button" aria-pressed={cargo.conAparecidas} onClick={() => alternarAparecidas(d)} className="self-start px-3 min-h-[36px] rounded-full text-[13px] font-bold border"
                              style={cargo.conAparecidas ? { background: C.tinta, color: '#fff', borderColor: C.tinta } : { background: '#fff', borderColor: C.linea }}>Aparecieron unidades</button>
                            <div className={`grid grid-cols-2 gap-2 items-end ${cargo.conAparecidas ? 'sm:grid-cols-3' : ''}`}>
                              {cargo.conAparecidas && <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Aparecieron (de {faltaAhora(d)})
                                <input type="number" min="0" max={faltaAhora(d)} step="any" value={cargo.aparecieron} placeholder="0" onChange={e => { const v = e.target.value; setCargo(c => ({ ...c, aparecieron: v, cantidad: String(Math.max(faltaAhora(d) - (parseFloat(v) || 0), 0)) })) }} className={campo + ' font-bold mt-1'} style={{ borderColor: C.linea }} />
                              </label>}
                              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Unidades a cargar (de {Math.max(queda, 0)})
                                <input type="number" min="0" max={Math.max(queda, 0)} step="any" value={cargo.cantidad} onChange={e => setCargo(c => ({ ...c, cantidad: e.target.value }))} className={campo + ' font-bold mt-1'} style={{ borderColor: C.linea }} />
                              </label>
                              <div className="flex flex-col pb-1">
                                <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Al costo ({$(costo(d.sku, d))} c/u)</span>
                                <span className="font-extrabold text-[20px] tabular-nums" style={titulo}>{$(cant * costo(d.sku, d))}</span>
                              </div>
                            </div>
                            {pideMotivo && <input value={cargo.motivo} onChange={e => setCargo(c => ({ ...c, motivo: e.target.value }))} placeholder={cargo.conAparecidas ? 'Dónde aparecieron (obligatorio)' : 'Motivo del cargo (obligatorio)'} className={campo} style={{ borderColor: C.linea }} />}
                            {apar > 0 && queda > 0 && <p className="text-[12.5px]" style={{ color: C.gris }}>{d.estado === 'aprobado' ? `Las ${apar} que aparecieron vuelven al inventario.` : `Las ${apar} que aparecieron no se descuentan en este ajuste.`}</p>}
                            {cant > 0 && cant < queda && <p className="text-[12.5px]" style={{ color: C.gris }}>Las otras {queda - cant} quedan como pérdida de la empresa.</p>}
                            <div className="flex gap-2">
                              <button onClick={() => setAbierto(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
                              <button onClick={() => confirmarCargo(d)} disabled={procesando === d.id || !quien} className="flex-1 min-h-[42px] rounded-xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{procesando === d.id ? 'Guardando…' : `${d.estado === 'aprobado' ? 'Cargar' : 'Aprobar y cargar'}${quien ? ` a ${corto(quien)}` : ''}`}</button>
                            </div>
                          </div>
                        )
                      })()}
                      {vista === 'historial' && (cargos[d.id] || []).map(c => (
                        <div key={c.id} className="flex flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                            {pill(c.estado === 'anulado' ? 'Cargo anulado' : `Cargado a ${c.empleados ? corto(c.empleados) : 'empleado'} · ${$(c.valor)}`, c.estado === 'anulado' ? C.gris : C.rojo, c.estado === 'anulado' ? C.suave : C.rojoF)}
                            <span style={{ color: C.gris }}>{c.estado === 'cargado' ? 'Se descuenta en la próxima nómina' : c.estado === 'descontado' ? 'Descontado en nómina' : c.motivo_anulacion}</span>
                            {c.estado === 'cargado' && puedeAnular(usuario) && anulando?.id !== c.id && <button onClick={() => setAnulando({ id: c.id, motivo: '' })} className="font-bold underline" style={{ color: C.gris }}>Anular cargo</button>}
                          </div>
                          {anulando?.id === c.id && (
                            <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
                              <input value={anulando.motivo} onChange={e => setAnulando(a => ({ ...a, motivo: e.target.value }))} placeholder="Por qué se anula (obligatorio)" className={campo} style={{ borderColor: C.linea }} />
                              <p className="text-[12.5px]" style={{ color: C.gris }}>El inventario queda ajustado; el faltante pasa a ser pérdida de la empresa.</p>
                              <div className="flex gap-2">
                                <button onClick={() => setAnulando(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
                                <button onClick={anularCargo} disabled={procesando === c.id} className="flex-1 min-h-[42px] rounded-xl font-bold disabled:opacity-50" style={{ background: C.rojoF, color: C.rojo }}>{procesando === c.id ? 'Anulando…' : 'Anular cargo'}</button>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {modo === 'rechazar' && (
                        <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
                          <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Motivo del rechazo (opcional)" className={campo} style={{ borderColor: C.linea }} />
                          <div className="flex gap-2">
                            <button onClick={() => setAbierto(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
                            <button onClick={() => confirmarRechazo(d)} disabled={procesando === d.id} className="flex-1 min-h-[42px] rounded-xl font-bold disabled:opacity-50" style={{ background: C.suave }}>{procesando === d.id ? 'Guardando…' : 'Rechazar diferencia'}</button>
                          </div>
                        </div>
                      )}
                      <button onClick={() => abrirHistorial(d)} className="self-start text-[12.5px] font-bold underline" style={{ color: C.gris }}>{verHistorial === d.id ? 'Ocultar historial' : 'Ver historial'}</button>
                      {verHistorial === d.id && (auditPor[d.id] || []).map(a => (
                        <p key={a.id} className="text-[12px]" style={{ color: C.gris }}>{new Date(a.created_at).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · {a.usuario} · {a.accion}{a.detalle ? ` · ${a.detalle}` : ''}</p>
                      ))}
                    </div>
                  )
                })}
              </section>
            ))}
      </div>
    </div>
  )
}
