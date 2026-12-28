'use client'
import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { puedeVerModulo } from '@/lib/permisos'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { PageHeader } from '@/components/ui'
import { paginado } from '@/lib/paginar'
import { cargarSalidasDelMes } from '@/lib/salidas'
import { arqueoAlDia } from '../financiero/Arqueo'
import { C, $, Pestanas, Pill } from '../gastos/ui'
import Gastos from '../gastos/Gastos'
import { useDestino } from '@/lib/destino'
import Hoja from './Hoja'
import Cierre from './Cierre'

// Caja: donde vive la plata de la empresa. Cada cuenta (efectivo o banco) con
// su saldo, su hoja del día y su arqueo; los gastos y el cierre de mes.
// Finanzas queda para el análisis.
const leer = (k, d) => { try { return sessionStorage.getItem('caja.' + k) || d } catch { return d } }
const guardar = (k, v) => { try { sessionStorage.setItem('caja.' + k, v) } catch { /* sin almacenamiento */ } }

export default function Caja() {
  const router = useRouter()
  const hoy = obtenerFechaActual()
  const [usuario, setUsuario] = useState(null)
  const [tab, setTab] = useState(() => { const t = leer('tab', 'efectivo'); return t === 'cuentas' ? 'efectivo' : t })
  const [cuentaId, setCuentaId] = useState(() => leer('cuenta', ''))
  const [fecha, setFecha] = useState(hoy)
  const [datos, setDatos] = useState(null)
  const [gastoCuenta, setGastoCuenta] = useState(null)

  useEffect(() => {
    const u = JSON.parse(localStorage.getItem('maissy_usuario') || 'null')
    if (!u) { router.push('/entrar'); return }
    if (!puedeVerModulo(u, 'caja', ['admin', 'auxiliar']) && !puedeVerModulo(u, 'gastos', ['admin', 'auxiliar'])) { router.push('/despacho'); return }
    setUsuario(u)
  }, [router])

  const cargar = useCallback(async () => {
    const id = getEmpresaId()
    const [{ data: cuentas }, { data: movs }, { data: arqueos }, { data: empleados }, { data: proveedores }, { data: facturas }, { data: empresas }] = await Promise.all([
      supabase.from('cuentas').select('id, nombre, tipo, saldo_inicial, banco, responsable_empleado_id').eq('empresa_id', id).eq('estado', true).order('tipo').order('nombre'),
      paginado(() => supabase.from('movimientos_tesoreria').select('id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, created_at').eq('empresa_id', id)),
      paginado(() => supabase.from('arqueos').select('*').eq('empresa_id', id).order('fecha', { ascending: false }).order('created_at', { ascending: false })),
      supabase.from('empleados').select('id, nombre, empresa_id, activo').eq('empresa_id', id).order('nombre'),
      supabase.from('proveedores').select('id, nombre, empresa_grupo_id, estado').eq('empresa_id', id).order('nombre'),
      supabase.from('facturas_proveedores').select('proveedor_id, total_pendiente').eq('empresa_id', id).eq('estado', 'pendiente'),
      supabase.from('empresas').select('id, nombre, modelos'),
    ])
    const [salidas, { data: cats }, { data: vehiculos }] = await Promise.all([
      cargarSalidasDelMes(obtenerFechaActual(), id).catch(() => null),
      supabase.from('categorias_gasto').select('id, nombre, tipo_costo, estado, de_vehiculo').eq('empresa_id', id).eq('tipo', 'admin').order('nombre'),
      supabase.from('vehiculos').select('id, placa, marca, ruta_id, estado').eq('empresa_id', id).order('placa'),
    ])
    const saldoProv = {}
    ;(facturas || []).forEach(f => { saldoProv[f.proveedor_id] = (saldoProv[f.proveedor_id] || 0) + Number(f.total_pendiente || 0) })
    const lista = (cuentas || []).map(c => {
      const propios = (movs || []).filter(m => m.cuenta_id === c.id)
      const saldo = Number(c.saldo_inicial || 0) + propios.reduce((s, m) => s + (m.tipo === 'entrada' ? 1 : -1) * Number(m.monto || 0), 0)
      const ultimoArqueo = (arqueos || []).find(a => a.cuenta_id === c.id) || null
      return { ...c, saldo, movs: propios, ultimoArqueo }
    })
    setDatos({
      cuentas: lista, arqueos: arqueos || [], empleados: (empleados || []).map(e => ({ ...e })),
      proveedores: (proveedores || []).filter(p => p.estado !== false).map(p => ({ ...p, saldo: saldoProv[p.id] || 0 })),
      empresas: empresas || [], salidas, cats: cats || [], vehiculos: (vehiculos || []).filter(v => v.estado !== 'inactivo' && v.estado !== false),
      produce: ((empresas || []).find(e => e.id === id)?.modelos || []).includes('produccion'),
    })
  }, [])
  useEffect(() => { if (usuario) cargar() }, [usuario, cargar])

  const cambiarTab = (t) => { setTab(t); guardar('tab', t) }
  const escoger = (id) => { setCuentaId(id); guardar('cuenta', id) }
  // El aviso de arqueo abre la cuenta que lo necesita.
  useDestino('cuenta', (id) => { const c = datos.cuentas.find(x => x.id === id); if (c) { cambiarTab(c.tipo === 'efectivo' ? 'efectivo' : 'bancos'); escoger(id) } }, !!datos)

  if (!usuario) return null
  // Efectivo y bancos van en pestañas aparte: el efectivo se cuenta billete
  // por billete a diario; el banco se compara con su saldo cada semana.
  const enBancos = tab === 'bancos'
  const todas = datos?.cuentas || []
  const cuentas = todas.filter(c => (c.tipo === 'efectivo') !== enBancos)
  const sel = cuentas.find(c => c.id === cuentaId) || cuentas[0]
  const alDia = (c) => arqueoAlDia(c, c.ultimoArqueo, hoy)
  const sinArqueo = cuentas.filter(c => !alDia(c))
  const total = cuentas.reduce((s, c) => s + c.saldo, 0)
  const entraHoy = cuentas.reduce((s, c) => s + c.movs.filter(m => m.fecha === hoy && m.tipo === 'entrada').reduce((a, m) => a + Number(m.monto || 0), 0), 0)
  const saleHoy = cuentas.reduce((s, c) => s + c.movs.filter(m => m.fecha === hoy && m.tipo !== 'entrada').reduce((a, m) => a + Number(m.monto || 0), 0), 0)
  const verCuentas = tab === 'efectivo' || tab === 'bancos'

  return (
    <div style={{ background: C.fondo, color: C.tinta }} className="min-h-screen">
      <PageHeader buscar="Caja" title="Caja" />
      <div className="p-4 max-w-6xl mx-auto flex flex-col gap-4">
        <Pestanas opciones={[['efectivo', 'Efectivo'], ['bancos', 'Bancos'], ['gastos', 'Gastos'], ['cierre', 'Cierre de mes']]} valor={tab} onCambio={cambiarTab} />

        {verCuentas && !datos && <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>}
        {verCuentas && datos && (
          <>
            <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4">
              <Resumen rotulo={enBancos ? 'Total en bancos' : 'Total en efectivo'} valor={$(total)} nota={`${cuentas.length} ${cuentas.length === 1 ? 'cuenta' : 'cuentas'}`} />
              <Resumen rotulo="Entró hoy" valor={(entraHoy ? '+' : '') + $(entraHoy)} />
              <Resumen rotulo="Salió hoy" valor={(saleHoy ? '−' : '') + $(saleHoy)} />
              <Resumen rotulo={enBancos ? 'Sin arqueo esta semana' : 'Sin arqueo hoy'} valor={sinArqueo.length} rojo={sinArqueo.length > 0} nota={sinArqueo.length ? sinArqueo.map(c => c.nombre).slice(0, 3).join(', ') + (sinArqueo.length > 3 ? '…' : '') : 'Todas al día'} />
            </div>

            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 230px), 1fr))' }} role="radiogroup" aria-label="Cuenta">
              {cuentas.map(c => {
                const activa = sel?.id === c.id
                const deHoy = c.movs.filter(m => m.fecha === hoy)
                const entra = deHoy.filter(m => m.tipo === 'entrada').reduce((s, m) => s + Number(m.monto || 0), 0)
                const sale = deHoy.filter(m => m.tipo !== 'entrada').reduce((s, m) => s + Number(m.monto || 0), 0)
                const dias = c.ultimoArqueo ? Math.round((new Date(hoy + 'T12:00:00') - new Date(c.ultimoArqueo.fecha + 'T12:00:00')) / 864e5) : null
                const estado = c.ultimoArqueo?.decision === 'revision' ? ['ambar', `En revisión: ${c.ultimoArqueo.diferencia < 0 ? 'faltan' : 'sobran'} ${$(Math.abs(c.ultimoArqueo.diferencia))}`] : alDia(c) ? ['verde', c.tipo === 'efectivo' ? 'Arqueada hoy' : 'Arqueada esta semana']
                  : dias == null ? ['rojo', 'Sin arqueos'] : dias > (c.tipo === 'efectivo' ? 1 : 7) ? ['rojo', `Sin arqueo hace ${dias} días`] : ['ambar', 'Arqueo pendiente']
                return (
                  <button key={c.id} type="button" role="radio" aria-checked={activa} onClick={() => { escoger(c.id); setTimeout(() => document.getElementById('hoja-cuenta')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60) }} data-fila
                    className="bg-white rounded-[18px] p-3.5 text-left flex flex-col gap-2 min-w-0 transition-shadow"
                    style={activa ? { boxShadow: `inset 0 0 0 2px ${C.tinta}` } : undefined}>
                    <span className="flex justify-between items-start gap-2">
                      <b className="text-[15px] leading-tight min-w-0 break-words">{c.nombre}</b>
                      {c.banco && <span className="text-[11.5px] font-bold uppercase tracking-wide shrink-0" style={{ color: C.gris }}>{c.banco}</span>}
                    </span>
                    <b className="text-[24px] leading-none tabular-nums" style={{ fontFamily: 'var(--font-titulo), Georgia, serif', color: c.saldo < 0 ? C.rojo : C.tinta }}>{$(c.saldo)}</b>
                    <span className="grid grid-cols-2 gap-2 text-[12.5px] tabular-nums pt-2" style={{ borderTop: `1px solid ${C.linea}` }}>
                      <span className="flex flex-col"><span style={{ color: C.gris }}>Entró hoy</span><b>{entra ? '+' + $(entra) : '—'}</b></span>
                      <span className="flex flex-col"><span style={{ color: C.gris }}>Salió hoy</span><b>{sale ? '−' + $(sale) : '—'}</b></span>
                    </span>
                    <span><Pill tono={estado[0]}>{estado[1]}</Pill></span>
                  </button>
                )
              })}
            </div>

            {sel && <Hoja cuenta={sel} datos={datos} fecha={fecha} setFecha={setFecha} usuario={usuario} onCambio={cargar}
              onGasto={() => { setGastoCuenta({ id: sel.id, fecha }); cambiarTab('gastos') }} />}
          </>
        )}

        {tab === 'gastos' && <Gastos key={gastoCuenta ? gastoCuenta.id + gastoCuenta.fecha : 'g'} embebido cuentaInicial={gastoCuenta?.id || ''} fechaInicial={gastoCuenta?.fecha || ''} />}
        {tab === 'cierre' && <Cierre usuario={usuario} onIrACuenta={(id, f) => { escoger(id); setFecha(f); cambiarTab(todas.find(c => c.id === id)?.tipo === 'efectivo' ? 'efectivo' : 'bancos') }} />}
      </div>
    </div>
  )
}

const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : ''

function Resumen({ rotulo, valor, nota, rojo }) {
  return (
    <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-1 min-w-0">
      <span className="text-[13px] font-bold" style={{ color: C.gris }}>{rotulo}</span>
      <b className="text-[24px] tabular-nums leading-tight" style={{ fontFamily: 'var(--font-titulo), Georgia, serif', color: rojo ? C.rojo : C.tinta }}>{valor}</b>
      {nota && <span className="text-[13px] truncate" style={{ color: C.gris }}>{nota}</span>}
    </div>
  )
}
