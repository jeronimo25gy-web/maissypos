'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { cerrarSesionUsuario, sesionVigente } from '@/lib/sesion'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { conObsequiosRestados } from '@/lib/ventas-helpers'
import { DIAS, linkComoLlegar } from '@/lib/rutero'
import { ordenarPorDespacho } from '@/lib/orden-productos'
import { Vender, Ticket } from './Vender'
import BurbujaDomicilios from './Domicilios'
import Cerrar from './Cerrar'
import MiDia from './MiDia'
import { Preoperacional, Tanqueo } from './Vehiculo'
import { vehiculoDeVendedor, estadoVence } from '@/lib/vehiculos'
import PuntoVenta from './PuntoVenta'
import MapaDia from './MapaDia'
import InputDinero from '@/components/InputDinero'
import { REF_PAGO_CREDITO, REF_INCLUYE } from '@/components/ComprobantesTransferencia'
import { anotarEnCurso, leerEnCurso } from '@/lib/borrador-ruta'
import { armarParadas, etiquetaApto, desdeFrecuencia, FRECUENCIA_OBSEQUIO, porTorre, nombreTorre, horarioPunto } from '@/lib/paradas'
import { subirSoporte } from '@/lib/soportes'
import { crearAlertaAdmin } from '@/lib/alertas-admin'
import { ubicacionActual } from '@/lib/ubicacion'
import { cargarPromos, promoVigente, precioConPromo } from '@/lib/promociones'
import { cuentaDeRuta } from '@/lib/cuenta-pago'
import { registrarMitades } from '@/lib/cantidades'
import { paginado } from '../../lib/paginar'
import { fiadosPendientesDeRuta } from '@/lib/cartera-ruta'
import { cargarRecordatorios, marcarHecho, tocaHoy, TarjetaRecordatorios, RecordatoriosCliente, NuevoRecordatorio } from './Recordatorios'

// Inicio del vendedor: su ruta como dashboard (venta contra meta, cartera,
// vehiculo), el rutero del dia (ficha completa de cada cliente, organizar el
// orden, agregar clientes en cualquier puesto, vender con ticket y marcar quien
// no compro) y el cierre del dia (Cerrar mi ruta, antes el kiosco). Los puntos
// de venta (carros parqueados) usan el rutero para sus puntos del dia y anotan
// transferencias y fiados.
const fmt = (n) => '$' + Math.round(n || 0).toLocaleString('es-CO')
const diaDeHoy = () => { const d = new Date(obtenerFechaActual() + 'T12:00:00').getDay(); return d === 0 ? 1 : d }
const iniciales = (n) => (n || '').split(' ').filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase()
const soloDigitos = (t) => (t || '').replace(/\D/g, '')
// Debajo del nombre: lo que el nombre no dice ya (muchos importados se llaman
// "Carrera 93A#36-39 · Primer Piso"), y siempre el barrio.
const lineaDireccion = (c) => {
  const n = (c.nombre || '').toLowerCase()
  return [c.edificio, c.apto, c.direccion].filter(p => p && !n.includes(p.toLowerCase())).concat(c.barrio ? [c.barrio] : []).join(' · ')
}
const mapa = linkComoLlegar
const VACIO = { nombre: '', edificio: '', torre: '', direccion: '', apto: '', barrio: '', telefono: '', notas: '' }
// Fecha del proximo dia de la semana d (1 lunes ... 6 sabado), hoy incluido.
const fechaDeDia = (d) => {
  const base = new Date(obtenerFechaActual() + 'T12:00:00')
  base.setDate(base.getDate() + ((d - base.getDay() + 7) % 7))
  return base.toLocaleDateString('en-CA')
}
const fechaCortaDe = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric' })
// Proximos 6 dias de ruta (sin domingos), para reprogramar.
const proximosDias = () => {
  const out = []
  const d = new Date(obtenerFechaActual() + 'T12:00:00')
  while (out.length < 6) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0) out.push(d.toLocaleDateString('en-CA')) }
  return out
}

const TINTA = '#1C1B19', GRIS = '#5A5750', FONDO = '#F3F1EA', LINEA = '#E3E1D8'
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }

export default function MiRuta() {
  const router = useRouter()
  const [usuario, setUsuario] = useState(null)
  const [vendedor, setVendedor] = useState(null)
  const [datos, setDatos] = useState(null)
  const [dia, setDia] = useState(diaDeHoy())
  const [rutero, setRutero] = useState([])
  const [vista, setVista] = useState('inicio') // inicio | rutero | cuenta | venta | ticket | dia
  const [carro, setCarro] = useState({ despachoId: null, productos: [] })
  const [edificios, setEdificios] = useState({}) // id -> edificio (portero y obsequio autorizado por el admin)
  const [obsequiosDados, setObsequiosDados] = useState(new Set()) // edificios con el obsequio ya entregado en su periodo
  const [edifAbierto, setEdifAbierto] = useState(null)
  const [verMapa, setVerMapa] = useState(false) // rutero como lista o como mapa
  const [porConfirmar, setPorConfirmar] = useState([]) // mercancía que otro vendedor dice que le pasó (o que le pasaron) y este confirma
  const [miembrosPunto, setMiembrosPunto] = useState({}) // punto id -> sus clientes (no van uno por uno en el rutero)
  const [buscaPunto, setBuscaPunto] = useState('')
  const [nuevoPunto, setNuevoPunto] = useState(null) // { puntoId, nombre, telefono }
  const [visitas, setVisitas] = useState({}) // cliente_id -> { resultado, total } de hoy
  const [facturasHoy, setFacturasHoy] = useState({}) // cliente_id -> ventas de hoy, para volver a ver y compartir la factura
  const [ventasHoy, setVentasHoy] = useState([]) // todas las ventas de hoy (domicilios y ventas sin cliente incluidas)
  const [verVentas, setVerVentas] = useState(false)
  const [empresa, setEmpresa] = useState(null)
  const [todos, setTodos] = useState([]) // clientes de la ruta, para vender a uno de otro dia
  const [clienteVenta, setClienteVenta] = useState(null)
  const [ticket, setTicket] = useState(null)
  const [ticketReabierto, setTicketReabierto] = useState(false)
  const [sacar, setSacar] = useState(null) // { c, motivo, detalle, todos }
  const [pedidosSacar, setPedidosSacar] = useState(new Set()) // clientes que ya pidio sacar
  const [preciosCliente, setPreciosCliente] = useState({}) // cliente_id -> { sku: precio pactado }
  const [reprog, setReprog] = useState([]) // visitas reprogramadas para el dia que se esta viendo
  const [reprogramar, setReprogramar] = useState(null) // { c, fecha, nota }
  const [abono, setAbono] = useState(null) // { c, valor, forma, foto, error }
  const [abonosHoy, setAbonosHoy] = useState({}) // cartera_fiados_id -> lo abonado hoy (sin aprobar)
  const [domicilios, setDomicilios] = useState([]) // pendientes de la ruta
  const [avisoDom, setAvisoDom] = useState(null) // el ultimo que entro
  const [domEnVenta, setDomEnVenta] = useState(null) // el que se esta entregando
  const domConocidos = useRef(null)
  const [buscar, setBuscar] = useState('')
  const [abierto, setAbierto] = useState(null)
  const [orden, setOrden] = useState(null) // copia del rutero mientras se organiza
  const [ficha, setFicha] = useState(null) // { id?, puesto, campos }
  const [guardando, setGuardando] = useState(false)
  const [clave, setClave] = useState({ nueva: '', repetir: '', msg: '' })
  const [recordatorios, setRecordatorios] = useState({ pendientes: [], hechosHoy: [] })
  const [nuevoRec, setNuevoRec] = useState(null) // { cliente? } mientras se anota uno

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (parsed.rol !== 'vendedor') { router.push('/despacho'); return }
    sesionVigente().then(ok => { if (!ok) router.replace('/entrar') })
    setUsuario(parsed)
    cargar(parsed)
  }, [])

  // Mientras Mi ruta esta abierta, la posicion del vendedor cada 3 minutos
  // (para ver en Rutas donde va). Con la pantalla apagada el celular no la manda.
  useEffect(() => {
    if (!vendedor?.ruta_id) return
    const mandar = async () => {
      if (document.visibilityState !== 'visible') return
      const g = await ubicacionActual(10000)
      if (g.lat == null) return
      supabase.from('ubicaciones_ruta').insert({ empresa_id: getEmpresaId(), vendedor_id: vendedor.id, ruta_id: vendedor.ruta_id, fecha: obtenerFechaActual(), ...g }).then(() => {})
    }
    mandar()
    const t = setInterval(mandar, 180000)
    cargarDomicilios(vendedor.ruta_id)
    const td = setInterval(() => { if (document.visibilityState === 'visible') cargarDomicilios(vendedor.ruta_id) }, 60000)
    return () => { clearInterval(t); clearInterval(td) }
  }, [vendedor])

  // Domicilios pendientes de la ruta; si entra uno nuevo, sale el aviso.
  const cargarDomicilios = async (rutaId) => {
    const { data } = await supabase.from('domicilios').select('*, domicilios_detalle(sku, nombre, cantidad, subtotal)')
      .eq('ruta_id', rutaId).eq('estado', 'pendiente').lte('fecha', obtenerFechaActual()).eq('empresa_id', getEmpresaId())
      .order('hora_limite', { ascending: true, nullsFirst: false }).order('created_at')
    const lista = data || []
    if (domConocidos.current) {
      const nuevos = lista.filter(d => !domConocidos.current.has(d.id))
      if (nuevos.length) setAvisoDom(nuevos[nuevos.length - 1])
    }
    domConocidos.current = new Set(lista.map(d => d.id))
    setDomicilios(lista)
  }

  const entregarDomicilio = (d) => {
    setDomEnVenta(d)
    setAvisoDom(null)
    abrirVenta({ id: d.cliente_id, nombre: d.nombre_cliente, telefono: d.telefono, direccion: d.direccion, edificio: d.edificio, apto: d.apto, barrio: d.barrio, frecuencia_dias: 7 })
  }

  const domicilioNoSePudo = async (d, motivo) => {
    const { error } = await supabase.from('domicilios').update({ estado: 'no_entregado', motivo, resuelto_at: new Date().toISOString() }).eq('id', d.id).eq('empresa_id', getEmpresaId())
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    cargarDomicilios(vendedor.ruta_id)
  }

  const cargar = async (u) => {
    const empresaId = getEmpresaId()
    const { data: vend } = await supabase.from('vendedores').select('id, nombre, ruta_id, telefono, rutas(id, nombre, tipo)')
      .eq('nombre', u.vendedor_nombre || u.nombre || '').eq('empresa_id', empresaId).maybeSingle()
    setVendedor(vend || null)
    if (!vend?.ruta_id) { setDatos({ sinRuta: true }); return }
    const hoy = obtenerFechaActual()
    const mes = hoy.slice(0, 7)
    const inicio = mes + '-01'
    const [{ data: vehs }, { data: cartera }, { data: desp }, { data: meta }, { data: pendientes }] = await Promise.all([
      vehiculoDeVendedor(empresaId, vend).then(v => ({ data: v ? [v] : [] })),
      // Incluye las deudas de sus clientes hechas en otra ruta o en el punto de venta.
      fiadosPendientesDeRuta({ rutaId: vend.ruta_id, empresaId }).then(r => ({ ...r, data: r.data.sort((a, b) => (a.fecha_pago || '9999').localeCompare(b.fecha_pago || '9999')) })),
      supabase.from('despachos_encab').select('id').eq('vendedor_id', vend.id).gte('fecha', inicio).lte('fecha', hoy).eq('empresa_id', empresaId),
      supabase.from('metas_ventas').select('meta').eq('ruta_id', vend.ruta_id).eq('mes', mes).eq('empresa_id', empresaId).maybeSingle(),
      supabase.from('despachos_encab').select('id, fecha, estado, rutas(nombre)').eq('vendedor_id', vend.id).in('estado', ['despachado', 'por_aprobar']).eq('empresa_id', empresaId),
    ])
    const ids = new Set((desp || []).map(d => d.id))
    let venta = 0
    if (ids.size > 0) {
      const { data: liq } = await supabase.from('liquidaciones').select('despacho_id, efectivo_esperado').in('despacho_id', [...ids]).eq('empresa_id', empresaId)
      const filas = await conObsequiosRestados(liq || [], { desde: inicio, hasta: hoy })
      venta = filas.filter(l => ids.has(l.despacho_id)).reduce((s, l) => s + (l.efectivo_esperado || 0), 0)
    }
    // Vehículo: preoperacional de hoy, último kilometraje y documentos del conductor.
    const veh = (vehs || [])[0] || null
    const [{ data: preHoy }, { data: docsCond }] = await Promise.all([
      veh ? supabase.from('vehiculos_preoperacional').select('id, km, novedades').eq('vehiculo_id', veh.id).eq('fecha', hoy).eq('empresa_id', empresaId).maybeSingle() : Promise.resolve({ data: null }),
      supabase.from('conductores_documentos').select('tipo, vence').eq('vendedor_id', vend.id).eq('empresa_id', empresaId),
    ])
    const docsConductor = veh ? ['licencia', 'cma'].map(t => {
      const d = (docsCond || []).find(x => x.tipo === t)
      const nombre = t === 'licencia' ? 'Licencia de conducción' : 'Carné de manipulación de alimentos'
      if (!d?.vence) return { nombre, tono: 'ambar', texto: 'sin registrar en el sistema' }
      const e = estadoVence(d.vence, hoy, 60)
      return { nombre, tono: e.tono, texto: e.tono === 'verde' ? 'vigente' : e.texto.toLowerCase() }
    }) : []
    setDatos({
      vehiculo: veh, preopHoy: preHoy || null, docsConductor,
      venta, meta: meta?.meta || 0,
      cartera: cartera || [],
      carteraTotal: (cartera || []).reduce((s, f) => s + (f.saldo || 0), 0),
      cobrarHoy: (cartera || []).filter(f => f.fecha_pago && f.fecha_pago <= hoy),
      porLiquidar: pendientes || [],
    })
    cargarRutero(vend.ruta_id, dia)
    cargarCarro(vend)
    cargarVisitas(vend.ruta_id)
    cargarPorConfirmar(vend)
    cargarRecordatorios(vend.id).then(setRecordatorios)
    const [{ data: emp }, { data: cls }] = await Promise.all([
      supabase.from('empresas').select('nombre, nit, telefono, logo_url').eq('id', empresaId).maybeSingle(),
      paginado(() => supabase.from('clientes').select('id, nombre, telefono, direccion, apto, edificio, barrio, notas, frecuencia_dias').eq('ruta_id', vend.ruta_id).eq('estado', true).eq('empresa_id', empresaId).order('nombre')),
    ])
    setEmpresa(emp || { nombre: 'Maissy' })
    // La cuenta de la ruta sale en los tickets a credito o por transferencia.
    cuentaDeRuta(vend.ruta_id, empresaId).then(cuenta => cuenta && setEmpresa(e => ({ ...(e || { nombre: 'Maissy' }), cuenta })))
    setTodos(cls || [])
    const { data: pc } = await supabase.from('clientes_precios').select('cliente_id, sku, precio_especial').eq('empresa_id', empresaId)
    const mp = {}
    ;(pc || []).forEach(x => { (mp[x.cliente_id] = mp[x.cliente_id] || {})[x.sku] = Number(x.precio_especial) })
    setPreciosCliente(mp)
  }

  // Lo que lleva en el carro: su despacho abierto mas reciente (si son varios
  // del mismo dia se suman; las ventas quedan en el primero, como en Liquidacion)
  // menos lo que ya vendio con ticket.
  const cargarCarro = async (vend) => {
    const empresaId = getEmpresaId()
    const { data: abiertos } = await supabase.from('despachos_encab').select('id, fecha, created_at')
      .eq('vendedor_id', vend.id).eq('estado', 'despachado').eq('empresa_id', empresaId)
      .order('fecha', { ascending: false }).order('created_at', { ascending: true })
    if (!abiertos?.length) { setCarro({ despachoId: null, productos: [] }); return }
    const ids = abiertos.filter(d => d.fecha === abiertos[0].fecha).map(d => d.id)
    const [{ data: det }, { data: prods }, { data: precios }, { data: vendidas }] = await Promise.all([
      supabase.from('despachos_detalle').select('sku, total').in('despacho_id', ids).eq('empresa_id', empresaId),
      supabase.from('productos').select('sku, nombre, precio_venta, orden_despacho, por_mitades, vende_como_sku').eq('empresa_id', empresaId),
      supabase.from('rutas_precios').select('sku, precio_especial').eq('ruta_id', vend.ruta_id).eq('empresa_id', empresaId),
      supabase.from('ventas_ruta').select('ventas_ruta_detalle(sku, cantidad)').in('despacho_id', ids).eq('estado', 'activa').eq('empresa_id', empresaId),
    ])
    registrarMitades(prods)
    const llevo = {}
    ;(det || []).forEach(d => { llevo[d.sku] = (llevo[d.sku] || 0) + Number(d.total || 0) })
    const vendido = {}
    ;(vendidas || []).forEach(v => (v.ventas_ruta_detalle || []).forEach(l => { vendido[l.sku] = (vendido[l.sku] || 0) + Number(l.cantidad || 0) }))
    // Los obsequios anotados hoy (porterías) ya salieron del carro.
    const enCurso = await leerEnCurso(ids[0])
    ;(enCurso?.datos?.obsequios || []).forEach(o => { if (o.sku) vendido[o.sku] = (vendido[o.sku] || 0) + (parseFloat(o.cantidad) || 0) })
    const porterias = (enCurso?.datos?.obsequios || []).map(o => o.edificio_id).filter(Boolean)
    if (porterias.length) setObsequiosDados(prev => new Set([...prev, ...porterias]))
    const especial = Object.fromEntries((precios || []).map(p => [p.sku, p.precio_especial]))
    const promos = await cargarPromos(empresaId)
    const hoy = obtenerFechaActual()
    // Lo que se vende como otro producto (ej. tela amarilla como Arepa Tela) va
    // sumado a ese en el carro y en el ticket; la devolucion se cuenta aparte.
    const existe = new Set((prods || []).map(p => p.sku))
    const unido = (prods || []).filter(p => p.vende_como_sku && p.vende_como_sku !== p.sku && existe.has(p.vende_como_sku))
    unido.forEach(p => {
      if (llevo[p.sku]) llevo[p.vende_como_sku] = (llevo[p.vende_como_sku] || 0) + llevo[p.sku]
      if (vendido[p.sku]) vendido[p.vende_como_sku] = (vendido[p.vende_como_sku] || 0) + vendido[p.sku]
      delete llevo[p.sku]
    })
    const productos = (prods || []).filter(p => llevo[p.sku] > 0).map(p => {
      const promo = promoVigente(promos, p.sku, vend.ruta_id, hoy, { sinFecha: true })
      return { ...p, promo, precio: precioConPromo(Number(especial[p.sku] ?? p.precio_venta ?? 0), promo), quedan: llevo[p.sku] - (vendido[p.sku] || 0) }
    })
    setCarro({ despachoId: ids[0], productos: ordenarPorDespacho(productos) })
    cargarAbonosHoy(ids[0])
  }

  // Abonos a creditos que el vendedor ya anoto hoy (llegan solos al cierre).
  const cargarAbonosHoy = async (despachoId) => {
    const b = await leerEnCurso(despachoId)
    const m = {}
    ;(b?.datos?.pagosFiados || []).forEach(p => { if (p.cartera_fiados_id) m[p.cartera_fiados_id] = (m[p.cartera_fiados_id] || 0) + (parseFloat(p.valor) || 0) })
    setAbonosHoy(m)
  }

  const creditosDe = (c) => (datos?.cartera || [])
    .filter(f => f.cliente_id ? f.cliente_id === c.id : (f.nombre_cliente || '').trim().toLowerCase() === (c.nombre || '').trim().toLowerCase())
    .sort((a, b) => (a.fecha_pago || a.fecha_fiado || '').localeCompare(b.fecha_pago || b.fecha_fiado || ''))

  // El abono paga primero el credito mas viejo. Se anota en el cierre del dia;
  // la cartera baja cuando el encargado aprueba la liquidacion. Lo usan el boton
  // "Registrar abono" y la venta cuando se cobra la cartera en la misma factura
  // (ventaId queda en el abono para volver a armar esa factura).
  const pendienteDe = (c) => creditosDe(c).reduce((s, f) => s + Math.max(0, (f.saldo || 0) - (abonosHoy[f.id] || 0)), 0)
  const registrarAbono = async ({ c, valor, forma, foto = null, ventaId = null, venta = null }) => {
    if (!carro.despachoId) return 'No hay un despacho abierto para el día de hoy.'
    if (valor <= 0) return 'Ingrese el valor del abono.'
    let resta = valor
    const pagos = [], comps = []
    // Si la venta y el abono llegaron en una sola transferencia, queda un solo
    // comprobante por el total (el de la venta), que incluye el abono.
    const compVenta = forma === 'transferencia' && venta ? { key: 'venta-' + venta.id, valor: String(Number(venta.total || 0) + valor), referencia: `Ticket #${venta.numero} ${c.nombre} · ${REF_INCLUYE}${c.nombre}`, estado: 'por_verificar', fecha_limite: '', origen: 'manual', foto: foto || null } : null
    for (const f of creditosDe(c)) {
      if (resta <= 0) break
      const pendiente = (f.saldo || 0) - (abonosHoy[f.id] || 0)
      if (pendiente <= 0) continue
      const v = Math.min(resta, pendiente)
      resta -= v
      const pago = { cartera_fiados_id: f.id, nombre_manual: '', valor: String(v), forma, hora: new Date().toISOString(), ...(ventaId ? { venta_id: ventaId } : {}) }
      if (compVenta) pago.compKey = compVenta.key
      else if (forma === 'transferencia') {
        const key = 'ab' + Date.now() + pagos.length
        comps.push({ key, valor: String(v), referencia: REF_PAGO_CREDITO + (f.nombre_cliente || ''), estado: 'por_verificar', fecha_limite: '', origen: 'manual', foto: foto || null })
        pago.compKey = key
      }
      pagos.push(pago)
    }
    if (resta > 0.5) return `El saldo pendiente es ${fmt(valor - resta)}; el abono no puede superarlo.`
    if (compVenta) comps.push(compVenta)
    try {
      await anotarEnCurso({ despachoId: carro.despachoId, vendedorId: vendedor.id, usuarioNombre: usuario.nombre, agregar: { pagosFiados: pagos, ...(comps.length ? { comprobantes: comps } : {}) } })
      await cargarAbonosHoy(carro.despachoId)
      return null
    } catch (e) { return e.message }
  }
  const guardarAbono = async () => {
    setGuardando(true)
    const error = await registrarAbono({ c: abono.c, valor: parseFloat(abono.valor) || 0, forma: abono.forma, foto: abono.foto })
    setGuardando(false)
    if (error) setAbono({ ...abono, error })
    else setAbono(null)
  }
  const fotoAbono = async (file) => {
    if (!file) return
    setAbono(a => ({ ...a, subiendo: true }))
    try { const foto = await subirSoporte(file, 'transferencias'); setAbono(a => ({ ...a, foto, subiendo: false })) }
    catch (e) { setAbono(a => ({ ...a, subiendo: false, error: 'No se pudo subir la foto: ' + e.message })) }
  }

  const cargarVisitas = async (rutaId) => {
    const hoy = obtenerFechaActual()
    const [{ data: vis }, { data: vts }] = await Promise.all([
      supabase.from('visitas_ruta').select('cliente_id, resultado, reprogramada_para').eq('ruta_id', rutaId).eq('fecha', hoy).eq('empresa_id', getEmpresaId()),
      supabase.from('ventas_ruta').select('id, numero, created_at, cliente_id, nombre_cliente, total, valor_domicilio, forma_pago, fecha_pago, ventas_ruta_detalle(*)')
        .eq('ruta_id', rutaId).eq('fecha', hoy).eq('estado', 'activa').eq('empresa_id', getEmpresaId()).order('created_at'),
    ])
    const f = {}
    ;(vts || []).forEach(v => { if (v.cliente_id) (f[v.cliente_id] = f[v.cliente_id] || []).push({ ...v, cliente: v.nombre_cliente, lineas: v.ventas_ruta_detalle || [] }) })
    setFacturasHoy(f)
    setVentasHoy((vts || []).map(v => ({ ...v, cliente: v.nombre_cliente, lineas: v.ventas_ruta_detalle || [] })))
    const m = {}
    ;(vis || []).forEach(v => { m[v.cliente_id] = { resultado: v.resultado, total: 0, para: v.reprogramada_para } })
    ;(vts || []).forEach(v => { if (v.cliente_id) m[v.cliente_id] = { resultado: 'compro', total: (m[v.cliente_id]?.total || 0) + Number(v.total || 0) } })
    setVisitas(m)
    const { data: sols } = await supabase.from('solicitudes_rutero').select('cliente_id').eq('ruta_id', rutaId).eq('estado', 'pendiente').eq('empresa_id', getEmpresaId())
    setPedidosSacar(new Set((sols || []).map(x => x.cliente_id)))
  }

  // Sacar clientes lo decide el admin en Rutas: aqui solo se pide, con el motivo.
  const pedirSacar = async () => {
    if (!sacar.motivo) { alert('Escoge el motivo'); return }
    setGuardando(true)
    const { error } = await supabase.from('solicitudes_rutero').insert({
      empresa_id: getEmpresaId(), cliente_id: sacar.c.id, ruta_id: vendedor.ruta_id, dia_semana: sacar.todos ? null : dia,
      vendedor_id: vendedor.id, motivo: sacar.motivo, detalle: sacar.detalle.trim() || null, pedido_por: usuario.nombre,
    })
    setGuardando(false)
    if (error) { alert('No se pudo enviar: ' + error.message); return }
    setPedidosSacar(p => new Set([...p, sacar.c.id]))
    setSacar(null)
  }

  const siguienteDe = (clienteId) => {
    const i = rutero.findIndex(f => f.cliente_id === clienteId)
    return i >= 0 ? rutero.slice(i + 1).find(f => !visitas[f.cliente_id])?.id || null : null
  }

  const marcarVisita = async (c, resultado, extra = {}) => {
    const geo = await ubicacionActual(4000)
    const { error } = await supabase.from('visitas_ruta').upsert({
      empresa_id: getEmpresaId(), fecha: obtenerFechaActual(), cliente_id: c.id, ruta_id: vendedor.ruta_id, vendedor_id: vendedor.id, resultado,
      reprogramada_para: null, nota: null, ...extra, ...geo,
    }, { onConflict: 'cliente_id,fecha' })
    if (error) { alert('No se pudo marcar: ' + error.message); return false }
    setVisitas(v => ({ ...v, [c.id]: { resultado, total: 0, para: extra.reprogramada_para } }))
    setAbierto(siguienteDe(c.id))
    return true
  }

  // Reprogramar: hoy queda marcado y ese dia le sale de primero en el rutero.
  const guardarReprogramar = async () => {
    setGuardando(true)
    const ok = await marcarVisita(reprogramar.c, 'reprogramada', { reprogramada_para: reprogramar.fecha, nota: reprogramar.nota.trim() || null })
    setGuardando(false)
    if (ok) setReprogramar(null)
  }

  const deshacerVisita = async (c) => {
    await supabase.from('visitas_ruta').delete().eq('cliente_id', c.id).eq('fecha', obtenerFechaActual()).is('venta_id', null).eq('empresa_id', getEmpresaId())
    setVisitas(v => { const n = { ...v }; delete n[c.id]; return n })
  }

  const abrirVenta = (c) => { setClienteVenta(c); setVista('venta'); window.scrollTo(0, 0) }
  // Del mapa a la lista, con la parada abierta.
  const abrirDesdeMapa = (p) => {
    setVerMapa(false)
    if (p.tipo === 'cliente') setAbierto(p.fila.id); else setEdifAbierto(p.edificio.id)
    setTimeout(() => document.getElementById(`parada-${p.filas[0].id}`)?.scrollIntoView({ block: 'center' }), 80)
  }
  // En la puerta del cliente: su ubicación queda donde está el celular.
  const fijarUbicacion = async (c) => {
    setGuardando(true)
    const geo = await ubicacionActual(10000)
    if (geo.lat == null) { setGuardando(false); alert('No fue posible leer la ubicación del celular. Verifique que el GPS esté activo y que la aplicación tenga permiso.'); return }
    // Con señal pobre el punto queda corrido: se pide repetir en un lugar despejado.
    if (geo.precision_m > 50) { setGuardando(false); alert(`La señal del GPS es imprecisa (±${geo.precision_m} m). Intente de nuevo frente a la entrada, en un lugar despejado.`); return }
    const { error } = await supabase.from('clientes').update({ lat: geo.lat, lng: geo.lng, ubicacion_fuente: 'manual', ubicacion_at: new Date().toISOString() }).eq('id', c.id).eq('empresa_id', getEmpresaId())
    setGuardando(false)
    if (error) { alert('No se pudo guardar la ubicación: ' + error.message); return }
    setRutero(r => r.map(f => f.cliente_id === c.id ? { ...f, clientes: { ...f.clientes, lat: geo.lat, lng: geo.lng, ubicacion_fuente: 'manual' } } : f))
    alert('Ubicación guardada.')
  }
  // Al volver al rutero (después de vender o ver una factura) queda en el
  // cliente donde iba, no al principio de la lista.
  useEffect(() => {
    if (vista !== 'rutero' || !abierto) return
    const t = setTimeout(() => document.getElementById(`parada-${abierto}`)?.scrollIntoView({ block: 'center' }), 60)
    return () => clearTimeout(t)
  }, [vista]) // eslint-disable-line react-hooks/exhaustive-deps
  const alVender = (v) => {
    const c = clienteVenta
    setTicket({ ...v, empresa: empresa || { nombre: 'Maissy' }, direccion: c.id ? lineaDireccion(c) : '', vendedor: vendedor.nombre })
    setVentasHoy(l => [...l, { ...v, cliente_id: c.id || null, nombre_cliente: v.cliente, created_at: new Date().toISOString() }])
    if (c.id) {
      setVisitas(m => ({ ...m, [c.id]: { resultado: 'compro', total: (m[c.id]?.total || 0) + v.total } }))
      setFacturasHoy(m => ({ ...m, [c.id]: [...(m[c.id] || []), v] }))
    }
    setTicketReabierto(false)
    setVista('ticket')
    window.scrollTo(0, 0)
    cargarCarro(vendedor)
    if (domEnVenta) {
      supabase.from('domicilios').update({ estado: 'entregado', venta_id: v.id, resuelto_at: new Date().toISOString() }).eq('id', domEnVenta.id).eq('empresa_id', getEmpresaId())
        .then(() => cargarDomicilios(vendedor.ruta_id))
      setDomEnVenta(null)
    }
  }
  // Volver a abrir la factura de una venta de hoy para verla o compartirla.
  const verFactura = async (c, v) => {
    setClienteVenta(c)
    // Si en esa venta se cobro cartera, el abono quedo en el borrador del dia con su venta_id.
    let extra = {}
    if (c.id && !v.cobroCartera && carro.despachoId) {
      const b = await leerEnCurso(carro.despachoId)
      const cobro = (b?.datos?.pagosFiados || []).filter(p => p.venta_id === v.id).reduce((s, p) => s + (parseFloat(p.valor) || 0), 0)
      if (cobro > 0) extra = { cobroCartera: cobro, saldoAnterior: pendienteDe(c) + cobro, saldoPendiente: pendienteDe(c) }
    }
    setTicket({ ...v, ...extra, empresa: empresa || { nombre: 'Maissy' }, direccion: c.id ? lineaDireccion(c) : '', vendedor: vendedor.nombre })
    setTicketReabierto(true)
    setVista('ticket')
    window.scrollTo(0, 0)
  }
  // En un punto de venta la gente sigue llegando: después de la venta se vuelve al mismo punto.
  const siguienteCliente = () => {
    const enPunto = edificios[clienteVenta?.edificio_id]?.tipo === 'punto'
    setAbierto(enPunto ? abierto : siguienteDe(clienteVenta?.id)); setTicket(null); setVista('rutero')
  }

  const cargarRutero = async (rutaId, d) => {
    const { data } = await supabase.from('rutero')
      .select('id, orden, cliente_id, clientes(id, nombre, telefono, direccion, apto, torre, edificio, edificio_id, barrio, notas, frecuencia_dias, estado, tipo_inmueble, lat, lng, ubicacion_fuente)')
      .eq('ruta_id', rutaId).eq('dia_semana', d).eq('empresa_id', getEmpresaId()).order('orden')
    setRutero((data || []).filter(f => f.clientes?.estado !== false))
    const { data: eds } = await supabase.from('edificios').select('id, tipo, nombre, direccion, barrio, hora_llegada, hora_salida, portero_nombre, portero_telefono, notas, obsequio_sku, obsequio_cantidad, obsequio_frecuencia, obsequio_autorizado_por').eq('empresa_id', getEmpresaId()).eq('activo', true)
    const mapa = Object.fromEntries((eds || []).map(e => [e.id, e]))
    setEdificios(mapa)
    cargarMiembrosPunto((data || []).filter(f => f.clientes?.tipo_inmueble === 'punto').map(f => f.clientes.edificio_id))
    cargarObsequiosDados(mapa)
    const { data: rp } = await supabase.from('visitas_ruta')
      .select('id, fecha, nota, cliente_id, clientes(id, nombre, telefono, direccion, apto, edificio, barrio, notas, frecuencia_dias, estado)')
      .eq('ruta_id', rutaId).eq('resultado', 'reprogramada').eq('reprogramada_para', fechaDeDia(d)).eq('empresa_id', getEmpresaId())
    // En el orden en que estaban en el rutero del día de donde vienen.
    const conCliente = (rp || []).filter(r => r.clientes)
    const ids = [...new Set(conCliente.map(r => r.cliente_id))]
    const { data: rtOrig } = ids.length ? await supabase.from('rutero').select('cliente_id, dia_semana, orden').eq('ruta_id', rutaId).in('cliente_id', ids).eq('empresa_id', getEmpresaId()) : { data: [] }
    const ordenDe = (r) => { const dia = new Date(r.fecha + 'T12:00:00').getDay(); const f = (rtOrig || []).find(x => x.cliente_id === r.cliente_id && x.dia_semana === dia); return f ? f.orden : 9999 }
    setReprog(conCliente.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || ordenDe(a) - ordenDe(b)))
  }

  // Mercancía entre vendedores que le toca confirmar a este vendedor: le llega
  // apenas el otro la anota, sin esperar al cierre del día.
  const cargarPorConfirmar = async (vend) => {
    const empresaId = getEmpresaId()
    const [{ data: a }, { data: b }] = await Promise.all([
      supabase.from('transferencias_mercancia').select('id, fecha, sku, cantidad, otro:vendedor_destino_id(nombre)').eq('vendedor_origen_id', vend.id).eq('origen_registro', 'receptor').eq('estado', 'pendiente_confirmacion').eq('empresa_id', empresaId),
      supabase.from('transferencias_mercancia').select('id, fecha, sku, cantidad, otro:vendedor_origen_id(nombre)').eq('vendedor_destino_id', vend.id).eq('origen_registro', 'emisor').eq('estado', 'pendiente_confirmacion').eq('empresa_id', empresaId),
    ])
    const lista = [...(a || []).map(t => ({ ...t, yoEnvie: true })), ...(b || [])]
    const skus = [...new Set(lista.map(t => t.sku))]
    const { data: prods } = skus.length ? await supabase.from('productos').select('sku, nombre').in('sku', skus).eq('empresa_id', empresaId) : { data: [] }
    const nombre = Object.fromEntries((prods || []).map(p => [p.sku, p.nombre]))
    setPorConfirmar(lista.map(t => ({ ...t, producto: nombre[t.sku] || t.sku })))
  }
  const confirmarMercancia = async (t, ok) => {
    const { error } = await supabase.from('transferencias_mercancia').update({ estado: ok ? 'aplicada' : 'rechazada' }).eq('id', t.id).eq('empresa_id', getEmpresaId())
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    if (!ok) await crearAlertaAdmin({ empresaId: getEmpresaId(), tipo: 'transferencia_rechazada', referenciaTipo: 'transferencia_mercancia', referenciaId: t.id,
      mensaje: `${vendedor.nombre} rechazó la transferencia de ${t.cantidad} ${t.producto} ${t.yoEnvie ? `que ${t.otro?.nombre || 'otro vendedor'} dijo haber recibido` : `que ${t.otro?.nombre || 'otro vendedor'} dijo haberle enviado`}` })
    cargarPorConfirmar(vendedor)
    cargarCarro(vendedor)
  }

  // Los clientes de los puntos del día: van adentro de su punto, no en el rutero.
  const cargarMiembrosPunto = async (ids) => {
    if (!ids.length) { setMiembrosPunto({}); return }
    const { data } = await paginado(() => supabase.from('clientes').select('id, nombre, telefono, direccion, apto, edificio, edificio_id, barrio, notas, frecuencia_dias, estado, tipo_inmueble, avisos_whatsapp')
      .in('edificio_id', ids).eq('estado', true).neq('tipo_inmueble', 'punto').eq('empresa_id', getEmpresaId()).order('nombre'))
    const m = {}
    ;(data || []).forEach(c => { (m[c.edificio_id] = m[c.edificio_id] || []).push(c) })
    setMiembrosPunto(m)
  }
  const crearEnPunto = async (e) => {
    const nombre = (nuevoPunto?.nombre || '').trim()
    if (!nombre) { alert('Escribe el nombre del cliente'); return }
    setGuardando(true)
    const { error } = await supabase.from('clientes').insert({
      empresa_id: getEmpresaId(), ruta_id: vendedor.ruta_id, vendedor_id: vendedor.id, estado: true, tipo_inmueble: 'casa', frecuencia_dias: 7,
      nombre, telefono: nuevoPunto.telefono.trim() || null, edificio_id: e.id, edificio: e.nombre, direccion: e.direccion || null, barrio: e.barrio || null, avisos_whatsapp: true,
    })
    setGuardando(false)
    if (error) { alert('No se pudo crear: ' + error.message); return }
    setNuevoPunto(null)
    cargarMiembrosPunto(Object.keys(miembrosPunto).concat(e.id))
  }

  // Obsequios a porterías ya entregados en su periodo (hoy, esta semana o este mes):
  // los aprobados en liquidaciones y los anotados hoy en el borrador.
  const cargarObsequiosDados = async (mapa = edificios) => {
    const conObsequio = Object.values(mapa).filter(e => e.obsequio_sku)
    if (!conObsequio.length) { setObsequiosDados(new Set()); return }
    const hoy = obtenerFechaActual()
    const { data } = await supabase.from('obsequios').select('edificio_id, fecha').in('edificio_id', conObsequio.map(e => e.id)).gte('fecha', hoy.slice(0, 8) + '01').eq('empresa_id', getEmpresaId())
    const dados = new Set()
    ;(data || []).forEach(o => { const e = mapa[o.edificio_id]; if (e && o.fecha >= desdeFrecuencia(e.obsequio_frecuencia, hoy)) dados.add(e.id) })
    const b = carro.despachoId ? await leerEnCurso(carro.despachoId) : null
    ;(b?.datos?.obsequios || []).forEach(o => { if (o.edificio_id) dados.add(o.edificio_id) })
    setObsequiosDados(dados)
  }

  const entregarObsequio = async (e) => {
    if (!carro.despachoId) { alert('No tienes un despacho abierto.'); return }
    setGuardando(true)
    try {
      const quien = ['Jero', 'Kathe'].find(a => (e.obsequio_autorizado_por || '').toLowerCase().startsWith(a.toLowerCase())) || 'Jero'
      await anotarEnCurso({ despachoId: carro.despachoId, vendedorId: vendedor.id, usuarioNombre: usuario.nombre,
        agregar: { obsequios: [{ sku: e.obsequio_sku, cantidad: String(e.obsequio_cantidad), autorizado_por: quien, edificio_id: e.id, nota: `Portería ${e.nombre}` }] } })
      setObsequiosDados(s => new Set([...s, e.id]))
      cargarCarro(vendedor)
    } catch (err) { alert('No se pudo anotar el obsequio: ' + err.message) }
    setGuardando(false)
  }

  const recargarRecordatorios = () => vendedor && cargarRecordatorios(vendedor.id).then(setRecordatorios)
  const recordatorioHecho = async (r, hecho = true) => {
    if (await marcarHecho(r, usuario, hecho)) recargarRecordatorios()
  }
  const recordatoriosDe = (clienteId) => recordatorios.pendientes.filter(r => r.cliente_id === clienteId && tocaHoy(r))

  const cambiarDia = (d) => { setDia(d); setAbierto(null); setOrden(null); if (vendedor?.ruta_id) cargarRutero(vendedor.ruta_id, d) }

  const deudaDe = (c) => (datos?.cartera || [])
    .filter(f => f.cliente_id ? f.cliente_id === c.id : (f.nombre_cliente || '').trim().toLowerCase() === (c.nombre || '').trim().toLowerCase())
    .reduce((s, f) => s + (f.saldo || 0), 0)

  // --- Organizar el orden de visita ---
  const mover = (i, a) => {
    if (a < 0 || a >= orden.length || a === i) return
    const l = [...orden]; const [f] = l.splice(i, 1); l.splice(a, 0, f); setOrden(l)
  }
  const guardarOrden = async () => {
    setGuardando(true)
    const { error } = await supabase.rpc('reordenar_rutero', { p_ids: orden.map(f => f.id) })
    setGuardando(false)
    if (error) { alert('No se pudo guardar el orden: ' + error.message); return }
    setOrden(null)
    cargarRutero(vendedor.ruta_id, dia)
  }

  // --- Cliente nuevo (en cualquier puesto) o editar sus datos ---
  const abrirNuevo = (puesto) => setFicha({ puesto, campos: { ...VACIO } })
  const abrirEditar = (c) => setFicha({ id: c.id, campos: Object.fromEntries(Object.keys(VACIO).map(k => [k, c[k] || ''])) })

  // Un cliente que se visita varios días es uno solo, en el rutero de cada día:
  // antes de crear uno nuevo se busca si ya existe en la ruta (mismo nombre o celular).
  const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
  const buscarRepetido = async (nombre, telefono) => {
    const tel = soloDigitos(telefono).slice(-10)
    const c = todos.find(x => normal(x.nombre) === normal(nombre) || (tel.length >= 7 && soloDigitos(x.telefono).slice(-10) === tel))
    if (!c) return null
    const { data } = await supabase.from('rutero').select('dia_semana').eq('cliente_id', c.id).eq('empresa_id', getEmpresaId())
    return { c, dias: [...new Set((data || []).map(r => r.dia_semana))].sort() }
  }
  const ponerEnRutero = async (clienteId, puestoPedido) => {
    const empresaId = getEmpresaId()
    const { data: fila, error } = await supabase.from('rutero')
      .insert({ empresa_id: empresaId, cliente_id: clienteId, ruta_id: vendedor.ruta_id, dia_semana: dia, orden: rutero.length + 1 }).select('id').single()
    if (error) return error
    const puesto = Math.min(Math.max(1, Number(puestoPedido) || rutero.length + 1), rutero.length + 1)
    const ids = rutero.map(f => f.id)
    ids.splice(puesto - 1, 0, fila.id)
    await supabase.rpc('reordenar_rutero', { p_ids: ids })
    return null
  }
  const agregarRepetidoAlDia = async () => {
    setGuardando(true)
    const error = await ponerEnRutero(ficha.repetido.c.id, ficha.puesto)
    setGuardando(false)
    if (error) { alert('No se pudo agregar al rutero: ' + error.message); return }
    setFicha(null)
    cargarRutero(vendedor.ruta_id, dia)
  }

  // El cliente se une a un edificio existente solo si coincide el nombre y, cuando
  // ambos la tienen, la direccion. Nombres genericos como "Edificio" se repiten en
  // cuadras distintas y antes juntaban apartamentos de edificios diferentes.
  const normDir = (t) => (t || '').toLowerCase().replace(/\s+/g, '')
  const edificioDe = (n) => {
    const nombre = (n.edificio || '').trim().toLowerCase()
    if (!nombre) return null
    const dir = normDir(n.direccion)
    return Object.values(edificios).find(e => e.nombre.toLowerCase() === nombre && (!dir || !e.direccion || normDir(e.direccion) === dir))?.id || null
  }

  const guardarFicha = async (otro, forzar = false) => {
    const n = ficha.campos
    const nombre = n.nombre.trim() || [n.edificio || n.direccion, n.apto].map(t => t.trim()).filter(Boolean).join(' · ')
    if (!nombre) { alert('Escribe el nombre, o la dirección o edificio y el apto'); return }
    if (!ficha.id && !forzar) {
      const rep = await buscarRepetido(nombre, n.telefono)
      if (rep) { setFicha({ ...ficha, repetido: rep, otro }); return }
    }
    setGuardando(true)
    const empresaId = getEmpresaId()
    const campos = {
      nombre, edificio: n.edificio.trim() || null, torre: (n.torre || '').trim() || null, direccion: n.direccion.trim() || null, apto: n.apto.trim() || null,
      barrio: n.barrio.trim() || null, telefono: n.telefono.trim() || null, notas: n.notas.trim() || null,
      edificio_id: edificioDe(n),
    }
    if (ficha.id) {
      const { error } = await supabase.from('clientes').update(campos).eq('id', ficha.id).eq('empresa_id', empresaId)
      setGuardando(false)
      if (error) { alert('No se pudo guardar: ' + error.message); return }
      setFicha(null)
    } else {
      const { data: c, error } = await supabase.from('clientes').insert({
        ...campos, empresa_id: empresaId, ruta_id: vendedor.ruta_id, vendedor_id: vendedor.id, estado: true,
        tipo_inmueble: campos.edificio ? 'edificio' : 'casa',
      }).select('id').single()
      if (error) { setGuardando(false); alert('No se pudo crear: ' + error.message); return }
      const e2 = await ponerEnRutero(c.id, ficha.puesto)
      if (e2) { setGuardando(false); alert('Se creó el cliente pero no entró al rutero: ' + e2.message); return }
      const puesto = Math.min(Math.max(1, Number(ficha.puesto) || rutero.length + 1), rutero.length + 1)
      setGuardando(false)
      // Para seguir con el mismo edificio: se quedan la direccion y el barrio, y avanza un puesto.
      setFicha(otro ? { puesto: puesto + 1, campos: { ...VACIO, edificio: n.edificio, torre: n.edificio ? n.torre : '', direccion: n.edificio ? n.direccion : '', barrio: n.barrio } } : null)
    }
    cargarRutero(vendedor.ruta_id, dia)
  }

  const cambiarClave = async () => {
    if (clave.nueva.length < 6) { setClave({ ...clave, msg: 'Mínimo 6 caracteres' }); return }
    if (clave.nueva !== clave.repetir) { setClave({ ...clave, msg: 'Las dos no coinciden' }); return }
    const { error } = await supabase.auth.updateUser({ password: clave.nueva })
    setClave({ nueva: '', repetir: '', msg: error ? 'No se pudo: ' + error.message : 'Listo, tu contraseña quedó cambiada' })
  }

  const salir = async () => { await cerrarSesionUsuario(usuario?.id); localStorage.removeItem('maissy_usuario'); router.push('/entrar') }

  if (!usuario) return null
  const nombreDia = DIAS.find(d => d.n === dia)?.nombre || ''
  const nombreHoy = DIAS.find(d => d.n === diaDeHoy())?.nombre.toLowerCase() || ''
  const hoy = obtenerFechaActual()
  const fechaCorta = new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'short' })
  const q = buscar.trim().toLowerCase()
  const coincide = (c) => [c?.nombre, c?.edificio, c?.apto, c?.direccion, c?.barrio].some(t => (t || '').toLowerCase().includes(q))
  const visibles = q ? rutero.filter(f => coincide(f.clientes)) : rutero
  const deOtrosDias = q ? todos.filter(c => !rutero.some(f => f.cliente_id === c.id) && coincide(c)).slice(0, 15) : []
  const esHoy = dia === diaDeHoy()
  const visitadosHoy = esHoy ? rutero.filter(f => visitas[f.cliente_id]).length : 0
  const ESTADO = { compro: ['Compró', '#2E5E3A', '#E6F0E8'], no_compro: ['No compró', '#5A5750', '#EFEDE6'], no_estaba: ['No estaba', '#5A5750', '#EFEDE6'], reprogramada: ['Reprogramado', '#8A5A00', '#FFF4CC'] }
  // Los reprogramados para este dia van de primero (aunque no esten en el rutero de este dia).
  const idsReprog = new Set(reprog.map(r => r.cliente_id))
  const filasReprog = reprog.filter(r => !q || coincide(r.clientes)).map(r => ({ id: 'rp-' + r.id, orden: '↻', cliente_id: r.cliente_id, clientes: r.clientes, reprogramado: r }))
  const listaDia = [...filasReprog, ...visibles.filter(f => !idsReprog.has(f.cliente_id))]
  // El rutero por paradas: los apartamentos de un edificio van juntos en su parada.
  const paradasDia = armarParadas(visibles.filter(f => !idsReprog.has(f.cliente_id)), edificios)
  // El punto de venta: se vende suelto (al ancla del punto) o a nombre de uno de sus clientes.
  const tarjetaPunto = (p) => {
    const e = p.edificio, ancla = p.filas[0].clientes || {}
    const abiertoP = edifAbierto === e.id
    const ms = miembrosPunto[e.id] || []
    const conWa = ms.filter(c => c.avisos_whatsapp && soloDigitos(c.telefono).length >= 10).length
    const compraron = esHoy ? ms.filter(c => visitas[c.id]?.resultado === 'compro').length : 0
    const suelto = esHoy ? visitas[ancla.id]?.total || 0 : 0
    const qp = buscaPunto.trim().toLowerCase()
    const lista = qp ? ms.filter(c => [c.nombre, c.telefono].some(t => (t || '').toLowerCase().includes(qp))) : ms
    const boton = 'min-h-[48px] rounded-xl font-bold text-sm flex items-center justify-center'
    return (
      <div key={p.clave} id={`parada-${p.filas[0].id}`} className="bg-white rounded-2xl" style={abiertoP ? { outline: `2px solid ${TINTA}` } : undefined}>
        <button onClick={() => { setEdifAbierto(abiertoP ? null : e.id); setBuscaPunto(''); setNuevoPunto(null) }} aria-expanded={abiertoP} className="w-full text-left p-3 flex gap-2.5">
          <span className="w-7 shrink-0 text-right font-extrabold text-lg tabular-nums" style={{ ...titulo, color: abiertoP ? TINTA : GRIS }}>{p.filas[0].orden}</span>
          <span className="flex-1 min-w-0 flex flex-col gap-0.5">
            <span className="font-bold leading-snug">{e.nombre}</span>
            <span className="text-[13px] leading-snug" style={{ color: GRIS }}>{[e.direccion, horarioPunto(e), `${ms.length} ${ms.length === 1 ? 'cliente' : 'clientes'}`].filter(Boolean).join(' · ')}</span>
            {e.notas && !abiertoP && <span className="text-[13px] leading-snug" style={{ color: '#8A5A00' }}>{e.notas}</span>}
          </span>
          <span className="self-center shrink-0 text-xs font-bold px-2.5 py-1.5 rounded-full" style={{ background: '#E6F0E8', color: '#2E5E3A' }}>{esHoy && (compraron || suelto) ? fmt(suelto + ms.reduce((s, c) => s + (visitas[c.id]?.total || 0), 0)) : 'Punto'}</span>
        </button>
        {abiertoP && (
          <div className="px-3 pb-3 flex flex-col gap-2">
            {e.notas && <p className="text-[13px] px-1" style={{ color: '#8A5A00' }}>{e.notas}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => { setAbierto(p.filas[0].id); abrirVenta(ancla) }} className={boton + ' text-white bg-brand'}>Vender en el punto</button>
              <a href={mapa(ancla)} target="_blank" rel="noreferrer" className={boton} style={{ background: FONDO }}>Cómo llegar</a>
            </div>
            <button disabled className={boton + ' disabled:opacity-60'} style={{ background: '#E6F0E8', color: '#2E5E3A' }}>Avisar que llegamos · {conWa} {conWa === 1 ? 'cliente' : 'clientes'}</button>
            <p className="text-[12.5px] text-center -mt-1" style={{ color: GRIS }}>Se activa cuando esté listo el WhatsApp de la empresa.</p>
            {suelto > 0 && <p className="text-[13px] px-1" style={{ color: GRIS }}>Ventas sueltas hoy: <b style={{ color: TINTA }}>{fmt(suelto)}</b>{compraron ? ` · ${compraron} ${compraron === 1 ? 'cliente compró' : 'clientes compraron'}` : ''}</p>}
            {ms.length > 6 && <input type="search" value={buscaPunto} onChange={ev => setBuscaPunto(ev.target.value)} placeholder="Buscar cliente del punto" aria-label="Buscar cliente del punto" className={campo} style={{ borderColor: LINEA }} />}
            {lista.map(c => {
              const v = esHoy ? visitas[c.id] : null
              return (
                <div key={c.id} className="rounded-xl px-3 py-2 flex items-center gap-2" style={{ background: FONDO }}>
                  <span className="flex-1 min-w-0"><b className="block truncate text-[15px]">{c.nombre}</b><span className="block truncate text-[13px]" style={{ color: v?.resultado === 'compro' ? '#2E5E3A' : GRIS }}>{v?.resultado === 'compro' ? `Compró ${fmt(v.total)}` : c.telefono || 'Sin celular'}</span></span>
                  <button onClick={() => { setAbierto(p.filas[0].id); abrirVenta(c) }} className="min-h-[42px] px-4 rounded-xl font-bold text-sm text-white bg-brand shrink-0">Vender</button>
                </div>
              )
            })}
            {qp && !lista.length && <p className="text-[13px] text-center" style={{ color: GRIS }}>Nadie del punto coincide.</p>}
            {nuevoPunto?.puntoId === e.id ? (
              <div className="rounded-xl p-3 flex flex-col gap-2" style={{ background: FONDO }}>
                <input autoFocus value={nuevoPunto.nombre} onChange={ev => setNuevoPunto({ ...nuevoPunto, nombre: ev.target.value })} placeholder="Nombre" aria-label="Nombre" className={campo} style={{ borderColor: LINEA }} />
                <input value={nuevoPunto.telefono} onChange={ev => setNuevoPunto({ ...nuevoPunto, telefono: ev.target.value })} placeholder="Celular (para los avisos)" inputMode="tel" aria-label="Celular" className={campo} style={{ borderColor: LINEA }} />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => setNuevoPunto(null)} className={boton + ' bg-white'}>Cancelar</button>
                  <button onClick={() => crearEnPunto(e)} disabled={guardando} className={boton + ' text-white disabled:opacity-50'} style={{ background: TINTA }}>{guardando ? 'Guardando…' : 'Agregar'}</button>
                </div>
              </div>
            ) : <button onClick={() => setNuevoPunto({ puntoId: e.id, nombre: '', telefono: '' })} className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: FONDO }}>+ Cliente del punto</button>}
          </div>
        )}
      </div>
    )
  }
  const tarjeta = (f, enEdificio = false) => {
                    const c = f.clientes || {}
                    const esteAbierto = abierto === f.id
                    const debe = esteAbierto ? deudaDe(c) : 0
                    const abonadoHoy = esteAbierto ? creditosDe(c).reduce((s, x) => s + (abonosHoy[x.id] || 0), 0) : 0
                    const boton = 'min-h-[48px] rounded-xl font-bold text-sm flex items-center justify-center'
                    const vis = esHoy ? visitas[c.id] : null
                    return (
                      <div key={f.id} id={`parada-${f.id}`} className="rounded-2xl scroll-mt-24" style={{ background: enEdificio ? FONDO : '#fff', ...(esteAbierto ? { outline: `2px solid ${TINTA}` } : vis ? { opacity: 0.72 } : {}) }}>
                        <button onClick={() => setAbierto(esteAbierto ? null : f.id)} aria-expanded={esteAbierto} className="w-full text-left p-3 flex gap-2.5">
                          {!enEdificio && <span className="w-7 shrink-0 text-right font-extrabold text-lg tabular-nums" style={{ ...titulo, color: esteAbierto ? TINTA : GRIS }}>{f.orden}</span>}
                          <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                            <span className="font-bold leading-snug">{enEdificio ? etiquetaApto(c) : c.nombre}</span>
                            {!enEdificio && lineaDireccion(c) && <span className="text-[13px] leading-snug" style={{ color: GRIS }}>{lineaDireccion(c)}</span>}
                            {c.notas && !esteAbierto && <span className="text-[13px] leading-snug" style={{ color: '#8A5A00' }}>{c.notas}</span>}
                            {!esteAbierto && esHoy && recordatoriosDe(c.id).map(r => <span key={r.id} className="self-start text-[12px] font-bold px-2 py-0.5 rounded-full max-w-full truncate" style={{ background: '#FFF4CC', color: '#8A5A00' }}>Recordar: {r.texto}</span>)}
                            {f.reprogramado && <span className="text-[13px] leading-snug" style={{ color: '#8A5A00' }}>Reprogramado el {fechaCortaDe(f.reprogramado.fecha)}{f.reprogramado.nota ? ` · ${f.reprogramado.nota}` : ''}</span>}
                            {preciosCliente[c.id] && <span className="text-[12px] font-bold" style={{ color: '#8A5A00' }}>Tiene descuento</span>}
                            {!esteAbierto && pendienteDe(c) > 0 && <span className="self-start text-[12px] font-bold px-2 py-0.5 rounded-full tabular-nums" style={{ background: '#FBE9E9', color: '#C41230' }}>Cartera {fmt(pendienteDe(c))}</span>}
                          </span>
                          {!vis && pedidosSacar.has(c.id) && <span className="self-center shrink-0 text-xs font-bold px-2.5 py-1.5 rounded-full" style={{ color: GRIS, background: FONDO }}>Pidió sacar</span>}
                          {vis && <span className="self-center shrink-0 text-xs font-bold px-2.5 py-1.5 rounded-full tabular-nums" style={{ color: ESTADO[vis.resultado][1], background: ESTADO[vis.resultado][2] }}>{ESTADO[vis.resultado][0]}{vis.resultado === 'reprogramada' && vis.para ? ' → ' + fechaCortaDe(vis.para) : ''}{vis.total > 0 ? ' ' + fmt(vis.total) : ''}</span>}
                        </button>
                        {esteAbierto && (
                          <div className="px-3 pb-3 flex flex-col gap-3">
                            <button onClick={() => abrirVenta(c)} className={boton + ' text-white bg-brand text-base'}>{vis?.resultado === 'compro' ? 'Vender otra vez' : 'Vender'}</button>
                            {esHoy && (facturasHoy[c.id] || []).map(v => (
                              <button key={v.id} onClick={() => verFactura(c, v)} className={boton + ' border-2'} style={{ borderColor: LINEA }}>
                                Ver factura #{String(v.numero).padStart(6, '0')} · {fmt(v.total)}
                              </button>
                            ))}
                            {vis && vis.resultado !== 'compro'
                              ? <button onClick={() => deshacerVisita(c)} className={boton} style={{ background: FONDO }}>Deshacer «{ESTADO[vis.resultado][0]}»</button>
                              : !vis && (
                                <div className="grid grid-cols-3 gap-2">
                                  <button onClick={() => marcarVisita(c, 'no_compro')} className={boton} style={{ background: FONDO }}>No compró</button>
                                  <button onClick={() => marcarVisita(c, 'no_estaba')} className={boton} style={{ background: FONDO }}>No estaba</button>
                                  <button onClick={() => setReprogramar({ c, fecha: proximosDias()[0], nota: '' })} className={boton} style={{ background: '#FFF4CC', color: '#8A5A00' }}>Reprogramar</button>
                                </div>
                              )}
                            {(recordatoriosDe(c.id).length > 0 || esHoy) && <RecordatoriosCliente lista={recordatoriosDe(c.id)} onHecho={(r) => recordatorioHecho(r)} onNuevo={() => setNuevoRec({ cliente: c })} />}
                            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm rounded-xl p-3" style={{ background: FONDO }}>
                              {c.edificio && <><dt style={{ color: GRIS }}>Edificio</dt><dd className="font-bold">{c.edificio}</dd></>}
                              {c.apto && <><dt style={{ color: GRIS }}>Apto / piso</dt><dd className="font-bold">{c.apto}</dd></>}
                              <dt style={{ color: GRIS }}>Dirección</dt><dd className="font-bold">{c.direccion || '—'}</dd>
                              <dt style={{ color: GRIS }}>Barrio</dt><dd className="font-bold">{c.barrio || '—'}</dd>
                              <dt style={{ color: GRIS }}>Teléfono</dt><dd className="font-bold tabular-nums">{c.telefono || '—'}</dd>
                              {c.notas && <><dt style={{ color: GRIS }}>Nota</dt><dd className="font-bold">{c.notas}</dd></>}
                              {preciosCliente[c.id] && <><dt style={{ color: GRIS }}>Descuento</dt><dd className="font-bold">{Object.entries(preciosCliente[c.id]).map(([sku, pr]) => `${carro.productos.find(p => p.sku === sku)?.nombre || sku} ${fmt(pr)}`).join(' · ')}</dd></>}
                              <dt style={{ color: GRIS }}>Debe</dt><dd className={`font-bold tabular-nums ${debe > 0 ? 'text-brand' : ''}`}>{debe > 0 ? fmt(debe) : 'Nada'}{abonadoHoy > 0 ? <span className="font-normal" style={{ color: '#2E5E3A' }}> · abonó hoy {fmt(abonadoHoy)}</span> : null}</dd>
                            </dl>
                            {debe - abonadoHoy > 0 && <button onClick={() => setAbono({ c, valor: '', forma: 'efectivo', foto: null, error: '' })} className={boton} style={{ background: '#FFF4CC' }}>Registrar abono</button>}
                            <div className="grid grid-cols-3 gap-2">
                              {c.telefono
                                ? <a href={`tel:${soloDigitos(c.telefono).slice(-10)}`} className={boton} style={{ background: FONDO }}>Llamar</a>
                                : <span className={boton + ' font-normal'} style={{ background: FONDO, color: GRIS }}>Sin teléfono</span>}
                              {c.telefono
                                ? <a href={`https://wa.me/57${soloDigitos(c.telefono).slice(-10)}`} target="_blank" rel="noreferrer" className={boton} style={{ background: FONDO }}>WhatsApp</a>
                                : <span />}
                              <a href={mapa(c)} target="_blank" rel="noreferrer" className={boton} style={{ background: FONDO }}>Cómo llegar</a>
                            </div>
                            {!f.reprogramado && <button onClick={() => fijarUbicacion(c)} disabled={guardando} className={boton + ' disabled:opacity-50'} style={{ background: FONDO }}>{c.lat == null ? 'Fijar ubicación aquí' : 'Corregir ubicación (estoy en la entrada)'}</button>}
                            <div className="grid grid-cols-2 gap-2">
                              <button onClick={() => abrirEditar(c)} className={boton + ' border-2'} style={{ borderColor: LINEA }}>Editar datos</button>
                              {f.reprogramado ? <span /> : <button onClick={() => abrirNuevo(f.orden + 1)} className={boton} style={{ background: '#FFF4CC' }}>+ Cliente después</button>}
                            </div>
                            {pedidosSacar.has(c.id)
                              ? <p className="text-[13px] text-center" style={{ color: GRIS }}>Ya pediste sacarlo del rutero; el admin lo revisa.</p>
                              : <button onClick={() => setSacar({ c, motivo: '', detalle: '', todos: false })} className="text-[13px] font-bold underline self-center py-1" style={{ color: GRIS }}>Pedir sacar del rutero</button>}
                          </div>
                        )}
                      </div>
                    )
                  }
  const campo = 'w-full border-2 rounded-xl px-3 min-h-[48px] text-base bg-white focus:outline-none focus:border-[#1C1B19]'
  const ic = (d) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
  const esPdV = vendedor?.rutas?.tipo === 'punto_venta'
  const itemNav = (activo) => `flex flex-col items-center justify-center gap-0.5 min-h-[58px] text-xs font-bold ${activo ? 'text-brand' : ''}`

  return (
    <div className="min-h-screen pb-28" style={{ background: FONDO, color: TINTA }}>
      <header className="bg-white border-b" style={{ borderColor: LINEA }}>
        <div className="max-w-md mx-auto px-4 h-14 flex items-center justify-between">
          <Image src="/maissypos-logo.png" width={118} height={44} alt="MaissyPOS" priority style={{ width: '118px', height: 'auto' }} />
          <button onClick={salir} className="text-sm font-bold px-3 min-h-[40px] rounded-xl" style={{ background: FONDO }}>Salir</button>
        </div>
      </header>

      {!datos ? <p className="text-center py-16" style={{ color: GRIS }}>Cargando...</p>
        : datos.sinRuta ? (
          <div className="max-w-md mx-auto px-4 pt-6">
            <div className="bg-white rounded-2xl p-6 text-center">
              <p className="font-bold">Tu usuario no está ligado a una ruta.</p>
              <p className="text-sm mt-1" style={{ color: GRIS }}>Pídele al administrador que te asigne tu vendedor y tu ruta.</p>
            </div>
          </div>
        ) : vista === 'inicio' ? (
          <>
            <div className="bg-brand text-white">
              <div className="max-w-md mx-auto px-5 pt-5 pb-14 flex items-center gap-3">
                <div className="w-[52px] h-[52px] rounded-full flex items-center justify-center font-extrabold text-xl shrink-0" style={{ ...titulo, background: '#F2B21B', color: TINTA }}>{iniciales(usuario.nombre)}</div>
                <div className="min-w-0">
                  <p className="font-extrabold text-[22px] leading-tight truncate" style={titulo}>{usuario.nombre}</p>
                  <p className="text-sm opacity-90 truncate">{vendedor?.rutas?.nombre} · {fechaCorta}</p>
                </div>
              </div>
            </div>
            <div className="max-w-md mx-auto px-4 -mt-10 flex flex-col gap-3">
              <div className="bg-white rounded-[20px] p-[18px] flex flex-col gap-2.5" style={{ boxShadow: '0 6px 18px rgba(28,27,25,.08)' }}>
                <span className="text-[13px] font-bold uppercase tracking-wider" style={{ color: GRIS }}>Venta de {new Date().toLocaleDateString('es-CO', { month: 'long' })}</span>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-extrabold text-[34px] tracking-tight tabular-nums" style={titulo}>{fmt(datos.venta)}</span>
                  {datos.meta > 0 && <span className="text-sm" style={{ color: GRIS }}>de {fmt(datos.meta)}</span>}
                </div>
                {datos.meta > 0 ? (
                  <>
                    <div className="h-3 rounded-full overflow-hidden" style={{ background: '#EFEDE6' }}><div className="h-full rounded-full" style={{ width: `${Math.min(100, datos.venta / datos.meta * 100)}%`, background: '#F2B21B' }} /></div>
                    <span className="text-sm font-bold" style={{ color: '#2E5E3A' }}>{datos.venta >= datos.meta ? '¡Cumpliste la meta!' : `Te faltan ${fmt(datos.meta - datos.venta)}`}</span>
                  </>
                ) : <span className="text-sm" style={{ color: GRIS }}>Este mes todavía no tiene meta</span>}
              </div>

              {esPdV ? <PuntoVenta vendedor={vendedor} usuario={usuario} carro={carro} onCerrar={() => setVista('cerrar')} /> : (
              <div className="grid grid-cols-2 gap-3">
                <button onClick={() => { cambiarDia(diaDeHoy()); setVista('rutero') }} className="bg-white rounded-2xl p-3.5 flex flex-col gap-1 text-left">
                  <span className="text-[13px] font-bold" style={{ color: GRIS }}>Rutero del {nombreHoy}</span>
                  <span className="font-extrabold text-[28px] tabular-nums" style={titulo}>{dia === diaDeHoy() ? rutero.length : '—'}</span>
                  <span className="text-[13px]" style={{ color: GRIS }}>clientes · {Object.keys(visitas).length} visitados</span>
                </button>
                <div className="bg-white rounded-2xl p-3.5 flex flex-col gap-1">
                  <span className="text-[13px] font-bold" style={{ color: GRIS }}>Cobrar hoy</span>
                  <span className="font-extrabold text-[28px] tabular-nums text-brand" style={titulo}>{fmt(datos.cobrarHoy.reduce((s, f) => s + (f.saldo || 0), 0))}</span>
                  <span className="text-[13px]" style={{ color: GRIS }}>{datos.cobrarHoy.length} créditos · {datos.cobrarHoy.filter(f => f.fecha_pago < hoy).length} vencidos</span>
                </div>
              </div>
              )}

              <TarjetaRecordatorios pendientes={recordatorios.pendientes} hechosHoy={recordatorios.hechosHoy}
                onNuevo={() => setNuevoRec({})} onHecho={(r) => recordatorioHecho(r)} onDeshacer={(r) => recordatorioHecho(r, false)} />

              <div className="bg-white rounded-2xl p-3.5 flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: '#FFF4CC' }} aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={TINTA} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold truncate">{datos.vehiculo ? [datos.vehiculo.placa, datos.vehiculo.marca, datos.vehiculo.modelo].filter(Boolean).join(' · ') : 'Sin vehículo asignado'}</p>
                    {datos.vehiculo && <p className="text-[13px]" style={{ color: GRIS }}>{datos.preopHoy ? `Preoperacional listo · ${Number(datos.preopHoy.km).toLocaleString('es-CO')} km${datos.preopHoy.novedades ? ` · ${datos.preopHoy.novedades} ${datos.preopHoy.novedades === 1 ? 'novedad' : 'novedades'}` : ''}` : `${Number(datos.vehiculo.kilometraje_actual || 0).toLocaleString('es-CO')} km`}</p>}
                  </div>
                </div>
                {datos.vehiculo && !datos.preopHoy && <button onClick={() => setVista('preop')} className="min-h-[50px] rounded-xl text-white font-bold text-[16px]" style={{ background: TINTA }}>Hacer preoperacional antes de salir</button>}
                {datos.vehiculo && datos.preopHoy && <button onClick={() => setVista('tanqueo')} className="min-h-[46px] rounded-xl font-bold text-[15px]" style={{ background: FONDO }}>Registrar tanqueo</button>}
              </div>

              {carro.despachoId && (
                <button onClick={() => { setVista('dia'); window.scrollTo(0, 0) }} className="bg-white rounded-2xl p-3.5 flex items-center gap-3 text-left">
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold text-[16px]" style={titulo}>Recaudos del día</div>
                    <div className="text-[13px]" style={{ color: GRIS }}>Transferencias, créditos, abonos, gastos y efectivo esperado</div>
                  </div>
                  <span className="text-[13px] font-bold shrink-0 text-brand">Ver</span>
                </button>
              )}

              {ventasHoy.length > 0 && (
                <div className="bg-white rounded-2xl p-3.5 flex flex-col gap-1">
                  <div className="flex justify-between items-baseline gap-2">
                    <span className="text-[13px] font-bold" style={{ color: GRIS }}>Ventas de hoy · {ventasHoy.length}</span>
                    <b className="tabular-nums">{fmt(ventasHoy.reduce((s, v) => s + Number(v.total || 0), 0))}</b>
                  </div>
                  {[...ventasHoy].reverse().slice(0, verVentas ? 100 : 4).map(v => (
                    <button key={v.id} onClick={() => verFactura({ id: v.cliente_id, nombre: v.nombre_cliente }, v)} className="flex items-center gap-2 py-2 text-left text-sm" style={{ borderTop: `1px solid ${LINEA}` }}>
                      <span className="tabular-nums shrink-0" style={{ color: GRIS }}>{v.created_at ? new Date(v.created_at).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }) : ''}</span>
                      <span className="flex-1 min-w-0 truncate">{v.nombre_cliente || 'Venta en la calle'}{Number(v.valor_domicilio) > 0 ? ' · domicilio' : ''}</span>
                      <b className="tabular-nums">{fmt(v.total)}</b>
                      <span className="text-[13px] font-bold shrink-0 text-brand">Ver</span>
                    </button>
                  ))}
                  {ventasHoy.length > 4 && <button onClick={() => setVerVentas(!verVentas)} className="text-[13px] font-bold pt-1 text-left" style={{ color: GRIS }}>{verVentas ? 'Ver menos' : `Ver las ${ventasHoy.length}`}</button>}
                </div>
              )}

              {(datos.docsConductor || []).filter(d => d.tono !== 'verde').map((d, i) => (
                <div key={'doc' + i} className="rounded-2xl p-3.5 text-sm" style={{ background: d.tono === 'rojo' ? '#FBE9E9' : '#FFF4CC', color: d.tono === 'rojo' ? '#C41230' : '#8A5A00' }}><b style={{ color: TINTA }}>{d.nombre}:</b> {d.texto}.</div>
              ))}

              {porConfirmar.length > 0 && (
                <div className="rounded-2xl p-3.5 flex flex-col gap-2" style={{ background: '#FFF4CC' }}>
                  <span className="text-[14px] font-bold" style={{ color: '#8A5A00' }}>Confirma esta mercancía</span>
                  {porConfirmar.map(t => (
                    <div key={t.id} className="bg-white rounded-xl p-3 flex flex-col gap-2">
                      <p className="text-[14px]">{t.yoEnvie ? `${t.otro?.nombre || 'Otro vendedor'} dice que le pasaste` : `${t.otro?.nombre || 'Otro vendedor'} dice que te pasó`} <b>{t.cantidad} {t.producto}</b>.</p>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => confirmarMercancia(t, false)} className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: FONDO }}>No es cierto</button>
                        <button onClick={() => confirmarMercancia(t, true)} className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: '#E6F0E8', color: '#2E5E3A' }}>Sí, es cierto</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(datos.porLiquidar.length > 0 || datos.cobrarHoy.length > 0) && (
                <div className="bg-white rounded-2xl p-3.5 flex flex-col gap-2">
                  <span className="text-[13px] font-bold" style={{ color: GRIS }}>Avisos</span>
                  {datos.porLiquidar.map(d => (
                    <button key={d.id} onClick={() => setVista('cerrar')} className="flex gap-2 items-start text-sm text-left">
                      <span className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ background: TINTA }} />
                      <span>{d.estado === 'por_aprobar' ? <>Liquidación del {d.fecha} enviada · <b>esperando aprobación</b></> : <>Despacho del {d.fecha} por liquidar · <b className="text-brand">cerrar</b></>}</span>
                    </button>
                  ))}
                  {datos.cobrarHoy.slice(0, 6).map((f, i) => (
                    <div key={i} className="flex gap-2 items-start text-sm">
                      <span className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ background: f.fecha_pago < hoy ? '#C41230' : '#F2B21B' }} />
                      <span className="flex-1 min-w-0">Cobrar a {f.nombre_cliente}{f.fecha_pago < hoy ? ' · vencido' : ''}</span>
                      <b className="tabular-nums">{fmt(f.saldo)}</b>
                    </div>
                  ))}
                  {datos.cobrarHoy.length > 6 && <span className="text-[13px]" style={{ color: GRIS }}>y {datos.cobrarHoy.length - 6} más · la ruta debe {fmt(datos.carteraTotal)} en total</span>}
                </div>
              )}

              {esPdV ? <button onClick={() => { cambiarDia(diaDeHoy()); setVista('rutero') }} className="min-h-[52px] rounded-2xl font-bold text-[16px] bg-white">
                Puntos del {nombreHoy} · {dia === diaDeHoy() ? rutero.length : '—'}
              </button> : <button onClick={() => { cambiarDia(diaDeHoy()); setVista('rutero') }} className="min-h-[56px] rounded-2xl text-white font-bold text-[17px] bg-brand">
                Empezar ruta del {nombreHoy}
              </button>}
            </div>
          </>
        ) : vista === 'venta' && clienteVenta ? (
          <Vender cliente={clienteVenta} carro={carro} vendedor={vendedor} usuario={usuario} debe={clienteVenta.id ? pendienteDe(clienteVenta) : 0} creditos={clienteVenta.id ? creditosDe(clienteVenta) : []}
            onCobrarCartera={(valor, forma, ventaId, venta) => registrarAbono({ c: clienteVenta, valor, forma, ventaId, venta: venta && { id: ventaId, ...venta } })} precios={preciosCliente[clienteVenta.id]}
            inicial={domEnVenta ? Object.fromEntries((domEnVenta.domicilios_detalle || []).map(x => [x.sku, x.cantidad])) : null}
            pagoInicial={domEnVenta?.forma_pago}
            valorDomicilio={domEnVenta ? Number(domEnVenta.valor_domicilio) || 0 : 0}
            onVolver={() => { setDomEnVenta(null); setVista('rutero') }} onVendido={alVender} />
        ) : vista === 'ticket' && ticket ? (
          <Ticket ticket={ticket} cliente={clienteVenta || {}} reabierta={ticketReabierto}
            onSiguiente={ticketReabierto ? () => { setTicket(null); setVista('rutero') } : siguienteCliente}
            onAnular={() => {
              // Si era un domicilio, vuelve a pendientes para entregarlo de nuevo con lo que sí dejó.
              const id = ticket.id
              supabase.from('domicilios').update({ estado: 'pendiente', venta_id: null, resuelto_at: null }).eq('venta_id', id).eq('empresa_id', getEmpresaId()).then(() => cargarDomicilios(vendedor.ruta_id))
              setVentasHoy(l => l.filter(v => v.id !== id))
              cargarCarro(vendedor); cargarVisitas(vendedor.ruta_id); setTicket(null); setVista('rutero')
            }} />
        ) : vista === 'preop' && datos.vehiculo ? (
          <Preoperacional vehiculo={datos.vehiculo} vendedor={vendedor} usuario={usuario} ultimoKm={Number(datos.vehiculo.kilometraje_actual) || 0} documentos={datos.docsConductor || []}
            onVolver={() => setVista('inicio')} onListo={() => { setVista('inicio'); cargar(usuario) }} />
        ) : vista === 'tanqueo' && datos.vehiculo ? (
          <Tanqueo vehiculo={datos.vehiculo} vendedor={vendedor} usuario={usuario} despachoId={carro.despachoId} ultimoKm={Number(datos.vehiculo.kilometraje_actual) || 0}
            onVolver={() => setVista('inicio')} onListo={() => { setVista('inicio'); cargar(usuario) }} />
        ) : vista === 'dia' ? (
          <MiDia despachoId={carro.despachoId} vendedor={vendedor} usuario={usuario} onVolver={() => setVista('inicio')} />
        ) : vista === 'cerrar' ? (
          <Cerrar usuario={usuario} vendedor={vendedor} onVolver={() => setVista('inicio')} onEnviado={() => { cargar(usuario) }} />
        ) : vista === 'rutero' ? (
          <>
            <div className="bg-white border-b sticky top-0 z-10" style={{ borderColor: LINEA }}>
              <div className="max-w-md mx-auto px-4 pt-4 pb-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-extrabold text-2xl" style={titulo}>Rutero · {nombreDia.toLowerCase()}</p>
                    <p className="text-sm truncate" style={{ color: GRIS }}>{vendedor?.rutas?.nombre} · {rutero.length} clientes</p>
                  </div>
                  {!orden && (
                    <div className="flex gap-2 shrink-0">
                      <button onClick={() => { setOrden(rutero); setAbierto(null); setBuscar('') }} disabled={rutero.length < 2} className="min-h-[44px] px-3 rounded-xl font-bold text-sm disabled:opacity-40" style={{ background: FONDO }}>Organizar</button>
                      <button onClick={() => abrirNuevo(rutero.length + 1)} className="min-h-[44px] px-3 rounded-xl font-bold text-sm" style={{ background: '#FFF4CC', color: TINTA }}>+ Cliente</button>
                    </div>
                  )}
                </div>
                {esHoy && rutero.length > 0 && !orden && (
                  <div className="flex items-center gap-2.5">
                    <div className="flex-1 h-2.5 rounded-full overflow-hidden" style={{ background: '#EFEDE6' }}><div className="h-full" style={{ width: `${visitadosHoy / rutero.length * 100}%`, background: '#2E5E3A' }} /></div>
                    <span className="text-[13px] font-bold tabular-nums" style={{ color: '#2E5E3A' }}>{visitadosHoy} de {rutero.length}</span>
                  </div>
                )}
                <div className="flex gap-1.5 overflow-x-auto">
                  {DIAS.map(d => (
                    <button key={d.n} onClick={() => cambiarDia(d.n)} className="shrink-0 px-3 min-h-[40px] rounded-xl text-sm font-bold"
                      style={d.n === dia ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { background: FONDO }}>{d.corto}</button>
                  ))}
                </div>
                {!orden && (
                  <div className="flex gap-1 rounded-full p-1" style={{ background: FONDO }} role="group" aria-label="Ver el rutero como">
                    {[[false, 'Lista'], [true, 'Mapa']].map(([v, t]) => (
                      <button key={t} type="button" aria-pressed={verMapa === v} onClick={() => setVerMapa(v)} className="flex-1 min-h-[38px] rounded-full text-sm font-bold"
                        style={verMapa === v ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { color: GRIS }}>{t}</button>
                    ))}
                  </div>
                )}
                {!orden && !verMapa && (
                  <input type="search" value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar cliente, apto, edificio o barrio" aria-label="Buscar cliente" className={campo} style={{ borderColor: LINEA }} />
                )}
              </div>
            </div>

            <div className="max-w-md mx-auto px-3 pt-3 flex flex-col gap-2">
              {orden ? (
                <>
                  <p className="text-sm px-1" style={{ color: GRIS }}>Sube o baja cada cliente con las flechas, o escríbele el puesto. Al terminar, seleccione <b>Guardar orden</b>.</p>
                  {orden.map((f, i) => (
                    <div key={f.id} className="bg-white rounded-2xl p-2.5 flex items-center gap-2">
                      <input type="number" inputMode="numeric" defaultValue={i + 1} key={`${f.id}-${i}`} aria-label={`Puesto de ${f.clientes?.nombre}`}
                        onFocus={e => e.target.select()}
                        onBlur={e => { const a = Number(e.target.value) - 1; if (!isNaN(a)) mover(i, Math.min(Math.max(0, a), orden.length - 1)) }}
                        onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                        className="w-14 min-h-[44px] text-center font-extrabold rounded-xl border-2 tabular-nums" style={{ ...titulo, borderColor: LINEA }} />
                      <div className="flex-1 min-w-0">
                        <p className="font-bold leading-snug">{f.clientes?.nombre}</p>
                        <p className="text-[13px] leading-snug" style={{ color: GRIS }}>{lineaDireccion(f.clientes || {})}</p>
                      </div>
                      <div className="flex flex-col gap-1 shrink-0">
                        <button onClick={() => mover(i, i - 1)} disabled={i === 0} aria-label="Subir" className="w-11 h-9 rounded-lg font-bold disabled:opacity-30" style={{ background: FONDO }}>↑</button>
                        <button onClick={() => mover(i, i + 1)} disabled={i === orden.length - 1} aria-label="Bajar" className="w-11 h-9 rounded-lg font-bold disabled:opacity-30" style={{ background: FONDO }}>↓</button>
                      </div>
                    </div>
                  ))}
                  <div className="sticky bottom-20 grid grid-cols-2 gap-2 pt-2">
                    <button onClick={() => setOrden(null)} className="min-h-[52px] rounded-2xl font-bold bg-white border-2" style={{ borderColor: LINEA }}>Cancelar</button>
                    <button onClick={guardarOrden} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold text-white bg-brand disabled:opacity-50">{guardando ? 'Guardando...' : 'Guardar orden'}</button>
                  </div>
                </>
              ) : (
                <>
                  {verMapa ? <MapaDia paradas={paradasDia} visitas={visitas} esHoy={esHoy} rutaId={vendedor.ruta_id} onAbrir={abrirDesdeMapa} /> : <>
                  {rutero.length === 0 && <p className="text-center py-10" style={{ color: GRIS }}>Este día no tiene clientes todavía. Agrégalos con <b>+ Cliente</b> a medida que haces el recorrido.</p>}
                  {q && visibles.length === 0 && deOtrosDias.length === 0 && <p className="text-center py-6" style={{ color: GRIS }}>Nadie coincide con “{buscar}”.</p>}
                  {filasReprog.length > 0 && <p className="text-[13px] font-bold px-1" style={{ color: '#8A5A00' }}>Reprogramados para este día · van de primero</p>}
                  {filasReprog.map(f => tarjeta(f))}
                  {paradasDia.map(p => {
                    if (p.tipo === 'punto') return tarjetaPunto(p)
                    if (p.tipo !== 'edificio') return tarjeta(p.fila)
                    const e = p.edificio
                    const abiertoE = !!q || edifAbierto === e.id
                    const visitados = esHoy ? p.filas.filter(f => visitas[f.cliente_id]).length : 0
                    const compraron = esHoy ? p.filas.filter(f => visitas[f.cliente_id]?.resultado === 'compro').length : 0
                    const dado = obsequiosDados.has(e.id)
                    const enCarro = e.obsequio_sku ? carro.productos.find(x => x.sku === e.obsequio_sku) : null
                    return (
                      <div key={p.clave} id={`parada-${p.filas[0].id}`} className="bg-white rounded-2xl" style={abiertoE ? { outline: `2px solid ${TINTA}` } : esHoy && visitados === p.filas.length ? { opacity: 0.72 } : undefined}>
                        <button onClick={() => setEdifAbierto(abiertoE && !q ? null : e.id)} aria-expanded={abiertoE} className="w-full text-left p-3 flex gap-2.5">
                          <span className="w-7 shrink-0 text-right font-extrabold text-lg tabular-nums" style={{ ...titulo, color: abiertoE ? TINTA : GRIS }}>{p.filas[0].orden}</span>
                          <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                            <span className="font-bold leading-snug">{e.nombre}</span>
                            <span className="text-[13px] leading-snug" style={{ color: GRIS }}>{[e.direccion, `${p.filas.length} ${p.filas.length === 1 ? 'apto' : 'aptos'}`, esHoy && compraron ? `${compraron} compraron` : null].filter(Boolean).join(' · ')}</span>
                            {e.obsequio_sku && !dado && esHoy && <span className="text-[13px] font-bold leading-snug" style={{ color: '#2E5E3A' }}>Obsequio al portero</span>}
                            {e.notas && !abiertoE && <span className="text-[13px] leading-snug" style={{ color: '#8A5A00' }}>{e.notas}</span>}
                          </span>
                          {esHoy && <span className="self-center shrink-0 text-xs font-bold px-2.5 py-1.5 rounded-full tabular-nums" style={{ background: visitados === p.filas.length ? '#E6F0E8' : FONDO, color: visitados === p.filas.length ? '#2E5E3A' : GRIS }}>{visitados} de {p.filas.length}</span>}
                        </button>
                        {abiertoE && (
                          <div className="px-3 pb-3 flex flex-col gap-2">
                            {e.obsequio_sku && esHoy && (
                              <div className="rounded-xl px-3 py-2.5 flex items-center gap-2.5" style={{ background: '#E6F0E8', color: '#2E5E3A' }}>
                                <span className="flex-1 min-w-0 text-sm leading-snug"><b>{dado ? 'Obsequio entregado' : 'Obsequio al portero'}</b><br />{Number(e.obsequio_cantidad).toLocaleString('es-CO')} {enCarro?.nombre || e.obsequio_sku}{e.portero_nombre ? ` · ${e.portero_nombre}` : ''} · {FRECUENCIA_OBSEQUIO[e.obsequio_frecuencia]?.toLowerCase()}</span>
                                {!dado && (enCarro && enCarro.quedan >= Number(e.obsequio_cantidad)
                                  ? <button onClick={() => entregarObsequio(e)} disabled={guardando} className="min-h-[40px] px-3.5 rounded-xl font-bold text-sm bg-white disabled:opacity-50" style={{ color: '#2E5E3A' }}>Entregado</button>
                                  : <span className="text-xs font-bold">No lo llevas en el carro</span>)}
                              </div>
                            )}
                            {e.notas && <p className="text-[13px] px-1" style={{ color: '#8A5A00' }}>{e.notas}</p>}
                            {(() => { const g = porTorre(p.filas); return g.map(([t, fs]) => <div key={t || '-'} className="flex flex-col gap-2">
                              {g.length > 1 && <p className="text-[13px] font-extrabold uppercase tracking-wider px-1 pt-1" style={{ color: GRIS }}>{nombreTorre(t)} · {fs.length}</p>}
                              {fs.map(f => tarjeta(f, true))}</div>) })()}
                            <button onClick={() => setFicha({ puesto: (p.filas[p.filas.length - 1].orden || rutero.length) + 1, campos: { ...VACIO, edificio: e.nombre, direccion: e.direccion || '', barrio: e.barrio || '' } })}
                              className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: FONDO }}>+ Apto nuevo en {e.nombre}</button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {deOtrosDias.length > 0 && (
                    <>
                      <p className="text-[13px] font-bold px-1 pt-2" style={{ color: GRIS }}>De la ruta, otros días</p>
                      {deOtrosDias.map(c => {
                        // Un cliente de otro día puede venir solo a pagar: el abono
                        // se registra aquí sin necesidad de venderle.
                        const pendiente = pendienteDe(c)
                        return (
                          <div key={c.id} className="bg-white rounded-2xl p-3 flex flex-col gap-2">
                            <div className="flex items-center gap-3">
                              <div className="flex-1 min-w-0">
                                <p className="font-bold leading-snug">{c.nombre}</p>
                                <p className="text-[13px] leading-snug" style={{ color: GRIS }}>{lineaDireccion(c)}</p>
                                {pendiente > 0 && <span className="inline-block mt-1 text-[12px] font-bold px-2 py-0.5 rounded-full tabular-nums" style={{ background: '#FBE9E9', color: '#C41230' }}>Cartera {fmt(pendiente)}</span>}
                              </div>
                              <button onClick={() => abrirVenta(c)} className="min-h-[44px] px-4 rounded-xl font-bold text-sm text-white bg-brand shrink-0">Vender</button>
                            </div>
                            {pendiente > 0 && <button onClick={() => setAbono({ c, valor: '', forma: 'efectivo', foto: null, error: '' })} className="min-h-[44px] rounded-xl font-bold text-sm" style={{ background: '#FFF4CC' }}>Registrar abono</button>}
                          </div>
                        )
                      })}
                    </>
                  )}
                  </>}
                </>
              )}
            </div>
          </>
        ) : (
          <div className="max-w-md mx-auto px-4 pt-4">
            <div className="bg-white rounded-2xl p-4 flex flex-col gap-3">
              <p className="font-extrabold text-2xl" style={titulo}>Mi cuenta</p>
              <p className="text-sm" style={{ color: GRIS }}>{usuario.nombre} · usuario <b>{usuario.usuario}</b> · {vendedor?.rutas?.nombre}</p>
              <p className="font-bold mt-2">Cambiar contraseña</p>
              <input type="password" value={clave.nueva} onChange={e => setClave({ ...clave, nueva: e.target.value, msg: '' })} placeholder="Nueva contraseña" aria-label="Nueva contraseña" className={campo} style={{ borderColor: LINEA }} />
              <input type="password" value={clave.repetir} onChange={e => setClave({ ...clave, repetir: e.target.value, msg: '' })} placeholder="Repítela" aria-label="Repetir contraseña" className={campo} style={{ borderColor: LINEA }} />
              {clave.msg && <p className="text-sm font-bold">{clave.msg}</p>}
              <button onClick={cambiarClave} className="min-h-[52px] rounded-2xl text-white font-bold bg-brand">Guardar contraseña</button>
            </div>
          </div>
        )}

      {abono && (
        <div className="fixed inset-0 z-30 flex items-end sm:items-center justify-center" style={{ background: 'rgba(28,27,25,.45)' }} onClick={() => !guardando && setAbono(null)}>
          <div role="dialog" aria-modal="true" aria-label="Registrar abono" onClick={e => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
            <div>
              <p className="font-extrabold text-xl" style={titulo}>Registrar abono</p>
              <p className="text-sm" style={{ color: GRIS }}>{abono.c.nombre} · debe {fmt(deudaDe(abono.c) - creditosDe(abono.c).reduce((s, x) => s + (abonosHoy[x.id] || 0), 0))}. Se abona primero el crédito más antiguo.</p>
            </div>
            <div className="flex gap-2">
              <InputDinero autoFocus value={abono.valor} onChange={e => setAbono({ ...abono, valor: e.target.value, error: '' })} placeholder="¿Cuánto pagó?" aria-label="Valor del abono"
                className={campo + ' flex-1 font-bold text-center text-lg'} style={{ borderColor: LINEA }} />
              <button type="button" onClick={() => setAbono({ ...abono, valor: String(deudaDe(abono.c) - creditosDe(abono.c).reduce((s, x) => s + (abonosHoy[x.id] || 0), 0)), error: '' })} className="px-4 rounded-xl font-bold" style={{ background: FONDO }}>Todo</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {[['efectivo', 'Efectivo'], ['transferencia', 'Transferencia']].map(([id, t]) => (
                <button key={id} type="button" onClick={() => setAbono({ ...abono, forma: id })} aria-pressed={abono.forma === id}
                  className="min-h-[48px] rounded-xl font-bold text-sm" style={abono.forma === id ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { background: FONDO }}>{t}</button>
              ))}
            </div>
            {abono.forma === 'transferencia' && (
              <label className="min-h-[48px] rounded-xl font-bold text-sm flex items-center justify-center cursor-pointer" style={abono.foto ? { background: '#E6F0E8', color: '#2E5E3A' } : { background: FONDO }}>
                {abono.subiendo ? 'Subiendo…' : abono.foto ? 'Foto del comprobante cargada' : 'Foto del comprobante (opcional)'}
                <input type="file" accept="image/*" className="hidden" onChange={e => { fotoAbono(e.target.files?.[0]); e.target.value = '' }} />
              </label>
            )}
            {abono.error && <p className="text-sm" style={{ color: '#C41230' }}>{abono.error}</p>}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button onClick={() => setAbono(null)} className="min-h-[52px] rounded-2xl font-bold border-2" style={{ borderColor: LINEA }}>Cancelar</button>
              <button onClick={guardarAbono} disabled={guardando || abono.subiendo} className="min-h-[52px] rounded-2xl font-bold text-white bg-brand disabled:opacity-50">{guardando ? 'Guardando...' : 'Anotar abono'}</button>
            </div>
            <p className="text-[12.5px] text-center" style={{ color: GRIS }}>Llega solo a tu cierre del día. La deuda baja cuando aprueben tu liquidación.</p>
          </div>
        </div>
      )}

      {nuevoRec && vendedor && (
        <NuevoRecordatorio inicial={nuevoRec} clientes={todos} vendedor={vendedor} usuario={usuario}
          onCerrar={() => setNuevoRec(null)} onGuardado={() => { setNuevoRec(null); recargarRecordatorios() }} />
      )}

      {reprogramar && (
        <div className="fixed inset-0 z-30 flex items-end sm:items-center justify-center" style={{ background: 'rgba(28,27,25,.45)' }} onClick={() => !guardando && setReprogramar(null)}>
          <div role="dialog" aria-modal="true" aria-label="Reprogramar visita" onClick={e => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
            <div>
              <p className="font-extrabold text-xl" style={titulo}>Reprogramar visita</p>
              <p className="text-sm" style={{ color: GRIS }}>{reprogramar.c.nombre} · ese día te sale de primero en el rutero.</p>
            </div>
            <fieldset className="grid grid-cols-3 gap-2">
              <legend className="text-[13px] font-bold mb-1.5" style={{ color: GRIS }}>¿Para qué día?</legend>
              {proximosDias().map((f, i) => (
                <button key={f} type="button" onClick={() => setReprogramar({ ...reprogramar, fecha: f })} aria-pressed={reprogramar.fecha === f}
                  className="min-h-[52px] rounded-xl font-bold text-sm leading-tight" style={reprogramar.fecha === f ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { background: FONDO }}>
                  {i === 0 ? 'Mañana' : fechaCortaDe(f).split(' ')[0]}<br /><span className="font-normal text-xs">{fechaCortaDe(f)}</span>
                </button>
              ))}
            </fieldset>
            <input value={reprogramar.nota} onChange={e => setReprogramar({ ...reprogramar, nota: e.target.value })} placeholder="Nota (pasar después de las 3, etc.)" aria-label="Nota" className={campo} style={{ borderColor: LINEA }} />
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button onClick={() => setReprogramar(null)} className="min-h-[52px] rounded-2xl font-bold border-2" style={{ borderColor: LINEA }}>Cancelar</button>
              <button onClick={guardarReprogramar} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold text-white disabled:opacity-50 bg-brand">{guardando ? 'Guardando...' : 'Reprogramar'}</button>
            </div>
          </div>
        </div>
      )}

      {sacar && (
        <div className="fixed inset-0 z-30 flex items-end sm:items-center justify-center" style={{ background: 'rgba(28,27,25,.45)' }} onClick={() => !guardando && setSacar(null)}>
          <div role="dialog" aria-modal="true" aria-label="Pedir sacar del rutero" onClick={e => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
            <div>
              <p className="font-extrabold text-xl" style={titulo}>Pedir sacar del rutero</p>
              <p className="text-sm" style={{ color: GRIS }}>{sacar.c.nombre} · lo revisa el admin antes de sacarlo.</p>
            </div>
            <fieldset className="grid grid-cols-2 gap-2">
              <legend className="text-[13px] font-bold mb-1.5" style={{ color: GRIS }}>¿Por qué?</legend>
              {['Se mudó', 'Ya no compra', 'No quiere que pasen', 'Otro'].map(m => (
                <button key={m} type="button" onClick={() => setSacar({ ...sacar, motivo: m })} aria-pressed={sacar.motivo === m}
                  className="min-h-[48px] rounded-xl font-bold text-sm" style={sacar.motivo === m ? { background: '#fff', color: TINTA, boxShadow: `inset 0 0 0 2px ${TINTA}` } : { background: FONDO }}>{m}</button>
              ))}
            </fieldset>
            <input value={sacar.detalle} onChange={e => setSacar({ ...sacar, detalle: e.target.value })} placeholder="Detalle (opcional)" aria-label="Detalle" className={campo} style={{ borderColor: LINEA }} />
            <div className="grid grid-cols-2 gap-2">
              {[[false, `Solo del ${nombreDia.toLowerCase()}`], [true, 'De todos los días']].map(([v, t]) => (
                <button key={t} type="button" onClick={() => setSacar({ ...sacar, todos: v })} aria-pressed={sacar.todos === v}
                  className="min-h-[44px] rounded-xl font-bold text-sm border-2" style={{ borderColor: sacar.todos === v ? TINTA : LINEA }}>{t}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button onClick={() => setSacar(null)} className="min-h-[52px] rounded-2xl font-bold border-2" style={{ borderColor: LINEA }}>Cancelar</button>
              <button onClick={pedirSacar} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold text-white bg-brand disabled:opacity-50">{guardando ? 'Enviando...' : 'Enviar al admin'}</button>
            </div>
          </div>
        </div>
      )}

      {ficha && (
        <div className="fixed inset-0 z-30 flex items-end sm:items-center justify-center" style={{ background: 'rgba(28,27,25,.45)' }} onClick={() => !guardando && setFicha(null)}>
          <div role="dialog" aria-modal="true" aria-label={ficha.id ? 'Editar cliente' : 'Cliente nuevo'} onClick={e => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-2.5 max-h-[92vh] overflow-y-auto" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
            <div className="flex items-center justify-between gap-2">
              <p className="font-extrabold text-xl" style={titulo}>{ficha.id ? 'Editar cliente' : 'Cliente nuevo'}</p>
              {!ficha.id && (
                <label className="flex items-center gap-2 text-sm font-bold" style={{ color: GRIS }}>Puesto #
                  <input type="number" inputMode="numeric" value={ficha.puesto} onChange={e => setFicha({ ...ficha, puesto: e.target.value })} onFocus={e => e.target.select()}
                    className="w-16 min-h-[44px] text-center rounded-xl border-2 font-extrabold" style={{ ...titulo, borderColor: LINEA, color: TINTA }} />
                </label>
              )}
            </div>
            {!ficha.id && <p className="text-[13px] -mt-1" style={{ color: GRIS }}>Queda el {nombreDia.toLowerCase()} en ese puesto; los de ahí para abajo bajan uno.</p>}
            {[['nombre', 'Nombre (si lo sabes)'], ['edificio', 'Edificio o negocio']].map(([k, t]) => (
              <input key={k} value={ficha.campos[k]} onChange={e => setFicha({ ...ficha, campos: { ...ficha.campos, [k]: e.target.value } })} placeholder={t} aria-label={t} className={campo} style={{ borderColor: LINEA }} />
            ))}
            <div className="grid grid-cols-2 gap-2">
              {[['direccion', 'Dirección'], ['torre', 'Torre (si tiene)'], ['apto', 'Apto / piso'], ['barrio', 'Barrio'], ['telefono', 'Teléfono']].map(([k, t]) => (
                <input key={k} value={ficha.campos[k]} onChange={e => setFicha({ ...ficha, campos: { ...ficha.campos, [k]: e.target.value } })} placeholder={t} aria-label={t}
                  inputMode={k === 'telefono' ? 'tel' : undefined} className={campo} style={{ borderColor: LINEA }} />
              ))}
            </div>
            <input value={ficha.campos.notas} onChange={e => setFicha({ ...ficha, campos: { ...ficha.campos, notas: e.target.value } })} placeholder="Nota (timbrar al 401, compra los viernes...)" aria-label="Nota" className={campo} style={{ borderColor: LINEA }} />
            {ficha.repetido ? (() => {
              const r = ficha.repetido
              const yaHoy = r.dias.includes(dia)
              const nombresDias = r.dias.map(d => DIAS.find(x => x.n === d)?.nombre.toLowerCase()).filter(Boolean)
              return (
                <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: '#FFF4CC' }}>
                  <p className="text-[15px] leading-snug"><b>{r.c.nombre}</b> ya es cliente de la ruta{nombresDias.length ? ` (${nombresDias.join(', ')})` : ''}.{yaHoy ? ' Ya está en el rutero de este día.' : ' Si es el mismo, agrégalo a este día en vez de crearlo otra vez.'}</p>
                  {!yaHoy && <button onClick={agregarRepetidoAlDia} disabled={guardando} className="min-h-[50px] rounded-xl font-bold text-white disabled:opacity-50" style={{ background: TINTA }}>Es el mismo: agregarlo al {nombreDia.toLowerCase()}</button>}
                  <button onClick={() => guardarFicha(ficha.otro, true)} disabled={guardando} className="min-h-[46px] rounded-xl font-bold bg-white disabled:opacity-50">Es otro cliente: crearlo</button>
                  <button onClick={() => setFicha({ ...ficha, repetido: null })} className="text-[13px] font-bold underline py-1" style={{ color: GRIS }}>Volver a los datos</button>
                </div>
              )
            })() : (
            <div className="grid grid-cols-2 gap-2 pt-1">
              {ficha.id
                ? <button onClick={() => setFicha(null)} className="min-h-[52px] rounded-2xl font-bold border-2" style={{ borderColor: LINEA }}>Cancelar</button>
                : <button onClick={() => guardarFicha(true)} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold border-2 disabled:opacity-50" style={{ borderColor: LINEA }}>Guardar y otro</button>}
              <button onClick={() => guardarFicha(false)} disabled={guardando} className="min-h-[52px] rounded-2xl font-bold text-white bg-brand disabled:opacity-50">{guardando ? 'Guardando...' : 'Guardar'}</button>
            </div>
            )}
          </div>
        </div>
      )}

      {datos && !datos.sinRuta && (vista === 'inicio' || vista === 'rutero') && !orden && (
        <BurbujaDomicilios domicilios={domicilios} aviso={avisoDom} onCerrarAviso={() => setAvisoDom(null)}
          onEntregar={entregarDomicilio} onNoSePudo={domicilioNoSePudo} />
      )}

      {vista !== 'venta' && vista !== 'ticket' && <nav aria-label="Menú del vendedor" className="fixed bottom-0 inset-x-0 bg-white border-t z-20" style={{ borderColor: LINEA, paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
        <div className="max-w-md mx-auto grid grid-cols-5" style={{ color: GRIS }}>
          <button onClick={() => setVista('inicio')} className={itemNav(vista === 'inicio')}>{ic('M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z')}Inicio</button>
          <button onClick={() => setVista('rutero')} className={itemNav(vista === 'rutero')}>{ic('M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01')}{esPdV ? 'Puntos' : 'Rutero'}</button>
          <button onClick={() => abrirVenta({ id: null, nombre: 'Venta en la calle' })} className={itemNav(false)}>{ic('M6 6h15l-1.5 9h-12zM6 6L5 3H2M9 20h.01M18 20h.01')}Vender</button>
          <button onClick={() => setVista('cerrar')} className={itemNav(vista === 'cerrar')}>{ic('M3 7h18v10H3zM12 12h.01M7 7V5h10v2')}Cerrar</button>
          <button onClick={() => setVista('cuenta')} className={itemNav(vista === 'cuenta')}>{ic('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0')}Mi cuenta</button>
        </div>
      </nav>}
    </div>
  )
}
