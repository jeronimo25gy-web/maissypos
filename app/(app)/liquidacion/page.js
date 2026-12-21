'use client'
import { useAtras } from '@/lib/atras'
import { esDeVehiculo } from '@/lib/gastos'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { inicioDelRol } from '@/lib/navegacion'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { crearAlertaAdmin } from '@/lib/alertas-admin'
import { puedeVerModulo, puedeAnular } from '@/lib/permisos'
import { PageHeader } from '@/components/ui'
import { verSoporte } from '@/lib/soportes'
import ComprobantesTransferencia, { totalesComprobantes, comprobanteDesdeFila, comprobanteEditable, sincronizarPagoTransferencia, ligarPagosConComprobantes, unirPagoAComprobante, comprobantePropioDePago, REF_INCLUYE } from '@/components/ComprobantesTransferencia'
import InputDinero from '@/components/InputDinero'
import { proveedorParaReponer, anotarDiferenciaReliquidacion } from '@/lib/inventario-helpers'
import { ordenarPorDespacho } from '@/lib/orden-productos'
import { cargarPromos, promoVigente, precioConPromo, precioSinTicket, valorPorGrupo, ticketsPorSku } from '@/lib/promociones'
import CampoFecha from '@/components/CampoFecha'
import { descuentosDeTickets } from '@/lib/descuentos-ticket'
import { cuentaEfectivoGeneral } from '@/lib/cuenta-pago'
import BuscarCliente from '@/components/BuscarCliente'
import { paginado } from '@/lib/paginar'
import { clientesDeEmpresa, creditosPendientesEmpresa, otraRuta, agruparCreditosPorCliente, grupoDelCredito } from '@/lib/cartera-ruta'
import { invalidarPendientes } from '@/lib/pendientes'
import CorreccionesPorRevisar from './CorreccionesPorRevisar'
import { rangoQuincena, nombreQuincena } from '@/lib/nomina'

const UMBRAL_ALERTA_DIFERENCIA = 50000

export default function Liquidacion() {
  const [usuario, setUsuario] = useState(null)
  // Reaperturas de la liquidación abierta: solicitudes, permisos y correcciones.
  const [reaperturas, setReaperturas] = useState([])
  const [pedirMotivo, setPedirMotivo] = useState(null) // { modo: 'reabrir' | 'solicitar', motivo }
  // Confirmada hoy: se corrige libre hasta la medianoche; el candado empieza mañana.
  const [confirmadaHoy, setConfirmadaHoy] = useState(false)
  const [vendedores, setVendedores] = useState([])
  const [despachos, setDespachos] = useState([])
  const [despachoSel, setDespachoSel] = useState(null)
  const [grupoDespachoIds, setGrupoDespachoIds] = useState([])
  const [gruposExpandidos, setGruposExpandidos] = useState(new Set())
  const [detalle, setDetalle] = useState([])
  const [transRecibidas, setTransRecibidas] = useState([])
  const [transEnviadasHoy, setTransEnviadasHoy] = useState([])
  const [productosMap, setProductosMap] = useState({})
  const [base, setBase] = useState(0)
  const [devoluciones, setDevoluciones] = useState({})
  const [cambios, setCambios] = useState({})
  const [efectivo, setEfectivo] = useState('')
  // Vendedor que también es proveedor (Maestros, "Se cruza con proveedor"):
  // parte de lo que entrega se cruza con lo que la empresa le debe.
  const [cruce, setCruce] = useState('')
  const [mostrarCruce, setMostrarCruce] = useState(false)
  // Proveedor del cruce: el que ya quedó en el abono de esta liquidación, o el
  // escogido; si no, el del vendedor (Yeimer). Cualquier ruta puede cruzar: el
  // 7 nov la plata de Camilo se le dio a Yeimer para sus compras.
  const [provCruce, setProvCruce] = useState(null)
  const [proveedoresCruce, setProveedoresCruce] = useState([])
  useEffect(() => {
    supabase.from('proveedores').select('id, nombre').eq('empresa_id', getEmpresaId()).order('nombre').then(({ data }) => setProveedoresCruce(data || []))
  }, [])
  // Transferencias comprobante por comprobante: solo las verificadas cuentan
  // como plata entregada; las "por verificar" quedan como deuda del vendedor.
  const [comprobantes, setComprobantes] = useState([])
  const [fiados, setFiados] = useState([{ nombre: '', valor: '', fecha_pago: '', cartera_fiados_id: '' }])
  const [pagosFiados, setPagosFiados] = useState([{ cartera_fiados_id: '', nombre_manual: '', valor: '' }])
  const [fiadosPendientes, setFiadosPendientes] = useState([])
  // Lo que ya habia guardado de esta liquidacion al abrirla: cuando se guardo
  // (para avisar si otra persona la guardo mientras tanto) y cuanto se abono
  // a cada credito (ese abono ya esta descontado del saldo que se ve).
  const [guardadaAlAbrir, setGuardadaAlAbrir] = useState(null)
  const [abonosPreviosPorCredito, setAbonosPreviosPorCredito] = useState({})
  // Clientes de toda la empresa, para fiar escogiendo el cliente: el crédito queda
  // en la cartera de la ruta que lo atiende. Los de esta ruta van primero.
  const [clientesRuta, setClientesRuta] = useState([])
  const deEstaRuta = (x) => !despachoSel?.ruta_id || x.ruta_id === despachoSel.ruta_id
  // Créditos de esta ruta o de su vendedor (para juntar por nombre los que no tienen cliente).
  const creditoPropio = (f) => deEstaRuta(f) || (despachoSel?.vendedor_id && f.vendedor_id === despachoSel.vendedor_id)
  const opcionCliente = (c) => [c.nombre, [c.edificio, c.apto].filter(Boolean).filter(t => !c.nombre.includes(t)).join(' ')].filter(Boolean).join(' · ')
  // Lo escrito a mano solo se liga a un cliente de esta ruta; uno de otra ruta se escoge de la lista.
  const clienteDeOpcion = (texto) => clientesRuta.filter(deEstaRuta).find(c => opcionCliente(c).toLowerCase() === (texto || '').trim().toLowerCase())
  // Clientes que ya deben en Cartera (rutas sin rutero: el cliente solo existe
  // como nombre en sus créditos). Escogerlo suma el crédito a la misma cuenta.
  const normNombre = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
  const deudoresRuta = () => {
    const vistos = new Set(clientesRuta.filter(deEstaRuta).map(c => normNombre(opcionCliente(c))))
    const lista = []
    fiadosPendientes.filter(creditoPropio).forEach(f => {
      const k = normNombre(f.nombre_cliente)
      if (!k || vistos.has(k) || (f.cliente_id && clientesRuta.some(c => c.id === f.cliente_id))) return
      vistos.add(k); lista.push(f)
    })
    return lista
  }
  // Abonos a créditos: una sola opción por cliente con todo lo que debe. Se
  // liga al crédito más viejo con saldo y, al guardar, lo que sobra paga los
  // demás créditos del cliente del más viejo al más nuevo (ver pagosRepartidos).
  const gruposCredito = () => agruparCreditosPorCliente(fiadosPendientes)
  // Se arma al pintar (usa $, que se define más abajo).
  const opcionesCredito = () => [
    ...clientesRuta.map(c => ({ ...c, id: 'c:' + c.id, nombre: opcionCliente(c), nombreCredito: opcionCliente(c), clienteId: c.id, detalle: (() => { const d = fiadosPendientes.filter(x => x.cliente_id === c.id).reduce((t, x) => t + Number(x.saldo || 0), 0); return [otraRuta(c, despachoSel?.ruta_id) && `Lo cobra ${otraRuta(c, despachoSel?.ruta_id)}`, c.barrio, d ? `Ya debe ${$(d)}` : ''].filter(Boolean).join(' · ') })() })),
    ...deudoresRuta().map(f => ({ id: 'd:' + f.id, nombre: f.nombre_cliente, nombreCredito: f.nombre_cliente, clienteId: f.cliente_id || null, detalle: `Ya debe ${$(fiadosPendientes.filter(creditoPropio).filter(x => normNombre(x.nombre_cliente) === normNombre(f.nombre_cliente)).reduce((t, x) => t + Number(x.saldo || 0), 0))}` })),
  ]
  const elegirCliente = (texto) => {
    const c = clienteDeOpcion(texto)
    if (c) return { nombre: texto, cliente_id: c.id }
    const k = normNombre(texto)
    const deudor = k && fiadosPendientes.filter(creditoPropio).find(f => normNombre(f.nombre_cliente) === k)
    if (deudor) return { nombre: deudor.nombre_cliente, cliente_id: deudor.cliente_id || null }
    return { nombre: texto, cliente_id: null }
  }
  // Categorías de gasto de ruta: las mismas de Mi ruta (categorias_gasto, tipo
  // ruta), configurables por empresa. Si no hay ninguna, las de siempre.
  const [CATEGORIAS_GASTOS, setCategoriasGastos] = useState(['Gasolina', 'Viaticos', 'Prestamo al vendedor', 'Bolsas', 'Parqueadero', 'Otro'])
  const [gastos, setGastos] = useState([{ categoria: '', concepto: '', valor: '' }])
  // Insumos que la ruta puede comprar con la plata de la venta (aceite, bolsas…):
  // la compra va en Gastos de ruta para que cuadre la plata, pero entra al
  // inventario y no cuenta como gasto (su costo ya lo lleva Costos).
  const [insumos, setInsumos] = useState([])
  // Gastos que el vendedor pagó con la plata de la ruta pero son de la empresa
  // (centro de distribución, planta, oficina): cuadran la plata igual, pero van
  // con las categorías de Gastos y no cuentan como costo de la ruta.
  const [categoriasEmpresa, setCategoriasEmpresa] = useState([])
  // Carros de la empresa: la gasolina se carga al carro que la usó (por
  // defecto el de la ruta; puede ser otro si se varó, o dos el mismo día).
  const [vehiculos, setVehiculos] = useState([])
  // Categorías con la marca "Es de un vehículo" (de ruta y de empresa).
  const [catsVehiculo, setCatsVehiculo] = useState([])
  useEffect(() => {
    supabase.from('vehiculos').select('id, placa, marca, ruta_id, estado, rutas(nombre)').eq('empresa_id', getEmpresaId()).order('placa').then(({ data }) => setVehiculos((data || []).filter(v => v.estado !== 'inactivo' && v.estado !== false)))
    supabase.from('categorias_gasto').select('nombre, de_vehiculo').eq('tipo', 'admin').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
      .then(({ data }) => { setCategoriasEmpresa((data || []).map(c => c.nombre).filter(n => !/p[eé]rdida/i.test(n))); setCatsVehiculo(v => [...v.filter(c => c.tipo !== 'admin'), ...(data || []).map(c => ({ ...c, tipo: 'admin' }))]) })
    supabase.from('productos').select('sku, nombre').eq('empresa_id', getEmpresaId()).eq('estado', true).eq('tipo', 'materia_prima').order('nombre').then(({ data }) => setInsumos(data || []))
    supabase.from('categorias_gasto').select('nombre, de_vehiculo').eq('tipo', 'ruta').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
      .then(({ data }) => { if (data?.length) setCategoriasGastos([...data.map(c => c.nombre).filter(n => n !== 'Otro'), 'Otro']); setCatsVehiculo(v => [...v.filter(c => c.tipo !== 'ruta'), ...(data || []).map(c => ({ ...c, tipo: 'ruta' }))]) })
  }, [])
  const [descuentos, setDescuentos] = useState([{ sku: '', concepto: '', valor: '' }])
  const [obsequios, setObsequios] = useState([{ sku: '', cantidad: '', autorizado_por: '' }])
  const [consumoPropio, setConsumoPropio] = useState([{ sku: '', cantidad: '' }])
  // momento: 'ruta' = lo entrego durante el recorrido (sale de lo vendido);
  // 'devolucion' = al llegar, de lo que trajo de vuelta (sale de la devolucion).
  const [mercEnviada, setMercEnviada] = useState([{ vendedor_id: '', sku: '', cantidad: '', momento: 'ruta' }])
  const [paso, setPaso] = useState(1)
  const [guardando, setGuardando] = useState(false)
  const [guardado, setGuardado] = useState(false)
  const [cargadoDeKiosco, setCargadoDeKiosco] = useState(false)
  // Liquidacion que el vendedor envio desde el kiosco y espera aprobacion.
  const [borrador, setBorrador] = useState(null)
  const [ventasRuta, setVentasRuta] = useState([])
  const [fechaLiquidados, setFechaLiquidados] = useState(obtenerFechaActual())
  const [abriendo, setAbriendo] = useState(null)
  const [nuevoRecibo, setNuevoRecibo] = useState({ vendedor_id: '', sku: '', cantidad: '' })
  const [guardandoRecibo, setGuardandoRecibo] = useState(false)
  const [errorRecibo, setErrorRecibo] = useState('')
  const [pendientesComoOrigen, setPendientesComoOrigen] = useState([])
  const [pendientesComoDestino, setPendientesComoDestino] = useState([])
  const [procesandoConfirmacion, setProcesandoConfirmacion] = useState(false)
  // Bandeja: lo que declaro el vendedor (por aprobar) y como quedaron las liquidadas.
  const [infoBandeja, setInfoBandeja] = useState({ borr: {}, liq: {} })
  const [pestana, setPestana] = useState('devolucion')
  const [abiertas, setAbiertas] = useState(new Set())
  const [verRecibo, setVerRecibo] = useState(false)
  const [sinEmpleado, setSinEmpleado] = useState(false)
  const router = useRouter()

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (!puedeVerModulo(parsed, 'liquidacion', ['admin', 'auxiliar'])) { router.push('/kiosco'); return }
    setUsuario(parsed)
    const desp = new URLSearchParams(window.location.search).get('despacho')
    if (desp) {
      supabase.from('despachos_encab').select('fecha').eq('id', desp).eq('empresa_id', getEmpresaId()).maybeSingle().then(({ data }) => {
        if (!data) { cargarDespachos(obtenerFechaActual()); return }
        abrirDespachoPorId(desp, data.fecha)
      })
    } else cargarDespachos(obtenerFechaActual())
    cargarVendedores()
  }, [])

  // Abre una liquidación por su despacho (enlace con ?despacho= o la lista de
  // correcciones por revisar).
  const abrirDespachoPorId = async (desp, fecha) => {
    setFechaLiquidados(fecha)
    const lista = await cargarDespachos(fecha)
    const d = (lista || []).find(x => x.id === desp || (x._grupoIds || []).includes(desp))
    if (d) { setPaso(2); seleccionarDespacho(d) }
  }

  const cargarVendedores = async () => {
    const { data } = await supabase.from('vendedores').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    if (data) setVendedores(data)
  }

  // El vendedor que se esta liquidando aca no tiene sesion propia de Kiosco, asi que el
  // admin/auxiliar confirma o rechaza en su nombre las transferencias pendientes -- mismo
  // patron de app/kiosco/page.js (cargarPendientesConfirmar / cargarPendientesConfirmarComoDestino).
  const cargarPendientesComoOrigen = async (vendId) => {
    const { data } = await supabase.from('transferencias_mercancia').select('*, destino:vendedor_destino_id(nombre)')
      .eq('vendedor_origen_id', vendId).eq('origen_registro', 'receptor').eq('estado', 'pendiente_confirmacion')
      .eq('empresa_id', getEmpresaId()).order('created_at', { ascending: true })
    setPendientesComoOrigen(data || [])
  }

  const cargarPendientesComoDestino = async (vendId) => {
    const { data } = await supabase.from('transferencias_mercancia').select('*, origen:vendedor_origen_id(nombre)')
      .eq('vendedor_destino_id', vendId).eq('origen_registro', 'emisor').eq('estado', 'pendiente_confirmacion')
      .eq('empresa_id', getEmpresaId()).order('created_at', { ascending: true })
    setPendientesComoDestino(data || [])
  }

  const confirmarPendiente = async (t, esOrigen) => {
    setProcesandoConfirmacion(true)
    const { error } = await supabase.from('transferencias_mercancia').update({ estado: 'aplicada' }).eq('id', t.id).eq('empresa_id', getEmpresaId())
    setProcesandoConfirmacion(false)
    if (error) { alert('Error: ' + error.message); return }
    if (esOrigen) setPendientesComoOrigen(prev => prev.filter(p => p.id !== t.id))
    else setPendientesComoDestino(prev => prev.filter(p => p.id !== t.id))
    seleccionarDespacho(despachoSel)
  }

  const rechazarPendiente = async (t, esOrigen) => {
    setProcesandoConfirmacion(true)
    const empresaId = getEmpresaId()
    const { error } = await supabase.from('transferencias_mercancia').update({ estado: 'rechazada' }).eq('id', t.id).eq('empresa_id', empresaId)
    if (error) { alert('Error: ' + error.message); setProcesandoConfirmacion(false); return }
    const nombreProd = productosMap[t.sku]?.nombre || t.sku
    const mensaje = esOrigen
      ? `${despachoSel?.vendedores?.nombre || 'Un vendedor'} rechazo la transferencia de ${t.cantidad} ${nombreProd} que ${t.destino?.nombre || 'otro vendedor'} dijo haber recibido`
      : `${despachoSel?.vendedores?.nombre || 'Un vendedor'} rechazo la transferencia de ${t.cantidad} ${nombreProd} que ${t.origen?.nombre || 'otro vendedor'} dijo haberle enviado`
    await crearAlertaAdmin({
      empresaId, tipo: 'transferencia_rechazada', mensaje,
      referenciaTipo: 'transferencia_mercancia', referenciaId: t.id
    })
    setProcesandoConfirmacion(false)
    if (esOrigen) setPendientesComoOrigen(prev => prev.filter(p => p.id !== t.id))
    else setPendientesComoDestino(prev => prev.filter(p => p.id !== t.id))
  }

  const registrarMercanciaRecibida = async () => {
    if (!nuevoRecibo.vendedor_id || !nuevoRecibo.sku || !parseFloat(nuevoRecibo.cantidad || 0)) {
      setErrorRecibo('Completa vendedor, producto y cantidad')
      return
    }
    setGuardandoRecibo(true)
    setErrorRecibo('')
    const empresaId = getEmpresaId()
    const fecha = despachoSel.fecha
    const { data: existente } = await supabase
      .from('transferencias_mercancia')
      .select('id')
      .eq('vendedor_origen_id', nuevoRecibo.vendedor_id)
      .eq('vendedor_destino_id', despachoSel.vendedor_id)
      .eq('sku', nuevoRecibo.sku)
      .eq('fecha', fecha)
      .eq('empresa_id', empresaId)
    if (existente && existente.length > 0) {
      setErrorRecibo('Ya hay una transferencia registrada para este producto en este despacho')
      setGuardandoRecibo(false)
      return
    }
    const cantidad = parseFloat(nuevoRecibo.cantidad)
    const precio = getPrecio(nuevoRecibo.sku)
    const { error } = await supabase.from('transferencias_mercancia').insert({
      empresa_id: empresaId, fecha, created_at: new Date().toISOString(),
      vendedor_origen_id: nuevoRecibo.vendedor_id, vendedor_destino_id: despachoSel.vendedor_id,
      sku: nuevoRecibo.sku, cantidad, valor_unitario: precio, valor_total: cantidad * precio,
      estado: 'pendiente_confirmacion', aplicada: false, origen_registro: 'receptor'
    })
    if (error) { setErrorRecibo('Error: ' + error.message); setGuardandoRecibo(false); return }
    const nombreOrigen = vendedores.find(v => v.id === nuevoRecibo.vendedor_id)?.nombre || 'un vendedor'
    const nombreProd = productosMap[nuevoRecibo.sku]?.nombre || nuevoRecibo.sku
    await crearAlertaAdmin({
      empresaId,
      tipo: 'transferencia_pendiente',
      mensaje: `${despachoSel.vendedores?.nombre || 'Un vendedor'} registro haber recibido ${cantidad} ${nombreProd} de ${nombreOrigen}, pendiente de que ${nombreOrigen} lo confirme`,
      referenciaTipo: 'transferencia_mercancia',
    })
    setNuevoRecibo({ vendedor_id: '', sku: '', cantidad: '' })
    setGuardandoRecibo(false)
    seleccionarDespacho(despachoSel)
  }

  // Un vendedor puede tener varios despachos_encab el mismo dia (se le agrego producto
  // a mitad de jornada) -- se agrupan por vendedor_id+fecha para liquidarlos juntos.
  // El "ancla" del grupo (mas antiguo por created_at) es el despacho_id al que quedan
  // ligados liquidaciones/liquidaciones_detalle/etc, igual que si fuera uno solo.
  // conLiquidacion: despachos ya liquidados con su propia liquidación (dos
  // turnos del mismo vendedor el mismo día): cada uno va aparte, no se juntan.
  const agruparPorVendedorYFecha = (rows, conLiquidacion = null) => {
    const grupos = {}
    rows.forEach(d => {
      const key = conLiquidacion?.has(d.id) ? `${d.vendedor_id}_${d.fecha}_${d.id}` : `${d.vendedor_id}_${d.fecha}`
      if (!grupos[key]) {
        grupos[key] = { ...d, _grupoIds: [d.id], _rutasNombres: d.rutas?.nombre ? [d.rutas.nombre] : [], _todos: [d] }
      } else {
        const g = grupos[key]
        g._grupoIds.push(d.id)
        g._todos.push(d)
        g.total_und = (g.total_und || 0) + (d.total_und || 0)
        g.total_valor = (g.total_valor || 0) + (d.total_valor || 0)
        if (d.rutas?.nombre && !g._rutasNombres.includes(d.rutas.nombre)) g._rutasNombres.push(d.rutas.nombre)
        if (d.created_at && g.created_at && d.created_at < g.created_at) {
          grupos[key] = { ...d, _grupoIds: g._grupoIds, _rutasNombres: g._rutasNombres, total_und: g.total_und, total_valor: g.total_valor, _todos: g._todos }
        }
      }
    })
    return Object.values(grupos)
  }

  const cargarDespachos = async (fechaLiq) => {
    const { data: pendientes } = await supabase
      .from('despachos_encab')
      .select('*, rutas(nombre), vendedores(nombre, proveedor_cruce_id, proveedores(nombre))')
      .in('estado', ['despachado', 'por_aprobar'])
      .eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: true })
    const { data: liquidados } = await supabase
      .from('despachos_encab')
      .select('*, rutas(nombre), vendedores(nombre, proveedor_cruce_id, proveedores(nombre))')
      .eq('fecha', fechaLiq)
      .eq('estado', 'liquidado')
      .eq('empresa_id', getEmpresaId())
      .order('created_at', { ascending: false })
    const idsPend = (pendientes || []).filter(d => d.estado === 'por_aprobar').map(d => d.id)
    const idsLiq = (liquidados || []).map(d => d.id)
    const [{ data: bs }, { data: ds }] = await Promise.all([
      idsPend.length ? supabase.from('liquidaciones_borrador').select('despacho_id, efectivo_declarado, diferencia, enviado_at, enviado_por').in('despacho_id', idsPend).eq('estado', 'por_aprobar').eq('empresa_id', getEmpresaId()) : Promise.resolve({ data: [] }),
      idsLiq.length ? supabase.from('liquidaciones_detalle').select('despacho_id, efectivo, diferencia').in('despacho_id', idsLiq).eq('empresa_id', getEmpresaId()) : Promise.resolve({ data: [] }),
    ])
    setInfoBandeja({ borr: Object.fromEntries((bs || []).map(b => [b.despacho_id, b])), liq: Object.fromEntries((ds || []).map(x => [x.despacho_id, x])) })
    // Los liquidados que tienen su propia liquidación no se juntan entre sí; los
    // que se liquidaron junto con otro (sin resumen propio) van con el más antiguo.
    const propios = new Set((ds || []).map(x => x.despacho_id))
    const liqOrden = [...(liquidados || [])].sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''))
    const anclaDe = {}
    liqOrden.forEach(d => { const k = `${d.vendedor_id}_${d.fecha}`; if (propios.has(d.id) && !anclaDe[k]) anclaDe[k] = d.id })
    const sueltos = new Set(liqOrden.filter(d => !propios.has(d.id) || anclaDe[`${d.vendedor_id}_${d.fecha}`] !== d.id).filter(d => propios.has(d.id)).map(d => d.id))
    const lista = [...agruparPorVendedorYFecha(pendientes || []), ...agruparPorVendedorYFecha(liquidados || [], sueltos)]
    setDespachos(lista)
    return lista
  }

  const cargarReaperturas = async (id) => {
    const [{ data }, { data: det }] = await Promise.all([
      // Una liquidación agrupada guarda la reapertura con otro despacho del grupo.
      supabase.from('liquidaciones_reaperturas').select('*').or(`despacho_id.eq.${id},despacho_ids.cs.{${id}}`).eq('empresa_id', getEmpresaId()).order('created_at', { ascending: false }),
      supabase.from('liquidaciones_detalle').select('created_at').eq('despacho_id', id).eq('empresa_id', getEmpresaId()).order('created_at', { ascending: false }).limit(1),
    ])
    setReaperturas(data || [])
    setConfirmadaHoy(!!det?.[0] && new Date(det[0].created_at).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) === new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }))
  }

  // Consumo propio solo llega a nomina si el vendedor tiene un empleado ligado.
  useEffect(() => {
    if (!despachoSel?.vendedor_id) { setSinEmpleado(false); return }
    supabase.from('empleados').select('id', { count: 'exact', head: true }).eq('vendedor_id', despachoSel.vendedor_id).eq('empresa_id', getEmpresaId())
      .then(({ count }) => setSinEmpleado(!count))
  }, [despachoSel?.vendedor_id])

  const seleccionarDespacho = async (d) => {
    if (abriendo) return
    setAbriendo(d.id)
    try { await abrirDespacho(d) } finally { setAbriendo(null) }
  }
  const abrirDespacho = async (d) => {
    // Cada liquidacion arranca con el formulario vacio: abajo solo se rellena
    // lo que esta ruta tenga guardado. Antes quedaban creditos, pagos, gastos,
    // etc. de la ultima ruta abierta cuando esta no tenia nada propio.
    setDevoluciones({})
    setCambios({})
    setEfectivo('')
    setCruce('')
    setMostrarCruce(false)
    setProvCruce(null)
    setComprobantes([])
    setFiados([{ nombre: '', valor: '', fecha_pago: '', cartera_fiados_id: '' }])
    setPagosFiados([{ cartera_fiados_id: '', nombre_manual: '', valor: '' }])
    setFiadosPendientes([])
    setGastos([{ categoria: '', concepto: '', valor: '' }])
    setDescuentos([{ sku: '', concepto: '', valor: '' }])
    setObsequios([{ sku: '', cantidad: '', autorizado_por: '' }])
    setConsumoPropio([{ sku: '', cantidad: '' }])
    setMercEnviada([{ vendedor_id: '', sku: '', cantidad: '', momento: 'ruta' }])
    setBorrador(null)
    setVentasRuta([])
    setDespachoSel(d)
    setPedirMotivo(null)
    setReaperturas([])
    cargarReaperturas(d.id)
    setClientesRuta([])
    clientesDeEmpresa({ empresaId: getEmpresaId(), rutaId: d.ruta_id }).then(setClientesRuta)
    const grupoIds = d._grupoIds && d._grupoIds.length > 0 ? d._grupoIds : [d.id]
    setGrupoDespachoIds(grupoIds)
    const fecha = d.fecha
    // Todo lo que se necesita para abrir se pide de una vez, no una consulta tras otra.
    const empresaId = getEmpresaId()
    const delDia = (tabla) => supabase.from(tabla).select('*').eq('despacho_id', d.id).eq('fecha', fecha).eq('empresa_id', empresaId)
    const nada = Promise.resolve({ data: [] })
    const [
      { data: detRaw }, { data: prods }, { data: configRows }, { data: preciosRuta }, promos,
      { data: trans, error: transError }, { count: lineasGuardadas }, { data: enviadas },
      { data: liq }, { data: liqDet }, { data: liqFiados }, { data: liqGastos }, { data: liqDesc }, { data: liqObsequios }, { data: liqConsumo },
      { data: cartDespacho }, { data: transfRuta }, { data: fiadosPend }, { data: borrs }, { data: vr },
    ] = await Promise.all([
      supabase.from('despachos_detalle').select('*').in('despacho_id', grupoIds).eq('empresa_id', empresaId),
      supabase.from('productos').select('sku, nombre, precio_venta, orden_despacho, vende_como_sku').eq('empresa_id', empresaId).order('nombre'),
      supabase.from('configuracion').select('valor').in('parametro', grupoIds.map(id => 'base_despacho_' + id)).eq('empresa_id', empresaId),
      d.ruta_id ? supabase.from('rutas_precios').select('sku, precio_especial').eq('ruta_id', d.ruta_id).eq('empresa_id', empresaId) : nada,
      cargarPromos(empresaId),
      supabase.from('transferencias_mercancia').select('*, origen:vendedor_origen_id(nombre)').eq('vendedor_destino_id', d.vendedor_id).eq('estado', 'aplicada').eq('fecha', d.fecha).eq('empresa_id', empresaId),
      supabase.from('liquidaciones').select('id', { count: 'exact', head: true }).eq('despacho_id', d.id).eq('empresa_id', empresaId),
      supabase.from('transferencias_mercancia').select('*, destino:vendedor_destino_id(nombre)').eq('vendedor_origen_id', d.vendedor_id).eq('fecha', d.fecha).eq('empresa_id', empresaId),
      delDia('liquidaciones'),
      delDia('liquidaciones_detalle').maybeSingle(),
      delDia('liquidaciones_fiados'),
      delDia('liquidaciones_gastos'),
      delDia('liquidaciones_descuentos'),
      delDia('obsequios'),
      delDia('consumos_empleado'),
      supabase.from('cartera_fiados').select('*').eq('despacho_id', d.id).eq('empresa_id', empresaId),
      supabase.from('transferencias_ruta').select('*').eq('despacho_id', d.id).eq('empresa_id', empresaId).order('created_at'),
      creditosPendientesEmpresa({ empresaId, rutaId: d.ruta_id, select: 'id, nombre_cliente, cliente_id, saldo, valor_original, estado, fecha_fiado' }),
      supabase.from('liquidaciones_borrador').select('*').in('despacho_id', grupoIds).in('estado', ['por_aprobar', 'en_curso']).eq('empresa_id', empresaId),
      supabase.from('ventas_ruta').select('id, numero, nombre_cliente, cliente_id, total, valor_domicilio, forma_pago, fecha_pago, ventas_ruta_detalle(sku, nombre, cantidad, precio, subtotal, promo_id)').in('despacho_id', grupoIds).eq('estado', 'activa').eq('empresa_id', empresaId),
    ])
    if (detRaw && prods) {
      const pm = {}
      prods.forEach(p => { pm[p.sku] = p })
      // Precio especial por ruta (Maestros > Rutas): pisa el precio_venta de
      // catalogo aqui, antes de que getPrecio() y todo lo que suma "vendido"
      // en esta pantalla lo lea -- es el unico punto donde se arma este mapa.
      ;(preciosRuta || []).forEach(pr => { if (pm[pr.sku]) pm[pr.sku] = { ...pm[pr.sku], precio_venta: pr.precio_especial } })
      // Promociones (ej. tela 6 x $14.000): desde que rigen, lo vendido con
      // ticket se cobra como dice el ticket y lo demas al precio de lista
      // (o al de suelta, si la promo lo pide: ver precioSinTicket).
      Object.keys(pm).forEach(sku => {
        // Precio normal de la unidad en el ticket (como lo vende Mi ruta): para detectar descuentos.
        pm[sku] = { ...pm[sku], precioTicket: precioConPromo(Number(pm[sku].precio_venta) || 0, promoVigente(promos, sku, d.ruta_id, d.fecha, { sinFecha: true })) }
        const promo = promoVigente(promos, sku, d.ruta_id, d.fecha)
        if (promo) pm[sku] = { ...pm[sku], precio_venta: precioSinTicket(pm[sku].precio_venta, promo), promo }
      // Antes de que la promo empiece, todo se liquida al precio de siempre
      // aunque el ticket diga otra cosa (Mi ruta ya arma las promos en el ticket).
      else if (promoVigente(promos, sku, d.ruta_id, d.fecha, { sinFecha: true })) pm[sku] = { ...pm[sku], sinTicket: true }
      })
      setProductosMap(pm)
      const detPorSku = {}
      detRaw.forEach(item => {
        if (!detPorSku[item.sku]) detPorSku[item.sku] = { sku: item.sku, total: 0 }
        detPorSku[item.sku].total += item.total || 0
      })
      const merged = Object.values(detPorSku).map(item => ({ ...item, producto: pm[item.sku] || {} }))
      setDetalle(merged)
      const baseSuma = (configRows || []).reduce((s, c) => s + parseFloat(c.valor || 0), 0)
      setBase(baseSuma)

      // Cargar transferencias recibidas confirmadas por el emisor, aun no contadas en una liquidacion previa
      if (transError) console.error('Error cargando transferencias recibidas:', transError)
      // Al corregir una liquidacion ya guardada (confirmada o reabierta), lo
      // recibido ya quedo marcado como contado (aplicada) en ese guardado, pero
      // sigue siendo parte de esta misma liquidacion: hay que volver a contarlo.
      const reeditando = d.estado === 'liquidado' || (lineasGuardadas || 0) > 0
      setTransRecibidas((trans || []).filter(t => reeditando || !t.aplicada).map(t => ({ ...t, aplicada: reeditando ? false : t.aplicada })))

      // Cargar transferencias ya enviadas por este vendedor para este despacho
      setTransEnviadasHoy(enviadas || [])
      cargarPendientesComoOrigen(d.vendedor_id)
      cargarPendientesComoDestino(d.vendedor_id)

      // Intentar cargar datos del kiosco

      if (liq && liq.length > 0) {
        // Pre-cargar devoluciones y cambios del kiosco
        const devs = {}
        const cams = {}
        merged.forEach(item => { devs[item.sku] = '0'; cams[item.sku] = '0' })
        // Lo guardado es la devolucion neta; lo que se envio "de la devolucion"
        // se vuelve a sumar para mostrar lo que se conto.
        const enviadoDeDevolucion = {}
        ;(enviadas || []).filter(t => t.de_devolucion && t.estado !== 'rechazada').forEach(t => {
          enviadoDeDevolucion[t.sku] = (enviadoDeDevolucion[t.sku] || 0) + Number(t.cantidad || 0)
        })
        liq.forEach(l => {
          devs[l.sku] = String(Number(l.devuelto || 0) + (enviadoDeDevolucion[l.sku] || 0))
          cams[l.sku] = String(l.cambio || 0)
        })
        setDevoluciones(devs)
        setCambios(cams)
        setCargadoDeKiosco(true)
      } else {
        const devs = {}
        const cams = {}
        merged.forEach(item => { devs[item.sku] = '0'; cams[item.sku] = '0' })
        setDevoluciones(devs)
        setCambios(cams)
        setCargadoDeKiosco(false)
      }

      if (liqDet) {
        setEfectivo(String(liqDet.efectivo || ''))
        setCruce(Number(liqDet.cruce_proveedor) > 0 ? String(liqDet.cruce_proveedor) : '')
        if (Number(liqDet.cruce_proveedor) > 0) {
          supabase.from('abonos_proveedores').select('proveedor_id, valor, proveedores(nombre)').eq('despacho_id', d.id).eq('empresa_id', getEmpresaId()).limit(1)
            .then(({ data }) => { const a = data?.[0]; if (a) setProvCruce({ id: a.proveedor_id, nombre: a.proveedores?.nombre || 'proveedor', valor: Number(a.valor) }) })
        }
      }
      if (transfRuta && transfRuta.length > 0) {
        setComprobantes(transfRuta.map(comprobanteDesdeFila))
      } else if (liqDet && Number(liqDet.transferencias_bancarias) > 0) {
        // Liquidaciones de antes de los comprobantes: un solo total, ya contado.
        setComprobantes([{ key: 'legado', legado: true, valor: String(liqDet.transferencias_bancarias), referencia: 'Registrado antes como total', estado: 'verificada' }])
      } else {
        setComprobantes([])
      }
      // Los créditos de transferencias que no llegaron no son fiados del formulario.
      const idsDeTransf = new Set((transfRuta || []).map(t => t.cartera_fiados_id).filter(Boolean))
      const disponiblesCart = (cartDespacho || []).filter(c => !idsDeTransf.has(c.id))
      if (liqFiados && liqFiados.length > 0) {
        const fiadosData = liqFiados.filter(f => f.tipo === 'fiado').map(f => {
          const idx = disponiblesCart.findIndex(c => normNombre(c.nombre_cliente) === normNombre(f.nombre_cliente) && Math.abs(Number(c.valor_original) - Number(f.valor)) < 0.5)
          let cartera_fiados_id = ''
          let fecha_pago = ''
          if (idx >= 0) { cartera_fiados_id = disponiblesCart[idx].id; fecha_pago = disponiblesCart[idx].fecha_pago || ''; disponiblesCart.splice(idx, 1) }
          return { nombre: f.nombre_cliente, valor: String(f.valor), fecha_pago, cartera_fiados_id }
        })
        const pagosData = ligarPagosConComprobantes(liqFiados.filter(f => f.tipo === 'pago_fiado').map(f => ({
          cartera_fiados_id: f.cartera_fiados_id || '__otro__',
          nombre_manual: f.cartera_fiados_id ? '' : f.nombre_cliente,
          valor: String(f.valor),
          nombreCliente: f.nombre_cliente,
        })), (transfRuta || []).map(comprobanteDesdeFila)).map(({ nombreCliente, ...p }) => p)
        if (fiadosData.length > 0) setFiados(fiadosData)
        if (pagosData.length > 0) setPagosFiados(pagosData)
      }

      setGuardadaAlAbrir(liqDet?.created_at || null)
      const abonosPrevios = {}
      ;(liqFiados || []).filter(f => f.tipo === 'pago_fiado' && f.cartera_fiados_id).forEach(f => { abonosPrevios[f.cartera_fiados_id] = (abonosPrevios[f.cartera_fiados_id] || 0) + Number(f.valor || 0) })
      setAbonosPreviosPorCredito(abonosPrevios)
      const idsPagosPrevios = (liqFiados || []).filter(f => f.tipo === 'pago_fiado' && f.cartera_fiados_id).map(f => f.cartera_fiados_id)
      let fiadosYaTocados = []
      if (idsPagosPrevios.length > 0) {
        const { data } = await supabase.from('cartera_fiados').select('id, nombre_cliente, saldo, valor_original, estado').in('id', idsPagosPrevios).eq('empresa_id', getEmpresaId())
        fiadosYaTocados = data || []
      }
      const mapaFiadosPend = {}
      ;[...(fiadosPend || []), ...fiadosYaTocados].forEach(f => { mapaFiadosPend[f.id] = f })
      setFiadosPendientes(Object.values(mapaFiadosPend))
      if (liqGastos && liqGastos.length > 0) {
        setGastos(liqGastos.map(g => ({ categoria: g.categoria || '', concepto: g.concepto, valor: String(g.valor), sku: g.sku || '', cantidad: g.cantidad != null ? String(g.cantidad) : '', deEmpresa: !!g.de_empresa, vehiculoId: g.vehiculo_id || (g.tanqueo_id ? undefined : ''), vehiculoOrig: g.vehiculo_id || null, rutaOrig: g.ruta_id || null, prestamoA: g.vendedor_id || undefined, tanqueo_id: g.tanqueo_id || null })))
      }
      if (liqDesc && liqDesc.length > 0) {
        setDescuentos(liqDesc.map(d => ({ sku: d.sku || '', concepto: d.concepto, valor: String(d.valor) })))
      }
      if (liqObsequios && liqObsequios.length > 0) {
        setObsequios(liqObsequios.map(o => ({ sku: o.sku || '', cantidad: String(o.cantidad), autorizado_por: o.autorizado_por || '' })))
      }
      if (liqConsumo && liqConsumo.length > 0) {
        setConsumoPropio(liqConsumo.map(c => ({ sku: c.sku || '', cantidad: String(c.cantidad) })))
      }
    }
    // Lo que el vendedor envio desde el kiosco: se precarga para revisarlo
    // contra la devolucion y la plata reales. Nada de esto esta en firme aun.
    const b = (borrs || []).find(x => x.estado === 'por_aprobar')
    // Lo que el vendedor anoto en el dia sin enviar todavia (PdV: transferencias y fiados).
    const enCurso = (borrs || []).find(x => x.estado === 'en_curso')?.datos || {}
    if (b?.datos) {
      const x = b.datos
      setBorrador({ ...b, cuantos: borrs.length })
      if (x.devoluciones) setDevoluciones(prev => ({ ...prev, ...x.devoluciones }))
      if (x.cambios) setCambios(prev => ({ ...prev, ...x.cambios }))
      setEfectivo(x.efectivo || '')
      // Lo que llega del vendedor nunca viene verificado: eso lo hace el admin mirando el banco.
      if (x.comprobantes) setComprobantes(x.comprobantes.map(c => ({ ...c, estado: c.estado === 'verificada' ? 'por_verificar' : c.estado })))
      if (x.fiados?.length) setFiados(x.fiados.map(f => ({ cartera_fiados_id: '', ...f })))
      if (x.pagosFiados?.length) setPagosFiados(x.pagosFiados)
      if (x.gastos?.length) setGastos(x.gastos)
      if (x.descuentos?.length) setDescuentos(x.descuentos)
      if (x.obsequios?.length) setObsequios(x.obsequios)
      if (x.consumoPropio?.length) setConsumoPropio(x.consumoPropio)
      if (x.mercEnviada?.length) setMercEnviada(x.mercEnviada)
      setCargadoDeKiosco(false)
    }
    // Ventas con ticket en la calle: resumen para cruzar, y si la liquidacion
    // arranca de cero, sus creditos y transferencias precargados.
    setVentasRuta(vr || [])
    if (!b?.datos && !lineasGuardadas) {
      const cred = [...(enCurso.fiados || []).map(f => ({ cartera_fiados_id: '', ...f })),
        ...(vr || []).filter(v => v.forma_pago === 'credito').map(v => ({ nombre: v.nombre_cliente, valor: String(v.total), fecha_pago: v.fecha_pago || '', cartera_fiados_id: '', cliente_id: v.cliente_id }))]
      if (cred.length) setFiados(cred)
      const tr = [...(enCurso.comprobantes || []).map(c => ({ ...c, estado: c.estado === 'verificada' ? 'por_verificar' : c.estado })),
        ...(vr || []).filter(v => v.forma_pago === 'transferencia').map(v => ({ key: 'venta-' + v.id, valor: String(v.total), referencia: `Ticket #${v.numero} ${v.nombre_cliente}`, banco: '', estado: 'por_verificar', fecha_limite: '', origen: 'manual' }))]
      if (tr.length) setComprobantes(tr)
    }
    // Abonos que el vendedor registró en Mi ruta sin enviar el cierre: llegan
    // igual a la liquidación, ligados a su crédito (antes solo llegaban si
    // enviaba el cierre y el auxiliar los volvía a anotar a mano).
    if (!b?.datos && !liqDet && enCurso.pagosFiados?.length) {
      setPagosFiados(enCurso.pagosFiados.filter(p => parseFloat(p.valor) > 0).map(p => ({ nombre_manual: '', forma: 'efectivo', ...p })))
    }
    setPestana('devolucion'); setAbiertas(new Set()); setVerRecibo(false)
    setPaso(2)
  }

  // Navegacion tipo Excel en la grilla de devoluciones/cambios.
  const navegarGrilla = (e, col, fila) => {
    const ir = (c, f) => {
      const el = document.querySelector(`[data-grilla="${c}"][data-fila="${f}"]`)
      // La pantalla acompaña: el renglón queda en la mitad, no tapado por
      // las barras fijas de arriba o de abajo.
      if (el) { e.preventDefault(); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center', behavior: 'smooth' }) }
    }
    if (e.key === 'Enter' || e.key === 'ArrowDown') ir(col, fila + 1)
    else if (e.key === 'ArrowUp') ir(col, fila - 1)
    else if (e.key === 'ArrowRight' && col === 'dev') ir('cam', fila)
    else if (e.key === 'ArrowLeft' && col === 'cam') ir('dev', fila)
  }

  const getPrecio = (sku) => {
    const p = detalle.find(d => d.sku === sku)
    return (p && p.producto?.precio_venta) || productosMap[sku]?.precio_venta || 0
  }

  const transRecibidasContables = () => transRecibidas.filter(t => t.estado === 'aplicada' && !t.aplicada)

  const lineasMezcladas = () => {
    const tickets = ticketsPorSku(ventasRuta)
    const mapa = {}
    detalle.forEach(item => {
      mapa[item.sku] = { sku: item.sku, producto: item.producto, despachadoPropio: item.total || 0, recibidos: [], enviados: [] }
    })
    transRecibidasContables().forEach(t => {
      if (!mapa[t.sku]) mapa[t.sku] = { sku: t.sku, producto: productosMap[t.sku] || { sku: t.sku, nombre: t.sku }, despachadoPropio: 0, recibidos: [], enviados: [] }
      mapa[t.sku].recibidos.push({ cantidad: t.cantidad, nombre: t.origen?.nombre || 'otro vendedor' })
    })
    transEnviadasHoy.filter(t => t.estado !== 'rechazada').forEach(t => {
      if (mapa[t.sku]) mapa[t.sku].enviados.push({ cantidad: t.cantidad, nombre: t.destino?.nombre || 'otro vendedor', deDevolucion: !!t.de_devolucion })
    })
    mercEnviada.filter(m => m.sku && parseFloat(m.cantidad) > 0).forEach(m => {
      if (mapa[m.sku]) {
        const vend = vendedores.find(v => v.id === m.vendedor_id)
        mapa[m.sku].enviados.push({ cantidad: parseFloat(m.cantidad), nombre: vend?.nombre || 'otro vendedor', deDevolucion: m.momento === 'devolucion' })
      }
    })
    const calculadas = ordenarPorDespacho(Object.values(mapa)).map(l => {
      const totalRecibido = l.recibidos.reduce((s, r) => s + r.cantidad, 0)
      const totalEnviado = l.enviados.reduce((s, e) => s + e.cantidad, 0)
      const despachadoEfectivo = l.despachadoPropio + totalRecibido - totalEnviado
      // Lo que entrego al llegar ya estaba contado en la devolucion: sale de
      // ahi (no vuelve a bodega) y no de lo vendido. Antes se restaba en los
      // dos lados y al vendedor le quedaba "vendido" de menos.
      const enviadoDeDevolucion = l.enviados.filter(e => e.deDevolucion).reduce((s, e) => s + e.cantidad, 0)
      const devueltoContado = parseFloat(devoluciones[l.sku] || 0)
      const devuelto = devueltoContado - enviadoDeDevolucion
      const cambio = parseFloat(cambios[l.sku] || 0)
      const vendidoNeto = despachadoEfectivo - devuelto - cambio
      const precio = getPrecio(l.sku)
      return { ...l, despachadoEfectivo, devuelto, devueltoContado, enviadoDeDevolucion, cambio, vendidoNeto, precio }
    })
    // Los tickets se cuadran por grupo (ej. tela blanca + amarilla se venden como una).
    const valores = valorPorGrupo(calculadas, tickets, (sku) => calculadas.find(x => x.sku === sku)?.producto || productosMap[sku])
    return calculadas.map(l => ({ ...l, efectivoEsperado: valores[l.sku] }))
  }

  const totalVendidoValor = () => lineasMezcladas().reduce((sum, l) => sum + l.efectivoEsperado, 0)
  const totalMercEnviadaInfo = () =>
    mercEnviada.reduce((sum, m) => sum + parseFloat(m.cantidad || 0) * getPrecio(m.sku), 0) +
    transEnviadasHoy.filter(t => t.estado !== 'rechazada').reduce((sum, t) => sum + (t.valor_total || 0), 0)
  const totalMercRecibidaInfo = () => transRecibidasContables().reduce((sum, t) => sum + (t.valor_total || 0), 0)
  const totalFiados = () => fiados.reduce((sum, f) => sum + parseFloat(f.valor || 0), 0)
  const totalPagosFiados = () => pagosFiados.reduce((sum, p) => sum + parseFloat(p.valor || 0), 0)
  const nombrePago = (p) => p.cartera_fiados_id === '__otro__' ? p.nombre_manual : (fiadosPendientes.find(f => f.id === p.cartera_fiados_id)?.nombre_cliente || '')
  // Cambia un pago de credito; si es por transferencia, su comprobante en
  // Transferencias se crea/actualiza/quita junto con el.
  const quitarPago = (i) => {
    const p = pagosFiados[i]
    if (p.compKey) sincronizarPagoTransferencia(p, { ...p, forma: 'efectivo' }, nombrePago(p), comprobantes, setComprobantes)
    setPagosFiados(prev => prev.filter((_, j) => j !== i))
  }
  const actualizarPago = (i, campos) => {
    const antes = pagosFiados[i]
    const pago = sincronizarPagoTransferencia(antes, { ...antes, ...campos }, nombrePago({ ...antes, ...campos }), comprobantes, setComprobantes, nombrePago(antes))
    setPagosFiados(prev => prev.map((p, j) => j === i ? pago : p))
  }
  // El cliente pagó la deuda y lo de hoy en una sola transferencia: el pago va
  // dentro de esa transferencia y no se crea otra por su valor.
  const unirPago = (i, compKey) => {
    const pago = unirPagoAComprobante(pagosFiados[i], compKey, nombrePago(pagosFiados[i]), comprobantes, setComprobantes)
    setPagosFiados(prev => prev.map((p, j) => j === i ? pago : p))
  }
  const totalGastos = () => gastos.reduce((sum, g) => sum + parseFloat(g.valor || 0), 0)
  const esGasolina = (cat) => /gasolin|combustib|tanque/i.test(cat || '')
  // Gastos de un carro: se escoge el carro y el costo va a la ruta de ese carro
  // (puede ser otro distinto al de la ruta que lo pagó).
  const esPrestamoCat = (cat) => /pr[eé]stamo/i.test(cat || '')
  const esDeCarro = (cat) => esDeVehiculo(cat, catsVehiculo)
  const rutasPorId = Object.fromEntries(vehiculos.filter(v => v.ruta_id).map(v => [v.ruta_id, v.rutas?.nombre ? v.rutas.nombre.replace(/^ruta\s+/i, '').toLowerCase().replace(/^./, c => c.toUpperCase()) : '']))
  const vehiculoDeRuta = () => vehiculos.find(v => v.ruta_id && v.ruta_id === despachoSel?.ruta_id)?.id || ''
  const totalDescuentos = () => descuentos.reduce((sum, d) => sum + parseFloat(d.valor || 0), 0)
  const totalObsequios = () => obsequios.reduce((sum, o) => sum + parseFloat(o.cantidad || 0) * getPrecio(o.sku), 0)
  const totalConsumoPropio = () => consumoPropio.reduce((sum, c) => sum + parseFloat(c.cantidad || 0) * getPrecio(c.sku), 0)
  const transfVerificadas = () => totalesComprobantes(comprobantes).verificadas
  const transfPorVerificar = () => totalesComprobantes(comprobantes).porVerificar
  // Lo "por verificar" se trata como un credito: no es plata que entrega hoy,
  // queda como deuda del vendedor hasta que llegue o se le descuente.
  // Domicilios cobrados con ticket: no son producto, pero la plata se entrega.
  const totalDomicilios = () => ventasRuta.reduce((s, v) => s + Number(v.valor_domicilio || 0), 0)
  const totalAEntregar = () => totalVendidoValor() + totalDomicilios() + base - totalFiados() + totalPagosFiados() - totalDescuentos() - totalObsequios() - totalConsumoPropio() - transfPorVerificar()
  const proveedorCruce = () => provCruce?.id || despachoSel?.vendedores?.proveedor_cruce_id || null
  const nombreProvCruce = () => provCruce?.nombre || despachoSel?.vendedores?.proveedores?.nombre || 'el proveedor'
  // El cruce guardado no cambió: no se rehace (deshacerlo y volverlo a hacer
  // falla si al proveedor ya se le pagó de más, como a Yeimer).
  const cruceSinCambio = () => !!provCruce && provCruce.valor != null && provCruce.id === proveedorCruce() && Math.abs(provCruce.valor - totalCruce()) < 1
  const totalCruce = () => proveedorCruce() ? parseFloat(cruce || 0) || 0 : 0
  const totalEntregado = () => parseFloat(efectivo || 0) + transfVerificadas() + totalGastos() + totalCruce()
  const diferencia = () => totalEntregado() - totalAEntregar()
  // Atrás (celular o navegador) vuelve a la bandeja de liquidaciones.
  const atrasLiquidacion = useAtras(paso === 2 && !!despachoSel, () => { setPaso(1); setDespachoSel(null); setBorrador(null); cargarDespachos(fechaLiquidados) })
  // Lo que debe traer en billetes: lo que debe entregar menos lo que ya llegó al
  // banco, los gastos que pagó y el cruce con proveedor.
  const efectivoEsperado = () => totalAEntregar() - transfVerificadas() - totalGastos() - totalCruce()
  // Una transferencia anotada a mano por el mismo valor de la de un ticket o un
  // abono casi siempre es la misma plata anotada dos veces.
  const esAutomatica = (c) => /^Ticket #/.test(c.referencia || '') || comprobantePropioDePago(c) || (c.referencia || '').includes(REF_INCLUYE)
  const posiblesRepetidas = () => comprobantes.filter(c => !esAutomatica(c) && parseFloat(c.valor) > 0).flatMap(c => {
    const igual = comprobantes.find(x => x.key !== c.key && esAutomatica(x) && Math.abs(parseFloat(x.valor) - parseFloat(c.valor)) < 1)
    return igual ? [`La de ${$(parseFloat(c.valor))} anotada aparte tiene el mismo valor que: ${(igual.referencia || '').split(' · ')[0]}.`] : []
  })

  // Pagos de créditos guardados en un intento anterior de esta misma liquidación.
  // Se leen antes de borrar y su efecto en Cartera se revierte solo si el borrado
  // de liquidaciones_fiados quedó hecho: si no, al guardar otra vez se revertiría
  // dos veces el mismo pago.
  const leerPagosFiadosPrevios = async (despachoId, fecha, empresaId) => {
    const { data, error } = await supabase
      .from('liquidaciones_fiados')
      .select('cartera_fiados_id, valor')
      .eq('despacho_id', despachoId).eq('fecha', fecha).eq('empresa_id', empresaId)
      .eq('tipo', 'pago_fiado')
    return { pagos: data || [], error }
  }
  const revertirPagosFiados = async (pagosPrevios, empresaId) => {
    // Un crédito puede tener varios pagos: se suman y se revierte una vez por crédito.
    const porCredito = {}
    ;(pagosPrevios || []).forEach(pp => { if (pp.cartera_fiados_id) porCredito[pp.cartera_fiados_id] = (porCredito[pp.cartera_fiados_id] || 0) + Number(pp.valor || 0) })
    await Promise.all(Object.entries(porCredito).map(async ([id, valor]) => {
      const { data: cf } = await supabase.from('cartera_fiados').select('saldo, valor_original').eq('id', id).eq('empresa_id', empresaId).single()
      if (cf) {
        const saldoRevertido = Math.min(cf.valor_original, (cf.saldo || 0) + valor)
        await supabase.from('cartera_fiados').update({ saldo: saldoRevertido, estado: 'pendiente', fecha_pagado: null }).eq('id', id).eq('empresa_id', empresaId)
      }
    }))
  }

  // Borra lo que se guardó antes de esta liquidación para volver a guardarlo.
  // Devuelve lo que no se pudo borrar (se reintenta una vez): si algo queda sin
  // borrar, NO se vuelve a guardar encima, porque quedaría doble (préstamos en
  // ruta, productos y consumo que van a la nómina, gastos, créditos...).
  // Las compras pagadas en ruta no se borran: el inventario no admite borrar
  // movimientos, así que al guardar solo se anota la diferencia.
  // Los cambios (novedades) tampoco se pueden borrar en la base: al guardar solo
  // se reporta lo que falte.
  const borrarLiquidacionPrevia = async (despachoId, fecha, empresaId) => {
    const delDia = (tabla) => () => supabase.from(tabla).delete().eq('despacho_id', despachoId).eq('fecha', fecha).eq('empresa_id', empresaId)
    let pendientes = [
      ['productos devueltos', delDia('liquidaciones')],
      ['resumen de caja', delDia('liquidaciones_detalle')],
      ['créditos y abonos', delDia('liquidaciones_fiados')],
      ['gastos y préstamos en ruta', delDia('liquidaciones_gastos')],
      ['descuentos', delDia('liquidaciones_descuentos')],
      ['obsequios', delDia('obsequios')],
      ['consumo propio', delDia('consumos_empleado')],
    ]
    for (let intento = 0; intento < 2 && pendientes.length > 0; intento++) {
      const res = await Promise.all(pendientes.map(([, borrar]) => Promise.resolve(borrar()).then(r => r, e => ({ error: e }))))
      pendientes = pendientes.filter((_, i) => res[i]?.error)
    }
    return pendientes.map(([nombre]) => nombre)
  }

  // ¿Ya se pagó la nómina de la quincena de esta ruta al vendedor? Los
  // descuadres, préstamos en ruta y productos se leen por fecha: si la quincena
  // ya está pagada, lo que se corrija no le llega a esa nómina.
  const quincenaPagada = async () => {
    if (!despachoSel?.vendedor_id || !despachoSel?.fecha) return null
    const empresaId = getEmpresaId()
    const { data: emp } = await supabase.from('empleados').select('id, nombre, inicio_q1, inicio_q2').eq('vendedor_id', despachoSel.vendedor_id).eq('empresa_id', empresaId).maybeSingle()
    if (!emp) return null
    const f = despachoSel.fecha
    const mes = f.slice(0, 7)
    const [y, m] = mes.split('-').map(Number)
    const mesAnt = new Date(y, m - 2, 1).toLocaleDateString('en-CA').slice(0, 7)
    const candidatas = [[mes, 1], [mes, 2], [mesAnt, 2]]
    const q = candidatas.find(([mm, qq]) => { const r = rangoQuincena(mm, qq, emp); return f >= r.desde && f <= r.hasta })
    if (!q) return null
    const { data: pago } = await supabase.from('nomina_pagos').select('id, fecha_pago').eq('empresa_id', empresaId).eq('empleado_id', emp.id).eq('periodo', q[0]).eq('quincena', q[1]).limit(1)
    return pago?.length ? { nombre: emp.nombre, texto: nombreQuincena(q[0], q[1], emp) } : null
  }
  const confirmarQuincenaPagada = async () => {
    const pagada = await quincenaPagada()
    if (!pagada) return true
    return confirm(`La nómina de ${pagada.nombre} del ${pagada.texto} ya se pagó.\n\nSi corrige esta liquidación, los cambios en descuadre, préstamos en ruta y productos NO le llegan a esa nómina: hay que ajustarlos a mano en Nómina.\n\n¿Reabrirla de todas formas?`)
  }

  // Reabrir ya no borra nada: el despacho vuelve a pendientes con todo lo
  // guardado (devoluciones, plata, creditos, comprobantes) y solo se
  // reemplaza cuando se confirma de nuevo. Antes borraba la liquidacion de
  // una vez y, si el navegador se trababa, habia que digitar todo otra vez.
  // Gerencia la reabre cuando sea, con motivo; los demás, con permiso de Gerencia.
  // Queda registrado quién, por qué y cómo estaba (reabrir_liquidacion).
  const reabrirLiquidacion = async (motivo = '') => {
    if (!(await confirmarQuincenaPagada())) return
    setGuardando(true)
    const ids = grupoDespachoIds.length > 0 ? grupoDespachoIds : [despachoSel.id]
    const { error } = await supabase.rpc('reabrir_liquidacion', { p_ids: ids, p_motivo: motivo, p_usuario: usuario?.nombre || null })
    setGuardando(false)
    if (error) { alert(error.message); return }
    setPedirMotivo(null)
    cargarReaperturas(despachoSel.id)
    // Se queda en el formulario con los datos cargados para corregir.
    setDespachoSel({ ...despachoSel, estado: 'despachado' })
    cargarDespachos(fechaLiquidados)
  }


  const solicitarReapertura = async (motivo) => {
    if (!(await confirmarQuincenaPagada())) return
    setGuardando(true)
    const ids = grupoDespachoIds.length > 0 ? grupoDespachoIds : [despachoSel.id]
    const { error } = await supabase.rpc('solicitar_reapertura', { p_ids: ids, p_motivo: motivo, p_usuario: usuario?.nombre || null })
    setGuardando(false)
    if (error) { alert(error.message); return }
    setPedirMotivo(null)
    cargarReaperturas(despachoSel.id)
  }
  const responderReapertura = async (r, aprobar) => {
    if (!aprobar && !confirm(`¿Rechazar la solicitud de ${r.solicitado_por || 'administración'}?`)) return
    const { error } = await supabase.rpc('responder_reapertura', { p_id: r.id, p_aprobar: aprobar, p_usuario: usuario?.nombre || null })
    if (error) { alert(error.message); return }
    invalidarPendientes()
    cargarReaperturas(despachoSel.id)
  }
  const revisarReapertura = async (r) => {
    const { error } = await supabase.rpc('revisar_reapertura', { p_id: r.id, p_usuario: usuario?.nombre || null })
    if (error) { alert(error.message); return }
    invalidarPendientes()
    cargarReaperturas(despachoSel.id)
  }

  // Un solo guardado a la vez: el doble toque en Guardar entraba dos veces
  // antes de que el botón alcanzara a bloquearse y la liquidación quedaba doble
  // (productos, efectivo en caja, gastos y transferencias).
  const guardandoRef = useRef(false)
  const guardarLiquidacion = async () => {
    if (guardandoRef.current) return
    guardandoRef.current = true
    try { await guardarLiquidacionUnaVez() } finally { guardandoRef.current = false }
  }
  const guardarLiquidacionUnaVez = async () => {
    // Confirmada = solo lectura: para corregirla hay que reabrirla (queda registrado).
    {
      const { data: est } = await supabase.from('despachos_encab').select('estado').eq('id', despachoSel.id).eq('empresa_id', getEmpresaId()).maybeSingle()
      if (est?.estado === 'liquidado') { alert('Esta liquidación está confirmada. Para corregirla hay que reabrirla.'); return }
    }
    const sinValor = comprobantes.filter(c => comprobanteEditable(c, usuario?.rol === 'admin') && c.estado === 'por_verificar' && !parseFloat(c.valor))
    if (sinValor.length > 0) {
      alert('Cada transferencia por verificar necesita su valor.')
      return
    }
    const malDevolucion = lineasMezcladas().filter(l => l.devuelto < 0)
    if (malDevolucion.length > 0) {
      alert('Se envio a otro vendedor "de la devolucion" mas de lo que se conto como devuelto:\n' +
        malDevolucion.map(l => `${l.producto?.nombre || l.sku}: devuelto ${l.devueltoContado}, enviado de la devolucion ${l.enviadoDeDevolucion}`).join('\n') +
        '\n\nRevisa la devolucion (paso 2) o marca ese envio como "Durante la ruta".')
      return
    }
    // Un obsequio a medio llenar (sin quien lo autorizo) igual se restaba del
    // total a entregar pero no se guardaba: al reabrir desaparecia y el
    // vendedor quedaba con descuadre. Tampoco puede regalarse mas de lo que
    // salio y no volvio.
    const obsequiosIncompletos = obsequios.filter(o => (o.sku || parseFloat(o.cantidad) > 0) && !(o.sku && parseFloat(o.cantidad) > 0))
    if (obsequiosIncompletos.length > 0) {
      alert('Hay obsequios incompletos: cada uno necesita producto y cantidad. Completalos o borra la cantidad.')
      return
    }
    // Un gasto, crédito o abono con valor pero sin categoría o cliente entraba
    // en el cuadre y no se guardaba: el dinero quedaba descontado sin registro.
    const incompletos = [
      ...gastos.filter(g => parseFloat(g.valor) > 0 && ((g.sku || g.esCompra) ? !(g.sku && parseFloat(g.cantidad) > 0) : !g.categoria))
        .map(g => `Gasto de ${$(parseFloat(g.valor))}: ${(g.sku || g.esCompra) ? 'falta el insumo o la cantidad' : 'falta la categoría'}`),
      ...fiados.filter(f => parseFloat(f.valor) > 0 && !f.nombre?.trim()).map(f => `Crédito de ${$(parseFloat(f.valor))}: falta el cliente`),
      ...pagosFiados.filter(p => parseFloat(p.valor) > 0 && !((p.cartera_fiados_id && p.cartera_fiados_id !== '__otro__') || p.nombre_manual?.trim()))
        .map(p => `Abono de ${$(parseFloat(p.valor))}: falta el cliente`),
    ]
    if (incompletos.length > 0) {
      alert('Complete estos registros o borre su valor antes de guardar:\n\n' + incompletos.join('\n'))
      return
    }
    const regaladoPorSku = {}
    ;[...obsequios, ...consumoPropio].forEach(o => { if (o.sku) regaladoPorSku[o.sku] = (regaladoPorSku[o.sku] || 0) + (parseFloat(o.cantidad) || 0) })
    const excedidos = lineasMezcladas().filter(l => (regaladoPorSku[l.sku] || 0) > l.vendidoNeto + 0.0001)
    if (excedidos.length > 0) {
      alert('Obsequios + consumo propio superan lo que salio y no volvio:\n' +
        excedidos.map(l => `${l.producto?.nombre || l.sku}: vendido ${l.vendidoNeto}, obsequios + consumo ${regaladoPorSku[l.sku]}`).join('\n') +
        '\n\nLo que el vendedor trajo de vuelta va en la devolucion, no en obsequios.')
      return
    }
    // El cruce no puede ser mayor que lo que se le debe al proveedor (sin
    // contar el cruce que esta misma liquidacion ya tenia guardado).
    if (totalCruce() > 0 && !cruceSinCambio()) {
      const [{ data: fac }, { data: previo }] = await Promise.all([
        supabase.from('facturas_proveedores').select('total_pendiente').eq('proveedor_id', proveedorCruce()).eq('estado', 'pendiente').eq('empresa_id', getEmpresaId()),
        supabase.from('abonos_proveedores').select('valor').eq('despacho_id', despachoSel.id).eq('empresa_id', getEmpresaId()),
      ])
      const deuda = (fac || []).reduce((t, f) => t + Number(f.total_pendiente || 0), 0) + (previo || []).reduce((t, a) => t + Number(a.valor || 0), 0)
      if (totalCruce() > deuda + 0.5 && !confirm(`El cruce (${'$' + totalCruce().toLocaleString('es-CO')}) es mayor que lo que se le debe a ${nombreProvCruce()} (${'$' + Math.max(0, deuda).toLocaleString('es-CO')}). Quedan ${'$' + (totalCruce() - Math.max(0, deuda)).toLocaleString('es-CO')} a favor de la empresa en su estado de cuenta. ¿Seguir?`)) {
        return
      }
    }
    // Abonos repetidos o mayores que lo que debe el cliente: antes el saldo
    // quedaba en cero sin avisar y el abono de mas inflaba lo que se le
    // cobraba al vendedor (paso con Jhon D1 en la R2 del 10 de noviembre).
    // Se compara contra todo lo que debe el cliente: el abono se reparte entre
    // sus créditos al guardar.
    const grupos = gruposCredito()
    const abonadoPorCliente = new Map()
    pagosFiados.filter(p => parseFloat(p.valor) > 0 && p.cartera_fiados_id && p.cartera_fiados_id !== '__otro__').forEach(p => {
      const g = grupoDelCredito(grupos, p.cartera_fiados_id)
      if (!g) return
      const a = abonadoPorCliente.get(g) || { veces: 0, total: 0, creditos: new Set() }
      a.veces += 1; a.total += parseFloat(p.valor); a.creditos.add(p.cartera_fiados_id)
      abonadoPorCliente.set(g, a)
    })
    const avisosAbonos = [...abonadoPorCliente.entries()].map(([g, a]) => {
      const debe = g.creditos.reduce((t, f) => t + Number(f.saldo || 0) + (abonosPreviosPorCredito[f.id] || 0), 0)
      const nombre = g.ancla?.nombre_cliente || 'Cliente'
      if (a.total > debe + 0.5) return `${nombre}: abonos por ${$(a.total)} y debe en total ${$(debe)}${a.veces > 1 ? ` (registrado ${a.veces} veces)` : ''}`
      if (a.veces > a.creditos.size) return `${nombre}: ${a.veces} abonos por ${$(a.total)}`
      return null
    }).filter(Boolean)
    if (avisosAbonos.length > 0 && !confirm('Revise los abonos a créditos:\n\n' + avisosAbonos.join('\n') + '\n\nSi un abono está repetido, elimínelo antes de guardar. ¿Desea guardar de todas formas?')) return

    // Dos personas liquidando la misma ruta: la que guarda de ultimas reemplaza
    // todo lo que guardo la otra. Se avisa si alguien la guardo despues de
    // que se abrio en esta pantalla.
    {
      const { data: actual } = await supabase.from('liquidaciones_detalle').select('created_at')
        .eq('despacho_id', despachoSel.id).eq('fecha', despachoSel.fecha).eq('empresa_id', getEmpresaId()).maybeSingle()
      if (actual?.created_at && actual.created_at !== guardadaAlAbrir) {
        const hora = new Date(actual.created_at).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })
        if (!confirm(`Esta liquidación fue guardada desde otro equipo a las ${hora}, después de que usted la abrió. Si guarda, se reemplaza lo que se registró allí (créditos, abonos, efectivo y gastos).\n\nPara ver lo guardado, cancele y abra de nuevo la liquidación. ¿Desea reemplazarla de todas formas?`)) return
      }
    }

    setGuardando(true)
    const fecha = despachoSel.fecha
    const empresaId = getEmpresaId()

    // Lo que había antes de rehacerla, para que el inventario solo cambie en
    // lo que de verdad cambió la devolución (ver lib/inventario-helpers).
    const { data: liqPrevia, error: errLiqPrevia } = await supabase.from('liquidaciones').select('sku, devuelto, created_at')
      .eq('despacho_id', despachoSel.id).eq('fecha', fecha).eq('empresa_id', empresaId)
    const { pagos: pagosPrevios, error: errPagosPrevios } = await leerPagosFiadosPrevios(despachoSel.id, fecha, empresaId)
    if (errLiqPrevia || errPagosPrevios) {
      setGuardando(false)
      alert('No se pudo leer lo guardado antes de esta liquidación (revise la señal). No se cambió nada: guarde otra vez.')
      return
    }
    // Primero se borra lo de antes; si algo no se pudo borrar, no se guarda
    // encima (quedaría doble) y se avisa para guardar otra vez.
    const sinBorrar = await borrarLiquidacionPrevia(despachoSel.id, fecha, empresaId)
    if (!sinBorrar.includes('créditos y abonos')) await revertirPagosFiados(pagosPrevios, empresaId)
    if (sinBorrar.length > 0) {
      setGuardando(false)
      alert(`No se pudo borrar lo guardado antes en: ${sinBorrar.join(', ')}. Para no dejar nada repetido no se guardó la liquidación: revise la señal y guarde otra vez.`)
      return
    }

    const registros = lineasMezcladas().map(l => ({
      empresa_id: empresaId,
      fecha,
      despacho_id: despachoSel.id,
      vendedor_id: despachoSel.vendedor_id,
      sku: l.sku,
      despachado: l.despachadoEfectivo,
      devuelto: l.devuelto,
      cambio: l.cambio,
      vendido_neto: l.vendidoNeto,
      efectivo_esperado: l.efectivoEsperado,
      efectivo_real: parseFloat(efectivo || 0)
    }))

    const { error } = await supabase.from('liquidaciones').insert(registros)
    if (!error) {
      const fallos = []
      const devueltoNuevo = {}
      registros.forEach(r => { devueltoNuevo[r.sku] = (devueltoNuevo[r.sku] || 0) + Number(r.devuelto || 0) })
      const errInv = await anotarDiferenciaReliquidacion({
        empresaId, despachoId: despachoSel.id, fecha, previos: liqPrevia || [], nuevos: devueltoNuevo,
        referencia: `Reliquidación · ${(despachoSel._rutasNombres || [despachoSel.rutas?.nombre]).filter(Boolean).join(' + ') || 'ruta'} ${fecha}`,
      })
      if (errInv) fallos.push('ajuste de inventario por volver a liquidar (' + errInv + ')')

      // Todo lo que no depende entre sí se guarda al mismo tiempo (antes iba
      // una cosa tras otra y la liquidación tardaba mucho en guardar).
      const resultadosGuardar = await Promise.allSettled([
        async () => { // detalle
          const { data: detGuardado, error: errDetalle } = await supabase.from('liquidaciones_detalle').insert({
            empresa_id: empresaId,
            fecha,
            despacho_id: despachoSel.id,
            vendedor_id: despachoSel.vendedor_id,
            efectivo: parseFloat(efectivo || 0),
            transferencias_bancarias: transfVerificadas(),
            total_fiados: totalFiados(),
            total_pagos_fiados: totalPagosFiados(),
            total_gastos: totalGastos(),
            total_merc_enviada: totalMercEnviadaInfo(),
            total_merc_recibida: totalMercRecibidaInfo(),
            cruce_proveedor: totalCruce(),
            diferencia: diferencia()
          }).select('created_at').single()
          if (errDetalle) fallos.push('resumen de la liquidacion (cuadre de caja)')
          else setGuardadaAlAbrir(detGuardado.created_at)
        },
        async () => { // cruce
          // Cruce con proveedor: abono a lo que se le debe, sin mover caja. Se
          // reemplaza el que hubiera de esta liquidacion.
          if (cruceSinCambio()) return
          const { error: errCruce } = proveedorCruce() && totalCruce() > 0
            ? await supabase.rpc('cruzar_liquidacion_proveedor', {
                p_despacho_id: despachoSel.id, p_proveedor_id: proveedorCruce(), p_valor: totalCruce(), p_fecha: fecha,
                p_nota: `Cruce con la liquidación de ${despachoSel.rutas?.nombre || 'la ruta'} del ${fecha}`, p_usuario: usuario?.nombre || null,
              })
            : await supabase.rpc('deshacer_cruce_liquidacion', { p_despacho_id: despachoSel.id })
          if (errCruce) fallos.push('cruce con el proveedor: ' + errCruce.message)
        },
        async () => { // novedades
          const cambiosReportados = lineasMezcladas().filter(l => l.cambio > 0)
          if (cambiosReportados.length > 0) {
            // borrarLiquidacionPrevia solo borra los reportes aun no revisados -- si bodega
            // ya clasifico uno, sigue existiendo aca (aunque al clasificarlo se le cambie
            // el motivo). Solo se reporta lo que falte, o se duplicaria el descuento al
            // proveedor / el gasto de perdida cuando se clasifique otra vez.
            const { data: novedadesExistentes } = await supabase.from('novedades').select('sku, cantidad')
              .eq('empresa_id', empresaId).eq('vendedor_id', despachoSel.vendedor_id).eq('fecha', fecha)
              .eq('de_liquidacion', true)
            const yaReportado = {}
            ;(novedadesExistentes || []).forEach(n => { yaReportado[n.sku] = (yaReportado[n.sku] || 0) + Number(n.cantidad || 0) })
            const nuevos = cambiosReportados.map(l => ({ ...l, falta: Math.round((l.cambio - (yaReportado[l.sku] || 0)) * 1000) / 1000 })).filter(l => l.falta > 0)
            const reponer = await proveedorParaReponer(empresaId, nuevos.map(l => l.sku))
            const novedadesReg = nuevos.map(l => ({
              empresa_id: empresaId, fecha, vendedor_id: despachoSel.vendedor_id,
              sku: l.sku, cantidad: l.falta, de_liquidacion: true,
              tipo: 'mano_a_mano', momento: 'en_ruta', quien_registra: 'vendedor',
              motivo: 'Reportado en liquidacion del kiosco', revisado: false,
              pendiente_reponer: !!reponer, proveedor_id: reponer?.[l.sku] || null,
            }))
            if (novedadesReg.length > 0) {
              const { error: errNovedades } = await supabase.from('novedades').insert(novedadesReg)
              if (errNovedades) fallos.push('registrar los cambios para revision de bodega/admin')
            }
          }
        },
        async () => { // caja
          const movimientosCaja = []
          if (parseFloat(efectivo || 0) > 0) {
            const cuentaEfectivo = await cuentaEfectivoGeneral(empresaId)
            movimientosCaja.push({ cuenta_id: cuentaEfectivo?.id || null, monto: parseFloat(efectivo) })
          }
          const { data: rutaInfo } = await supabase.from('rutas').select('cuenta_id').eq('id', despachoSel.ruta_id).maybeSingle()
          // Las verificadas entran a la cuenta a la que llegaron (la del comprobante
          // si se identifico; si no, la de la ruta).
          const porCuenta = {}
          comprobantes.filter(c => c.estado === 'verificada' && parseFloat(c.valor) > 0).forEach(c => {
            const cid = c.cuenta_id || rutaInfo?.cuenta_id || null
            porCuenta[cid] = (porCuenta[cid] || 0) + parseFloat(c.valor)
          })
          Object.entries(porCuenta).forEach(([cid, monto]) => movimientosCaja.push({ cuenta_id: cid === 'null' ? null : cid, monto }))

          // Comprobantes: se reemplazan los que se pueden editar; los ya resueltos
          // (recibidos/descontados, o verificados si no es admin) no se tocan.
          const esAdmin = usuario?.rol === 'admin'
          const estadosEditables = esAdmin ? ['verificada', 'por_verificar'] : ['por_verificar']
          // Primero se guardan las nuevas y solo si quedaron se borran las de antes:
          // si se cae el internet a mitad (pasó con Yeimer el 9 nov), no se pierde
          // ninguna. Antes se borraba primero y las transferencias desaparecían.
          const { data: filasActuales, error: errPrevios } = await supabase.from('transferencias_ruta').select('id, estado, valor, referencia')
            .eq('despacho_id', despachoSel.id).eq('empresa_id', empresaId)
          const comprobantesPrevios = (filasActuales || []).filter(f => estadosEditables.includes(f.estado))
          // Una transferencia que se abrió como editable pero que mientras tanto
          // cambió de estado en Transferencias (llegó, se cargó al vendedor, pasó a
          // Cartera...) ya no se borra, así que tampoco se vuelve a crear: quedaría
          // doble. Se deja como quedó allá y se avisa.
          const estadoActual = Object.fromEntries((filasActuales || []).map(f => [f.id, f.estado]))
          const cambiaronAfuera = comprobantes.filter(c => c.id && comprobanteEditable(c, esAdmin) && estadoActual[c.id] && !estadosEditables.includes(estadoActual[c.id]))
          if (cambiaronAfuera.length) fallos.push(`${cambiaronAfuera.map(c => `la transferencia de $${Math.round(parseFloat(c.valor) || 0).toLocaleString('es-CO')}${c.referencia ? ` (${c.referencia.split(' · ')[0]})` : ''}`).join(', ')} cambió de estado en Transferencias mientras se corregía la liquidación; se dejó como quedó allá`)
          const nuevosComprobantes = comprobantes.filter(c => comprobanteEditable(c, esAdmin) && parseFloat(c.valor) > 0 && !cambiaronAfuera.includes(c)).map(c => ({
            empresa_id: empresaId, despacho_id: despachoSel.id, vendedor_id: despachoSel.vendedor_id, ruta_id: despachoSel.ruta_id, fecha,
            valor: parseFloat(c.valor), referencia: c.referencia?.trim() || null, banco: c.banco || null,
            fecha_comprobante: c.fecha_comprobante || null, destino: c.destino || null, cuenta_maissy: c.cuenta_maissy ?? null,
            // Sin fecha acordada: diez dias despues del despacho.
            estado: c.estado, fecha_limite: c.estado === 'por_verificar' ? c.fecha_limite || (() => { const x = new Date(despachoSel.fecha + 'T12:00:00'); x.setDate(x.getDate() + 10); return x.toLocaleDateString('en-CA') })() : null,
            cuenta_id: c.cuenta_id || (c.estado === 'verificada' ? rutaInfo?.cuenta_id || null : null),
            origen: c.origen || 'manual', registrado_por: usuario?.nombre || null,
            verificada_por: c.estado === 'verificada' ? usuario?.nombre || null : null,
            verificada_at: c.estado === 'verificada' ? new Date().toISOString() : null,
          }))
          if (errPrevios) {
            fallos.push('comprobantes de transferencia (no hubo conexión; quedaron como estaban, guarde otra vez)')
          } else {
            let errComp = null
            if (nuevosComprobantes.length > 0) {
              ;({ error: errComp } = await supabase.from('transferencias_ruta').insert(nuevosComprobantes))
            }
            if (errComp) {
              fallos.push('comprobantes de transferencia (quedaron los de antes; guarde otra vez con buena señal)')
            } else if (comprobantesPrevios?.length) {
              const { error: errBorrar } = await supabase.from('transferencias_ruta').delete().in('id', comprobantesPrevios.map(c => c.id)).eq('empresa_id', empresaId)
              if (errBorrar) fallos.push('comprobantes de transferencia (pueden quedar repetidos; guarde otra vez)')
            }
          }
          // Se rehacen las entradas de esta liquidacion (si se corrige y una cuenta
          // queda en 0, antes su movimiento viejo quedaba vivo).
          const { data: existentes } = await supabase.from('movimientos_tesoreria').select('id, cuenta_id')
            .eq('referencia_tipo', 'liquidacion').eq('referencia_id', despachoSel.id).eq('empresa_id', empresaId)
          for (const m of movimientosCaja) {
            const previo = (existentes || []).find(e => e.cuenta_id === m.cuenta_id)
            const { error: errTesoreria } = previo
              ? await supabase.from('movimientos_tesoreria').update({ monto: m.monto }).eq('id', previo.id)
              : await supabase.from('movimientos_tesoreria').insert({
                  empresa_id: empresaId, cuenta_id: m.cuenta_id, fecha, tipo: 'entrada', monto: m.monto,
                  concepto: `Liquidacion ${despachoSel.rutas?.nombre || ''}`, referencia_tipo: 'liquidacion', referencia_id: despachoSel.id
                })
            if (errTesoreria) fallos.push('movimientos de caja/bancos')
          }
          const sobrantes = (existentes || []).filter(e => !movimientosCaja.some(m => m.cuenta_id === e.cuenta_id))
          if (sobrantes.length > 0) await supabase.from('movimientos_tesoreria').delete().in('id', sobrantes.map(e => e.id))
        },
        async () => { // fiados
          const fiadosReg = fiados.filter(f => f.nombre && f.valor).map(f => ({
            empresa_id: empresaId, fecha, despacho_id: despachoSel.id, vendedor_id: despachoSel.vendedor_id,
            nombre_cliente: f.nombre, valor: parseFloat(f.valor), tipo: 'fiado'
          }))
          // Abono escrito a mano: si el nombre es el de un crédito pendiente de la
          // empresa que no salía en la lista de la ruta (saldos iniciales sin ruta,
          // créditos de otra ruta), se liga a ese crédito para que baje en Cartera.
          // Antes quedaba suelto: entraba la plata y el cliente seguía debiendo.
          const manuales = pagosFiados.filter(p => p.valor && p.cartera_fiados_id === '__otro__' && p.nombre_manual?.trim())
          const ligadosAMano = new Map()
          if (manuales.length) {
            const { data: pendientesEmpresa } = await paginado(() => supabase.from('cartera_fiados').select('id, nombre_cliente, saldo, fecha_fiado')
              .eq('empresa_id', empresaId).eq('estado', 'pendiente').gt('saldo', 0))
            const usados = new Set(pagosFiados.map(p => p.cartera_fiados_id))
            manuales.forEach(p => {
              const k = normNombre(p.nombre_manual)
              const credito = (pendientesEmpresa || []).filter(c => normNombre(c.nombre_cliente) === k && !usados.has(c.id))
                .sort((a, b) => String(a.fecha_fiado).localeCompare(String(b.fecha_fiado)))[0]
              if (credito) { ligadosAMano.set(p, credito); usados.add(credito.id) }
            })
          }
          const pagosReg = pagosFiados.filter(p => p.valor && (p.cartera_fiados_id || p.nombre_manual)).map(p => {
            const fiadoLigado = ligadosAMano.get(p) || (p.cartera_fiados_id && p.cartera_fiados_id !== '__otro__' ? fiadosPendientes.find(f => f.id === p.cartera_fiados_id) : null)
            return {
              empresa_id: empresaId, fecha, despacho_id: despachoSel.id, vendedor_id: despachoSel.vendedor_id,
              nombre_cliente: fiadoLigado?.nombre_cliente || p.nombre_manual,
              valor: parseFloat(p.valor), tipo: 'pago_fiado',
              cartera_fiados_id: fiadoLigado?.id || null
            }
          })
          // Abono mayor que lo que debe ese crédito: lo que sobra paga los otros
          // créditos pendientes del mismo cliente, del más viejo al más nuevo.
          // Antes se perdía (18 nov: Gloria Daza abonó $30.500 a un crédito de
          // $14.500 y el otro de $16.000 siguió pendiente).
          const pagosRepartidos = []
          for (const p of pagosReg) {
            if (!p.cartera_fiados_id) { pagosRepartidos.push(p); continue }
            const { data: cf } = await supabase.from('cartera_fiados').select('saldo, cliente_id, nombre_cliente').eq('id', p.cartera_fiados_id).eq('empresa_id', empresaId).maybeSingle()
            const usado = (id) => pagosRepartidos.filter(x => x.cartera_fiados_id === id).reduce((t, x) => t + x.valor, 0)
            const disponible = Math.max(0, Number(cf?.saldo || 0) - usado(p.cartera_fiados_id))
            if (!cf || p.valor <= disponible + 0.5) { pagosRepartidos.push(p); continue }
            let q = supabase.from('cartera_fiados').select('id, saldo, fecha_fiado, nombre_cliente, despacho_id').eq('empresa_id', empresaId).eq('estado', 'pendiente').gt('saldo', 0).neq('id', p.cartera_fiados_id)
            q = cf.cliente_id ? q.eq('cliente_id', cf.cliente_id) : q.eq('nombre_cliente', cf.nombre_cliente)
            const { data: otros } = await q.order('fecha_fiado')
            let resto = p.valor - disponible
            const partes = []
            // Los créditos que se dieron en esta misma ruta no se pagan con abonos de antes.
            for (const c of (otros || []).filter(c => c.despacho_id !== despachoSel.id)) {
              if (resto <= 0.5) break
              const tomar = Math.min(resto, Math.max(0, Number(c.saldo) - usado(c.id)))
              if (tomar <= 0) continue
              partes.push({ ...p, cartera_fiados_id: c.id, nombre_cliente: c.nombre_cliente, valor: tomar })
              resto -= tomar
            }
            // Lo que no alcanza a cubrir otro crédito queda en el original (como antes).
            pagosRepartidos.push({ ...p, valor: disponible + resto }, ...partes)
          }
          pagosReg.splice(0, pagosReg.length, ...pagosRepartidos.filter(x => x.valor > 0))
          if ([...fiadosReg, ...pagosReg].length > 0) {
            const { error: errFiados } = await supabase.from('liquidaciones_fiados').insert([...fiadosReg, ...pagosReg])
            if (errFiados) fallos.push('créditos y pagos de créditos')
          }

          // Reconciliar cartera_fiados para los fiados nuevos de este despacho: actualizar los que ya existian
          // e insertar los que se agregaron. cartera_fiados no admite borrado (igual que despachos_detalle y
          // conteo_fisico en esta base de datos), asi que un fiado quitado del formulario no se puede eliminar
          // automaticamente de Cartera -- solo se avisa para que se revise a mano.
          const [{ data: cartDespachoActual }, { data: transfACartera }] = await Promise.all([
            supabase.from('cartera_fiados').select('*').eq('despacho_id', despachoSel.id).eq('empresa_id', empresaId),
            supabase.from('transferencias_ruta').select('cartera_fiados_id').eq('despacho_id', despachoSel.id).not('cartera_fiados_id', 'is', null).eq('empresa_id', empresaId),
          ])
          // Las transferencias marcadas "No llegó" pasan a Cartera como crédito del
          // cliente con el despacho anotado: no son fiados de este formulario.
          const deTransferencias = new Set((transfACartera || []).map(t => t.cartera_fiados_id))
          // Un crédito del formulario que no quedó ligado a su renglón de Cartera
          // (al volver a confirmar la liquidación) se liga al que ya existe con el
          // mismo cliente y valor, en vez de crear otro. 19 nov: Gloria Daza quedó
          // con el crédito del 18 dos veces.
          const fiadosForm = fiados.filter(f => f.nombre && f.valor).map(f => ({ ...f }))
          const ligados = new Set(fiadosForm.filter(f => f.cartera_fiados_id).map(f => f.cartera_fiados_id))
          const sueltos = (cartDespachoActual || []).filter(c => !ligados.has(c.id) && !deTransferencias.has(c.id) && c.estado !== 'anulado')
          fiadosForm.filter(f => !f.cartera_fiados_id).forEach(f => {
            const i = sueltos.findIndex(c => Math.abs(Number(c.valor_original) - parseFloat(f.valor)) < 0.5 && (normNombre(c.nombre_cliente) === normNombre(f.nombre) || (f.cliente_id && c.cliente_id === f.cliente_id)))
            if (i >= 0) { f.cartera_fiados_id = sueltos[i].id; sueltos.splice(i, 1) }
          })
          const idsEnFormulario = fiadosForm.filter(f => f.cartera_fiados_id).map(f => f.cartera_fiados_id)
          const yaNoEstan = (cartDespachoActual || []).filter(c => !idsEnFormulario.includes(c.id) && !deTransferencias.has(c.id) && c.estado !== 'anulado')

          await Promise.all(fiadosForm.map(async f => {
            if (f.cartera_fiados_id) {
              const original = (cartDespachoActual || []).find(c => c.id === f.cartera_fiados_id)
              const nuevoValor = parseFloat(f.valor)
              const delta = original ? nuevoValor - original.valor_original : 0
              const nuevoSaldo = Math.max(0, (original?.saldo || 0) + delta)
              const { error: errUpdCart } = await supabase.from('cartera_fiados')
                .update({ nombre_cliente: f.nombre, valor_original: nuevoValor, saldo: nuevoSaldo, fecha_pago: f.fecha_pago || null, ...(f.cliente_id ? { cliente_id: f.cliente_id } : {}) })
                .eq('id', f.cartera_fiados_id).eq('empresa_id', empresaId)
              if (errUpdCart) fallos.push('cartera de créditos (actualizar)')
            } else {
              const { error: errInsCart } = await supabase.from('cartera_fiados').insert({
                empresa_id: empresaId, despacho_id: despachoSel.id, ruta_id: despachoSel.ruta_id, vendedor_id: despachoSel.vendedor_id,
                nombre_cliente: f.nombre, valor_original: parseFloat(f.valor), saldo: parseFloat(f.valor),
                fecha_fiado: fecha, fecha_pago: f.fecha_pago || null, estado: 'pendiente', cliente_id: f.cliente_id || null
              })
              if (errInsCart) fallos.push('cartera de créditos (nuevo)')
            }
          }))
          // Un crédito que se quitó del formulario se anula en Cartera; si ya
          // tiene abonos no se toca y se avisa (1 dic: David vecino, PdV1).
          const conAbonos = yaNoEstan.filter(c => Number(c.saldo) < Number(c.valor_original) - 0.5)
          const anular = yaNoEstan.filter(c => !conAbonos.includes(c))
          if (anular.length) {
            const { error: errAnular } = await supabase.from('cartera_fiados').update({ estado: 'anulado', saldo: 0 }).in('id', anular.map(c => c.id)).eq('empresa_id', empresaId)
            if (errAnular) fallos.push('anular en Cartera los créditos que se quitaron')
          }
          if (conAbonos.length) fallos.push(`${conAbonos.map(c => c.nombre_cliente).join(', ')}: se quitó de la liquidación pero ya tiene abonos, así que sigue en Cartera; arréglelo allá`)

          for (const p of pagosReg) {
            if (!p.cartera_fiados_id) continue
            const fiadoLigado = fiadosPendientes.find(f => f.id === p.cartera_fiados_id)
            const { data: cfActual } = await supabase.from('cartera_fiados').select('saldo').eq('id', p.cartera_fiados_id).eq('empresa_id', empresaId).single()
            const saldoBase = cfActual ? cfActual.saldo : (fiadoLigado?.saldo || 0)
            const nuevoSaldo = Math.max(0, saldoBase - p.valor)
            const { error: errSaldo } = await supabase.from('cartera_fiados')
              .update({ saldo: nuevoSaldo, estado: nuevoSaldo <= 0 ? 'pagado' : 'pendiente', fecha_pagado: nuevoSaldo <= 0 ? new Date().toISOString() : null })
              .eq('id', p.cartera_fiados_id).eq('empresa_id', empresaId)
            if (errSaldo) fallos.push(`saldo de cartera (${fiadoLigado?.nombre_cliente || ''})`)
          }
        },
        async () => { // gastos
          const esCompra = (g) => !!g.sku
          const gastosReg = gastos.filter(g => g.valor && (esCompra(g) ? parseFloat(g.cantidad) > 0 : g.categoria)).map(g => ({
            empresa_id: empresaId, fecha, despacho_id: despachoSel.id,
            vendedor_id: !esCompra(g) && esPrestamoCat(g.categoria) ? (g.prestamoA || despachoSel.vendedor_id) : despachoSel.vendedor_id,
            categoria: esCompra(g) ? 'Compra de insumo' : g.categoria, concepto: g.concepto, valor: parseFloat(g.valor),
            sku: esCompra(g) ? g.sku : null, cantidad: esCompra(g) ? parseFloat(g.cantidad) : null,
            de_empresa: !esCompra(g) && !!g.deEmpresa,
            vehiculo_id: !esCompra(g) && esDeCarro(g.categoria) && !g.tanqueo_id ? ((g.vehiculoId ?? vehiculoDeRuta()) || null) : null,
            tanqueo_id: g.tanqueo_id || null,
            // Si el carro no cambió, conserva la ruta con la que se guardó (los carros pueden cambiar de ruta después).
            _orig: g.vehiculoOrig, _rutaOrig: g.rutaOrig,
          })).map(({ _orig, _rutaOrig, ...g }) => ({ ...g, ruta_id: !g.vehiculo_id ? null : g.vehiculo_id === _orig ? _rutaOrig : (vehiculos.find(v => v.id === g.vehiculo_id)?.ruta_id || null) }))
          let errGastos = null
          if (gastosReg.length > 0) {
            ;({ error: errGastos } = await supabase.from('liquidaciones_gastos').insert(gastosReg))
            if (errGastos) fallos.push('gastos de ruta')
          }
          // Compras pagadas en ruta: el inventario no deja borrar movimientos, así
          // que al volver a guardar se anota solo la diferencia con lo que ya
          // entró por esta liquidación (antes se sumaba otra vez la compra entera).
          if (!errGastos) {
            const { data: yaEntro, error: errYa } = await supabase.from('inventario_mov').select('sku, cantidad, tipo_movimiento')
              .eq('despacho_id', despachoSel.id).eq('fecha', fecha).eq('empresa_id', empresaId).like('referencia', 'Compra pagada en ruta%')
            if (errYa) {
              if (gastosReg.some(g => g.sku)) fallos.push('entrada al inventario de lo comprado en ruta (no se pudo revisar lo anotado antes)')
            } else {
              const falta = {}
              gastosReg.filter(g => g.sku).forEach(g => { falta[g.sku] = (falta[g.sku] || 0) + Number(g.cantidad || 0) })
              ;(yaEntro || []).forEach(m => { falta[m.sku] = (falta[m.sku] || 0) - (m.tipo_movimiento === 'salida' ? -1 : 1) * Number(m.cantidad || 0) })
              const movs = Object.entries(falta).filter(([, c]) => Math.abs(c) > 1e-9).map(([sku, c]) => ({
                empresa_id: empresaId, sku, cantidad: Math.abs(c), fecha, tipo_movimiento: c > 0 ? 'entrada' : 'salida', despacho_id: despachoSel.id,
                referencia: `Compra pagada en ruta · ${despachoSel.rutas?.nombre || ''}${c > 0 ? '' : ' (corrección)'}`.trim(),
              }))
              if (movs.length) {
                const { error: errInv } = await supabase.from('inventario_mov').insert(movs)
                if (errInv) fallos.push('entrada al inventario de lo comprado en ruta')
              }
            }
          }
        },
        async () => { // descuentos
          const descuentosReg = descuentos.filter(d => d.valor).map(d => ({
            empresa_id: empresaId, fecha, despacho_id: despachoSel.id, vendedor_id: despachoSel.vendedor_id,
            sku: d.sku || null, concepto: d.concepto, valor: parseFloat(d.valor)
          }))
          if (descuentosReg.length > 0) {
            const { error: errDescuentos } = await supabase.from('liquidaciones_descuentos').insert(descuentosReg)
            if (errDescuentos) fallos.push('descuentos')
          }
        },
        async () => { // mercancia
          // Mismo chequeo que en Kiosco: si el otro vendedor ya registro esta
          // misma transferencia por su lado, no duplicarla aqui.
          const candidatasEnviadas = mercEnviada.filter(m => m.vendedor_id && m.sku && m.cantidad)
          const transEnviadas = []
          const enviadasDuplicadas = []
          const existentesMerc = await Promise.all(candidatasEnviadas.map(m => supabase.from('transferencias_mercancia').select('id')
              .eq('vendedor_origen_id', despachoSel.vendedor_id).eq('vendedor_destino_id', m.vendedor_id)
              .eq('sku', m.sku).eq('fecha', fecha).eq('empresa_id', empresaId)))
          candidatasEnviadas.forEach((m, k) => {
            const existente = existentesMerc[k].data
            if (existente && existente.length > 0) {
              enviadasDuplicadas.push(m)
            } else {
              transEnviadas.push({
                empresa_id: empresaId, fecha, created_at: new Date().toISOString(),
                vendedor_origen_id: despachoSel.vendedor_id, vendedor_destino_id: m.vendedor_id,
                sku: m.sku, cantidad: parseFloat(m.cantidad),
                valor_unitario: getPrecio(m.sku), valor_total: parseFloat(m.cantidad) * getPrecio(m.sku),
                estado: 'pendiente_confirmacion', origen_registro: 'emisor', de_devolucion: m.momento === 'devolucion'
              })
            }
          })
          if (transEnviadas.length > 0) {
            const { error: errTransEnv } = await supabase.from('transferencias_mercancia').insert(transEnviadas)
            if (errTransEnv) fallos.push('mercancia transferida a otro vendedor')
          }
          if (enviadasDuplicadas.length > 0) {
            fallos.push(`ya habia una transferencia registrada para ${enviadasDuplicadas.map(m => productosMap[m.sku]?.nombre || m.sku).join(', ')} -- no se duplico, revisa en Transferencias`)
          }

          const idsAplicar = transRecibidasContables().map(t => t.id)
          if (idsAplicar.length > 0) {
            const { error: errTransRec } = await supabase.from('transferencias_mercancia').update({ aplicada: true }).in('id', idsAplicar).eq('empresa_id', empresaId)
            if (errTransRec) fallos.push('marcar como aplicada la mercancia recibida')
          }
        },
        async () => { // obsequios
          // Ya no se pregunta quién autorizó: queda quien liquida (o el de la portería).
          const obsequiosReg = obsequios.filter(o => o.sku && parseFloat(o.cantidad) > 0).map(o => ({
            empresa_id: empresaId, fecha, despacho_id: despachoSel.id, vendedor_id: despachoSel.vendedor_id,
            sku: o.sku, cantidad: parseFloat(o.cantidad),
            valor_unitario: getPrecio(o.sku), autorizado_por: o.autorizado_por || usuario?.nombre || 'Liquidación', edificio_id: o.edificio_id || null
          }))
          if (obsequiosReg.length > 0) {
            const { error: errObsequios } = await supabase.from('obsequios').insert(obsequiosReg)
            if (errObsequios) fallos.push('obsequios')
          }
        },
        async () => { // consumo
          const consumoPropioValido = consumoPropio.filter(c => c.sku && parseFloat(c.cantidad) > 0)
          if (consumoPropioValido.length > 0) {
            const { data: empleadoLigado } = await supabase.from('empleados').select('id').eq('vendedor_id', despachoSel.vendedor_id).eq('empresa_id', empresaId).maybeSingle()
            const consumosReg = consumoPropioValido.map(c => ({
              empresa_id: empresaId, empleado_id: empleadoLigado?.id || null, vendedor_id: despachoSel.vendedor_id, despacho_id: despachoSel.id,
              fecha, sku: c.sku, cantidad: parseFloat(c.cantidad),
              valor_unitario: getPrecio(c.sku), valor: parseFloat(c.cantidad) * getPrecio(c.sku)
            }))
            const { error: errConsumo } = await supabase.from('consumos_empleado').insert(consumosReg)
            if (errConsumo) fallos.push('consumo propio')
          }
        },
      ].map(f => f()))
      resultadosGuardar.forEach(r => { if (r.status === 'rejected') fallos.push(r.reason?.message || 'un paso del guardado') })

      // Se confirma al final, cuando ya se guardó todo: lo que se escriba en una
      // liquidación confirmada queda como cambio posterior (con motivo).
      {
        const idsGrupo = grupoDespachoIds.length > 0 ? grupoDespachoIds : [despachoSel.id]
        const { error: errDespacho } = await supabase.from('despachos_encab').update({ estado: 'liquidado' }).in('id', idsGrupo)
        if (errDespacho) fallos.push('estado del despacho')
        const { error: errBorrador } = await supabase.from('liquidaciones_borrador')
          .update({ estado: 'aprobado', aprobado_por: usuario?.nombre || null, aprobado_at: new Date().toISOString() })
          .in('despacho_id', idsGrupo).in('estado', ['por_aprobar', 'en_curso']).eq('empresa_id', empresaId)
        if (errBorrador) fallos.push('marcar como aprobada la liquidacion enviada por el vendedor')
      }

      // Sobrante de esta ruta ya decidido en Nómina: si la liquidación se corrigió,
      // se pone al día (o se quita si ya no hay sobrante). 11 dic: Camilo Maya
      // quedó con $30 de sobrante por pagar en una ruta que pasó a faltante.
      // Solo Administración ve esos registros; si no, Nómina avisa al pagar.
      {
        const dif = Math.round(diferencia())
        const { data: sob } = await supabase.from('nomina_a_favor').select('id, valor, estado')
          .eq('empresa_id', empresaId).eq('origen', 'sobrante').eq('despacho_id', despachoSel.id).maybeSingle()
        if (sob && Math.abs(Number(sob.valor) - dif) >= 1) {
          const plata = (n) => '$' + Math.round(Math.abs(n)).toLocaleString('es-CO')
          if (sob.estado === 'pagado') {
            fallos.push(`el sobrante de ${plata(sob.valor)} de esta ruta ya se pagó en la nómina y ahora la liquidación da ${dif >= 0 ? 'sobrante' : 'faltante'} de ${plata(dif)}: ajústelo a mano en Nómina`)
          } else {
            const { error: errSob } = dif >= 1
              ? await supabase.from('nomina_a_favor').update({ valor: dif }).eq('id', sob.id).neq('estado', 'pagado')
              : await supabase.from('nomina_a_favor').delete().eq('id', sob.id).neq('estado', 'pagado')
            if (errSob) fallos.push('poner al día el sobrante que estaba en Nómina')
          }
        }
      }

      // El aviso viejo de esta misma liquidación ya no aplica (se volvió a
      // guardar o se aprobó el cierre del vendedor): se quita para que no se
      // acumulen avisos repetidos.
      await supabase.from('alertas_admin').update({ leida: true }).eq('empresa_id', empresaId).in('tipo', ['descuadre_caja', 'liquidacion_por_aprobar']).eq('referencia_id', despachoSel.id).eq('leida', false)
      if (Math.abs(diferencia()) > UMBRAL_ALERTA_DIFERENCIA) {
        crearAlertaAdmin({
          empresaId,
          tipo: 'descuadre_caja',
          mensaje: `${despachoSel.vendedores?.nombre || 'Un vendedor'} cerro la liquidacion del ${fecha} con una diferencia de ${diferencia() >= 0 ? '+' : '-'}$${Math.abs(diferencia()).toLocaleString('es-CO')}`,
          referenciaTipo: 'despacho_encab',
          referenciaId: despachoSel.id,
        })
      }

      if (reaperturas.some(r => r.estado === 'abierta')) {
        const { error: eCerrar } = await supabase.rpc('cerrar_reapertura', { p_ids: grupoDespachoIds.length > 0 ? grupoDespachoIds : [despachoSel.id], p_usuario: usuario?.nombre || null })
        if (eCerrar) fallos.push('registrar cómo quedó la corrección')
        invalidarPendientes()
      }
      if (fallos.length > 0) {
        alert('La liquidacion se guardo, pero algo fallo en: ' + fallos.join(', ') + '. Revisa esos datos antes de dar por cerrado el dia.')
      }
      setGuardado(true)
    } else {
      alert('Error: ' + error.message)
    }
    setGuardando(false)
  }

  // ---------- pantalla (linea de Mi ruta) ----------
  const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
  const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
  const $ = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
  const conSigno = (n) => (n >= 0 ? '+' : '−') + $(Math.abs(n))
  const fechaLarga = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' })
  const hoyStr = obtenerFechaActual()
  const diasDesde = (f) => Math.round((new Date(hoyStr + 'T12:00:00') - new Date(f + 'T12:00:00')) / 864e5)
  const campo = 'w-full min-w-0 rounded-xl px-3 min-h-[40px] text-[14px] bg-white border outline-none focus:border-[#1C1B19]'
  const tarjeta = 'bg-white rounded-[18px] p-3.5 min-w-0'
  const pill = (texto, color, fondo) => <span className="inline-flex items-center text-[12px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap" style={{ color, background: fondo }}>{texto}</span>
  const abrirFoto = async (ruta) => { const u = await verSoporte(ruta); if (u) window.open(u, '_blank', 'noopener') }

  if (guardado) return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: C.fondo, color: C.tinta }}>
      <div className="bg-white rounded-[22px] p-7 text-center max-w-md w-full flex flex-col items-center gap-3">
        <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{ background: C.verdeF }} aria-hidden="true">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke={C.verde} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg>
        </div>
        <h2 className="font-extrabold text-[24px]" style={titulo}>{borrador ? 'Liquidación aprobada' : 'Liquidación guardada'}</h2>
        <p style={{ color: C.gris }}>{(despachoSel?._rutasNombres || [despachoSel?.rutas?.nombre]).filter(Boolean).join(' + ')} · {despachoSel?.vendedores?.nombre}</p>
        <div className="w-full rounded-2xl p-4" style={{ background: diferencia() < 0 ? C.rojoF : C.fondo }}>
          <p className="text-[13px] font-bold" style={{ color: diferencia() < 0 ? C.rojo : C.gris }}>Diferencia</p>
          <p className="font-extrabold text-[30px] tabular-nums" style={{ ...titulo, color: diferencia() < 0 ? C.rojo : C.tinta }}>{conSigno(diferencia())}</p>
        </div>
        <div className="grid grid-cols-2 gap-2 w-full">
          <button onClick={() => { setGuardado(false); setBorrador(null); setDespachoSel(null); setPaso(1); cargarDespachos(fechaLiquidados) }} className="min-h-[48px] rounded-2xl font-bold" style={{ background: C.fondo }}>Otra liquidación</button>
          <button onClick={() => router.push(inicioDelRol())} className="min-h-[48px] rounded-2xl font-bold text-white" style={{ background: 'var(--primario)' }}>Ir al inicio</button>
        </div>
      </div>
    </div>
  )

  // ---------- 1. Bandeja ----------
  if (paso === 1) {
    const porAprobar = despachos.filter(d => d.estado === 'por_aprobar')
    const sinLiquidar = despachos.filter(d => d.estado === 'despachado')
    const liquidadas = despachos.filter(d => d.estado === 'liquidado')
    const nombreRuta = (d) => (d._rutasNombres || [d.rutas?.nombre]).filter(Boolean).join(' + ')
    const separar = (d) => d._grupoIds?.length > 1 && (
      <div className="px-1">
        <button onClick={() => setGruposExpandidos(prev => { const n = new Set(prev); n.has(d.id) ? n.delete(d.id) : n.add(d.id); return n })} className="text-[12.5px] underline" style={{ color: C.gris }}>
          {gruposExpandidos.has(d.id) ? 'Ocultar despachos sueltos' : `Son ${d._grupoIds.length} despachos juntos · liquidar por separado`}
        </button>
        {gruposExpandidos.has(d.id) && (
          <div className="flex flex-col gap-1.5 mt-1.5">
            {d._todos.map(t => (
              <button data-fila key={t.id} onClick={() => seleccionarDespacho(t)} className="bg-white rounded-xl px-3 py-2 text-left flex justify-between items-center gap-2 text-[13.5px]">
                <span><b>{t.rutas?.nombre}</b> · {t.total_und} und{t.created_at ? ` · ${new Date(t.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
                <span className="font-bold" style={{ color: C.rojo }}>Solo este</span>
              </button>
            ))}
          </div>
        )}
      </div>
    )
    const atrasadas = sinLiquidar.filter(d => diasDesde(d.fecha) > 0).length
    const diferencias = porAprobar.reduce((s, d) => s + Number(infoBandeja.borr[d.id]?.diferencia || 0), 0)
    const columna = (titulo_, color, fondo, lista, vacio, extra) => (
      <div className="flex flex-col gap-2 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="m-0 flex items-center gap-2 font-extrabold text-[21px] leading-[26px]" style={titulo}>{titulo_}<span className="text-[12.5px] font-extrabold rounded-full min-w-[24px] h-6 px-2 inline-flex items-center justify-center" style={{ background: lista.length ? 'var(--acento)' : C.suave, color: '#1C1B19', fontFamily: 'var(--font-texto), system-ui, sans-serif' }}>{lista.length}</span></h2>
          {extra}
        </div>
        {lista.length === 0 && <p className="text-[13.5px] px-1 py-2" style={{ color: C.gris }}>{vacio}</p>}
        {lista.map(d => {
          const b = infoBandeja.borr[d.id], l = infoBandeja.liq[d.id]
          const atraso = d.estado !== 'liquidado' ? diasDesde(d.fecha) : 0
          return (
            <div data-fila data-fecha={d.fecha} key={d.id} className="flex flex-col gap-1">
              <button onClick={() => seleccionarDespacho(d)} aria-busy={abriendo === d.id} style={{ opacity: abriendo && abriendo !== d.id ? 0.55 : 1 }} className={tarjeta + ' text-left flex gap-3 items-start justify-between hover:ring-2 hover:ring-[#1C1B19]/10'}>
                <span className="min-w-0">
                  <b className="block text-[16px] leading-tight" style={titulo}>{nombreRuta(d)}</b>
                  {abriendo === d.id && <span className="block text-[13px] font-bold" style={{ color: C.ambar }}>Abriendo…</span>}
                  <span className="block text-[13px]" style={{ color: C.gris }}>{d.vendedores?.nombre} · {fechaLarga(d.fecha)}{b?.enviado_at ? ` · envió ${new Date(b.enviado_at).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })}` : d.total_und ? ` · ${d.total_und} und` : ''}</span>
                  {b && <span className="block text-[13px] mt-1">Declara <b className="tabular-nums">{$(b.efectivo_declarado)}</b> en efectivo</span>}
                </span>
                <span className="shrink-0 text-right flex flex-col items-end gap-1">
                  {d.estado === 'por_aprobar' && b && (Math.abs(Number(b.diferencia)) < 1 ? pill('Cuadra', C.verde, C.verdeF) : pill(`Diferencia ${conSigno(Number(b.diferencia))}`, Number(b.diferencia) < 0 ? C.rojo : C.ambar, Number(b.diferencia) < 0 ? C.rojoF : C.ambarF))}
                  {d.estado === 'despachado' && (atraso > 0 ? pill(`Hace ${atraso} día${atraso === 1 ? '' : 's'}`, C.rojo, C.rojoF) : pill('En la calle', C.tinta, '#E9E4D6'))}
                  {d.estado === 'liquidado' && l && <><b className="tabular-nums">{$(l.efectivo)}</b><span className="text-[12.5px] font-bold" style={{ color: Number(l.diferencia) < 0 ? C.rojo : Math.abs(Number(l.diferencia)) < 1 ? C.gris : C.verde }}>{Math.abs(Number(l.diferencia)) < 1 ? 'Cuadra' : conSigno(Number(l.diferencia))}</span></>}
                </span>
              </button>
              {separar(d)}
            </div>
          )
        })}
      </div>
    )
    return (
      <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
        <PageHeader buscar="Liquidación" ayudaBuscar="Ruta, vendedor o fecha" title="Liquidación"
          alFecha={(f) => { const dia = f || obtenerFechaActual(); setFechaLiquidados(dia); cargarDespachos(dia) }}
          actions={<button onClick={() => router.push('/historial')} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: '#EFEDE6', color: '#1C1B19' }}>Historial</button>} />
        <div className="p-4 max-w-6xl mx-auto flex flex-col gap-4">
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-3">
            <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-0.5 min-w-0">
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Por aprobar</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: porAprobar.length ? C.rojo : C.verde }}>{porAprobar.length}</span>
            </div>
            <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-0.5 min-w-0">
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Sin liquidar</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={titulo}>{sinLiquidar.length}</span>
              {atrasadas > 0 && <span className="text-[12.5px] font-bold" style={{ color: C.rojo }}>{atrasadas} {atrasadas === 1 ? 'atrasada' : 'atrasadas'}</span>}
            </div>
            <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-0.5 min-w-0 col-span-2 lg:col-span-1">
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Diferencias por aprobar</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: diferencias < 0 ? C.rojo : C.tinta }}>{diferencias < 0 ? '−' : ''}{$(Math.abs(diferencias))}</span>
            </div>
          </div>
          <CorreccionesPorRevisar usuario={usuario} abrir={abrirDespachoPorId} />
          <div className="grid gap-4 lg:grid-cols-3 items-start">
            {columna('Por aprobar', C.ambar, C.ambarF, porAprobar, 'Sin cierres por aprobar')}
            {columna('Sin liquidar', C.tinta, '#E9E4D6', sinLiquidar, 'Sin despachos abiertos')}
            {columna('Liquidadas', C.gris, C.suave, liquidadas, 'Sin liquidaciones',
              <CampoFecha value={fechaLiquidados} onChange={e => { setFechaLiquidados(e.target.value); cargarDespachos(e.target.value) }} aria-label="Ver liquidadas de otro día"
                className="rounded-full px-3 min-h-[32px] text-[13px] bg-white border outline-none" style={{ borderColor: C.linea }} />)}
          </div>
        </div>
      </div>
    )
  }

  // ---------- 2. Revisar una liquidacion ----------
  const ls = lineasMezcladas()
  const dif = diferencia()
  const ticketsDe = (sku) => ventasRuta.reduce((s, v) => s + (v.ventas_ruta_detalle || []).filter(x => x.sku === sku).reduce((a, x) => a + Number(x.cantidad || 0), 0), 0)
  const lleno = (lista, campos) => lista.some(x => campos.some(c => x[c] !== '' && x[c] != null && x[c] !== '0'))
  const visible = (nombre, lista, campos) => abiertas.has(nombre) || lleno(lista, campos)
  const abrirSeccion = (nombre, lista, setLista, vacio) => { setAbiertas(prev => new Set([...prev, nombre])); if (lista.length === 0) setLista([vacio]) }
  const declarado = borrador ? Number(borrador.efectivo_declarado || 0) : null
  const SECCIONES = [
    ['creditos', '+ Crédito', fiados, setFiados, { nombre: '', valor: '', fecha_pago: '', cartera_fiados_id: '' }, ['nombre', 'valor']],
    ['abonos', '+ Abono a crédito', pagosFiados, setPagosFiados, { cartera_fiados_id: '', nombre_manual: '', valor: '' }, ['cartera_fiados_id', 'valor']],
    ['gastos', '+ Gasto', gastos, setGastos, { categoria: '', concepto: '', valor: '' }, ['categoria', 'valor']],
    ['obsequios', '+ Obsequio', obsequios, setObsequios, { sku: '', cantidad: '', autorizado_por: '' }, ['sku', 'cantidad']],
    ['consumo', '+ Consumo propio', consumoPropio, setConsumoPropio, { sku: '', cantidad: '' }, ['sku', 'cantidad']],
    ['mercancia', '+ Mercancía enviada', mercEnviada, setMercEnviada, { vendedor_id: '', sku: '', cantidad: '', momento: 'ruta' }, ['sku', 'cantidad']],
    ['descuentos', '+ Descuento', descuentos, setDescuentos, { sku: '', concepto: '', valor: '' }, ['sku', 'valor']],
  ]
  // Créditos y abonos van primero y siempre a la vista: las transferencias de
  // los abonos se crean desde ahí y así no se anotan dos veces.
  const ver = Object.fromEntries(SECCIONES.map(([n, , l, , , c]) => [n, n === 'creditos' || n === 'abonos' || visible(n, l, c)]))
  const quitarFila = (set, i) => set(prev => prev.filter((_, j) => j !== i))
  const cambiarFila = (set, i, campos) => set(prev => prev.map((x, j) => j === i ? { ...x, ...campos } : x))
  const X = ({ onClick }) => <button type="button" onClick={onClick} aria-label="Quitar" className="w-9 h-[40px] shrink-0 rounded-xl text-lg font-bold" style={{ background: C.suave, color: C.gris }}>×</button>
  const prodOpc = ls.map(l => <option key={l.sku} value={l.sku}>{l.producto?.nombre} ({l.sku})</option>)
  const cabSeccion = (nombre, total, signo = '−', color, agregar) => (
    <div className="flex items-center gap-2 pb-1.5">
      <h3 className="font-extrabold text-[15.5px] flex-1 min-w-0" style={titulo}>{nombre}</h3>
      {total > 0 && <b className="tabular-nums text-[15px]" style={{ color: color || (signo === '−' ? C.rojo : C.tinta) }}>{signo}{$(total)}</b>}
      {agregar && <button type="button" onClick={agregar} className="px-3 min-h-[32px] rounded-lg text-[12.5px] font-bold shrink-0" style={{ background: C.suave, color: C.tinta }}>+ Agregar</button>}
    </div>
  )
  // Cada renglón de las secciones: columnas alineadas; en celular el primer
  // campo va arriba a todo lo ancho y el resto debajo.
  const fila = 'grid gap-2 items-center py-2'
  const fotosVendedor = comprobantes.filter(c => c.foto)

  // Cuadre en vivo: todo lo que entra en la cuenta, también lo que está en
  // cero, para poder explicarle al vendedor renglón por renglón.
  const descTickets = descuentosDeTickets(ventasRuta, (sku) => productosMap[sku]?.precioTicket || 0).reduce((t, x) => t + x.descuento, 0)
  const filaCuadre = ([t, v, signo, color, nota]) => {
    const n = Number(v) || 0
    return (
      <div key={t} className="flex flex-col">
        <div className="flex justify-between gap-3 text-[14px]" style={{ opacity: n ? 1 : 0.55 }}>
          <span style={{ color: C.gris }}>{t}</span>
          <b className="tabular-nums" style={{ color: n ? color : C.gris }}>{n ? (signo || '') + $(n) : '$0'}</b>
        </div>
        {nota && <span className="text-[12px] leading-snug" style={{ color: C.gris }}>{nota}</span>}
      </div>
    )
  }
  const cuadre = (
    <div className={tarjeta + ' flex flex-col gap-1.5'}>
      <span className="text-[12px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>Cuadre en vivo</span>
      {[
        ['Vendido', totalVendidoValor(), '', C.tinta, descTickets > 0 ? `Incluye ${$(descTickets)} de descuentos en tickets` : null],
        ['Domicilios cobrados', totalDomicilios(), '+'],
        ['Abonos a créditos', totalPagosFiados(), '+'],
        ['Base', base, '+'],
        ['Créditos', totalFiados(), '−', C.rojo],
        ['Transf. por verificar', transfPorVerificar(), '−', C.rojo],
        ['Obsequios', totalObsequios(), '−', C.rojo],
        ['Consumo propio', totalConsumoPropio(), '−', C.rojo],
        ['Descuentos', totalDescuentos(), '−', C.rojo],
        // Gastos y cruce se pagaron con la plata de la ruta: restan de lo que
        // debe entregar, no se suman a lo que entregó.
        ['Gastos', totalGastos(), '−', C.rojo],
        ...(proveedorCruce() ? [['Cruce con proveedor', totalCruce(), '−', C.rojo]] : []),
        // Las verificadas ya están en el banco: lo que queda es el efectivo.
        ['Transf. verificadas', transfVerificadas(), '−', C.rojo],
      ].map(filaCuadre)}
      <div className="flex justify-between gap-3 text-[14.5px] pt-1.5 mt-0.5" style={{ borderTop: `1px solid ${C.linea}` }}><b>Debe entregar en efectivo</b><b className="tabular-nums">{$(totalAEntregar() - totalGastos() - totalCruce() - transfVerificadas())}</b></div>
      <div className="flex justify-between gap-3 text-[14.5px]"><b>Entregó en efectivo</b><b className="tabular-nums">{$(parseFloat(efectivo || 0))}</b></div>
      <div className="rounded-2xl px-3 py-2.5 mt-1 flex justify-between items-center gap-2" style={{ background: Math.abs(dif) < 1 ? C.verdeF : dif < 0 ? C.rojoF : C.ambarF }}>
        <span className="font-bold" style={{ color: Math.abs(dif) < 1 ? C.verde : dif < 0 ? C.rojo : C.ambar }}>Diferencia</span>
        <span className="font-extrabold text-[22px] tabular-nums" style={{ ...titulo, color: Math.abs(dif) < 1 ? C.verde : dif < 0 ? C.rojo : C.ambar }}>{Math.abs(dif) < 1 ? 'Cuadra' : conSigno(dif)}</span>
      </div>
      {borrador && <p className="text-[12.5px]" style={{ color: C.gris }}>{despachoSel?.vendedores?.nombre} declaró {Math.abs(Number(borrador.diferencia || 0)) < 1 ? 'que cuadraba' : `una diferencia de ${conSigno(Number(borrador.diferencia || 0))}`}.</p>}
      {despachoSel?.estado !== 'liquidado' && <button onClick={guardarLiquidacion} disabled={guardando} className="min-h-[50px] rounded-2xl font-bold text-white mt-1 disabled:opacity-50" style={{ background: 'var(--primario)' }}>
        {guardando ? 'Guardando…' : borrador ? 'Aprobar liquidación' : 'Guardar liquidación'}
      </button>}
    </div>
  )

  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader key="abierta" buscar="Liquidación" title="Liquidación"
        onBack={atrasLiquidacion} />
      <div className="p-4 max-w-6xl mx-auto flex flex-col gap-3 pb-28 lg:pb-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-extrabold text-[24px] leading-tight" style={titulo}>{(despachoSel?._rutasNombres || [despachoSel?.rutas?.nombre]).filter(Boolean).join(' + ')}</h1>
            <p style={{ color: C.gris }}>{despachoSel?.vendedores?.nombre} · {despachoSel ? fechaLarga(despachoSel.fecha) : ''}{grupoDespachoIds.length > 1 ? ` · ${grupoDespachoIds.length} despachos juntos` : ''}</p>
          </div>
          {despachoSel?.estado === 'liquidado' && !pedirMotivo && (() => {
            const ultima = reaperturas[0]
            const aprobada = reaperturas.find(r => r.estado === 'aprobada')
            const solicitada = reaperturas.find(r => r.estado === 'solicitada')
            const btn = 'px-3 min-h-[38px] rounded-xl text-[13px] font-bold bg-white disabled:opacity-50'
            if (aprobada) return <button onClick={() => reabrirLiquidacion()} disabled={guardando} className={btn} style={{ color: C.rojo }}>Reabrir · autorizó {aprobada.respondido_por || 'Gerencia'}</button>
            if (confirmadaHoy && ['admin', 'auxiliar'].includes(usuario?.rol)) return <button onClick={() => reabrirLiquidacion('')} disabled={guardando} className={btn} style={{ color: C.rojo }}>Corregir</button>
            if (puedeAnular(usuario)) return <button onClick={() => setPedirMotivo({ modo: 'reabrir', motivo: '' })} disabled={guardando} className={btn} style={{ color: C.rojo }}>Reabrir liquidación</button>
            if (solicitada) return <span className="text-[13px] font-bold px-3 py-2 rounded-xl" style={{ background: C.ambarF, color: C.ambar }}>Permiso para reabrir pedido · esperando a Gerencia</span>
            return <span className="flex items-center gap-2 flex-wrap">
              {ultima?.estado === 'rechazada' && <span className="text-[13px]" style={{ color: C.gris }}>{ultima.respondido_por || 'Gerencia'} rechazó la última solicitud</span>}
              <button onClick={() => setPedirMotivo({ modo: 'solicitar', motivo: '' })} disabled={guardando} className={btn} style={{ color: C.tinta }}>Pedir permiso para reabrir</button>
            </span>
          })()}
        </div>

        {pedirMotivo && (
          <div className="rounded-2xl bg-white p-3.5 flex flex-col gap-2">
            <b className="text-[15px]">{pedirMotivo.modo === 'reabrir' ? '¿Por qué se reabre?' : '¿Por qué hay que reabrirla?'}</b>
            <textarea autoFocus rows={2} value={pedirMotivo.motivo} onChange={e => setPedirMotivo({ ...pedirMotivo, motivo: e.target.value })}
              placeholder="Qué hay que corregir" className="w-full rounded-xl px-3 py-2 text-[15px] outline-none" style={{ boxShadow: `inset 0 0 0 1.5px ${C.linea}` }} />
            <p className="text-[12.5px]" style={{ color: C.gris }}>{pedirMotivo.modo === 'reabrir' ? 'Queda registrado quién la reabrió, por qué, cómo estaba y cómo quedó.' : 'Le llega a Gerencia para aprobarlo.'}</p>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setPedirMotivo(null)} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.fondo }}>Cancelar</button>
              <button disabled={guardando || pedirMotivo.motivo.trim().length < 5} onClick={() => pedirMotivo.modo === 'reabrir' ? reabrirLiquidacion(pedirMotivo.motivo) : solicitarReapertura(pedirMotivo.motivo)}
                className="px-4 min-h-[40px] rounded-xl text-[13.5px] font-bold text-white disabled:opacity-50" style={{ background: C.rojo }}>{pedirMotivo.modo === 'reabrir' ? 'Reabrir' : 'Pedir permiso'}</button>
            </div>
          </div>
        )}

        {puedeAnular(usuario) && reaperturas.filter(r => r.estado === 'solicitada').map(r => (
          <div key={r.id} className="rounded-2xl px-3.5 py-3 flex items-center justify-between gap-3 flex-wrap" style={{ background: C.ambarF }}>
            <span className="text-[14px] min-w-0" style={{ color: C.ambar }}><b>{r.solicitado_por || 'Administración'} pide reabrirla:</b> {r.motivo}</span>
            <span className="flex gap-2 shrink-0">
              <button onClick={() => responderReapertura(r, false)} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold bg-white">Rechazar</button>
              <button onClick={() => responderReapertura(r, true)} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold text-white" style={{ background: C.tinta }}>Aprobar</button>
            </span>
          </div>
        ))}

        {despachoSel?.estado === 'liquidado' && <div className="rounded-2xl px-3.5 py-2.5 text-[14px] bg-white">{confirmadaHoy ? <><b>Confirmada hoy.</b> Se puede corregir hasta la medianoche; desde mañana queda en solo lectura.</> : <><b>Confirmada.</b> Solo lectura: los cambios no se guardan sin reabrirla.</>}</div>}

        {reaperturas.some(r => ['abierta', 'cerrada'].includes(r.estado)) && <HistorialCorrecciones lista={reaperturas.filter(r => ['abierta', 'cerrada'].includes(r.estado))} usuario={usuario} revisar={revisarReapertura} />}

        {borrador && (
          <div className="rounded-2xl px-3.5 py-3 text-[14px]" style={{ background: C.ambarF, color: C.ambar }}>
            <b>Por aprobar.</b> La envió {borrador.enviado_por || 'el vendedor'} el {new Date(borrador.enviado_at).toLocaleString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. Verifique la devolución y el recaudo, y corrija las diferencias. Hasta su aprobación no afecta caja, cartera ni inventario.
            {borrador.cuantos > 1 && <span className="block font-bold mt-1">{borrador.cuantos} cierres recibidos: se cargó el primero</span>}
          </div>
        )}
        {cargadoDeKiosco && <div className="rounded-2xl px-3.5 py-3 text-[14px] bg-white">Liquidación guardada</div>}

        <div className="flex gap-1 bg-white rounded-full p-1 self-start max-w-full overflow-x-auto" role="tablist">
          {[['devolucion', '1', 'Devolución y cambios'], ['plata', '2', 'Recaudo']].map(([id, n, t]) => (
            <button key={id} role="tab" aria-selected={pestana === id} onClick={() => setPestana(id)} className="px-4 min-h-[38px] rounded-full text-[13.5px] font-bold whitespace-nowrap flex items-center gap-2"
              style={pestana === id ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>
              <span className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px]" style={pestana === id ? { background: 'var(--acento)', color: C.tinta } : { background: C.fondo }}>{n}</span>{t}
            </button>
          ))}
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_330px] items-start">
          <div className="flex flex-col gap-3 min-w-0">
            {pestana === 'devolucion' ? (
              <>
                {(pendientesComoOrigen.length > 0 || pendientesComoDestino.length > 0) && (
                  <div className="rounded-2xl p-3.5 flex flex-col gap-2" style={{ background: C.ambarF }}>
                    <b style={{ color: C.ambar }}>Mercancía entre vendedores por confirmar</b>
                    {[...pendientesComoOrigen.map(t => [t, true]), ...pendientesComoDestino.map(t => [t, false])].map(([t, esOrigen]) => (
                      <div data-fila key={t.id} className="bg-white rounded-xl p-3 flex flex-wrap justify-between items-center gap-2">
                        <p className="text-[14px] min-w-0 flex-1">{esOrigen
                          ? `${t.destino?.nombre || 'Un vendedor'} dice que recibió ${t.cantidad} ${productosMap[t.sku]?.nombre || t.sku} de ${despachoSel?.vendedores?.nombre}.`
                          : `${t.origen?.nombre || 'Un vendedor'} dice que le pasó ${t.cantidad} ${productosMap[t.sku]?.nombre || t.sku} a ${despachoSel?.vendedores?.nombre}.`}</p>
                        <div className="flex gap-2 shrink-0">
                          <button onClick={() => rechazarPendiente(t, esOrigen)} disabled={procesandoConfirmacion} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold disabled:opacity-50" style={{ background: C.suave }}>Rechazar</button>
                          <button onClick={() => confirmarPendiente(t, esOrigen)} disabled={procesandoConfirmacion} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold disabled:opacity-50" style={{ background: C.verdeF, color: C.verde }}>Confirmar</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {ventasRuta.length > 0 && (() => {
                  const por = (f) => ventasRuta.filter(v => v.forma_pago === f).reduce((s, v) => s + Number(v.total || 0), 0)
                  return (
                    <div className={tarjeta + ' grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3'}>
                      {[[`${ventasRuta.length} tickets`, por('efectivo') + por('transferencia') + por('credito'), true], ['Efectivo', por('efectivo')], ['Transferencia', por('transferencia')], ['Crédito', por('credito')]].map(([et, va, total]) => (
                        <div key={et} className="flex flex-col min-w-0">
                          <span className="text-[11.5px] font-bold uppercase tracking-wide" style={{ color: C.gris }}>{et}</span>
                          <span className={`tabular-nums leading-tight ${total ? 'font-extrabold text-[18px]' : 'font-bold text-[16px]'}`}>{$(va)}</span>
                        </div>
                      ))}
                    </div>
                  )
                })()}

                {(() => {
                  const desc = descuentosDeTickets(ventasRuta, (sku) => productosMap[sku]?.precioTicket || 0)
                  if (!desc.length) return null
                  const total = desc.reduce((s, x) => s + x.descuento, 0)
                  return (
                    <section className={tarjeta + ' flex flex-col gap-1'} aria-label="Descuentos en tickets">
                      <div className="flex justify-between items-baseline gap-2">
                        <h3 className="font-extrabold text-[17px]" style={titulo}>Descuentos en tickets · {desc.length}</h3>
                        <b className="tabular-nums" style={{ color: C.rojo || '#C41230' }}>−{$(total)}</b>
                      </div>
                      {desc.map(x => (
                        <div key={x.key} className="flex justify-between gap-3 py-1.5 text-sm" style={{ borderTop: `1px solid ${C.linea}` }}>
                          <span className="min-w-0"><b>{x.cliente}</b> · {x.nombre}<span className="block text-[12px]" style={{ color: C.gris }}>Ticket #{x.numero} · {x.cantidad} × {$(x.cobrado)} (normal {$(x.normal)})</span></span>
                          <b className="tabular-nums shrink-0">{$(x.descuento)}</b>
                        </div>
                      ))}
                      <p className="text-[12px] pt-1" style={{ color: C.gris }}>Informativo: ya están incluidos en el valor de los tickets y no se restan de nuevo de lo que entrega el vendedor.</p>
                    </section>
                  )
                })()}

                {/* Tipo hoja de calculo: Enter / flecha abajo baja, arriba sube,
                    izquierda/derecha cambia entre lo que trajo y el cambio. */}
                <div className={tarjeta + ' flex flex-col gap-2'}>
                  <div className="flex flex-wrap justify-between gap-2 items-baseline">
                    <h3 className="font-extrabold text-[17px]" style={titulo}>Devolución</h3>
                  </div>
                  {/* Se acomoda al ancho: con espacio es tabla; en pantalla angosta
                      cada producto es una ficha con sus cantidades en dos filas. */}
                  {(() => {
                    const conTk = ventasRuta.length > 0
                    const cols = { '--cols': conTk ? 'minmax(0,1fr) 60px 68px 72px 88px 88px 104px' : 'minmax(0,1fr) 60px 88px 88px 104px', '--cols-sm': 'repeat(3,minmax(0,1fr))' }
                    const fila = 'grid gap-x-3 gap-y-2 items-start @2xl:items-center [grid-template-columns:var(--cols-sm)] @2xl:[grid-template-columns:var(--cols)]'
                    const et = (t, color) => <span className="@2xl:hidden block text-[11px] font-bold uppercase tracking-wide" style={{ color: color || C.gris }}>{t}</span>
                    const celda = 'flex flex-col items-center @2xl:block @2xl:text-center min-w-0'
                    const num = (v) => <span className="min-h-[40px] flex items-center @2xl:min-h-0 @2xl:block">{v}</span>
                    const input = 'w-full max-w-[88px] @2xl:max-w-none text-center rounded-xl min-h-[40px] font-bold bg-white border outline-none focus:border-[#1C1B19]'
                    return (
                      <div className="@container text-[14px] tabular-nums" style={cols}>
                        <div className={fila + ' hidden @2xl:grid text-[11.5px] uppercase tracking-wide font-bold py-2 whitespace-nowrap'} style={{ color: C.gris }}>
                          <span>Producto</span><span className="text-center">Salió</span>
                          {conTk && <span className="text-center">Tickets</span>}
                          {conTk && <span className="text-center">Debería</span>}
                          <span className="text-center">Trajo</span><span className="text-center" style={{ color: C.rojo }}>Cambio</span><span className="text-right">Vendido</span>
                        </div>
                        {ls.map((l, i) => {
                          const tk = conTk ? ticketsDe(l.sku) : null
                          const deberia = tk != null ? l.despachadoEfectivo - tk : null
                          const contado = parseFloat(devoluciones[l.sku] || 0)
                          const nota = deberia == null ? null : contado === deberia ? ['Coincide', C.gris] : contado < deberia ? [`Faltan ${deberia - contado}`, C.ambar] : ['Sobrante', C.ambar]
                          return (
                            <div key={l.sku} className={fila + ' py-3'} style={{ borderTop: `1px solid ${C.linea}` }}>
                              <div className="col-span-full @2xl:col-span-1 min-w-0">
                                <b className="block leading-tight">{l.producto?.nombre}</b>
                                <span className="block text-[12px]" style={{ color: C.gris }}>
                                  {l.sku}{l.recibidos.map((r, k) => <span key={'r' + k}> · +{r.cantidad} de {r.nombre}</span>)}{l.enviados.map((e, k) => <span key={'e' + k}> · −{e.cantidad} a {e.nombre}{e.deDevolucion ? ' (de la devolución)' : ''}</span>)}
                                </span>
                                {nota && <span className="block text-[12px] font-bold mt-0.5" style={{ color: nota[1] }}>{nota[0]}</span>}
                              </div>
                              <div className={celda}>{et('Salió')}{num(l.despachadoEfectivo)}</div>
                              {tk != null && <div className={celda}>{et('Tickets')}{num(tk)}</div>}
                              {deberia != null && <div className={celda + ' font-bold'}>{et('Debería')}{num(deberia)}</div>}
                              <div className={celda}>
                                {et('Trajo')}
                                <input type="text" inputMode="decimal" placeholder="0" value={devoluciones[l.sku] ?? ''} data-grilla="dev" data-fila={i} aria-label={`Trajo ${l.producto?.nombre}`}
                                  onFocus={e => e.target.select()} onKeyDown={e => navegarGrilla(e, 'dev', i)}
                                  onChange={e => setDevoluciones(prev => ({ ...prev, [l.sku]: e.target.value.replace(',', '.').replace(/[^0-9.]/g, '') }))}
                                  className={input} style={{ borderColor: nota && nota[1] === C.ambar ? 'var(--acento)' : C.linea }} />
                              </div>
                              <div className={celda}>
                                {et('Cambio', C.rojo)}
                                <input type="text" inputMode="decimal" placeholder="0" value={cambios[l.sku] ?? ''} data-grilla="cam" data-fila={i} aria-label={`Cambio ${l.producto?.nombre}`}
                                  onFocus={e => e.target.select()} onKeyDown={e => navegarGrilla(e, 'cam', i)}
                                  onChange={e => setCambios(prev => ({ ...prev, [l.sku]: e.target.value.replace(',', '.').replace(/[^0-9.]/g, '') }))}
                                  className={input} style={{ borderColor: C.rojoF }} />
                              </div>
                              <div className={`flex min-w-0 font-bold whitespace-nowrap @2xl:col-span-1 @2xl:block @2xl:text-right ${conTk ? 'flex-col items-center' : 'col-span-full justify-between items-baseline'}`}>{et('Vendido')}{$(l.efectivoEsperado)}</div>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })()}
                </div>

                <div className={tarjeta + ' flex flex-col gap-2'}>
                  <button onClick={() => setVerRecibo(!verRecibo)} className="flex justify-between items-center text-left">
                    <b className="text-[15px]">Mercancía recibida de otro vendedor</b><span className="text-[13px] font-bold" style={{ color: C.gris }}>{verRecibo ? 'Ocultar' : 'Anotar'}</span>
                  </button>
                  {verRecibo && (
                    <>
                      <select value={nuevoRecibo.vendedor_id} onChange={e => setNuevoRecibo({ ...nuevoRecibo, vendedor_id: e.target.value })} className={campo} style={{ borderColor: C.linea }}>
                        <option value="">Entregado por</option>
                        {vendedores.filter(v => v.id !== despachoSel?.vendedor_id).map(v => <option key={v.id} value={v.id}>{v.nombre}</option>)}
                      </select>
                      <div className="flex gap-2">
                        <select value={nuevoRecibo.sku} onChange={e => setNuevoRecibo({ ...nuevoRecibo, sku: e.target.value })} className={campo + ' flex-1 min-w-0'} style={{ borderColor: C.linea }}>
                          <option value="">Producto</option>
                          {Object.values(productosMap).map(p => <option key={p.sku} value={p.sku}>{p.nombre} ({p.sku})</option>)}
                        </select>
                        <input type="number" placeholder="Cant." value={nuevoRecibo.cantidad} onChange={e => setNuevoRecibo({ ...nuevoRecibo, cantidad: e.target.value })} className={campo + ' w-24 text-center font-bold'} style={{ borderColor: C.linea }} />
                      </div>
                      {errorRecibo && <p className="text-[13px]" style={{ color: C.rojo }}>{errorRecibo}</p>}
                      <button onClick={registrarMercanciaRecibida} disabled={guardandoRecibo} className="min-h-[42px] rounded-xl font-bold disabled:opacity-50" style={{ background: C.suave, color: C.tinta }}>{guardandoRecibo ? 'Guardando…' : 'Registrar'}</button>
                    </>
                  )}
                </div>
                <button onClick={() => { setPestana('plata'); window.scrollTo(0, 0) }} className="min-h-[50px] rounded-2xl font-bold self-end px-6" style={{ background: C.suave, color: C.tinta }}>Continuar al cuadre</button>
              </>
            ) : (
              <>
                {ver.creditos && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Créditos que dio', totalFiados(), '−', null, () => setFiados(prev => [...prev, { nombre: '', valor: '', fecha_pago: '', cartera_fiados_id: '' }]))}
                    {fiados.map((f, i) => (
                      <div key={i} className={fila + ' grid-cols-[1fr_1fr_36px] sm:grid-cols-[minmax(0,1fr)_130px_150px_36px]'} style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <div className="min-w-0 col-span-3 sm:col-span-1">
                          <BuscarCliente clientes={opcionesCredito()} value="" libre={f.nombre}
                            onChange={(id, c) => { if (c) cambiarFila(setFiados, i, { nombre: c.nombreCredito, cliente_id: c.clienteId || null }) }}
                            onLibre={t => cambiarFila(setFiados, i, elegirCliente(t))}
                            placeholder="Buscar cliente o escribir el nombre" className={campo} style={{ borderColor: C.linea }} />
                        </div>
                        <InputDinero placeholder="Valor" aria-label="Valor" value={f.valor} onChange={e => cambiarFila(setFiados, i, { valor: e.target.value })} className={campo + ' font-bold text-right'} style={{ borderColor: C.linea }} />
                        <CampoFecha value={f.fecha_pago} onChange={e => cambiarFila(setFiados, i, { fecha_pago: e.target.value })} aria-label="Fecha de pago" className={campo} style={{ borderColor: C.linea }} />
                        <X onClick={() => quitarFila(setFiados, i)} />
                      </div>
                    ))}
                  </section>
                )}

                {ver.abonos && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Abonos a créditos', totalPagosFiados(), '+', null, () => setPagosFiados(prev => [...prev, { cartera_fiados_id: '', nombre_manual: '', valor: '' }]))}
                    {(() => { const grupos = gruposCredito(); return pagosFiados.map((p, i) => (
                      <div key={i} className="flex flex-col gap-2 py-2" style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <div className={'grid gap-2 items-center grid-cols-[1fr_36px] sm:grid-cols-[minmax(0,1fr)_130px_36px]'}>
                          <div className="min-w-0 col-span-2 sm:col-span-1">
                            <BuscarCliente clientes={grupos.map(g => ({ id: g.ancla.id, nombre: g.ancla.nombre_cliente, detalle: [`Debe ${$(g.saldo)}`, g.conSaldo > 1 ? `${g.conSaldo} créditos` : g.ancla.fecha_fiado && 'crédito del ' + g.ancla.fecha_fiado.slice(8, 10) + '/' + g.ancla.fecha_fiado.slice(5, 7), otraRuta(g.ancla, despachoSel?.ruta_id)].filter(Boolean).join(' · ') }))}
                              value={p.cartera_fiados_id === '__otro__' ? '' : (grupoDelCredito(grupos, p.cartera_fiados_id)?.ancla.id || p.cartera_fiados_id)}
                              onChange={id => actualizarPago(i, { cartera_fiados_id: id || '', nombre_manual: '' })}
                              libre={p.cartera_fiados_id === '__otro__' ? p.nombre_manual : ''} onLibre={t => actualizarPago(i, t ? { cartera_fiados_id: '__otro__', nombre_manual: t } : { cartera_fiados_id: '', nombre_manual: '' })}
                              placeholder="Buscar el crédito que pagó" className={campo} style={{ borderColor: C.linea }} />
                          </div>
                          <InputDinero placeholder="Valor" aria-label="Valor" value={p.valor} onChange={e => actualizarPago(i, { valor: e.target.value })} className={campo + ' font-bold text-right'} style={{ borderColor: C.linea }} />
                          <X onClick={() => quitarPago(i)} />
                        </div>
                        <div className="flex gap-1 rounded-xl p-1 self-start" style={{ background: C.suave }} role="group" aria-label="Cómo pagó">
                          {[['efectivo', 'Efectivo'], ['transferencia', 'Transferencia']].map(([id, t]) => (
                            <button key={id} type="button" aria-pressed={(p.forma || 'efectivo') === id} onClick={() => actualizarPago(i, { forma: id })} className="rounded-lg min-h-[32px] px-3 text-[12.5px] font-bold"
                              style={(p.forma || 'efectivo') === id ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 1.5px ${C.tinta}` } : { color: C.gris }}>{t}</button>
                          ))}
                        </div>
                        {p.forma === 'transferencia' && (() => {
                          const otras = comprobantes.filter(c => !comprobantePropioDePago(c))
                          if (!otras.length) return null
                          const actual = comprobantes.find(c => c.key === p.compKey)
                          return (
                            <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }}>Transferencia
                              <select value={actual && !comprobantePropioDePago(actual) ? actual.key : ''} onChange={e => unirPago(i, e.target.value)} className={campo} style={{ borderColor: C.linea, color: C.tinta }}>
                                <option value="">Transferencia aparte por {$(parseFloat(p.valor) || 0)}</option>
                                {otras.map(c => <option key={c.key} value={c.key}>Incluida en la de {$(parseFloat(c.valor) || 0)}{c.referencia ? ` · ${c.referencia.split(' · ')[0]}` : ''}</option>)}
                              </select>
                            </label>
                          )
                        })()}
                      </div>
                    )) })()}
                  </section>
                )}

                {posiblesRepetidas().length > 0 && (
                  <div className="rounded-2xl px-4 py-3 flex flex-col gap-1" style={{ background: C.ambarF, color: C.tinta }} role="status">
                    <b className="text-[14px]">Revise si hay transferencias repetidas</b>
                    {posiblesRepetidas().map((r, i) => <span key={i} className="text-[13.5px]">{r}</span>)}
                  </div>
                )}
                <ComprobantesTransferencia comprobantes={comprobantes} setComprobantes={setComprobantes} esAdmin={usuario?.rol === 'admin'} fechaLiquidacion={despachoSel?.fecha} />
                {fotosVendedor.length > 0 && (
                  <div className={tarjeta + ' flex flex-wrap gap-2 items-center -mt-1'}>
                    <span className="text-[13px] font-bold" style={{ color: C.gris }}>Fotos del vendedor</span>
                    {fotosVendedor.map((c, i) => <button key={c.key || i} onClick={() => abrirFoto(c.foto)} className="px-3 min-h-[34px] rounded-full text-[13px] font-bold" style={{ background: C.suave }}>{$(c.valor)}{c.banco ? ` · ${c.banco}` : ''}</button>)}
                  </div>
                )}

                {ver.gastos && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Gastos de ruta', totalGastos(), '', C.tinta, () => setGastos(prev => [...prev, { categoria: '', concepto: '', valor: '' }]))}
                    {gastos.map((g, i) => {
                      const compra = !!(g.esCompra || g.sku)
                      const tipo = compra ? 'compra' : g.deEmpresa ? 'empresa' : 'ruta'
                      const tipos = [['ruta', 'De la ruta'], ...(categoriasEmpresa.length ? [['empresa', 'De la empresa']] : []), ...(insumos.length ? [['compra', 'Compra de insumo']] : [])]
                      const elegirTipo = (t) => cambiarFila(setGastos, i, t === 'compra' ? { esCompra: true, deEmpresa: false, sku: g.sku || '', categoria: '' }
                        : { esCompra: false, deEmpresa: t === 'empresa', sku: '', cantidad: '', categoria: (t === 'empresa') === !!g.deEmpresa ? g.categoria : '' })
                      const categorias = g.deEmpresa ? categoriasEmpresa : CATEGORIAS_GASTOS
                      return (
                        <div key={i} className="flex flex-col gap-2 py-2" style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                          {tipos.length > 1 && (
                            <div className="flex flex-wrap gap-1 rounded-xl p-1 self-start" style={{ background: C.suave }} role="group" aria-label="Tipo de gasto">
                              {tipos.map(([id, t]) => (
                                <button key={id} type="button" aria-pressed={tipo === id} onClick={() => elegirTipo(id)}
                                  className="rounded-lg min-h-[32px] px-3 text-[12.5px] font-bold" style={tipo === id ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 1.5px ${C.tinta}` } : { color: C.gris }}>{t}</button>
                              ))}
                            </div>
                          )}
                          <div className={'grid gap-2 items-center grid-cols-[1fr_1fr_36px] sm:grid-cols-[170px_minmax(0,1fr)_130px_auto_36px]'}>
                            {compra ? (
                              <div className="col-span-3 sm:col-span-1 grid grid-cols-[1fr_90px] gap-2">
                                <select value={g.sku || ''} onChange={e => cambiarFila(setGastos, i, { sku: e.target.value, esCompra: true })} className={campo} style={{ borderColor: C.linea }} aria-label="Insumo comprado">
                                  <option value="">Insumo</option>
                                  {insumos.map(x => <option key={x.sku} value={x.sku}>{x.nombre}</option>)}
                                </select>
                                <input inputMode="decimal" placeholder="Cant." value={g.cantidad || ''} onChange={e => cambiarFila(setGastos, i, { cantidad: e.target.value.replace(',', '.') })} className={campo + ' text-center'} style={{ borderColor: C.linea }} aria-label="Cantidad comprada" />
                              </div>
                            ) : (
                              <select value={g.categoria} onChange={e => cambiarFila(setGastos, i, { categoria: e.target.value, ...(esDeCarro(e.target.value) && g.vehiculoId == null ? { vehiculoId: vehiculoDeRuta() } : {}) })} className={campo + ' col-span-3 sm:col-span-1'} style={{ borderColor: C.linea }} aria-label="Categoría">
                                <option value="">{g.deEmpresa ? 'Categoría de la empresa' : 'Categoría'}</option>
                                {[...new Set([...categorias, g.categoria].filter(Boolean))].map(c => <option key={c} value={c}>{c}</option>)}
                              </select>
                            )}
                            <input type="text" placeholder="Nota (opcional)" value={g.concepto} onChange={e => cambiarFila(setGastos, i, { concepto: e.target.value })} className={campo} style={{ borderColor: C.linea }} aria-label="Nota" />
                            <InputDinero placeholder="Valor" aria-label="Valor" value={g.valor} onChange={e => cambiarFila(setGastos, i, { valor: e.target.value })} className={campo + ' font-bold text-right'} style={{ borderColor: C.linea }} />
                            {g.foto ? <button onClick={() => abrirFoto(g.foto)} className="px-3 min-h-[40px] rounded-xl text-[12.5px] font-bold col-span-2 sm:col-span-1" style={{ background: C.verdeF, color: C.verde }}>Ver recibo</button> : <span className="hidden sm:block" />}
                            <X onClick={() => quitarFila(setGastos, i)} />
                          </div>
                          {!compra && esPrestamoCat(g.categoria) && vendedores.length > 0 && (
                            <label className="flex items-center gap-2 text-[13px] font-bold" style={{ color: C.gris }}>A quién
                              <select value={g.prestamoA || despachoSel?.vendedor_id || ''} onChange={e => cambiarFila(setGastos, i, { prestamoA: e.target.value })} className={campo + ' max-w-[280px]'} style={{ borderColor: (g.prestamoA && g.prestamoA !== despachoSel?.vendedor_id) ? C.tinta : C.linea, color: C.tinta }} aria-label="Persona que recibió el préstamo">
                                {[...vendedores, ...(g.prestamoA && !vendedores.some(v => v.id === g.prestamoA) ? [{ id: g.prestamoA, nombre: 'Otra persona' }] : [])].map(v => <option key={v.id} value={v.id}>{v.nombre}</option>)}
                              </select>
                            </label>
                          )}
                          {!compra && esDeCarro(g.categoria) && (g.tanqueo_id
                            ? <span className="text-[12.5px]" style={{ color: C.gris }}>Tanqueo registrado en Mi ruta: ya está cargado a su carro.</span>
                            : vehiculos.length > 0 && (() => {
                              const elegido = vehiculos.find(v => v.id === (g.vehiculoId ?? vehiculoDeRuta()))
                              const otra = elegido && elegido.ruta_id !== despachoSel?.ruta_id
                              return (
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <label className="flex items-center gap-2 text-[13px] font-bold" style={{ color: C.gris }}>Carro
                                    <select value={g.vehiculoId ?? vehiculoDeRuta()} onChange={e => cambiarFila(setGastos, i, { vehiculoId: e.target.value })} className={campo + ' max-w-[280px]'} style={{ borderColor: otra ? C.tinta : C.linea, color: C.tinta }} aria-label="Carro al que va el gasto">
                                      <option value="">Sin carro</option>
                                      {vehiculos.map(v => <option key={v.id} value={v.id}>{v.placa} · {v.ruta_id === despachoSel?.ruta_id ? 'de esta ruta' : (rutasPorId[v.ruta_id] || 'sin ruta')}</option>)}
                                    </select>
                                  </label>
                                  {otra && <span className="text-[12.5px] font-bold" style={{ color: C.tinta }}>Se carga a {elegido.ruta_id ? (rutasPorId[elegido.ruta_id] || 'otra ruta') : 'la empresa (carro sin ruta)'}</span>}
                                </div>
                              )
                            })())}
                        </div>
                      )
                    })}
                  </section>
                )}

                {ver.obsequios && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Obsequios', totalObsequios(), '−', null, () => setObsequios(prev => [...prev, { sku: '', cantidad: '' }]))}
                    {obsequios.map((o, i) => (
                      <div key={i} className={fila + ' grid-cols-[minmax(0,1fr)_90px_36px]'} style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <select value={o.sku} onChange={e => cambiarFila(setObsequios, i, { sku: e.target.value })} className={campo} style={{ borderColor: C.linea }} aria-label="Producto"><option value="">Producto</option>{prodOpc}</select>
                        <input type="number" placeholder="Cant." aria-label="Cantidad" value={o.cantidad} onChange={e => cambiarFila(setObsequios, i, { cantidad: e.target.value })} className={campo + ' text-center font-bold'} style={{ borderColor: C.linea }} />
                        <X onClick={() => quitarFila(setObsequios, i)} />
                      </div>
                    ))}
                  </section>
                )}

                {ver.consumo && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Consumo propio', totalConsumoPropio(), '−', null, () => setConsumoPropio(prev => [...prev, { sku: '', cantidad: '' }]))}
                    {sinEmpleado && <p className="rounded-xl px-3 py-2 my-1 text-[13px] font-bold" style={{ background: C.ambarF, color: C.ambar }}>{despachoSel?.vendedores?.nombre} no tiene empleado ligado en Nómina: este consumo no se le va a descontar. Lígalo en Nómina.</p>}
                    {consumoPropio.map((c, i) => (
                      <div key={i} className={fila + ' grid-cols-[minmax(0,1fr)_90px_36px]'} style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <select value={c.sku} onChange={e => cambiarFila(setConsumoPropio, i, { sku: e.target.value })} className={campo} style={{ borderColor: C.linea }} aria-label="Producto"><option value="">Producto</option>{prodOpc}</select>
                        <input type="number" placeholder="Cant." aria-label="Cantidad" value={c.cantidad} onChange={e => cambiarFila(setConsumoPropio, i, { cantidad: e.target.value })} className={campo + ' text-center font-bold'} style={{ borderColor: C.linea }} />
                        <X onClick={() => quitarFila(setConsumoPropio, i)} />
                      </div>
                    ))}
                  </section>
                )}

                {ver.mercancia && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Mercancía enviada', 0, '−', null, () => setMercEnviada(prev => [...prev, { vendedor_id: '', sku: '', cantidad: '', momento: 'ruta' }]))}
                    {mercEnviada.map((m, i) => (
                      <div key={i} className="flex flex-col gap-2 py-2" style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <div className={'grid gap-2 items-center grid-cols-[minmax(0,1fr)_90px_36px] sm:grid-cols-[180px_minmax(0,1fr)_90px_36px]'}>
                          <select value={m.vendedor_id} onChange={e => cambiarFila(setMercEnviada, i, { vendedor_id: e.target.value })} className={campo + ' col-span-3 sm:col-span-1'} style={{ borderColor: C.linea }} aria-label="A quién">
                            <option value="">¿A quién?</option>{vendedores.map(v => <option key={v.id} value={v.id}>{v.nombre}</option>)}
                          </select>
                          <select value={m.sku} onChange={e => cambiarFila(setMercEnviada, i, { sku: e.target.value })} className={campo} style={{ borderColor: C.linea }} aria-label="Producto"><option value="">Producto</option>{prodOpc}</select>
                          <input type="number" placeholder="Cant." aria-label="Cantidad" value={m.cantidad} onChange={e => cambiarFila(setMercEnviada, i, { cantidad: e.target.value })} className={campo + ' text-center font-bold'} style={{ borderColor: C.linea }} />
                          <X onClick={() => quitarFila(setMercEnviada, i)} />
                        </div>
                        <div className="flex gap-1 rounded-xl p-1 self-start" style={{ background: C.suave }} role="group" aria-label="Cuándo">
                          {[['ruta', 'Durante la ruta'], ['devolucion', 'Al llegar, de la devolución']].map(([id, t]) => (
                            <button key={id} type="button" aria-pressed={(m.momento || 'ruta') === id} onClick={() => cambiarFila(setMercEnviada, i, { momento: id })} className="rounded-lg min-h-[32px] px-3 text-[12.5px] font-bold"
                              style={(m.momento || 'ruta') === id ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 1.5px ${C.tinta}` } : { color: C.gris }}>{t}</button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {totalMercEnviadaInfo() > 0 && <p className="text-[12px] pt-1" style={{ color: C.gris }}>Total enviado {$(totalMercEnviadaInfo())}</p>}
                  </section>
                )}

                {ver.descuentos && (
                  <section className={tarjeta + ' flex flex-col'}>
                    {cabSeccion('Descuentos', totalDescuentos(), '−', null, () => setDescuentos(prev => [...prev, { sku: '', concepto: '', valor: '' }]))}
                    {descuentos.map((d, i) => (
                      <div key={i} className={fila + ' grid-cols-[1fr_1fr_36px] sm:grid-cols-[minmax(0,1fr)_160px_130px_36px]'} style={{ borderTop: i ? `1px solid ${C.suave}` : 0 }}>
                        <select value={d.sku} onChange={e => cambiarFila(setDescuentos, i, { sku: e.target.value, concepto: d.concepto || e.target.value })} className={campo + ' col-span-3 sm:col-span-1'} style={{ borderColor: C.linea }} aria-label="Producto"><option value="">Producto</option>{prodOpc}</select>
                        <input type="text" placeholder="Motivo" aria-label="Motivo" value={d.concepto} onChange={e => cambiarFila(setDescuentos, i, { concepto: e.target.value })} className={campo} style={{ borderColor: C.linea }} />
                        <InputDinero placeholder="Valor" aria-label="Valor" value={d.valor} onChange={e => cambiarFila(setDescuentos, i, { valor: e.target.value })} className={campo + ' font-bold text-right'} style={{ borderColor: C.linea }} />
                        <X onClick={() => quitarFila(setDescuentos, i)} />
                      </div>
                    ))}
                  </section>
                )}

                {SECCIONES.some(([n]) => !ver[n]) && (
                  <div className={tarjeta + ' flex flex-col gap-2'}>
                    <b className="text-[15px]">¿Algo más?</b>
                    <div className="flex flex-wrap gap-2">
                      {SECCIONES.filter(([n]) => !ver[n]).map(([n, t, l, set, vacio]) => (
                        <button key={n} onClick={() => abrirSeccion(n, l, set, vacio)} className="px-3 min-h-[38px] rounded-full text-[13px] font-bold border-[1.5px] border-dashed" style={{ borderColor: C.linea, color: C.gris }}>{t}</button>
                      ))}
                    </div>
                  </div>
                )}
                <div className={tarjeta + ' grid gap-3 sm:grid-cols-2 items-center'}>
                  <label className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }} htmlFor="liq-efectivo">Efectivo que contaste
                    <InputDinero id="liq-efectivo" value={efectivo} onChange={e => setEfectivo(e.target.value)} placeholder="$0"
                      className="w-full text-center rounded-xl min-h-[56px] text-[28px] font-extrabold bg-white border outline-none focus:border-[#1C1B19]" style={{ ...titulo, borderColor: C.linea, color: C.tinta }} />
                  </label>
                  <div className="rounded-2xl px-3.5 py-3 flex flex-col gap-0.5" style={{ background: C.fondo }}>
                    <span className="text-[13px]" style={{ color: C.gris }}>Debe entregar en efectivo</span>
                    <b className="text-[22px] tabular-nums" style={titulo}>{$(Math.max(0, efectivoEsperado()))}</b>
                    {efectivo !== '' && Math.abs(parseFloat(efectivo || 0) - efectivoEsperado()) >= 1 && (
                      <span className="text-[13px] font-bold" style={{ color: parseFloat(efectivo || 0) < efectivoEsperado() ? C.rojo : C.ambar }}>
                        {parseFloat(efectivo || 0) < efectivoEsperado() ? `Faltan ${$(efectivoEsperado() - parseFloat(efectivo || 0))}` : `Sobran ${$(parseFloat(efectivo || 0) - efectivoEsperado())}`}
                      </span>
                    )}
                  </div>
                  {declarado != null && (
                    <div className="rounded-2xl px-3.5 py-3 flex flex-col gap-0.5" style={{ background: C.fondo }}>
                      <span className="text-[13px]" style={{ color: C.gris }}>{despachoSel?.vendedores?.nombre} dijo</span>
                      <b className="text-[22px] tabular-nums" style={titulo}>{$(declarado)}</b>
                      {efectivo !== '' && Math.abs(parseFloat(efectivo || 0) - declarado) >= 1 && (
                        <span className="text-[13px] font-bold" style={{ color: parseFloat(efectivo || 0) < declarado ? C.rojo : C.ambar }}>
                          {parseFloat(efectivo || 0) < declarado ? `Faltan ${$(declarado - parseFloat(efectivo || 0))}` : `Sobran ${$(parseFloat(efectivo || 0) - declarado)}`} frente a lo que declaró
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {!mostrarCruce && !(parseFloat(cruce) > 0) && (
                  <button type="button" onClick={() => setMostrarCruce(true)} className="self-start px-4 min-h-[42px] rounded-xl text-[14px] font-bold" style={{ background: C.suave, color: C.tinta }}>
                    {proveedorCruce() ? `Cruzar con ${nombreProvCruce()}` : 'Cruzar con un proveedor'}
                  </button>
                )}
                {(mostrarCruce || parseFloat(cruce) > 0) && (
                  <div className={tarjeta + ' grid gap-3 sm:grid-cols-2 items-center'}>
                    <div className="flex flex-col gap-2">
                      <label className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }}>Proveedor
                        <select value={proveedorCruce() || ''} onChange={e => { const p = proveedoresCruce.find(x => x.id === e.target.value); setProvCruce(p ? { id: p.id, nombre: p.nombre, valor: provCruce?.valor } : null) }}
                          className="w-full rounded-xl min-h-[44px] px-3 bg-white border text-[15px]" style={{ borderColor: C.linea, color: C.tinta }}>
                          <option value="">Escoja el proveedor</option>
                          {proveedoresCruce.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 text-[13px] font-bold" style={{ color: C.gris }} htmlFor="liq-cruce">Cruce con {nombreProvCruce()}
                        <InputDinero id="liq-cruce" value={cruce} onChange={e => setCruce(e.target.value)} placeholder="$0"
                          className="w-full text-center rounded-xl min-h-[56px] text-[28px] font-extrabold bg-white border outline-none focus:border-[#1C1B19]" style={{ ...titulo, borderColor: C.linea, color: C.tinta }} />
                      </label>
                    </div>
                    <span className="flex flex-col gap-2 items-start">
                      <span className="text-[13px]" style={{ color: C.gris }}>Cuenta como plata entregada y se abona a lo que se le debe como proveedor. No mueve caja.</span>
                      <button type="button" onClick={() => { setCruce(''); setMostrarCruce(false) }} className="text-[13px] font-bold" style={{ color: C.gris }}>Quitar cruce</button>
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          <aside className="hidden lg:block lg:sticky lg:top-24">{cuadre}</aside>
        </div>

        <div className="lg:hidden">{pestana === 'plata' && cuadre}</div>
      </div>

      <div className="lg:hidden fixed bottom-0 inset-x-0 z-20 px-4" style={{ paddingBottom: 'calc(10px + env(safe-area-inset-bottom, 0px))' }}>
        <div className="max-w-6xl mx-auto rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3" style={{ background: C.tinta, color: '#fff', boxShadow: '0 10px 30px rgba(28,27,25,.25)' }}>
          <span><span className="block text-[12px] opacity-75">Diferencia</span><b className="text-[20px] tabular-nums" style={{ ...titulo, color: Math.abs(dif) < 1 ? '#9FD3AC' : dif < 0 ? '#F7A5B1' : '#F2C56A' }}>{Math.abs(dif) < 1 ? 'Cuadra' : conSigno(dif)}</b></span>
          {pestana === 'devolucion'
            ? <button onClick={() => { setPestana('plata'); window.scrollTo(0, 0) }} className="px-4 min-h-[42px] rounded-xl font-bold" style={{ background: '#fff', color: C.tinta }}>Recaudo</button>
            : despachoSel?.estado === 'liquidado' ? <span className="text-[13px] font-bold opacity-75">Solo lectura</span>
            : <button onClick={guardarLiquidacion} disabled={guardando} className="px-4 min-h-[42px] rounded-xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : borrador ? 'Aprobar' : 'Guardar'}</button>}
        </div>
      </div>
    </div>
  )
}

// Correcciones de una liquidación: quién la reabrió, por qué, quién autorizó y
// qué cambió (plata, créditos y gastos). Gerencia la marca revisada.
const RENGLONES_FOTO = [['efectivo', 'Efectivo'], ['transferencias', 'Transferencias'], ['creditos', 'Créditos'], ['pagos_creditos', 'Pagos de créditos'], ['gastos', 'Gastos'], ['cruce', 'Cruce con proveedor'], ['diferencia', 'Diferencia']]
function HistorialCorrecciones({ lista, usuario, revisar }) {
  const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
  const cuando = (t) => t ? new Date(t).toLocaleString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  const clave = (x) => `${x.tipo}|${String(x.nombre || '').trim().toLowerCase()}|${Number(x.valor)}`
  const etiqueta = (x) => `${x.tipo === 'fiado' ? 'Crédito' : 'Pago'} ${x.nombre} ${pesos(x.valor)}`
  return (
    <div className="rounded-2xl bg-white p-3.5 flex flex-col gap-3">
      <b className="text-[15px]">{lista.length === 1 ? 'Corregida 1 vez' : `Corregida ${lista.length} veces`}</b>
      {lista.map(r => {
        const a = r.antes || {}, d = r.despues || {}
        const cambios = r.despues ? RENGLONES_FOTO.filter(([k]) => Math.abs(Number(a[k] || 0) - Number(d[k] || 0)) >= 1) : []
        const ka = new Set((a.lista_creditos || []).map(clave)), kd = new Set((d.lista_creditos || []).map(clave))
        const quitados = r.despues ? (a.lista_creditos || []).filter(x => !kd.has(clave(x))) : []
        const agregados = r.despues ? (d.lista_creditos || []).filter(x => !ka.has(clave(x))) : []
        const ga = (a.lista_gastos || []).length, gd = (d.lista_gastos || []).length
        return (
          <div key={r.id} className="flex flex-col gap-1.5 pt-2.5" style={{ borderTop: '1px solid #E3E1D8' }}>
            <span className="text-[13.5px]"><b>{r.abierta_por || 'Alguien'}</b> la reabrió el {cuando(r.abierta_at)}{r.solicitado_por && r.solicitado_por !== r.abierta_por ? ` · la pidió ${r.solicitado_por}` : ''}{r.respondido_por && r.respondido_por !== r.abierta_por ? ` · autorizó ${r.respondido_por}` : ''}</span>
            <span className="text-[13.5px]" style={{ color: '#5A5750' }}>Motivo: {r.motivo}</span>
            {r.estado === 'abierta' && <span className="text-[13px] font-bold" style={{ color: '#8A5A00' }}>Abierta: falta confirmarla otra vez</span>}
            {r.estado === 'cerrada' && (cambios.length || quitados.length || agregados.length || ga !== gd ? (
              <div className="flex flex-col text-[13px]">
                {cambios.map(([k, t]) => <span key={k} className="flex justify-between gap-3 py-0.5"><span style={{ color: '#5A5750' }}>{t}</span><span className="tabular-nums">{pesos(a[k])} → <b>{pesos(d[k])}</b></span></span>)}
                {quitados.map((x, i) => <span key={'q' + i} className="py-0.5" style={{ color: 'var(--rojo)' }}>Se quitó: {etiqueta(x)}</span>)}
                {agregados.map((x, i) => <span key={'g' + i} className="py-0.5" style={{ color: '#2E5E3A' }}>Se agregó: {etiqueta(x)}</span>)}
                {ga !== gd && <span className="py-0.5" style={{ color: '#5A5750' }}>Gastos: {ga} → {gd} renglones</span>}
              </div>
            ) : <span className="text-[13px]" style={{ color: '#5A5750' }}>Se confirmó sin cambios en plata, créditos ni gastos.</span>)}
            {r.estado === 'cerrada' && <span className="text-[12.5px]" style={{ color: '#5A5750' }}>Confirmada otra vez por {r.cerrada_por || '—'} el {cuando(r.cerrada_at)}{r.revisada_at ? ` · revisada por ${r.revisada_por}` : ''}</span>}
            {r.estado === 'cerrada' && !r.revisada_at && usuario?.gerencia && usuario?.nombre !== r.abierta_por && (
              <button onClick={() => revisar(r)} className="self-start px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: '#F3F1EA' }}>Marcar revisada</button>
            )}
          </div>
        )
      })}
    </div>
  )
}
