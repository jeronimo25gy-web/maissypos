'use client'
import { useAtras } from '@/lib/atras'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useDestino } from '@/lib/destino'
import { inicioDelRol } from '@/lib/navegacion'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { generarYCompartirPDF } from '@/lib/compartir'
import { useEmpresas } from '@/lib/empresas-ui'
import { puedeVerModulo } from '@/lib/permisos'
import { crearAlertaAdmin } from '@/lib/alertas-admin'
import { calcularStockPorSku } from '@/lib/inventario-helpers'
import Stepper from '@/components/Stepper'
import CampoFecha from '@/components/CampoFecha'
import { PageHeader } from '@/components/ui'
import InputDinero from '@/components/InputDinero'
import { cargarPorPagar, pendientesPorSaldo } from '@/lib/por-pagar'
import CorregirCompra from './CorregirCompra'
import EstadoCuentaProveedor from './EstadoCuentaProveedor'
import { venceCompra, textoPago } from '@/lib/pago-proveedor'
import CampoPagoProveedor, { valorPago, datosPago, faltaPago } from '@/components/CampoPagoProveedor'
import { paginado } from '../../../lib/paginar'

const DIAS_SEMANA = [
  { id: 1, nombre: 'Lunes' },
  { id: 2, nombre: 'Martes' },
  { id: 3, nombre: 'Miercoles' },
  { id: 4, nombre: 'Jueves' },
  { id: 5, nombre: 'Viernes' },
  { id: 6, nombre: 'Sabado' },
  { id: 0, nombre: 'Domingo' },
]

const FASES_COMPRA = ['Orden', 'Confirmada', 'Pagada']
const esInsumo = (p) => ['materia_prima', 'insumo'].includes(p.tipo)
const indiceEstadoCompra = (estado) => estado === 'pagada' ? 2 : estado === 'confirmada' ? 1 : 0

const hoyBogota = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Bogota' }))

const fechasMismoDiaSemana = (diaObjetivo) => {
  const diffDias = (hoyBogota().getDay() - diaObjetivo + 7) % 7
  const msMasReciente = Date.now() - diffDias * 24 * 60 * 60 * 1000
  return Array.from({ length: 4 }, (_, i) =>
    new Date(msMasReciente - i * 7 * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  )
}

const rangoPeriodo = (periodo, desde, hasta) => {
  const hoy = obtenerFechaActual()
  if (periodo === 'este_mes') return { inicio: hoy.slice(0, 8) + '01', fin: hoy }
  if (periodo === 'fechas') return { inicio: desde || hoy, fin: hasta || hoy }
  const dias = periodo === 'semana' ? 7 : periodo === 'mes' ? 30 : 365
  const inicio = new Date(new Date(hoy + 'T12:00:00').getTime() - dias * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  return { inicio, fin: hoy }
}

export default function Compras() {
  const [usuario, setUsuario] = useState(null)
  const [proveedores, setProveedores] = useState([])
  const [proveedorSel, setProveedorSel] = useState(null)
  const [productos, setProductos] = useState([])
  const [cantidades, setCantidades] = useState({})
  const [preciosCompra, setPreciosCompra] = useState({})
  const [guardando, setGuardando] = useState(false)
  const [guardado, setGuardado] = useState(false)
  const [vista, setVista] = useState('compra')
  const [sugeridos, setSugeridos] = useState([])
  const [basesManuales, setBasesManuales] = useState({})
  const [cargandoSugerido, setCargandoSugerido] = useState(false)
  const [diaSemana, setDiaSemana] = useState(() => hoyBogota().getDay())
  const [cantidadesEditadas, setCantidadesEditadas] = useState({})
  const [expandidoSku, setExpandidoSku] = useState(null)
  const [textoExportado, setTextoExportado] = useState('')
  const [copiado, setCopiado] = useState(false)
  const [cuentasPorPagar, setCuentasPorPagar] = useState([])
  const [aFavor, setAFavor] = useState([])
  const [cargandoCuentas, setCargandoCuentas] = useState(false)
  const [pagando, setPagando] = useState(null)
  const [pagandoConCuenta, setPagandoConCuenta] = useState(null)
  const [cuentaPagoId, setCuentaPagoId] = useState('')
  const [cuentas, setCuentas] = useState([])
  const [estadoCuenta, setEstadoCuenta] = useState(null) // { id, nombre }
  const [cxpDetalle, setCxpDetalle] = useState({})
  const [cxpDescuentos, setCxpDescuentos] = useState({})
  const [cxpAbonos, setCxpAbonos] = useState({})
  // Al pagar se escogen las compras que cubre el pago (y los descuentos por
  // cambios que se le restan): solo esas quedan pagadas.
  const [selPago, setSelPago] = useState({ compras: {}, descuentos: {} })
  const [valorAbono, setValorAbono] = useState('')
  const [notaAbono, setNotaAbono] = useState('')

  // --- nuevo: estado de pago + stepper borrador/confirmada/pagada ---
  const [estadoPago, setEstadoPago] = useState('cuenta_por_pagar')
  const [cuentaCompraId, setCuentaCompraId] = useState('')
  const [compraEditId, setCompraEditId] = useState(null)
  const [estadoPrevioCompra, setEstadoPrevioCompra] = useState(null)
  // Orden abierta al recibir: qué productos ya se revisaron y llegaron. Se guarda
  // en el equipo, por orden, mientras se confirma la compra.
  const [llego, setLlego] = useState({})
  const [corrigiendoCompra, setCorrigiendoCompra] = useState(null) // compra que Gerencia está corrigiendo
  const claveLlego = (id) => `maissy_orden_llego_${id}`
  const [borradores, setBorradores] = useState([])
  const { actual: empresaActual } = useEmpresas()
  const [diasOrden, setDiasOrden] = useState(() => [new Date(new Date(obtenerFechaActual() + 'T12:00:00').getTime() + 864e5).getDay()])
  const [llenandoOrden, setLlenandoOrden] = useState(false)
  const [avisoOrden, setAvisoOrden] = useState('')
  const [productosNombrePorSku, setProductosNombrePorSku] = useState({})

  // --- nuevo: historial ---
  const [historialProveedor, setHistorialProveedor] = useState('')
  const [historialPeriodo, setHistorialPeriodo] = useState('semana')
  const [historialCompras, setHistorialCompras] = useState([])
  const [cargandoHistorial, setCargandoHistorial] = useState(false)
  const [historialExpandido, setHistorialExpandido] = useState(null)
  const [historialDetalle, setHistorialDetalle] = useState({})
  const [historialDesde, setHistorialDesde] = useState(() => obtenerFechaActual().slice(0, 8) + '01')
  const [historialHasta, setHistorialHasta] = useState(() => obtenerFechaActual())
  const [historialBuscar, setHistorialBuscar] = useState('')
  const [historialEstado, setHistorialEstado] = useState('todas')
  const [historialVista, setHistorialVista] = useState('compras')

  // --- nuevo: por proveedor ---
  const [porProveedorId, setPorProveedorId] = useState('')
  const [porProveedorPeriodo, setPorProveedorPeriodo] = useState('mes')
  const [porProveedorCompras, setPorProveedorCompras] = useState([])
  const [cargandoPorProveedor, setCargandoPorProveedor] = useState(false)

  // --- nuevo: impresion ---
  const [imprimiendo, setImprimiendo] = useState(null)
  const [compartiendo, setCompartiendo] = useState(false)
  const [alertarCambioPrecio, setAlertarCambioPrecio] = useState(true)
  const [modeloProduccion, setModeloProduccion] = useState(false)
  // Por pagar: vencimiento por proveedor (plazo propio o el general) y lo pagado en el mes.
  const [venceInfo, setVenceInfo] = useState({})
  const [pagadoMes, setPagadoMes] = useState({ total: 0, n: 0 })
  const [editandoPlazo, setEditandoPlazo] = useState(null) // { id, frecuencia, dias, dia }
  // Lo que se pago la ultima vez por cada producto de este proveedor.
  const [ultimosPrecios, setUltimosPrecios] = useState({})
  // Sugerido de insumos (Arepas): para cuantos dias se compra.
  const [diasCompra, setDiasCompra] = useState(15)
  const [insumos, setInsumos] = useState([])

  const router = useRouter()

  useDestino('vista', (v) => {
    if (!['cuentas', 'compra', 'sugerido', 'historial'].includes(v)) return
    cambiarProveedor()
    if (v === 'cuentas') irACuentas(); else if (v === 'sugerido') irASugerido(); else setVista(v)
  }, !!usuario)

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (!puedeVerModulo(parsed, 'compras', ['admin', 'auxiliar'])) { router.push('/despacho'); return }
    setUsuario(parsed)
    if (parsed.rol === 'admin') { setVista('cuentas'); cargarCuentasPorPagar() }
    cargarProveedores()
    cargarCuentas()
    cargarBorradores()
    cargarProductosNombres()
    cargarConfigAlerta()
  }, [])

  const cargarConfigAlerta = async () => {
    const { data } = await supabase.from('empresas').select('alertar_cambio_precio_compra, modelos').eq('id', getEmpresaId()).maybeSingle()
    setAlertarCambioPrecio(data?.alertar_cambio_precio_compra ?? true)
    setModeloProduccion((data?.modelos || []).includes('produccion'))
  }

  useEffect(() => {
    if (vista === 'historial') cargarHistorial()
  }, [vista, historialPeriodo, historialProveedor, historialDesde, historialHasta])

  useEffect(() => {
    if (vista === 'porProveedor' && porProveedorId) cargarPorProveedor()
    else if (vista === 'porProveedor') setPorProveedorCompras([])
  }, [vista, porProveedorId, porProveedorPeriodo])

  const cargarCuentas = async () => {
    const { data } = await supabase.from('cuentas').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('tipo').order('nombre')
    if (data) setCuentas(data)
  }

  const cargarProveedores = async () => {
    const { data } = await supabase.from('proveedores').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    if (data) setProveedores(data)
  }

  const cargarProductosNombres = async () => {
    const { data } = await supabase.from('productos').select('sku, nombre').eq('empresa_id', getEmpresaId()).order('nombre')
    const map = {}
    ;(data || []).forEach(p => { map[p.sku] = p.nombre })
    setProductosNombrePorSku(map)
  }

  // Cambios que este proveedor tiene pendientes por reponer. Al registrar la
  // compra se clasifican igual que en Cambios: lo trajo (entra al inventario
  // sin cobrarse), se descuenta de lo que se le debe, o no repone (pérdida).
  const [porReponer, setPorReponer] = useState([])
  const [repuestos, setRepuestos] = useState({}) // novedad id -> 'repuesto' | 'descuento' | 'perdida'
  const cargarPorReponer = async (provId) => {
    setRepuestos({})
    const { data } = await supabase.from('novedades').select('id, sku, cantidad, fecha, motivo')
      .eq('empresa_id', getEmpresaId()).eq('proveedor_id', provId).eq('pendiente_reponer', true).is('repuesto_at', null).order('fecha')
    setPorReponer(data || [])
  }
  const valorCambio = (n) => {
    const p = productos.find(x => x.sku === n.sku)
    const costo = parseFloat(preciosCompra[n.sku]) || Number(p?.costo_compra) || 0
    return Math.round(costo * Number(n.cantidad || 0))
  }
  // Se aplica después de registrar la compra, para que un descuento caiga
  // sobre la cuenta por pagar que ya incluye esta compra.
  const aplicarRepuestos = async () => {
    const empresaId = getEmpresaId()
    const fallos = []
    for (const n of porReponer.filter(x => repuestos[x.id])) {
      const accion = repuestos[n.id]
      const nombre = productos.find(x => x.sku === n.sku)?.nombre || n.sku
      if (accion === 'repuesto') {
        // Repuesto: queda resuelto como mano a mano y sale de Cambios por revisar.
        const { error } = await supabase.from('novedades').update({ repuesto_at: new Date().toISOString(), repuesto_por: usuario?.nombre || null, tipo: 'mano_a_mano', revisado: true })
          .eq('id', n.id).eq('empresa_id', empresaId).is('repuesto_at', null)
        if (error) { fallos.push(`${nombre}: ${error.message}`); continue }
        const { error: errMov } = await supabase.from('inventario_mov').insert({ empresa_id: empresaId, sku: n.sku, cantidad: n.cantidad, fecha: obtenerFechaActual(), tipo_movimiento: 'entrada', referencia: 'Cambio - repuesto por proveedor' })
        if (errMov) fallos.push(`${nombre}: quedó repuesto, pero no entró al inventario`)
        continue
      }
      const valor = valorCambio(n)
      const { error } = await supabase.from('novedades')
        .update({ tipo: accion === 'descuento' ? 'descuenta_proveedor' : 'perdida_negocio', pendiente_reponer: false, valor, revisado: true, ...(accion === 'perdida' ? { proveedor_id: null } : {}) })
        .eq('id', n.id).eq('empresa_id', empresaId).is('repuesto_at', null)
      if (error) { fallos.push(`${nombre}: ${error.message}`); continue }
      if (accion === 'descuento') {
        const { data: factura } = await supabase.from('facturas_proveedores').select('id, total_pendiente')
          .eq('proveedor_id', proveedorSel.id).eq('empresa_id', empresaId).eq('estado', 'pendiente').maybeSingle()
        const saldo = Number(factura?.total_pendiente || 0)
        if (factura) {
          // Si el descuento es mayor que lo que se le debe, lo demás queda a favor.
          const { error: errF } = await supabase.from('facturas_proveedores').update({ total_pendiente: saldo - valor, updated_at: new Date().toISOString() }).eq('id', factura.id)
          if (errF) fallos.push(`${nombre}: no se pudo descontar del saldo`)
        }
      } else {
        const { error: errG } = await supabase.from('gastos_admin').insert({
          empresa_id: empresaId, fecha: obtenerFechaActual(), categoria: 'Pérdida por calidad',
          descripcion: `${nombre} (${n.sku}) x${n.cantidad} - ${proveedorSel.nombre} no repuso${n.motivo ? ' - ' + n.motivo : ''}`,
          valor, registrado_por: usuario?.nombre || null,
        })
        if (errG) fallos.push(`${nombre}: quedó como pérdida, pero no se registró el gasto`)
      }
    }
    if (fallos.length) alert('Cambios por reponer con novedad:\n' + fallos.join('\n'))
  }

  // Proveedores cuya compra de hoy ya se recibió (confirmada o pagada).
  const [llegaronHoy, setLlegaronHoy] = useState([]) // [{ proveedorId, nombre, total }]
  const cargarBorradores = async () => {
    const [{ data }, { data: hoyRecibidas }] = await Promise.all([
      paginado(() => supabase.from('compras_encab').select('*, proveedores(nombre)').eq('estado', 'borrador').eq('empresa_id', getEmpresaId()).order('updated_at', { ascending: false })),
      supabase.from('compras_encab').select('proveedor_id, total, proveedores(nombre)').in('estado', ['confirmada', 'pagada']).eq('fecha', obtenerFechaActual()).eq('empresa_id', getEmpresaId()),
    ])
    if (data) setBorradores(data)
    const porProv = {}
    ;(hoyRecibidas || []).forEach(c => {
      const g = (porProv[c.proveedor_id] = porProv[c.proveedor_id] || { proveedorId: c.proveedor_id, nombre: c.proveedores?.nombre || 'Proveedor', total: 0 })
      g.total += Number(c.total || 0)
    })
    setLlegaronHoy(Object.values(porProv).sort((a, b) => a.nombre.localeCompare(b.nombre)))
  }

  const cargarBorrador = async (id) => {
    const { data: encab } = await supabase.from('compras_encab').select('*').eq('id', id).single()
    if (!encab) return
    const prov = proveedores.find(p => p.id === encab.proveedor_id)
    if (!prov) { alert('El proveedor de este borrador ya no esta activo'); return }
    setGuardado(false)
    setProveedorSel(prov)
    cargarUltimosPrecios(prov.id, encab.id)
    cargarPorReponer(prov.id)
    setCompraEditId(encab.id)
    setEstadoPrevioCompra(encab.estado)
    try { setLlego(JSON.parse(localStorage.getItem(claveLlego(encab.id)) || '{}')) } catch { setLlego({}) }
    setEstadoPago(encab.estado_pago || 'cuenta_por_pagar')
    setCuentaCompraId(encab.cuenta_pago_id || '')
    const { data: prods } = await supabase.from('productos').select('*').eq('proveedor_id', prov.id).eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    const { data: detalle } = await supabase.from('compras').select('sku, cantidad, precio_unitario').eq('compra_id', encab.id)
    const cantidadesPrefill = {}
    const preciosPrefill = {}
    ;(prods || []).forEach(p => { cantidadesPrefill[p.sku] = ''; preciosPrefill[p.sku] = String(p.costo_compra || 0) })
    ;(detalle || []).forEach(d => {
      cantidadesPrefill[d.sku] = String(d.cantidad)
      preciosPrefill[d.sku] = String(d.precio_unitario || 0)
    })
    setProductos(prods || [])
    setCantidades(cantidadesPrefill)
    setPreciosCompra(preciosPrefill)
  }

  const irASugerido = () => {
    setVista('sugerido')
    setTextoExportado('')
    setCopiado(false)
    cargarSugeridos(diaSemana)
  }

  const cambiarDiaSugerido = (dia) => {
    setDiaSemana(dia)
    cargarSugeridos(dia)
  }

  const cargarSugeridos = async (dia) => {
    setCargandoSugerido(true)
    setExpandidoSku(null)
    const fechasComparables = fechasMismoDiaSemana(dia)

    const { data: todosProductos } = await supabase.from('productos').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    const { data: conteos } = await paginado(() => supabase
      .from('conteo_fisico')
      .select('sku, fecha, cantidad_fisica, created_at')
      .eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: false })
      .order('created_at', { ascending: false }))
    const { data: ventas } = await supabase
      .from('liquidaciones')
      .select('sku, vendido_neto, fecha, despacho_id')
      .eq('empresa_id', getEmpresaId())
      .in('fecha', fechasComparables)
    const despachoIds = [...new Set((ventas || []).map(v => v.despacho_id))]
    const { data: despachos } = despachoIds.length > 0
      ? await supabase.from('despachos_encab').select('id, rutas(nombre)').in('id', despachoIds)
      : { data: [] }
    const rutaPorDespacho = {}
    ;(despachos || []).forEach(d => { rutaPorDespacho[d.id] = d.rutas?.nombre || 'Sin ruta' })

    if (todosProductos) {
      const stockPorSku = {}
      ;(conteos || []).forEach(c => {
        if (!(c.sku in stockPorSku)) stockPorSku[c.sku] = c.cantidad_fisica
      })
      const ventasPorSku = {}
      const ventasPorSkuYRuta = {}
      ;(ventas || []).forEach(v => {
        ventasPorSku[v.sku] = (ventasPorSku[v.sku] || 0) + (v.vendido_neto || 0)
        const ruta = rutaPorDespacho[v.despacho_id] || 'Sin ruta'
        if (!ventasPorSkuYRuta[v.sku]) ventasPorSkuYRuta[v.sku] = {}
        ventasPorSkuYRuta[v.sku][ruta] = (ventasPorSkuYRuta[v.sku][ruta] || 0) + (v.vendido_neto || 0)
      })

      const calculados = todosProductos.map(p => {
        const stockActual = stockPorSku[p.sku] ?? 0
        const promedioVentas = Math.ceil((ventasPorSku[p.sku] || 0) / 4)
        const cantidadSugerida = Math.max(0, Math.ceil((p.stock_minimo || 0) - stockActual + promedioVentas * (p.dias_cobertura || 0)))
        const ventasPorRuta = Object.entries(ventasPorSkuYRuta[p.sku] || {}).sort((a, b) => b[1] - a[1])
        return { ...p, stockActual, promedioVentas, cantidadSugerida, ventasPorRuta }
      }).filter(p => !esInsumo(p) && p.tipo !== 'terminado' && (p.cantidadSugerida > 0 || (p.cantidad_sugerida_manual || 0) > 0))

      setSugeridos(calculados)
      // Insumos (materia prima): se compran para varios dias. Lo que se gasta
      // sale de la produccion de las ultimas 4 semanas (cochadas y formulas).
      const mps = todosProductos.filter(esInsumo)
      if (mps.length) {
        const desde = new Date(new Date(obtenerFechaActual() + 'T12:00:00').getTime() - 28 * 864e5).toLocaleDateString('en-CA')
        const [stock, { data: salidas }] = await Promise.all([
          calcularStockPorSku({ empresaId: getEmpresaId() }),
          supabase.from('inventario_mov').select('sku, cantidad, referencia').eq('tipo_movimiento', 'salida').in('sku', mps.map(p => p.sku)).gte('fecha', desde).eq('empresa_id', getEmpresaId()),
        ])
        const gastado = {}
        // Planta: lo que gastan las cochadas y la producción. Distribuidora: las bolsas que salen con cada despacho.
        ;(salidas || []).filter(m => /^(Cochada|Producci|Bolsas de reparto)/.test(m.referencia || '')).forEach(m => { gastado[m.sku] = (gastado[m.sku] || 0) + Number(m.cantidad || 0) })
        // 24 dias de trabajo en 4 semanas (sin domingos).
        setInsumos(mps.map(p => ({ ...p, hay: Math.max(0, stock[p.sku]?.stockActual || 0), alDia: (gastado[p.sku] || 0) / 24 })))
      } else setInsumos([])
      const editables = {}
      const bases = {}
      calculados.forEach(p => {
        editables[p.sku] = String(p.cantidadSugerida)
        bases[p.sku] = p.cantidad_sugerida_manual != null ? String(p.cantidad_sugerida_manual) : ''
      })
      setCantidadesEditadas(editables)
      setBasesManuales(bases)
    }
    setCargandoSugerido(false)
  }

  const guardarBaseManual = async (productoId, valor) => {
    const numero = valor === '' ? null : parseFloat(valor)
    await supabase.from('productos').update({ cantidad_sugerida_manual: numero }).eq('id', productoId).eq('empresa_id', getEmpresaId())
  }

  const irACuentas = () => {
    setVista('cuentas')
    cargarCuentasPorPagar()
  }

  const cargarCuentasPorPagar = async () => {
    setCargandoCuentas(true)
    const { data } = await supabase
      .from('facturas_proveedores')
      .select('*, proveedores(nombre)')
      .eq('estado', 'pendiente')
      .eq('empresa_id', getEmpresaId())
      .order('updated_at', { ascending: false })
    if (data) {
      const lista = data
        .filter(f => (f.total_pendiente || 0) > 0)
        .map(f => ({ proveedorId: f.proveedor_id, nombre: f.proveedores?.nombre || 'Sin proveedor', total: f.total_pendiente || 0 }))
        .sort((a, b) => b.total - a.total)
      setCuentasPorPagar(lista)
      // Proveedores con saldo a favor de la empresa (se pagó o se cruzó de más).
      setAFavor(data.filter(f => Number(f.total_pendiente || 0) < -0.5).map(f => ({ proveedorId: f.proveedor_id, nombre: f.proveedores?.nombre || 'Proveedor', total: -Number(f.total_pendiente) })))
    }
    const hoy = obtenerFechaActual()
    const [deudas, { data: abonosMes }] = await Promise.all([
      cargarPorPagar([getEmpresaId()], hoy).catch(() => []),
      supabase.from('abonos_proveedores').select('valor').gte('fecha', hoy.slice(0, 7) + '-01').lte('fecha', hoy).eq('empresa_id', getEmpresaId()),
    ])
    setVenceInfo(Object.fromEntries(deudas.map(d => [d.proveedor_id, d])))
    setPagadoMes({ total: (abonosMes || []).reduce((s, a) => s + Number(a.valor || 0), 0), n: (abonosMes || []).length })
    setCargandoCuentas(false)
  }

  const cargarDetalleCxp = async (proveedorId, forzar = false) => {
    if (forzar || !cxpDetalle[proveedorId]) {
      const { data: encabezados } = await paginado(() => supabase.from('compras_encab').select('id, fecha, total')
        .eq('proveedor_id', proveedorId).eq('estado', 'confirmada').eq('empresa_id', getEmpresaId())
        .order('fecha', { ascending: false }))
      const compraIds = (encabezados || []).map(e => e.id)
      let items = []
      if (compraIds.length > 0) {
        const { data } = await supabase.from('compras').select('compra_id, sku, cantidad, precio_unitario, total')
          .in('compra_id', compraIds).eq('empresa_id', getEmpresaId())
        items = data || []
      }
      const grupos = (encabezados || []).map(e => ({ ...e, items: items.filter(it => it.compra_id === e.id) }))

      // Compras registradas antes de la reestructuracion (sin compras_encab, con su propio estado 'pendiente')
      const { data: legacy } = await supabase.from('compras').select('id, fecha, sku, cantidad, precio_unitario, total')
        .eq('proveedor_id', proveedorId).eq('estado', 'pendiente').is('compra_id', null).eq('empresa_id', getEmpresaId())
      if (legacy && legacy.length > 0) {
        const porFecha = {}
        legacy.forEach(l => {
          if (!porFecha[l.fecha]) porFecha[l.fecha] = { id: 'legacy-' + l.fecha, fecha: l.fecha, total: 0, items: [] }
          porFecha[l.fecha].total += l.total || 0
          porFecha[l.fecha].items.push(l)
        })
        grupos.push(...Object.values(porFecha))
      }
      grupos.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''))
      setCxpDetalle(prev => ({ ...prev, [proveedorId]: grupos }))
    }
    if (forzar || !cxpDescuentos[proveedorId]) {
      const { data: descuentos } = await supabase.from('novedades').select('id, fecha, sku, cantidad, valor, motivo, created_at')
        .eq('proveedor_id', proveedorId).eq('tipo', 'descuenta_proveedor').eq('anulado', false).eq('empresa_id', getEmpresaId())
        .order('fecha', { ascending: false })
      setCxpDescuentos(prev => ({ ...prev, [proveedorId]: descuentos || [] }))
    }
    cargarAbonosProveedor(proveedorId)
  }

  const cargarAbonosProveedor = async (proveedorId) => {
    const { data } = await supabase.from('abonos_proveedores').select('fecha, valor, nota, registrado_por, created_at, cuentas(nombre)')
      .eq('proveedor_id', proveedorId).eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(30)
    setCxpAbonos(prev => ({ ...prev, [proveedorId]: data || [] }))
  }

  // Abono parcial o pago total (valor = todo el saldo): la funcion de la
  // base registra el abono en el historial, baja el saldo y saca la plata de
  // la cuenta, todo junto.
  const registrarAbonoProveedor = async (proveedorId, total) => {
    const valor = parseFloat(valorAbono) || 0
    if (valor <= 0) { alert('Escribe cuanto se abona'); return }
    if (valor > total + 0.5 && !confirm(`El pago es mayor que lo que se le debe ($${total.toLocaleString('es-CO')}). Quedan $${(valor - total).toLocaleString('es-CO')} a favor de la empresa en su estado de cuenta. ¿Seguir?`)) return
    if (!cuentaPagoId) { alert('Selecciona de dónde sale la plata'); return }
    const pagadoPor = cuentaPagoId.startsWith('empresa:') ? cuentaPagoId.slice(8) : null
    // Las escogidas, y las más viejas que el saldo ya no alcanza a cubrir (ya
    // estaban pagadas) para que dejen de salir como pendientes.
    const { cubiertas } = pendientesPorSaldo(cxpDetalle[proveedorId] || [], total)
    const compraIds = [...Object.keys(selPago.compras).filter(id => selPago.compras[id]), ...cubiertas.map(c => c.id)].filter(id => !String(id).startsWith('legacy-'))
    setPagando(proveedorId)
    const { data: resta, error } = await supabase.rpc('abonar_proveedor', {
      p_proveedor_id: proveedorId,
      p_valor: valor,
      p_cuenta_id: pagadoPor ? null : cuentaPagoId,
      p_pagado_por: pagadoPor,
      p_fecha: obtenerFechaActual(),
      p_nota: notaAbono,
      p_usuario: usuario?.nombre || null,
      p_compra_ids: compraIds.length ? compraIds : null,
    })
    if (error) { alert('Error: ' + error.message); setPagando(null); return }
    setPagandoConCuenta(null)
    setCuentaPagoId('')
    setValorAbono('')
    setNotaAbono('')
    setSelPago({ compras: {}, descuentos: {} })
    await cargarCuentasPorPagar()
    cargarDetalleCxp(proveedorId, true)
    cargarAbonosProveedor(proveedorId)
    setPagando(null)
    if (Number(resta) > 0) alert(`Abono registrado. Queda debiendo $${Number(resta).toLocaleString('es-CO')}.`)
    else if (Number(resta) < 0) alert(`Pago registrado. Quedan $${Math.abs(Number(resta)).toLocaleString('es-CO')} a favor de la empresa.`)
  }

  const grupoPorProveedor = () => {
    const grupos = {}
    sugeridos.forEach(p => {
      const prov = proveedores.find(pr => pr.id === p.proveedor_id)
      const key = prov?.nombre || 'Sin proveedor asignado'
      if (!grupos[key]) grupos[key] = []
      grupos[key].push(p)
    })
    return grupos
  }

  const generarPedido = () => {
    const grupos = grupoPorProveedor()
    const fecha = new Date().toLocaleDateString('es-CO', { timeZone: 'America/Bogota' })
    let texto = `Pedido sugerido - ${fecha}\n`
    Object.entries(grupos).forEach(([proveedor, items]) => {
      const conCantidad = items.filter(p => parseFloat(cantidadesEditadas[p.sku] ?? p.cantidadSugerida) > 0)
      if (conCantidad.length === 0) return
      texto += `\n${proveedor}\n`
      conCantidad.forEach(p => {
        texto += `- ${p.nombre}: ${cantidadesEditadas[p.sku] ?? p.cantidadSugerida} und\n`
      })
    })
    setTextoExportado(texto)
    setCopiado(false)
    if (navigator.clipboard) {
      navigator.clipboard.writeText(texto).then(() => setCopiado(true)).catch(() => {})
    }
  }

  const pesosTxt = (n) => '$' + Math.round(Number(n || 0)).toLocaleString('es-CO')
  const diaTxt = (iso) => new Date(iso).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '')
  const seleccionarProveedor = async (prov, { nueva } = {}) => {
    const abierta = !nueva && borradores.find(b => b.proveedor_id === prov.id)
    if (abierta) {
      const otras = borradores.filter(b => b.proveedor_id === prov.id).length
      if (confirm(`${prov.nombre} ya tiene ${otras === 1 ? 'una orden abierta' : `${otras} órdenes abiertas`} por recibir (la más reciente, del ${diaTxt(abierta.created_at)} por ${pesosTxt(abierta.total)}).\n\nAceptar: abrir esa orden para recibirla o cambiarla.\nCancelar: hacer una orden nueva.`)) { cargarBorrador(abierta.id); return }
    }
    setProveedorSel(prov)
    cargarUltimosPrecios(prov.id, null)
    cargarPorReponer(prov.id)
    setGuardado(false)
    setCompraEditId(null)
    setEstadoPrevioCompra(null)
    setEstadoPago('cuenta_por_pagar')
    setCuentaCompraId('')
    const { data } = await supabase
      .from('productos')
      .select('*')
      .eq('proveedor_id', prov.id)
      .eq('estado', true)
      .eq('empresa_id', getEmpresaId())
      .order('nombre')
    if (data) {
      setProductos(data)
      const initial = {}
      const preciosIniciales = {}
      data.forEach(p => { initial[p.sku] = ''; preciosIniciales[p.sku] = String(p.costo_compra || 0) })
      setCantidades(initial)
      setPreciosCompra(preciosIniciales)
    }
  }

  const guardarPlazo = async () => {
    const falta = faltaPago(editandoPlazo)
    if (falta) { alert(falta); return }
    const { error } = await supabase.from('proveedores').update(datosPago(editandoPlazo)).eq('id', editandoPlazo.id).eq('empresa_id', getEmpresaId())
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    setEditandoPlazo(null)
    await cargarProveedores()
    cargarCuentasPorPagar()
  }

  const cargarUltimosPrecios = async (provId, excluirCompraId) => {
    const { data } = await supabase.from('compras').select('sku, precio_unitario, fecha, compra_id')
      .eq('proveedor_id', provId).in('estado', ['confirmada', 'pagada']).eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(300)
    const m = {}
    ;(data || []).forEach(c => { if (c.compra_id !== excluirCompraId && !(c.sku in m)) m[c.sku] = { precio: Number(c.precio_unitario || 0), fecha: c.fecha } })
    setUltimosPrecios(m)
  }

  // Cancelar una orden que no se va a recibir: no mueve inventario ni deuda.
  const cancelarOrden = async () => {
    if (!compraEditId || estadoPrevioCompra !== 'borrador') return
    if (!confirm(`¿Cancelar la orden a ${proveedorSel?.nombre || 'este proveedor'}? No se registra nada en inventario ni en lo que se le debe.`)) return
    setGuardando(true)
    const { error } = await supabase.from('compras_encab').update({ estado: 'cancelada', updated_at: new Date().toISOString() })
      .eq('id', compraEditId).eq('estado', 'borrador').eq('empresa_id', getEmpresaId())
    setGuardando(false)
    if (error) { alert('No se pudo cancelar: ' + error.message); return }
    cambiarProveedor()
    cargarBorradores()
  }

  const cambiarProveedor = () => {
    setProveedorSel(null)
    setProductos([])
    setCompraEditId(null)
    setEstadoPrevioCompra(null)
  }
  // Atrás (botón del celular o del navegador) vuelve a la lista de Compras.
  const atrasProveedor = useAtras(!!proveedorSel, cambiarProveedor)
  const atrasImprimir = useAtras(!!imprimiendo, () => setImprimiendo(null))

  const precioDe = (p) => {
    const editado = preciosCompra[p.sku]
    return editado !== undefined && editado !== '' ? parseFloat(editado) : (p.costo_compra || 0)
  }

  const totalCompra = () => {
    return productos.reduce((sum, p) => {
      const cant = parseFloat(cantidades[p.sku] || 0)
      return sum + cant * precioDe(p)
    }, 0)
  }

  const guardarCompra = async (estadoFinal, { silencio } = {}) => {
    const conCantidad = productos.filter(p => parseFloat(cantidades[p.sku] || 0) > 0)
    const hayRepuestos = porReponer.some(n => repuestos[n.id])
    if (estadoFinal !== 'borrador' && conCantidad.length === 0 && porReponer.some(n => repuestos[n.id] === 'descuento')) { alert('El descuento se aplica sobre una compra: ingresa al menos una cantidad o deja ese cambio pendiente'); return }
    if (conCantidad.length === 0 && !(hayRepuestos && estadoFinal !== 'borrador')) { alert('Ingresa al menos una cantidad'); return }
    // Solo trajo lo que debía reponer: entra al inventario sin compra.
    if (conCantidad.length === 0) {
      setGuardando(true)
      await aplicarRepuestos()
      setGuardando(false)
      setGuardado(true)
      return
    }
    if (estadoFinal !== 'borrador' && estadoPago === 'pagado_momento' && !cuentaCompraId) {
      alert('Selecciona de que cuenta sale el pago'); return
    }
    setGuardando(true)
    const empresaId = getEmpresaId()
    const fecha = obtenerFechaActual()
    const total = totalCompra()
    const estadoPagoGuardar = estadoFinal === 'borrador' ? (estadoPago || null) : estadoPago
    const cuentaPagoGuardar = estadoPago === 'pagado_momento' ? (cuentaCompraId || null) : null

    let compraId = compraEditId
    if (!compraId) {
      const { data: encab, error: errEncab } = await supabase.from('compras_encab').insert({
        empresa_id: empresaId, proveedor_id: proveedorSel.id, fecha,
        estado: estadoFinal, estado_pago: estadoPagoGuardar, cuenta_pago_id: cuentaPagoGuardar, total,
      }).select().single()
      if (errEncab) { alert('Error: ' + errEncab.message); setGuardando(false); return }
      compraId = encab.id
    } else {
      const { error: errEncab } = await supabase.from('compras_encab').update({
        proveedor_id: proveedorSel.id, fecha, estado: estadoFinal, estado_pago: estadoPagoGuardar,
        cuenta_pago_id: cuentaPagoGuardar, total, updated_at: new Date().toISOString(),
      }).eq('id', compraId)
      if (errEncab) { alert('Error: ' + errEncab.message); setGuardando(false); return }
    }

    const { data: detalleExistente } = await supabase.from('compras').select('id, sku').eq('compra_id', compraId)
    const detallePorSku = {}
    ;(detalleExistente || []).forEach(d => { detallePorSku[d.sku] = d })

    // Todos los productos se graban a la vez, no uno tras otro.
    const resultados = await Promise.all(conCantidad.map(async p => {
      const cantidad = parseFloat(cantidades[p.sku])
      const precio = precioDe(p)
      const payload = {
        empresa_id: empresaId, fecha, proveedor_id: proveedorSel.id, compra_id: compraId,
        sku: p.sku, cantidad, precio_unitario: precio, total: cantidad * precio,
        tipo_soporte: 'registro_manual', estado: estadoFinal,
      }
      const previo = detallePorSku[p.sku]
      const { error: errDetalle } = previo
        ? await supabase.from('compras').update(payload).eq('id', previo.id)
        : await supabase.from('compras').insert(payload)
      return errDetalle ? `${p.nombre}: ${errDetalle.message}` : null
    }))
    // Lo que estaba en la orden y al recibir quedó en 0 (no llegó) también se
    // pone en 0: antes la línea se quedaba con la cantidad pedida y Corregir
    // la volvía a restar.
    const enCero = (detalleExistente || []).filter(d => !conCantidad.some(p => p.sku === d.sku))
    const resultadosCero = await Promise.all(enCero.map(async d => {
      const { error } = await supabase.from('compras').update({ cantidad: 0, total: 0, estado: estadoFinal }).eq('id', d.id)
      return error ? `${d.sku}: ${error.message}` : null
    }))
    const erroresDetalle = [...resultados, ...resultadosCero].filter(Boolean)
    if (erroresDetalle.length > 0) {
      alert('No se pudieron guardar algunos productos:\n' + erroresDetalle.join('\n'))
    }

    const yaTeniaEfectos = estadoPrevioCompra === 'confirmada' || estadoPrevioCompra === 'pagada'
    const entraAConfirmadaOPagada = (estadoFinal === 'confirmada' || estadoFinal === 'pagada') && !yaTeniaEfectos

    if (entraAConfirmadaOPagada) {
      // Stock ANTES de que esta compra le sume su entrada -- lo necesita el
      // costo promedio ponderado de abajo (si se calcula despues del RPC, el
      // stock ya incluiria esta misma compra y el promedio saldria mal). Solo
      // hace falta pedirlo si la empresa usa CPP (ver mas abajo).
      const stockPorSkuPrevio = modeloProduccion ? await calcularStockPorSku() : null

      const { error: errEfectos } = await supabase.rpc('aplicar_efectos_compra', {
        p_compra_id: compraId,
        p_proveedor_id: proveedorSel.id,
        p_proveedor_nombre: proveedorSel.nombre,
        p_estado_final: estadoFinal,
        p_total: total,
        p_fecha: fecha,
        p_items: conCantidad.map(p => ({ sku: p.sku, cantidad: parseFloat(cantidades[p.sku]) })),
        p_cuenta_pago_id: estadoFinal === 'pagada' ? cuentaCompraId : null,
      })
      if (errEfectos) alert('La compra se guardo, pero no se pudo aplicar el efecto en inventario, saldo de proveedor o caja: ' + errEfectos.message)
      // Proveedor que es otra empresa del grupo: alla queda la venta a credito.
      if (proveedorSel.empresa_grupo_id) {
        const { error: errInterna } = await supabase.rpc('sincronizar_venta_interna', { p_compra_id: compraId })
        if (errInterna) alert('La compra quedó, pero no se pudo registrar la venta en la otra empresa: ' + errInterna.message)
      }

      // El costo de referencia del producto: en empresas con modelo
      // 'produccion' (hoy Arepas Maissy) queda en costo promedio ponderado
      // (CPP) -- si todavia queda stock de la compra anterior a otro precio,
      // se mezcla proporcional a la cantidad de cada uno en vez de botar ese
      // costo. El resto de empresas (Distri Maissy) sigue exactamente igual
      // que siempre: el precio de esta factura pisa el costo anterior.
      const cambiosDeCosto = conCantidad.filter(p => precioDe(p) !== (p.costo_compra || 0))
      for (const p of cambiosDeCosto) {
        let costoNuevo = precioDe(p)
        if (modeloProduccion) {
          const stockPrevio = Math.max(0, stockPorSkuPrevio[p.sku]?.stockActual || 0)
          const cantidadComprada = parseFloat(cantidades[p.sku])
          const costoPrevio = p.costo_compra || 0
          costoNuevo = (stockPrevio + cantidadComprada) > 0
            ? (stockPrevio * costoPrevio + cantidadComprada * precioDe(p)) / (stockPrevio + cantidadComprada)
            : precioDe(p)
        }
        await supabase.from('productos').update({ costo_compra: costoNuevo }).eq('id', p.id).eq('empresa_id', empresaId)
      }

      // Precio editable en Compras = alguien distinto al admin puede cambiar
      // el costo de un producto sin pasar por Maestros. Si la empresa activo
      // la alerta, avisar por Ejecutivo + WhatsApp para que se pida la
      // factura real y se confirme el cambio.
      if (alertarCambioPrecio && cambiosDeCosto.length > 0) {
        const detalleTexto = cambiosDeCosto
          .map(p => `${p.nombre}: de $${(p.costo_compra || 0).toLocaleString('es-CO')} a $${precioDe(p).toLocaleString('es-CO')}`)
          .join('; ')
        await crearAlertaAdmin({
          empresaId,
          tipo: 'cambio_precio_compra',
          mensaje: `${usuario.nombre} registro un precio distinto al del producto en una compra a ${proveedorSel.nombre}: ${detalleTexto}`,
          referenciaTipo: 'compra_encab',
          referenciaId: compraId,
        })
      }
    }

    if (estadoFinal !== 'borrador' && hayRepuestos) await aplicarRepuestos()
    setGuardando(false)
    if (estadoFinal !== 'borrador') {
      const { data: otras } = await supabase.from('compras_encab').select('id, total, created_at').eq('proveedor_id', proveedorSel.id).eq('estado', 'borrador').eq('empresa_id', empresaId).neq('id', compraId)
      if (otras?.length && confirm(`Quedó ${otras.length === 1 ? 'otra orden abierta' : `${otras.length} órdenes abiertas`} a ${proveedorSel.nombre}: ${otras.map(o => `del ${diaTxt(o.created_at)} por ${pesosTxt(o.total)}`).join(', ')}.\n\n¿Cancelarla${otras.length === 1 ? '' : 's'}? Si también va a llegar, deje Cancelar y recíbala cuando llegue.`)) {
        const { error: eCan } = await supabase.from('compras_encab').update({ estado: 'cancelada', updated_at: new Date().toISOString() }).in('id', otras.map(o => o.id)).eq('estado', 'borrador').eq('empresa_id', empresaId)
        if (eCan) alert('No se pudo cancelar: ' + eCan.message)
      }
    }
    await cargarBorradores()
    if (estadoFinal === 'borrador') {
      setCompraEditId(compraId)
      setEstadoPrevioCompra('borrador')
      if (!silencio) alert('Orden guardada')
    } else {
      setGuardado(true)
    }
  }

  const cargarHistorial = async () => {
    setCargandoHistorial(true)
    const { inicio, fin } = rangoPeriodo(historialPeriodo, historialDesde, historialHasta)
    const { data } = await paginado(() => {
      const q = supabase.from('compras_encab').select('*, proveedores(nombre)').gte('fecha', inicio).lte('fecha', fin).eq('empresa_id', getEmpresaId()).order('fecha', { ascending: false })
      return historialProveedor ? q.eq('proveedor_id', historialProveedor) : q
    })
    // El detalle de todas las compras del rango: para buscar por producto y sumar por producto.
    const ids = (data || []).map(c => c.id)
    const det = {}
    for (let i = 0; i < ids.length; i += 150) {
      const { data: lineas } = await paginado(() => supabase.from('compras').select('compra_id, sku, cantidad, precio_unitario, total').in('compra_id', ids.slice(i, i + 150)))
      ;(lineas || []).forEach(l => { (det[l.compra_id] = det[l.compra_id] || []).push(l) })
    }
    ids.forEach(id => { if (!det[id]) det[id] = [] })
    setHistorialDetalle(det)
    setHistorialCompras(data || [])
    setCargandoHistorial(false)
  }

  const toggleExpandirHistorial = async (compra) => {
    if (historialExpandido === compra.id) { setHistorialExpandido(null); return }
    setHistorialExpandido(compra.id)
    if (!historialDetalle[compra.id]) {
      const { data } = await supabase.from('compras').select('sku, cantidad, precio_unitario, total').eq('compra_id', compra.id)
      setHistorialDetalle(prev => ({ ...prev, [compra.id]: data || [] }))
    }
  }

  const cargarPorProveedor = async () => {
    setCargandoPorProveedor(true)
    const { inicio, fin } = rangoPeriodo(porProveedorPeriodo)
    const { data } = await paginado(() => supabase.from('compras_encab').select('*')
      .eq('proveedor_id', porProveedorId).in('estado', ['confirmada', 'pagada'])
      .gte('fecha', inicio).lte('fecha', fin).eq('empresa_id', getEmpresaId()).order('fecha', { ascending: false }))
    setPorProveedorCompras(data || [])
    setCargandoPorProveedor(false)
  }

  const prepararImprimirCompra = async (compra) => {
    let detalle = historialDetalle[compra.id]
    if (!detalle) {
      const { data } = await supabase.from('compras').select('sku, cantidad, precio_unitario, total').eq('compra_id', compra.id)
      detalle = data || []
    }
    setImprimiendo({ tipo: 'compra', compra, detalle })
  }

  const prepararImprimirProveedor = () => {
    if (!porProveedorId || porProveedorCompras.length === 0) return
    const prov = proveedores.find(p => p.id === porProveedorId)
    setImprimiendo({ tipo: 'proveedor', proveedor: prov, compras: porProveedorCompras, periodo: porProveedorPeriodo })
  }

  const imprimir = () => window.print()
  const compartir = async () => {
    setCompartiendo(true)
    try { await generarYCompartirPDF('comprobante-compra-imprimible', `Compra-${obtenerFechaActual()}`) }
    finally { setCompartiendo(false) }
  }

  if (!usuario) return null

  if (imprimiendo) {
    const totalImpresion = imprimiendo.tipo === 'compra'
      ? (imprimiendo.compra.total || 0)
      : imprimiendo.compras.reduce((s, c) => s + (c.total || 0), 0)
    return (
      <>
        <style>{`
          @media print { .no-print { display: none !important; } body { margin: 0; background: white; } }
          body { font-family: Arial, sans-serif; }
          table { width: 100%; border-collapse: collapse; }
          th, td { border: 1px solid #000; padding: 5px 8px; }
          th { background: #f0f0f0; font-weight: bold; text-align: center; }
          td { text-align: center; } td:first-child { text-align: left; }
        `}</style>
        <div className="no-print bg-gray-100 p-4 flex gap-3 items-center sticky top-0 z-10">
          <button onClick={atrasImprimir} className="bg-gray-200 text-gray-700 px-4 py-2 rounded-lg font-bold text-sm">← Volver</button>
          <button onClick={imprimir} className="bg-brand hover:bg-brand-dark text-white px-6 py-2 rounded-lg font-bold text-sm">Imprimir</button>
          <button onClick={compartir} disabled={compartiendo} className="bg-gray-800 hover:bg-gray-900 text-white px-6 py-2 rounded-lg font-bold text-sm disabled:opacity-50">
            {compartiendo ? 'Generando...' : 'Compartir'}
          </button>
        </div>
        <div id="comprobante-compra-imprimible" style={{ padding: '20px', maxWidth: '750px', margin: '0 auto', background: 'white' }}>
          {imprimiendo.tipo === 'compra' ? (
            <>
              <h2 style={{ fontWeight: 'bold', fontSize: '20px', marginBottom: '4px' }}>Compra — {imprimiendo.compra.proveedores?.nombre}</h2>
              <p style={{ color: '#555', marginBottom: '16px' }}>{imprimiendo.compra.fecha} · Estado: {imprimiendo.compra.estado}</p>
              <table>
                <thead><tr><th>Producto</th><th>Cantidad</th><th>Precio unit.</th><th>Total</th></tr></thead>
                <tbody>
                  {imprimiendo.detalle.map(d => (
                    <tr key={d.sku}>
                      <td>{productosNombrePorSku[d.sku] || d.sku}</td>
                      <td>{d.cantidad}</td>
                      <td>${(d.precio_unitario || 0).toLocaleString('es-CO')}</td>
                      <td>${(d.total || 0).toLocaleString('es-CO')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <>
              <h2 style={{ fontWeight: 'bold', fontSize: '20px', marginBottom: '4px' }}>Compras — {imprimiendo.proveedor?.nombre}</h2>
              <p style={{ color: '#555', marginBottom: '16px' }}>Periodo: {imprimiendo.periodo}</p>
              <table>
                <thead><tr><th>Fecha</th><th>Estado</th><th>Total</th></tr></thead>
                <tbody>
                  {imprimiendo.compras.map(c => (
                    <tr key={c.id}><td>{c.fecha}</td><td>{c.estado}</td><td>${(c.total || 0).toLocaleString('es-CO')}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <p style={{ textAlign: 'right', fontWeight: 'bold', fontSize: '18px', marginTop: '12px' }}>
            Total: ${totalImpresion.toLocaleString('es-CO')}
          </p>
        </div>
      </>
    )
  }

  // ---------- pantalla (linea de Mi ruta) ----------
  const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', neutro: '#E9E4D6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
  const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
  const $ = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
  const fechaCorta = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' }) : ''
  const tarjeta = 'bg-white rounded-[18px] p-3.5 min-w-0'
  const campo = 'w-full rounded-xl px-3 min-h-[42px] text-[14.5px] bg-white border outline-none focus:border-[#1C1B19]'
  const pill = (texto, color, fondo) => <span className="inline-flex items-center text-[12px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap" style={{ color, background: fondo }}>{texto}</span>
  const chip = (activo, onClick, contenido, key) => (
    <button key={key} onClick={onClick} aria-pressed={activo} className="shrink-0 px-3 min-h-[36px] rounded-full text-[13px] font-bold whitespace-nowrap"
      style={activo ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: '#fff', color: C.gris }}>{contenido}</button>
  )
  const plazoDe = (prov) => Number(prov?.dias_credito) || venceInfo[prov?.id]?.plazo || 30
  const estadoVence = (info) => {
    if (!info?.vence) return pill('Sin fecha', C.gris, C.suave)
    const d = info.diasParaVencer
    if (d < 0) return pill(`Vencido hace ${-d} día${d === -1 ? '' : 's'}`, C.rojo, C.rojoF)
    if (d === 0) return pill('Vence hoy', C.ambar, C.ambarF)
    if (d <= 7) return pill(`Vence ${fechaCorta(info.vence)}`, C.ambar, C.ambarF)
    return pill(`Próximo: ${fechaCorta(info.vence)}`, C.gris, C.suave)
  }
  const copiarPedido = async (prov, items) => {
    const lineas = items.filter(i => i.cantidad > 0)
    if (!lineas.length) { alert('No hay nada por pedir a este proveedor'); return }
    const texto = [`Hola${prov?.contacto ? ' ' + prov.contacto : ''}, pedido de ${empresaActual?.nombre || 'Maissy'}:`, '', ...lineas.map(i => `• ${i.nombre}${i.presentacion ? ` (${i.presentacion})` : ''}: ${i.cantidad}`), '', 'Gracias.'].join('\n')
    try { await navigator.clipboard.writeText(texto) } catch {}
    const tel = (prov?.telefono || '').replace(/\D/g, '').slice(-10)
    if (tel.length === 10) window.open(`https://wa.me/57${tel}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener')
    else alert('Pedido copiado. Pégalo en el chat del proveedor.')
  }
  // Lo que cargan las rutas activas en los días escogidos, menos lo que hay en bodega.
  const llenarSegunCargas = async () => {
    setLlenandoOrden(true); setAvisoOrden('')
    const empresaId = getEmpresaId()
    const [{ data: cargas }, { data: rutas }, stock] = await Promise.all([
      supabase.from('cargas_ruta').select('sku, cantidad, ruta_id').eq('empresa_id', empresaId).in('dia_semana', diasOrden).in('sku', productos.map(p => p.sku)),
      supabase.from('rutas').select('id').eq('empresa_id', empresaId).eq('estado', true),
      calcularStockPorSku({ empresaId }),
    ])
    const activas = new Set((rutas || []).map(r => r.id))
    const salen = {}
    ;(cargas || []).filter(c => activas.has(c.ruta_id)).forEach(c => { salen[c.sku] = (salen[c.sku] || 0) + Number(c.cantidad || 0) })
    const conCarga = productos.filter(p => salen[p.sku] > 0)
    const pedir = Object.fromEntries(conCarga.map(p => [p.sku, Math.max(0, Math.ceil(salen[p.sku] - Math.max(0, Number(stock[p.sku]?.stockActual) || 0)))]))
    setCantidades(prev => ({ ...prev, ...Object.fromEntries(Object.entries(pedir).map(([k, v]) => [k, v ? String(v) : ''])) }))
    const porPedir = Object.values(pedir).filter(Boolean).length
    setAvisoOrden(!conCarga.length ? 'Sin cargas para esos días' : porPedir ? `${porPedir} ${porPedir === 1 ? 'producto' : 'productos'} por pedir` : 'La bodega alcanza')
    setLlenandoOrden(false)
  }
  // La orden queda guardada sin tocar inventario ni deuda: cuando llega la
  // mercancía se abre, se ajusta a lo que llegó y se confirma.
  const enviarOrden = async () => {
    const items = productos.map(p => ({ ...p, cantidad: parseFloat(cantidades[p.sku]) || 0 }))
    if (!items.some(i => i.cantidad > 0)) { alert('Escribe las cantidades de la orden'); return }
    await copiarPedido(proveedorSel, items)
    await guardarCompra('borrador', { silencio: true })
    cambiarProveedor()
  }

  if (guardado) return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: C.fondo, color: C.tinta }}>
      <div className="bg-white rounded-[22px] p-7 text-center max-w-md w-full flex flex-col items-center gap-3">
        <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{ background: C.verdeF }} aria-hidden="true">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke={C.verde} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg>
        </div>
        <h2 className="font-extrabold text-[24px]" style={titulo}>Compra confirmada</h2>
        <p style={{ color: C.gris }}>{proveedorSel?.nombre} · {estadoPago === 'pagado_momento' ? 'pagada' : `a crédito, vence ${fechaCorta(venceCompra(obtenerFechaActual(), proveedorSel, plazoDe(proveedorSel)))}`}</p>
        <p className="font-extrabold text-[30px] tabular-nums" style={titulo}>{$(totalCompra())}</p>
        <div className="grid grid-cols-2 gap-2 w-full">
          <button onClick={() => { setProveedorSel(null); setProductos([]); setGuardado(false); setCompraEditId(null); setEstadoPrevioCompra(null) }} className="min-h-[48px] rounded-2xl font-bold text-white" style={{ background: 'var(--primario)' }}>Nueva compra</button>
          <button onClick={() => router.push(inicioDelRol())} className="min-h-[48px] rounded-2xl font-bold" style={{ background: C.fondo }}>Ir al inicio</button>
        </div>
      </div>
    </div>
  )

  const totalPorPagar = cuentasPorPagar.reduce((s, g) => s + g.total, 0)
  const infos = cuentasPorPagar.map(g => venceInfo[g.proveedorId]).filter(Boolean)
  const vencido = infos.filter(i => i.diasParaVencer != null && i.diasParaVencer < 0)
  const semana = infos.filter(i => i.diasParaVencer != null && i.diasParaVencer >= 0 && i.diasParaVencer <= 7)
  const listaPagar = [...cuentasPorPagar].sort((a, b) => (venceInfo[a.proveedorId]?.vence || '9').localeCompare(venceInfo[b.proveedorId]?.vence || '9'))
  const deudaCon = (provId) => cuentasPorPagar.find(g => g.proveedorId === provId)?.total || 0
  const pestanas = [['cuentas', 'Por pagar', vencido.length], ['compra', 'Órdenes y compras', 0], ['sugerido', 'Sugerido de pedido', 0], ['historial', 'Historial', 0]]
  const irA = (v) => { cambiarProveedor(); if (v === 'cuentas') irACuentas(); else if (v === 'sugerido') irASugerido(); else setVista(v) }
  // Filtros del historial: estado, y texto que busca en el proveedor o en los productos de la compra.
  const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const textoBuscar = sinTildes(historialBuscar.trim())
  const lineaCoincide = (l) => !textoBuscar || sinTildes(productosNombrePorSku[l.sku] || '').includes(textoBuscar) || sinTildes(l.sku).includes(textoBuscar)
  const estadoDe = (c) => c.estado === 'borrador' ? 'orden' : c.estado === 'cancelada' ? 'cancelada' : (c.estado === 'pagada' || c.estado_pago === 'pagado_momento') ? 'pagada' : 'credito'
  const historialFiltradas = historialCompras.filter(c => {
    if (historialEstado !== 'todas' && estadoDe(c) !== historialEstado) return false
    if (!textoBuscar) return true
    return sinTildes(c.proveedores?.nombre).includes(textoBuscar) || (historialDetalle[c.id] || []).some(lineaCoincide)
  })
  const historialValidas = historialFiltradas.filter(c => c.estado !== 'borrador' && c.estado !== 'cancelada')
  const historialTotal = historialValidas.reduce((s, c) => s + (c.total || 0), 0)
  // Por producto: lo comprado de cada producto en el rango (sin órdenes ni canceladas).
  const historialPorProducto = (() => {
    const m = {}
    historialValidas.forEach(c => (historialDetalle[c.id] || []).filter(lineaCoincide).forEach(l => {
      const x = m[l.sku] = m[l.sku] || { sku: l.sku, nombre: productosNombrePorSku[l.sku] || l.sku, cantidad: 0, valor: 0, compras: new Set(), ultimo: null }
      x.cantidad += Number(l.cantidad || 0); x.valor += Number(l.total || 0); x.compras.add(c.id)
      if (!x.ultimo || c.fecha >= x.ultimo.fecha) x.ultimo = { fecha: c.fecha, precio: Number(l.precio_unitario || 0) }
    }))
    return Object.values(m).sort((a, b) => b.valor - a.valor)
  })()
  const nombrePeriodo = { semana: 'última semana', este_mes: 'este mes', mes: 'últimos 30 días', año: 'último año' }[historialPeriodo] || `${fechaCorta(historialDesde)} a ${fechaCorta(historialHasta)}`

  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader buscar="Compras" title="Compras" subtitle={new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })} onBack={proveedorSel ? atrasProveedor : undefined} />
      <div className="p-4 max-w-6xl mx-auto flex flex-col gap-4">
        {!proveedorSel && (
          <div className="flex gap-1 bg-white rounded-full p-1 self-start max-w-full overflow-x-auto" role="tablist">
            {pestanas.map(([v, t, n]) => (
              <button key={v} role="tab" aria-selected={vista === v} onClick={() => irA(v)} className="px-4 min-h-[38px] rounded-full text-[13.5px] font-bold whitespace-nowrap"
                style={vista === v ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>
                {t}{n > 0 && <span className="ml-1.5 text-[11px] font-extrabold rounded-full px-1.5 py-0.5" style={{ background: 'var(--acento)', color: C.tinta }}>{n}</span>}
              </button>
            ))}
          </div>
        )}

        {estadoCuenta && <EstadoCuentaProveedor proveedor={estadoCuenta} usuario={usuario} nombreSku={productosNombrePorSku}
          onCerrar={() => setEstadoCuenta(null)} onCambio={() => { cargarCuentasPorPagar(); setCxpDetalle({}) }} />}

        {/* ---------- POR PAGAR ---------- */}
        {!proveedorSel && vista === 'cuentas' && (
          cargandoCuentas ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p> : (
            <>
              <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                {[
                  ['Por pagar', $(totalPorPagar), `${cuentasPorPagar.length} proveedor${cuentasPorPagar.length === 1 ? '' : 'es'}`],
                  ['Vencido', $(vencido.reduce((s, i) => s + i.saldo, 0)), vencido.map(i => i.nombre).join(', ') || 'Nada vencido', vencido.length ? C.rojo : null],
                  ['Vence esta semana', $(semana.reduce((s, i) => s + i.saldo, 0)), semana.map(i => i.nombre).join(', ') || 'Nada esta semana'],
                  ['Pagado este mes', $(pagadoMes.total), `${pagadoMes.n} abono${pagadoMes.n === 1 ? '' : 's'}`],
                ].map(([et, va, sub, color]) => (
                  <div key={et} className={tarjeta + ' flex flex-col gap-0.5'}>
                    <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>{et}</span>
                    <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: color || C.tinta }}>{va}</span>
                    <span className="text-[12.5px] truncate" style={{ color: C.gris }}>{sub}</span>
                  </div>
                ))}
              </div>
              {aFavor.length > 0 && (
                <div className={tarjeta + ' flex flex-col gap-1'}>
                  <h3 className="font-extrabold text-[17px] leading-tight" style={titulo}>Saldo a favor de la empresa</h3>
                  {aFavor.map(f => (
                    <div data-fila key={f.proveedorId} className="flex items-center justify-between gap-3 pt-2" style={{ borderTop: `1px solid ${C.linea}` }}>
                      <span className="min-w-0 font-bold">{f.nombre}</span>
                      <span className="flex items-center gap-2 shrink-0"><b className="tabular-nums" style={{ color: C.verde }}>{$(f.total)} a favor</b>
                        <button onClick={() => setEstadoCuenta({ id: f.proveedorId, nombre: f.nombre })} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>Estado de cuenta</button></span>
                    </div>
                  ))}
                </div>
              )}
              {listaPagar.length === 0 ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Sin saldos por pagar</p> : (
                <div className="grid gap-3 md:grid-cols-2 items-start">
                  {listaPagar.map(g => {
                    const info = venceInfo[g.proveedorId]
                    const prov = proveedores.find(p => p.id === g.proveedorId)
                    const atrasado = info?.diasParaVencer < 0
                    return (
                      <article data-fila key={g.proveedorId || 'sin'} className={tarjeta + ' flex flex-col gap-2'}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h3 className="font-extrabold text-[17px] leading-tight" style={titulo}>{g.nombre}</h3>
                            {prov && (editandoPlazo?.id === prov.id ? (
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                <CampoPagoProveedor valor={editandoPlazo} onChange={v => setEditandoPlazo({ ...editandoPlazo, ...v })} plazoGeneral={plazoDe({})}
                                  className="rounded-lg px-2 min-h-[34px] text-[13px] font-bold bg-white border" style={{ borderColor: C.linea }} />
                                <button onClick={guardarPlazo} className="px-2.5 min-h-[34px] rounded-lg text-[13px] font-bold text-white" style={{ background: 'var(--primario)' }}>Guardar</button>
                                <button onClick={() => setEditandoPlazo(null)} className="px-2 min-h-[34px] rounded-lg text-[13px] font-bold" style={{ background: C.suave }}>×</button>
                              </div>
                            ) : (
                              <p className="text-[13px]" style={{ color: C.gris }}>{prov.productos ? prov.productos + ' · ' : ''}se paga: {textoPago(prov, plazoDe(prov)).toLowerCase()}{usuario?.rol === 'admin' && <> · <button onClick={() => setEditandoPlazo({ id: prov.id, ...valorPago(prov) })} className="underline font-bold">cambiar</button></>}</p>
                            ))}
                          </div>
                          <div className="text-right shrink-0 flex flex-col items-end gap-1">
                            <span className="font-extrabold text-[21px] tabular-nums" style={{ ...titulo, color: atrasado ? C.rojo : C.tinta }}>{$(g.total)}</span>
                            {estadoVence(info)}
                          </div>
                        </div>

                        {pagandoConCuenta === g.proveedorId && (
                          <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
                            {(() => {
                              const compras = cxpDetalle[g.proveedorId]
                              if (!compras) return <p className="text-[13px]" style={{ color: C.gris }}>Cargando compras…</p>
                              // Solo lo que de verdad falta por pagar: los pagos cubren primero
                              // lo más viejo, así que lo que se debe son las compras más
                              // recientes hasta completar el saldo.
                              const { pendientes, sinCompra } = pendientesPorSaldo(compras, g.total)
                              if (!pendientes.length) return null
                              const aplicar = (sel) => {
                                const t = pendientes.filter(c => sel.compras[c.id]).reduce((x, c) => x + c.falta, 0)
                                setSelPago(sel)
                                setValorAbono(t > 0 ? String(Math.min(Math.round(t), g.total)) : '')
                              }
                              const verTodas = selPago.verTodas || pendientes.length <= 6
                              const visibles = verTodas ? pendientes : pendientes.slice(0, 5)
                              const escogidas = pendientes.filter(c => selPago.compras[c.id])
                              return (
                                <div className="flex flex-col gap-1.5">
                                  <div className="flex justify-between items-center gap-2">
                                    <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>¿Qué compras se pagan? <span className="font-normal">· {pendientes.length} sin pagar</span></span>
                                    <button type="button" onClick={() => aplicar({ ...selPago, compras: escogidas.length === pendientes.length ? {} : Object.fromEntries(pendientes.map(c => [c.id, true])) })} className="text-[12.5px] font-bold underline" style={{ color: C.tinta }}>{escogidas.length === pendientes.length ? 'Ninguna' : 'Todas'}</button>
                                  </div>
                                  {visibles.map(c => {
                                    const activo = !!selPago.compras[c.id]
                                    return (
                                      <button key={c.id} type="button" onClick={() => aplicar({ ...selPago, compras: { ...selPago.compras, [c.id]: !activo } })} aria-pressed={activo}
                                        className="flex justify-between gap-3 text-left text-[13.5px] rounded-xl px-3 min-h-[40px] items-center bg-white border-2"
                                        style={{ borderColor: activo ? C.tinta : C.linea, color: activo ? C.tinta : C.gris, fontWeight: activo ? 800 : 600 }}>
                                        <span className="min-w-0">Compra del {fechaCorta(c.fecha)}{c.parcial && <span className="font-normal"> · ya abonado {$(Number(c.total) - c.falta)}</span>}</span>
                                        <span className="tabular-nums shrink-0">{c.parcial ? `Faltan ${$(c.falta)}` : $(c.falta)}</span>
                                      </button>
                                    )
                                  })}
                                  {!verTodas && <button type="button" onClick={() => setSelPago({ ...selPago, verTodas: true })} className="text-[13px] font-bold underline self-start" style={{ color: C.tinta }}>Ver las {pendientes.length - 5} más recientes</button>}
                                  {sinCompra > 0.5 && <p className="text-[12.5px]" style={{ color: C.gris }}>{$(sinCompra)} del saldo no son de compras registradas (saldo inicial).</p>}
                                  {escogidas.length > 0 && <p className="text-[12.5px] font-bold" style={{ color: C.tinta }}>{escogidas.length} escogida{escogidas.length === 1 ? '' : 's'} · {$(escogidas.reduce((x, c) => x + c.falta, 0))}</p>}
                                </div>
                              )
                            })()}
                            <div className="flex gap-2 items-end">
                              <label className="flex-1 min-w-0 text-[12.5px] font-bold" style={{ color: C.gris }}>Valor
                                <InputDinero value={valorAbono} onChange={e => setValorAbono(e.target.value)} placeholder="0" className={campo + ' font-bold mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
                              </label>
                              <button type="button" onClick={() => setValorAbono(String(g.total))} className="shrink-0 bg-white px-4 min-h-[42px] rounded-xl text-sm font-bold">Todo</button>
                            </div>
                            <select value={cuentaPagoId} onChange={e => setCuentaPagoId(e.target.value)} className={campo} style={{ borderColor: C.linea }} aria-label="De dónde sale la plata">
                              <option value="">¿De dónde sale la plata?</option>
                              {cuentas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                              {proveedores.filter(p => p.empresa_grupo_id && p.id !== g.proveedorId).map(p => <option key={p.id} value={'empresa:' + p.empresa_grupo_id}>Lo pagó {p.nombre}</option>)}
                            </select>
                            {cuentaPagoId.startsWith('empresa:') && <p className="text-[13px]" style={{ color: C.gris }}>No sale plata de las cuentas de esta empresa. Lo que se le debe a {proveedores.find(p => p.empresa_grupo_id === cuentaPagoId.slice(8))?.nombre} sube {parseFloat(valorAbono) > 0 ? $(parseFloat(valorAbono)) : 'ese valor'} y allá queda el cobro en Cartera.</p>}
                            <input type="text" value={notaAbono} onChange={e => setNotaAbono(e.target.value)} placeholder="Nota (opcional): transferencia, recibo…" className={campo} style={{ borderColor: C.linea }} />
                            {parseFloat(valorAbono) > g.total + 0.5 && <p className="text-[13px] font-bold" style={{ color: C.verde }}>Quedan {$(parseFloat(valorAbono) - g.total)} a favor de la empresa.</p>}
                            {parseFloat(valorAbono) > 0 && parseFloat(valorAbono) <= g.total && <p className="text-[13px]" style={{ color: C.gris }}>{parseFloat(valorAbono) >= g.total ? 'Queda pagado del todo.' : `Queda debiendo ${$(g.total - parseFloat(valorAbono))}.`} {Object.values(selPago.compras).some(Boolean) ? 'Las compras escogidas quedan pagadas.' : 'Sin compras escogidas, el abono baja el saldo y cubre primero las compras más viejas.'}</p>}
                            <div className="flex gap-2">
                              <button onClick={() => { setPagandoConCuenta(null); setCuentaPagoId(''); setValorAbono(''); setNotaAbono(''); setSelPago({ compras: {}, descuentos: {} }) }} className="flex-1 bg-white min-h-[44px] rounded-xl text-sm font-bold">Cancelar</button>
                              <button onClick={() => registrarAbonoProveedor(g.proveedorId, g.total)} disabled={pagando === g.proveedorId} className="flex-1 min-h-[44px] rounded-xl text-sm font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{pagando === g.proveedorId ? 'Guardando…' : 'Registrar abono'}</button>
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2">
                          {usuario?.rol === 'admin' && g.proveedorId && pagandoConCuenta !== g.proveedorId && (
                            <button onClick={() => { setPagandoConCuenta(g.proveedorId); setValorAbono(''); setNotaAbono(''); setSelPago({ compras: {}, descuentos: {} }); cargarDetalleCxp(g.proveedorId) }} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold text-white" style={{ background: 'var(--primario)' }}>Abonar o pagar</button>
                          )}
                          {g.proveedorId && <button onClick={() => setEstadoCuenta({ id: g.proveedorId, nombre: g.nombre })} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>Estado de cuenta</button>}
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </>
          )
        )}

        {/* ---------- REGISTRAR: escoger proveedor ---------- */}
        {!proveedorSel && vista === 'compra' && (
          <>
            {(borradores.length > 0 || llegaronHoy.length > 0) && (
              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-bold" style={{ color: C.gris }}>{llegaronHoy.length === 0 ? 'Órdenes por recibir' : borradores.length === 0 ? 'Recibidas hoy' : 'Órdenes por recibir y recibidas hoy'}</span>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {borradores.map(b => (
                    <button data-fila key={b.id} onClick={() => cargarBorrador(b.id)} className="rounded-2xl p-3.5 text-left flex justify-between items-center gap-3 border-[1.5px] border-dashed bg-white" style={{ borderColor: C.linea }}>
                      <span><b className="block">{b.proveedores?.nombre}</b><span className="text-[12.5px]" style={{ color: C.gris }}>{fechaCorta(b.fecha)} · {$(b.total)}</span></span>
                      <span className="text-[13px] font-bold" style={{ color: C.rojo }}>Recibir</span>
                    </button>
                  ))}
                  {llegaronHoy.map(l => {
                    const prov = proveedores.find(p => p.id === l.proveedorId)
                    return (
                      <button data-fila key={'llego-' + l.proveedorId} onClick={() => prov && seleccionarProveedor(prov)} className="rounded-2xl p-3.5 text-left flex justify-between items-center gap-3 border-[1.5px] border-dashed" style={{ borderColor: C.verde, background: C.verdeF }}>
                        <span><b className="block">{l.nombre}</b><span className="text-[12.5px]" style={{ color: C.gris }}>Hoy · {$(l.total)}</span></span>
                        <span className="text-[13px] font-bold" style={{ color: C.verde }}>Llegó</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <span className="text-[13px] font-bold" style={{ color: C.gris }}>Proveedor</span>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {proveedores.map(p => (
                <button data-fila key={p.id} onClick={() => seleccionarProveedor(p)} className={tarjeta + ' text-left flex justify-between items-center gap-3 hover:ring-2 hover:ring-[#1C1B19]/10'}>
                  <span className="min-w-0"><b className="block text-[16px] leading-tight" style={titulo}>{p.nombre}</b><span className="block text-[12.5px] truncate" style={{ color: C.gris }}>{p.productos || 'Sin productos anotados'}</span></span>
                  {deudaCon(p.id) > 0 && <span className="text-[12.5px] font-bold shrink-0 tabular-nums" style={{ color: C.gris }}>Debes {$(deudaCon(p.id))}</span>}
                </button>
              ))}
            </div>
          </>
        )}

        {/* ---------- REGISTRAR: la compra ---------- */}
        {proveedorSel && (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="font-extrabold text-[24px] leading-tight" style={titulo}>{proveedorSel.nombre}</h1>
                <p style={{ color: C.gris }}>{compraEditId ? 'Orden · ¿Qué llegó?' : '¿Qué vas a pedir o qué llegó?'}{deudaCon(proveedorSel.id) > 0 ? ` · le debes ${$(deudaCon(proveedorSel.id))}` : ''}</p>
              </div>
              <button onClick={atrasProveedor} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold bg-white">Cambiar proveedor</button>
            </div>
            {/* Quien fabrica no compra según cargas: esas cargas calculan el lote en Producción. */}
            {!modeloProduccion && !compraEditId && productos.length > 0 && (
              <div className={tarjeta + ' flex items-center gap-2.5 flex-wrap'}>
                <div className="flex gap-1 rounded-full p-1 flex-wrap" style={{ background: C.suave }} role="group" aria-label="Días de carga">
                  {[[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']].map(([n, t]) => {
                    const si = diasOrden.includes(n)
                    return <button key={n} type="button" aria-pressed={si} onClick={() => setDiasOrden(l => si ? l.filter(x => x !== n) : [...l, n])} className="rounded-full min-h-[36px] px-3 text-[13.5px] font-bold"
                      style={si ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>{t}</button>
                  })}
                </div>
                <button type="button" onClick={llenarSegunCargas} disabled={llenandoOrden || !diasOrden.length} className="min-h-[44px] rounded-xl px-4 font-bold disabled:opacity-50" style={{ background: C.suave }}>{llenandoOrden ? 'Calculando…' : 'Llenar según cargas'}</button>
                {avisoOrden && <span className="text-[13.5px] font-bold" style={{ color: C.gris }}>{avisoOrden}</span>}
              </div>
            )}
            {porReponer.length > 0 && (
              <div className={tarjeta + ' flex flex-col gap-2'}>
                <div className="flex justify-between gap-2 flex-wrap items-baseline">
                  <b className="text-[15px]">Cambios por reponer</b>
                  <span className="text-[12.5px]" style={{ color: C.gris }}>No se cobran en esta compra</span>
                </div>
                {porReponer.map((n, i) => {
                  const op = (id, texto) => {
                    const sel = repuestos[n.id] === id
                    return <button key={id} type="button" aria-pressed={sel} onClick={() => setRepuestos(r => ({ ...r, [n.id]: sel ? undefined : id }))} className="rounded-xl px-3 min-h-[38px] text-[13px] font-bold"
                      style={sel ? { background: 'var(--primario)', color: '#fff' } : { background: C.suave, color: C.gris }}>{texto}</button>
                  }
                  const v = valorCambio(n)
                  return (
                    <div key={n.id} className="flex flex-col gap-2 py-2 text-[14px]" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                      <span className="min-w-0 leading-tight"><b>{productos.find(p => p.sku === n.sku)?.nombre || n.sku}</b> · {n.cantidad} und
                        <span className="block text-[12.5px]" style={{ color: C.gris }}>{fechaCorta(n.fecha)}{n.motivo ? ` · ${n.motivo}` : ''}{v ? ` · $${v.toLocaleString('es-CO')} al costo` : ''}</span></span>
                      <div className="flex gap-1.5 flex-wrap">
                        {op('repuesto', 'Mano a mano')}
                        {op('descuento', 'Descuenta al proveedor')}
                        {op('perdida', 'Pérdida')}
                      </div>
                    </div>
                  )
                })}
                {porReponer.some(n => repuestos[n.id]) && (
                  <p className="text-[12.5px] leading-snug" style={{ color: C.gris }}>
                    {[
                      porReponer.some(n => repuestos[n.id] === 'repuesto') && 'Mano a mano: la unidad repuesta entra al inventario sin cobrarse',
                      porReponer.some(n => repuestos[n.id] === 'descuento') && 'descuento: baja la deuda con el proveedor',
                      porReponer.some(n => repuestos[n.id] === 'perdida') && 'pérdida: va a Gastos como pérdida por calidad',
                    ].filter(Boolean).join('; ')}. Se aplica al confirmar.
                  </p>
                )}
              </div>
            )}
            {productos.length === 0 ? (
              <div className={tarjeta + ' text-center py-8'}><p style={{ color: C.gris }}>Sin productos asignados</p></div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px] items-start">
                <div className={tarjeta + ' flex flex-col'}>
                  <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_140px_150px_110px] gap-2 text-[11.5px] uppercase tracking-wide font-bold pb-1" style={{ color: C.gris }}>
                    <span>Producto</span><span>Precio</span><span className="text-center">Cantidad</span><span className="text-right">Subtotal</span>
                  </div>
                  {productos.map((p, i) => {
                    const esOrden = compraEditId && estadoPrevioCompra === 'borrador'
                    const marcar = () => setLlego(prev => {
                      const n = { ...prev, [p.sku]: !prev[p.sku] }
                      try { localStorage.setItem(claveLlego(compraEditId), JSON.stringify(n)) } catch { /* sin guardar en el equipo */ }
                      return n
                    })
                    const ult = ultimosPrecios[p.sku]
                    const precio = precioDe(p)
                    const cambio = ult && precio && Math.abs(precio - ult.precio) >= 1 ? precio - ult.precio : 0
                    const cant = parseFloat(cantidades[p.sku] || 0)
                    return (
                      <div key={p.sku} className="py-2.5 flex flex-col gap-1" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                        <div className="grid grid-cols-[minmax(0,1fr)_104px_124px] sm:grid-cols-[minmax(0,1fr)_140px_150px_110px] gap-2 items-center">
                          <div className="min-w-0 leading-tight">
                            <b className="block text-[14.5px]">{p.nombre}</b>
                            <span className="text-[12px]" style={{ color: C.gris }}>{[p.presentacion, ult ? `la última vez ${$(ult.precio)}` : 'primera compra'].filter(Boolean).join(' · ')}</span>
                          </div>
                          <InputDinero value={preciosCompra[p.sku] ?? ''} onChange={e => setPreciosCompra(prev => ({ ...prev, [p.sku]: e.target.value }))} placeholder="$0" aria-label={`Precio ${p.nombre}`}
                            className={campo + ' font-bold text-right'} style={{ borderColor: cambio ? 'var(--acento)' : C.linea }} />
                          <span className="flex gap-1.5 items-center">
                            <input type="number" min="0" inputMode="decimal" value={cantidades[p.sku]} placeholder="0" aria-label={`Cantidad ${p.nombre}`} onChange={e => setCantidades(prev => ({ ...prev, [p.sku]: e.target.value }))}
                              className={campo + ' font-bold text-center min-w-0 flex-1'} style={{ borderColor: C.linea }} />
                            {esOrden && cant > 0 && (
                              <button type="button" aria-pressed={!!llego[p.sku]} onClick={marcar} aria-label={`${p.nombre}: ${llego[p.sku] ? 'llegó' : 'por revisar'}`}
                                className="shrink-0 rounded-xl min-h-[40px] px-2 text-[12px] font-bold" style={llego[p.sku] ? { background: C.verdeF, color: C.verde, boxShadow: `inset 0 0 0 1.5px ${C.verde}` } : { background: C.suave, color: C.gris }}>Llegó</button>
                            )}
                          </span>
                          <b className="hidden sm:block text-right tabular-nums" style={{ color: cant > 0 ? C.tinta : C.gris }}>{cant > 0 ? $(cant * precio) : '—'}</b>
                        </div>
                        {cambio !== 0 && <p className="text-[12.5px] font-bold" style={{ color: cambio > 0 ? C.ambar : C.verde }}>{cambio > 0 ? 'Subió' : 'Bajó'} {$(Math.abs(cambio))} ({Math.round(Math.abs(cambio) / ult.precio * 100)}%) frente a la compra del {fechaCorta(ult.fecha)}</p>}
                      </div>
                    )
                  })}
                </div>

                <aside className="lg:sticky lg:top-24 flex flex-col gap-2">
                  <div className={tarjeta + ' flex flex-col gap-2.5'}>
                    <span className="text-[12px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>Total de la compra</span>
                    <span className="font-extrabold text-[30px] tabular-nums leading-tight" style={titulo}>{$(totalCompra())}</span>
                    {compraEditId && estadoPrevioCompra === 'borrador' && (() => {
                      const pedidos = productos.filter(p => parseFloat(cantidades[p.sku] || 0) > 0)
                      const llegaron = pedidos.filter(p => llego[p.sku]).length
                      return pedidos.length > 0 && <span className="text-[13.5px] font-bold" style={{ color: llegaron === pedidos.length ? C.verde : C.gris }}>{llegaron === pedidos.length ? 'Llegó todo lo pedido' : `Llegaron ${llegaron} de ${pedidos.length} productos`}</span>
                    })()}
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Cómo se paga">
                      {[['cuenta_por_pagar', 'A crédito', `Vence ${fechaCorta(venceCompra(obtenerFechaActual(), proveedorSel, plazoDe(proveedorSel)))}`], ['pagado_momento', 'Pagada ya', 'Escoges la cuenta']].map(([id, t, sub]) => (
                        <button key={id} onClick={() => setEstadoPago(id)} aria-pressed={estadoPago === id} className="rounded-2xl px-3 py-2 text-left min-h-[58px] border-[1.5px] bg-white"
                          style={{ borderColor: estadoPago === id ? C.tinta : C.linea, boxShadow: estadoPago === id ? `inset 0 0 0 1px ${C.tinta}` : 'none' }}>
                          <b className="block text-[14px]">{t}</b><span className="text-[12px]" style={{ color: C.gris }}>{sub}</span>
                        </button>
                      ))}
                    </div>
                    {estadoPago === 'pagado_momento' && (
                      <select value={cuentaCompraId} onChange={e => setCuentaCompraId(e.target.value)} className={campo} style={{ borderColor: C.linea }}>
                        <option value="">¿De qué cuenta salió?</option>
                        {cuentas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                      </select>
                    )}
                    <button onClick={() => guardarCompra(estadoPago === 'pagado_momento' ? 'pagada' : 'confirmada')} disabled={guardando} className="min-h-[50px] rounded-2xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : 'Confirmar compra'}</button>
                    <button onClick={enviarOrden} disabled={guardando} className="min-h-[50px] rounded-2xl font-bold disabled:opacity-50" style={{ background: C.tinta, color: '#fff' }}>Enviar orden por WhatsApp</button>
                    <button onClick={() => guardarCompra('borrador')} disabled={guardando} className="min-h-[44px] rounded-2xl font-bold disabled:opacity-50" style={{ background: C.suave }}>Guardar orden</button>
                    {compraEditId && estadoPrevioCompra === 'borrador' && (
                      <button onClick={cancelarOrden} disabled={guardando} className="min-h-[44px] rounded-2xl font-bold disabled:opacity-50 bg-white" style={{ color: C.rojo, boxShadow: `inset 0 0 0 1.5px ${C.linea}` }}>Cancelar orden</button>
                    )}
                  </div>
                </aside>
              </div>
            )}
          </>
        )}

        {/* ---------- SUGERIDO ---------- */}
        {!proveedorSel && vista === 'sugerido' && (
          cargandoSugerido ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Calculando…</p> : (
            <>
              {insumos.length > 0 && (() => {
                const filas = insumos.map(p => {
                  const alcanza = p.alDia > 0 ? p.hay / p.alDia : null
                  const sugerido = Math.max(0, Math.ceil(p.alDia * diasCompra + (p.stock_minimo || 0) - p.hay))
                  const pedir = cantidadesEditadas['mp:' + p.sku] ?? String(sugerido)
                  return { ...p, alcanza, pedir }
                })
                const porProv = {}
                filas.forEach(f => { const k = f.proveedor_id || 'sin'; (porProv[k] = porProv[k] || []).push(f) })
                const hoyD = new Date(obtenerFechaActual() + 'T12:00:00')
                return (
                  <section className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-extrabold text-[19px]" style={titulo}>Insumos · para cuántos días alcanza</h2>
                      </div>
                      <div className="flex gap-1.5 items-center"><span className="text-[13px] font-bold" style={{ color: C.gris }}>Comprar para</span>{[7, 15, 30].map(d => chip(diasCompra === d, () => { setDiasCompra(d); setCantidadesEditadas(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith('mp:')))) }, `${d} días`, d))}</div>
                    </div>
                    <div className={`grid gap-3 items-start ${Object.keys(porProv).length > 1 ? 'xl:grid-cols-2' : ''}`}>
                      {Object.entries(porProv).map(([provId, items]) => {
                        const prov = proveedores.find(p => p.id === provId)
                        return (
                          <article data-fila key={provId} className={tarjeta + ' flex flex-col gap-1'}>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <h3 className="font-extrabold text-[16px]" style={titulo}>{prov?.nombre || 'Sin proveedor asignado'}</h3>
                              {prov && <button onClick={() => copiarPedido(prov, items.map(i => ({ nombre: i.nombre, presentacion: i.presentacion, cantidad: parseFloat(i.pedir) || 0 })))} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.suave, color: C.tinta }}>Pedir por WhatsApp</button>}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-[14px] tabular-nums" style={{ minWidth: 460 }}>
                                <thead><tr className="text-[11.5px] uppercase tracking-wide" style={{ color: C.gris }}><th className="text-left font-bold py-1.5">Insumo</th><th className="font-bold">Hay</th><th className="font-bold">Gasta/día</th><th className="font-bold">Alcanza</th><th className="font-bold">Pedir</th></tr></thead>
                                <tbody>
                                  {items.map(f => {
                                    const fin = f.alcanza != null ? new Date(hoyD.getTime() + Math.floor(f.alcanza) * 864e5) : null
                                    return (
                                      <tr key={f.sku} style={{ borderTop: `1px solid ${C.linea}` }}>
                                        <td className="py-2 pr-2"><b className="block leading-tight">{f.nombre}</b><span className="text-[12px]" style={{ color: C.gris }}>{f.presentacion}</span></td>
                                        <td className="text-center">{Math.round(f.hay * 10) / 10}</td>
                                        <td className="text-center">{f.alDia ? (Math.round(f.alDia * 10) / 10).toLocaleString('es-CO') : '—'}</td>
                                        <td className="text-center">{f.alcanza == null ? pill('Sin consumo', C.gris, C.suave) : f.alcanza < 4 ? pill(`${Math.floor(f.alcanza)} días · ${fin.toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric' })}`, C.rojo, C.rojoF) : f.alcanza < 10 ? pill(`${Math.floor(f.alcanza)} días`, C.ambar, C.ambarF) : pill(`${Math.floor(f.alcanza)} días`, C.verde, C.verdeF)}</td>
                                        <td className="text-center px-1"><input type="number" min="0" value={f.pedir} onChange={e => setCantidadesEditadas(prev => ({ ...prev, ['mp:' + f.sku]: e.target.value }))} aria-label={`Pedir ${f.nombre}`} className="w-20 text-center rounded-xl min-h-[38px] font-bold bg-white border" style={{ borderColor: C.linea }} /></td>
                                      </tr>
                                    )
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  </section>
                )
              })()}

              {(sugeridos.length > 0 || insumos.length === 0) && (
                <section className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-extrabold text-[19px]" style={titulo}>{insumos.length > 0 ? 'Productos de reventa · por día' : 'Por día de la semana'}</h2>
                    </div>
                    <div className="flex gap-1.5 overflow-x-auto">{DIAS_SEMANA.filter(d => d.id !== 0).map(d => chip(diaSemana === d.id, () => cambiarDiaSugerido(d.id), d.nombre.slice(0, 3), d.id))}</div>
                  </div>
                  {sugeridos.length === 0 ? <p className="text-sm py-6 text-center" style={{ color: C.gris }}>Sin productos por pedir</p> : (
                    <div className={`grid gap-3 items-start ${Object.keys(grupoPorProveedor()).length > 1 ? 'xl:grid-cols-2' : ''}`}>
                      {Object.entries(grupoPorProveedor()).map(([nombreProv, items]) => {
                        const prov = proveedores.find(p => p.nombre === nombreProv)
                        return (
                          <article key={nombreProv} className={tarjeta + ' flex flex-col gap-1'}>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <h3 className="font-extrabold text-[16px]" style={titulo}>{nombreProv}</h3>
                              {prov && <button onClick={() => copiarPedido(prov, items.map(p => ({ nombre: p.nombre, presentacion: p.presentacion, cantidad: parseFloat(cantidadesEditadas[p.sku] ?? p.cantidadSugerida) || 0 })))} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: C.suave, color: C.tinta }}>Pedir por WhatsApp</button>}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-[14px] tabular-nums" style={{ minWidth: 520 }}>
                                <thead><tr className="text-[11.5px] uppercase tracking-wide" style={{ color: C.gris }}><th className="text-left font-bold py-1.5">Producto</th><th className="font-bold">Stock</th><th className="font-bold">Mínimo</th><th className="font-bold">Prom. día</th><th className="font-bold">Base</th><th className="font-bold">Pedir</th></tr></thead>
                                <tbody>
                                  {items.map(p => (
                                    <tr key={p.sku} style={{ borderTop: `1px solid ${C.linea}` }}>
                                      <td className="py-2 pr-2">
                                        <b className="block leading-tight">{p.nombre}</b>
                                        <span className="text-[12px]" style={{ color: C.gris }}>{p.presentacion}</span>
                                        {p.ventasPorRuta.length > 0 && <button onClick={() => setExpandidoSku(expandidoSku === p.sku ? null : p.sku)} className="block text-[12px] font-bold underline" style={{ color: C.gris }}>{expandidoSku === p.sku ? 'Ocultar por ruta' : 'Ver por ruta'}</button>}
                                        {expandidoSku === p.sku && p.ventasPorRuta.map(([ruta, cant]) => <span key={ruta} className="block text-[12px]" style={{ color: C.gris }}>{ruta}: <b>{cant}</b></span>)}
                                      </td>
                                      <td className="text-center" style={{ color: p.stockActual < (p.stock_minimo || 0) ? C.rojo : C.tinta, fontWeight: p.stockActual < (p.stock_minimo || 0) ? 700 : 400 }}>{p.stockActual}</td>
                                      <td className="text-center">{p.stock_minimo || 0}</td>
                                      <td className="text-center">{p.promedioVentas}</td>
                                      <td className="text-center px-1"><input type="number" min="0" placeholder="—" value={basesManuales[p.sku] ?? ''} onChange={e => setBasesManuales(prev => ({ ...prev, [p.sku]: e.target.value }))} onBlur={e => guardarBaseManual(p.id, e.target.value)} aria-label={`Base manual ${p.nombre}`} className="w-16 text-center rounded-xl min-h-[38px] bg-white border" style={{ borderColor: C.linea }} /></td>
                                      <td className="text-center px-1"><input type="number" min="0" value={cantidadesEditadas[p.sku] ?? p.cantidadSugerida} onChange={e => setCantidadesEditadas(prev => ({ ...prev, [p.sku]: e.target.value }))} aria-label={`Pedir ${p.nombre}`} className="w-20 text-center rounded-xl min-h-[38px] font-bold bg-white border" style={{ borderColor: C.linea }} /></td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>
              )}
            </>
          )
        )}

        {/* ---------- HISTORIAL ---------- */}
        {!proveedorSel && vista === 'historial' && (
          <>
            <div className="flex flex-wrap gap-2 items-center justify-between">
              <select value={historialProveedor} onChange={e => setHistorialProveedor(e.target.value)} className="bg-white rounded-full px-4 min-h-[38px] text-[13.5px] font-bold outline-none" style={{ color: C.tinta }} aria-label="Proveedor">
                <option value="">Todos los proveedores</option>
                {proveedores.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select>
              <div className="flex gap-1.5 flex-wrap">{[['semana', 'Semana'], ['este_mes', 'Este mes'], ['mes', '30 días'], ['año', 'Año'], ['fechas', 'Fechas']].map(([id, t]) => chip(historialPeriodo === id, () => setHistorialPeriodo(id), t, id))}</div>
            </div>
            {historialPeriodo === 'fechas' && (
              <div className="flex flex-wrap gap-2 items-center">
                <CampoFecha value={historialDesde} max={historialHasta} onChange={e => e.target.value && setHistorialDesde(e.target.value)} className="bg-white rounded-full px-4 min-h-[38px] text-[13.5px] font-bold" aria-label="Desde" />
                <span className="text-[13px]" style={{ color: C.gris }}>a</span>
                <CampoFecha value={historialHasta} min={historialDesde} max={obtenerFechaActual()} onChange={e => e.target.value && setHistorialHasta(e.target.value)} className="bg-white rounded-full px-4 min-h-[38px] text-[13.5px] font-bold" aria-label="Hasta" />
              </div>
            )}
            <div className="flex flex-wrap gap-2 items-center justify-between">
              <input value={historialBuscar} onChange={e => setHistorialBuscar(e.target.value)} placeholder="Buscar producto o proveedor" aria-label="Buscar producto o proveedor"
                className="bg-white rounded-full px-4 min-h-[38px] text-[14px] outline-none flex-1 min-w-[220px] max-w-[420px]" style={{ color: C.tinta }} />
              <div className="flex gap-1.5 flex-wrap">{[['todas', 'Todas'], ['credito', 'A crédito'], ['pagada', 'Pagadas'], ['orden', 'Órdenes'], ['cancelada', 'Canceladas']].map(([id, t]) => chip(historialEstado === id, () => setHistorialEstado(id), t, 'e' + id))}</div>
            </div>
            <div className={tarjeta + ' flex flex-wrap justify-between items-center gap-3'}>
              <div>
                <span className="text-[13px] font-bold" style={{ color: C.gris }}>{historialProveedor ? proveedores.find(p => p.id === historialProveedor)?.nombre : 'Todos los proveedores'} · {nombrePeriodo}{textoBuscar ? ` · "${historialBuscar.trim()}"` : ''}</span>
                <span className="block"><b className="font-extrabold text-[24px] tabular-nums" style={titulo}>{$(historialVista === 'producto' && textoBuscar ? historialPorProducto.reduce((s, x) => s + x.valor, 0) : historialTotal)}</b> <span className="text-[13px]" style={{ color: C.gris }}>· {historialValidas.length} compras</span></span>
              </div>
              <div className="flex gap-1.5 flex-wrap">{[['compras', 'Compras'], ['producto', 'Por producto']].map(([id, t]) => chip(historialVista === id, () => setHistorialVista(id), t, 'v' + id))}</div>
              {historialProveedor && historialValidas.length > 0 && (
                <button onClick={() => setImprimiendo({ tipo: 'proveedor', proveedor: proveedores.find(p => p.id === historialProveedor), compras: historialValidas, periodo: nombrePeriodo })}
                  className="px-4 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Imprimir el rango</button>
              )}
              {historialProveedor && <button onClick={() => setEstadoCuenta({ id: historialProveedor, nombre: proveedores.find(p => p.id === historialProveedor)?.nombre || 'Proveedor' })}
                className="px-4 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Estado de cuenta</button>}
            </div>
            {!cargandoHistorial && historialVista === 'producto' && (
              historialPorProducto.length === 0 ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Sin productos comprados con estos filtros</p> : (
                <div className={tarjeta + ' flex flex-col py-1.5'}>
                  {historialPorProducto.map((x, i) => (
                    <div key={x.sku} className="py-2.5 flex justify-between gap-3 text-[14px]" style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                      <span className="min-w-0 leading-tight"><b>{x.nombre}</b>
                        <span className="block text-[12.5px] tabular-nums" style={{ color: C.gris }}>{x.cantidad.toLocaleString('es-CO')} und · {x.compras.size} {x.compras.size === 1 ? 'compra' : 'compras'} · promedio {$(x.cantidad ? x.valor / x.cantidad : 0)} · última {$(x.ultimo?.precio)} el {fechaCorta(x.ultimo?.fecha)}</span>
                      </span>
                      <b className="tabular-nums shrink-0">{$(x.valor)}</b>
                    </div>
                  ))}
                </div>
              )
            )}
            {cargandoHistorial ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>
              : historialVista === 'producto' ? null
              : historialFiltradas.length === 0 ? <p className="text-sm py-10 text-center" style={{ color: C.gris }}>{historialCompras.length ? 'Ninguna compra con estos filtros' : 'Sin compras en este periodo'}</p> : (
                <div className={tarjeta + ' flex flex-col py-1.5'}>
                  {historialFiltradas.map((c, i) => (
                    <div key={c.id} style={{ borderTop: i ? `1px solid ${C.linea}` : 0 }}>
                      <button onClick={() => toggleExpandirHistorial(c)} className="w-full py-2.5 grid grid-cols-[84px_minmax(0,1fr)_auto_auto] gap-3 items-center text-left text-[14px]">
                        <b className="tabular-nums">{fechaCorta(c.fecha)}</b>
                        <span className="truncate" style={{ color: historialProveedor ? C.gris : C.tinta }}>{historialProveedor ? '' : c.proveedores?.nombre}</span>
                        {c.estado === 'borrador' ? pill('Orden', C.gris, C.suave) : c.estado === 'cancelada' ? pill('Cancelada', C.gris, C.suave) : c.estado === 'pagada' || c.estado_pago === 'pagado_momento' ? pill('Pagada', C.verde, C.verdeF) : pill('A crédito', C.ambar, C.ambarF)}
                        <b className="tabular-nums text-right">{$(c.total)}</b>
                      </button>
                      {historialExpandido === c.id && (
                        <div className="pb-3 flex flex-col gap-1">
                          {(historialDetalle[c.id] || []).map(d => (
                            <div key={d.sku} className="flex justify-between text-[13px]" style={{ color: C.gris }}><span>{productosNombrePorSku[d.sku] || d.sku} x{d.cantidad} · {$(d.precio_unitario)}</span><b className="tabular-nums" style={{ color: C.tinta }}>{$(d.total)}</b></div>
                          ))}
                          <span className="flex gap-2 flex-wrap mt-1">
                            <button onClick={() => prepararImprimirCompra(c)} className="px-3 min-h-[34px] rounded-lg text-[13px] font-bold" style={{ background: C.suave }}>Imprimir esta compra</button>
                            {usuario?.gerencia && c.estado !== 'borrador' && c.estado !== 'cancelada' && corrigiendoCompra?.id !== c.id && <button onClick={() => setCorrigiendoCompra(c)} className="px-3 min-h-[34px] rounded-lg text-[13px] font-bold" style={{ background: C.suave }}>Corregir</button>}
                          </span>
                          {corrigiendoCompra?.id === c.id && <CorregirCompra compra={c} usuario={usuario} onCerrar={() => setCorrigiendoCompra(null)}
                            onListo={() => { setCorrigiendoCompra(null); setHistorialDetalle(prev => { const n = { ...prev }; delete n[c.id]; return n }); setHistorialExpandido(null); cargarHistorial() }} />}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
          </>
        )}
      </div>
    </div>
  )
}
