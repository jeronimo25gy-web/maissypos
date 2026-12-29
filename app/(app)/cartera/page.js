'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useDestino, mostrarFila } from '@/lib/destino'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { puedeVerModulo } from '@/lib/permisos'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { detectorInterno } from '@/lib/inicio-datos'
import { invalidarPendientes } from '@/lib/pendientes'
import { enviarSeguro } from '@/lib/enviar-seguro'
import { PageHeader } from '@/components/ui'
import { COLORES } from '@/components/Graficas'
import TransferenciasPorVerificar from '@/components/TransferenciasPorVerificar'
import InputDinero from '@/components/InputDinero'
import Exportar from '@/components/Exportar'
import { abrirPdf } from '@/lib/exportar'
import Pagados from './Pagados'
import EntreEmpresas from './EntreEmpresas'
import CampoFecha from '@/components/CampoFecha'
import BuscarCliente from '@/components/BuscarCliente'
import { paginado } from '../../../lib/paginar'

// Cartera con la linea de Mi ruta: resumen (por cobrar, vencido, esta
// semana, antiguedad), filtros por ruta y estado, una tarjeta por cliente con
// sus creditos, abonos, estado de cuenta y recordatorio por WhatsApp. Lo que
// debe la otra empresa del grupo va aparte: es real, pero no se cobra en ruta.
const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
const fechaCorta = (f) => f ? new Date(f.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : '—'
const soloDigitos = (t) => (t || '').replace(/\D/g, '')
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5)
const input = 'w-full rounded-xl px-3 min-h-[44px] text-[15px] bg-white border outline-none focus:border-[#1C1B19]'
const RANGOS = ['0–7 días', '8–15 días', '16–30 días', 'Más de 30']

// Estado del cliente segun su credito mas atrasado.
const estadoDe = (items, hoy) => {
  const dias = items.map(f => f.fecha_pago ? diasEntre(hoy, f.fecha_pago) : 999)
  const peor = Math.min(...dias)
  if (peor < 0) return { orden: 0, texto: `Vencido hace ${plural(-peor, 'día', 'días')}`, color: C.rojo, fondo: C.rojoF, peor }
  if (peor === 0) return { orden: 1, texto: 'Vence hoy', color: C.ambar, fondo: C.ambarF, peor }
  if (peor <= 7) return { orden: 2, texto: `Vence en ${plural(peor, 'día', 'días')}`, color: C.ambar, fondo: C.ambarF, peor }
  if (items.some(f => !f.fecha_pago)) return { orden: 3, texto: 'Sin fecha de pago', color: C.gris, fondo: C.fondo, peor }
  return { orden: 3, texto: 'Al día', color: C.verde, fondo: C.verdeF, peor }
}

const agruparPorCliente = (lista, hoy) => {
  const grupos = {}
  lista.forEach(f => {
    // Ligado a un cliente: se agrupa por el cliente aunque el nombre del credito
    // se haya escrito distinto; si no, por el nombre escrito.
    // Sin cliente: mismo nombre sin importar mayúsculas, tildes ni espacios.
    const key = f.cliente_id ? 'c:' + f.cliente_id : String(f.nombre_cliente || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim() || 'Sin nombre'
    if (!grupos[key]) grupos[key] = { nombre: f.clientes?.nombre || f.nombre_cliente || 'Sin nombre', cliente: f.clientes, items: [] }
    grupos[key].items.push(f)
  })
  return Object.entries(grupos).map(([key, g]) => {
    const items = g.items.sort((a, b) => (a.fecha_pago || '9').localeCompare(b.fecha_pago || '9'))
    return { key, ...g, items, total: items.reduce((s, f) => s + (f.saldo || 0), 0), estado: estadoDe(items, hoy), sinCliente: items.some(f => !f.cliente_id) }
  })
}

const origenDe = (f) => {
  if (f.ruta_id) return { key: f.ruta_id, nombre: f.rutas?.nombre || 'Ruta' }
  if (f.venta_id) return { key: '__caja', nombre: 'Mostrador' }
  return { key: '__sin_ruta', nombre: 'Sin ruta' }
}
const etiquetaOrigen = (f) => {
  if (f.concepto) return f.concepto
  if (f.venta_id && !f.ruta_id) return 'Mostrador'
  return [f.rutas?.nombre, f.vendedores?.nombre].filter(Boolean).join(' · ') || 'Sin ruta'
}

export default function Cartera() {
  const router = useRouter()
  const [usuario, setUsuario] = useState(null)
  const [empresa, setEmpresa] = useState(null)
  const [interna, setInterna] = useState(() => () => null)
  const [vista, setVista] = useState('pendientes')
  useDestino('vista', (v) => { if (['pendientes', 'grupo', 'transferencias', 'historial'].includes(v)) setVista(v) })
  useDestino('estado', (v) => { if (['vencidos', 'atrasados', 'semana'].includes(v)) { setVista('pendientes'); setEstadoFiltro(v); mostrarFila('cartera-buscar', 500, 'start') } })
  // Lo que esta empresa le debe a la otra del grupo (factura de proveedor pendiente).
  const [debemosGrupo, setDebemosGrupo] = useState(null)
  const cargarDebemosGrupo = () => {
    if (vista !== 'grupo') return
    supabase.from('facturas_proveedores').select('total_pendiente, proveedores!inner(nombre, empresa_grupo_id)')
      .eq('empresa_id', getEmpresaId()).eq('estado', 'pendiente').not('proveedores.empresa_grupo_id', 'is', null)
      .then(({ data }) => setDebemosGrupo((data || []).filter(f => Number(f.total_pendiente) > 0).map(f => ({ nombre: f.proveedores?.nombre, valor: Number(f.total_pendiente) }))))
  }
  useEffect(cargarDebemosGrupo, [vista])
  const [fiados, setFiados] = useState([])
  const [cargando, setCargando] = useState(true)
  const [marcandoId, setMarcandoId] = useState(null)
  const [busqueda, setBusqueda] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('buscar')) || '') // ?buscar= viene del buscador general
  const [origenFiltro, setOrigenFiltro] = useState('')
  const [estadoFiltro, setEstadoFiltro] = useState('')
  const [orden, setOrden] = useState('vencido')
  const [abierto, setAbierto] = useState(null)
  const [deudaForm, setDeudaForm] = useState(null)
  const [guardandoDeuda, setGuardandoDeuda] = useState(false)
  const [clientes, setClientes] = useState([])
  const [rutas, setRutas] = useState([])
  const [vendedores, setVendedores] = useState([])
  const [cuentas, setCuentas] = useState([])
  // Abono en curso: { key: id del credito o del grupo, items, total }
  const [abonando, setAbonando] = useState(null)
  const [valorAbono, setValorAbono] = useState('')
  const [cuentaAbono, setCuentaAbono] = useState('')
  // Abono por transferencia que todavía no se ve en el banco: queda por verificar.
  const [abonoPorVerificar, setAbonoPorVerificar] = useState(false)
  const [notaAbono, setNotaAbono] = useState('')
  const envioAbono = useRef(null) // abono que se quedó sin respuesta: se repite el mismo envío
  const [verAbonos, setVerAbonos] = useState(null)
  const [abonosPorFiado, setAbonosPorFiado] = useState({})
  const [transfPendientes, setTransfPendientes] = useState(0)
  // Ligar creditos (los viejos solo tienen el nombre escrito) a su cliente.
  const [ligando, setLigando] = useState(null)
  const [buscaCliente, setBuscaCliente] = useState('')
  const [todosClientes, setTodosClientes] = useState([])
  const hoy = obtenerFechaActual()

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (!puedeVerModulo(parsed, 'cartera', ['admin', 'auxiliar'])) { router.push('/despacho'); return }
    setUsuario(parsed)
    cargarFiados()
    supabase.from('empresas').select('id, nombre').then(({ data }) => {
      setEmpresa((data || []).find(e => e.id === getEmpresaId()) || null)
      const det = detectorInterno(data || [])
      setInterna(() => det)
    })
    supabase.from('transferencias_ruta').select('id', { count: 'exact', head: true })
      .eq('empresa_id', getEmpresaId()).eq('estado', 'por_verificar').then(({ count }) => setTransfPendientes(count || 0))
  }, [])

  const cargarFiados = async () => {
    setCargando(true)
    const { data } = await paginado(() => supabase
      .from('cartera_fiados')
      .select('*, vendedores(nombre), rutas(nombre), clientes(nombre, apto, edificio, barrio, telefono)')
      .eq('estado', 'pendiente')
      .eq('empresa_id', getEmpresaId())
      .order('fecha_pago'))
    if (data) setFiados(data)
    setCargando(false)
    cargarCobrados()
  }

  // Cerrar un crédito sin abono del cliente: cobrarlo al vendedor (oficina) o,
  // solo Gerencia, darlo por pagado sin registro o por pérdida.
  const [cerrando, setCerrando] = useState(null) // { f, modo, empleadoId, valor, motivo }
  const [empleadosCobro, setEmpleadosCobro] = useState([])
  const [cobrados, setCobrados] = useState([])
  const [guardandoCierre, setGuardandoCierre] = useState(false)
  const [errorCierre, setErrorCierre] = useState('')
  const cargarCobrados = async () => {
    const { data } = await supabase.from('cargos_empleado').select('id, valor, estado, fecha, concepto, creado_por, empleados(nombre), cartera_fiados(id, nombre_cliente, estado, clientes(nombre))')
      .eq('empresa_id', getEmpresaId()).eq('origen', 'cartera').neq('estado', 'anulado').order('created_at', { ascending: false }).limit(50)
    setCobrados(data || [])
  }
  const abrirCerrar = async (f) => {
    setErrorCierre('')
    if (cerrando?.f.id === f.id) { setCerrando(null); return }
    let lista = empleadosCobro
    if (!lista.length) {
      const { data } = await supabase.from('empleados').select('id, nombre, vendedor_id').eq('empresa_id', getEmpresaId()).eq('activo', true).order('nombre')
      lista = data || []
      setEmpleadosCobro(lista)
    }
    let vendedorId = f.vendedor_id
    if (!vendedorId && f.ruta_id) {
      const { data: v } = await supabase.from('vendedores').select('id').eq('ruta_id', f.ruta_id).eq('empresa_id', getEmpresaId()).limit(1)
      vendedorId = v?.[0]?.id
    }
    const sugerido = lista.find(e => e.vendedor_id && e.vendedor_id === vendedorId)
    setCerrando({ f, modo: 'vendedor', empleadoId: sugerido?.id || '', valor: String(f.saldo || 0), motivo: '' })
  }
  const confirmarCierre = async () => {
    const { f, modo, empleadoId, valor, motivo } = cerrando
    const v = parseFloat(valor)
    if (modo === 'vendedor' && !empleadoId) { setErrorCierre('Escoja a quién se le cobra.'); return }
    if (modo === 'vendedor' && !(v > 0 && v <= Number(f.saldo))) { setErrorCierre(`El valor va de $1 a ${pesos(f.saldo)}.`); return }
    if (modo !== 'vendedor' && !motivo.trim()) { setErrorCierre('Escriba el motivo.'); return }
    setGuardandoCierre(true); setErrorCierre('')
    const { error } = await supabase.rpc('cerrar_credito', { p_fiado_id: f.id, p_modo: modo, p_empleado_id: modo === 'vendedor' ? empleadoId : null, p_valor: modo === 'vendedor' ? v : null, p_motivo: motivo.trim() || null, p_usuario: usuario.nombre })
    setGuardandoCierre(false)
    if (error) { setErrorCierre(error.message); return }
    setCerrando(null); invalidarPendientes(); cargarFiados()
  }
  const clientePago = async (c) => {
    if (!confirm(`¿El cliente pagó los ${pesos(c.valor)}? El crédito vuelve a Por cobrar para registrar el abono${c.estado === 'descontado' ? `, y a ${c.empleados?.nombre || 'el vendedor'} se le devuelven en la próxima nómina` : ''}.`)) return
    const { error } = await supabase.rpc('cliente_pago_cobrado', { p_cargo_id: c.id, p_usuario: usuario.nombre })
    if (error) { alert(error.message); return }
    cargarFiados()
  }
  const anularCobro = async (c) => {
    const motivo = window.prompt('Por qué se anula el cobro al vendedor')
    if (!motivo?.trim()) return
    const { error } = await supabase.rpc('anular_cargo_empleado', { p_cargo_id: c.id, p_motivo: motivo.trim(), p_usuario: usuario.nombre })
    if (error) { alert(error.message); return }
    cargarFiados()
  }

  const irA = (v) => setVista(v)

  const abrirDeudaAnterior = async () => {
    const empresaId = getEmpresaId()
    const [{ data: c }, { data: r }, { data: v }] = await Promise.all([
      paginado(() => supabase.from('clientes').select('id, nombre, ruta_id, vendedor_id, apto, edificio, barrio, telefono, nit, rutas(nombre)').eq('estado', true).eq('empresa_id', empresaId).order('nombre')),
      supabase.from('rutas').select('id, nombre').eq('estado', true).eq('empresa_id', empresaId).order('nombre'),
      supabase.from('vendedores').select('id, nombre').eq('estado', true).eq('empresa_id', empresaId).order('nombre'),
    ])
    setClientes(c || [])
    setRutas(r || [])
    setVendedores(v || [])
    setDeudaForm({ cliente_id: '', nombre_cliente: '', valor: '', fecha_fiado: obtenerFechaActual(), fecha_pago: '', ruta_id: '', vendedor_id: '' })
  }

  const elegirClienteDeuda = (id) => {
    const c = clientes.find(x => x.id === id)
    setDeudaForm({
      ...deudaForm,
      cliente_id: id,
      nombre_cliente: c?.nombre || deudaForm.nombre_cliente,
      ruta_id: c?.ruta_id || deudaForm.ruta_id,
      vendedor_id: c?.vendedor_id || deudaForm.vendedor_id,
    })
  }

  // Cliente que ya debe (sin rutero, solo existe como nombre en sus créditos):
  // escogerlo suma la deuda a su misma cuenta en vez de abrir otra.
  const normNombre = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
  const deudores = () => {
    const m = {}
    fiados.forEach(f => {
      const k = normNombre(f.nombre_cliente)
      if (!k) return
      if (!m[k]) m[k] = { nombre: f.nombre_cliente, cliente_id: f.cliente_id || '', ruta_id: f.ruta_id || '', vendedor_id: f.vendedor_id || '', total: 0 }
      m[k].total += Number(f.saldo || 0)
    })
    return m
  }
  const elegirNombreDeuda = (texto) => {
    const d = deudores()[normNombre(texto)]
    if (!d) { setDeudaForm({ ...deudaForm, nombre_cliente: texto }); return }
    setDeudaForm({ ...deudaForm, nombre_cliente: d.nombre, cliente_id: deudaForm.cliente_id || d.cliente_id, ruta_id: deudaForm.ruta_id || d.ruta_id, vendedor_id: deudaForm.vendedor_id || d.vendedor_id })
  }

  // Deuda que ya existia antes de usar el sistema (migracion desde Excel):
  // va directo a cartera, sin venta, sin ingreso y sin mover inventario.
  const guardarDeudaAnterior = async (seguirCargando) => {
    const valor = parseFloat(deudaForm.valor || 0)
    if (!deudaForm.nombre_cliente.trim() || valor <= 0 || !deudaForm.fecha_fiado) {
      alert('Cliente, valor y fecha del crédito son obligatorios'); return
    }
    setGuardandoDeuda(true)
    const { error } = await supabase.from('cartera_fiados').insert({
      empresa_id: getEmpresaId(),
      cliente_id: deudaForm.cliente_id || null,
      nombre_cliente: deudaForm.nombre_cliente.trim(),
      valor_original: valor,
      saldo: valor,
      fecha_fiado: deudaForm.fecha_fiado,
      fecha_pago: deudaForm.fecha_pago || null,
      ruta_id: deudaForm.ruta_id || null,
      vendedor_id: deudaForm.vendedor_id || null,
      estado: 'pendiente',
      es_saldo_inicial: true,
    })
    setGuardandoDeuda(false)
    if (error) { alert('Error: ' + error.message); return }
    invalidarPendientes()
    await cargarFiados()
    if (seguirCargando) setDeudaForm({ ...deudaForm, cliente_id: '', nombre_cliente: '', valor: '', fecha_pago: '' })
    else setDeudaForm(null)
  }

  const abrirAbono = async (key, items, total) => {
    setLigando(null)
    setAbonando({ key, items, total })
    setValorAbono('')
    setNotaAbono('')
    setAbonoPorVerificar(false)
    if (cuentas.length === 0) {
      const { data } = await supabase.from('cuentas').select('id, nombre, tipo').eq('empresa_id', getEmpresaId()).order('nombre')
      setCuentas(data || [])
      const efectivo = (data || []).find(c => c.tipo === 'efectivo')
      if (efectivo && !cuentaAbono) setCuentaAbono(efectivo.id)
    }
  }

  // Cómo se reparte un abono entre los créditos: primero los más antiguos
  // (mismo orden que abonar_creditos en la base, 0200).
  const repartoAbono = (items, valor) => {
    let queda = valor, pagados = 0, parcial = null
    const orden = [...items].sort((a, b) => (a.fecha_fiado || '').localeCompare(b.fecha_fiado || '') || (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id))
    for (const f of orden) {
      if (queda <= 0) break
      if (queda >= f.saldo) pagados++
      else parcial = { fecha: f.fecha_fiado, valor: queda }
      queda -= f.saldo
    }
    return { pagados, parcial }
  }

  // Abono a un crédito o a todos los del cliente, por cualquier valor hasta lo
  // que debe. Un solo envío: baja los saldos, guarda el historial y entra la
  // plata a la cuenta, todo o nada.
  const registrarAbono = async () => {
    const { key, items, total } = abonando
    const valor = parseFloat(valorAbono) || 0
    if (valor <= 0) { alert('Escriba el valor del abono.'); return }
    if (valor > total) { alert(`El abono no puede ser mayor que lo que debe (${pesos(total)}).`); return }
    const cuentaSel = cuentas.find(c => c.id === cuentaAbono)
    const porVerificar = abonoPorVerificar && cuentaSel?.tipo !== 'efectivo'
    if (!cuentaAbono) { alert('Seleccione la cuenta de ingreso.'); return }
    const datos = { p_ids: items.map(f => f.id), p_valor: valor, p_cuenta_id: cuentaAbono, p_fecha: obtenerFechaActual(), p_nota: notaAbono, p_usuario: usuario?.nombre || null, p_por_verificar: porVerificar }
    const firma = JSON.stringify(datos)
    setMarcandoId(key)
    const previo = envioAbono.current
    if (previo && previo.firma !== firma) {
      // Cambiaron los datos: primero se averigua si el envío anterior entró.
      const { data, error } = await supabase.from('operaciones').select('id').eq('id', previo.id).maybeSingle()
      if (error) { setMarcandoId(null); alert('Sin conexión: falta confirmar si el abono anterior quedó registrado. Intente de nuevo cuando vuelva la señal.'); return }
      envioAbono.current = null
      if (data) {
        setMarcandoId(null); setAbonando(null); setAbonosPorFiado({}); invalidarPendientes(); await cargarFiados()
        alert('El abono anterior, el que se quedó sin respuesta, sí había quedado registrado. Revise el saldo antes de registrar otro.')
        return
      }
    }
    if (!envioAbono.current) envioAbono.current = { id: crypto.randomUUID(), firma }
    const { error, corte } = await enviarSeguro(() => supabase.rpc('abonar_creditos', { p_id: envioAbono.current.id, ...datos }))
    setMarcandoId(null)
    if (corte) { alert('Sin conexión: no hay respuesta de que el abono haya quedado registrado. No cierre esta pantalla y tóquelo de nuevo cuando vuelva la señal. Si ya había entrado, no se duplica.'); return }
    envioAbono.current = null
    if (error) { alert('No se guardó nada: ' + error.message); return }
    setAbonando(null)
    setAbonosPorFiado({})
    invalidarPendientes()
    await cargarFiados()
  }

  // Historial de un credito: abonos registrados en Cartera + lo que cobraron
  // los vendedores en ruta (liquidacion/kiosco).
  const toggleAbonos = async (f) => {
    if (verAbonos === f.id) { setVerAbonos(null); return }
    setVerAbonos(f.id)
    if (abonosPorFiado[f.id]) return
    const [{ data: directos }, { data: enRuta }] = await Promise.all([
      supabase.from('abonos_cartera').select('fecha, valor, nota, registrado_por, created_at, cuentas(nombre)').eq('cartera_fiado_id', f.id).eq('empresa_id', getEmpresaId()),
      supabase.from('liquidaciones_fiados').select('fecha, valor, created_at, vendedores(nombre)').eq('cartera_fiados_id', f.id).eq('tipo', 'pago_fiado').eq('empresa_id', getEmpresaId()),
    ])
    const lista = [
      ...(directos || []).map(a => ({ fecha: a.fecha, valor: a.valor, creado: a.created_at, detalle: [a.cuentas?.nombre, a.nota, a.registrado_por].filter(Boolean).join(' · ') })),
      ...(enRuta || []).map(a => ({ fecha: a.fecha, valor: a.valor, creado: a.created_at, detalle: `Cobrado en ruta${a.vendedores?.nombre ? ' · ' + a.vendedores.nombre : ''}` })),
    ].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || (b.creado || '').localeCompare(a.creado || ''))
    setAbonosPorFiado(prev => ({ ...prev, [f.id]: lista }))
  }

  const abrirLigar = async (grupo) => {
    setAbonando(null)
    setLigando({ key: grupo.key, items: grupo.items })
    setBuscaCliente(grupo.nombre.split(' ')[0] || '')
    if (todosClientes.length === 0) {
      const { data } = await paginado(() => supabase.from('clientes').select('id, nombre, apto, edificio, direccion, barrio, ruta_id, rutas(nombre)')
        .eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre'))
      setTodosClientes(data || [])
    }
  }

  // Cambiar de cliente un crédito que se anotó a quien no era (26 nov: un
  // crédito de Oviedo 104 quedó a nombre de Ovidio en la Ruta 2).
  const abrirMover = async (f, nombreActual) => {
    setAbonando(null)
    setLigando({ key: 'f:' + f.id, items: [f], mover: true, nombre: nombreActual })
    setBuscaCliente('')
    if (todosClientes.length === 0) {
      const { data } = await paginado(() => supabase.from('clientes').select('id, nombre, apto, edificio, direccion, barrio, ruta_id, rutas(nombre)')
        .eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre'))
      setTodosClientes(data || [])
    }
  }

  const moverA = async (clienteId, nombreNuevo) => {
    const f = ligando.items[0]
    const empresaId = getEmpresaId()
    if (!confirm(`¿Pasar el crédito del ${fechaCorta(f.fecha_fiado)} por ${pesos(f.saldo)} de «${ligando.nombre}» a «${nombreNuevo}»?`)) return
    const { error } = await supabase.from('cartera_fiados').update({ cliente_id: clienteId, nombre_cliente: nombreNuevo }).eq('id', f.id).eq('empresa_id', empresaId)
    if (error) { alert('No se pudo cambiar: ' + error.message); return }
    // La liquidación de ese día guarda el nombre del crédito: se cambia también,
    // para que al volver a confirmarla no lo devuelva ni lo cree otra vez.
    if (f.despacho_id) {
      const { data: liq } = await supabase.from('liquidaciones_fiados').select('id').eq('despacho_id', f.despacho_id).eq('tipo', 'fiado')
        .eq('nombre_cliente', f.nombre_cliente).eq('valor', f.valor_original).eq('empresa_id', empresaId).limit(1)
      if (liq?.length) await supabase.from('liquidaciones_fiados').update({ nombre_cliente: nombreNuevo }).eq('id', liq[0].id).eq('empresa_id', empresaId)
    }
    await supabase.from('liquidaciones_fiados').update({ nombre_cliente: nombreNuevo }).eq('cartera_fiados_id', f.id).eq('empresa_id', empresaId)
    setLigando(null)
    cargarFiados()
  }

  const ligarA = async (clienteId) => {
    if (ligando.mover) return moverA(clienteId, todosClientes.find(c => c.id === clienteId)?.nombre || '')
    const ids = ligando.items.filter(f => !f.cliente_id).map(f => f.id)
    const { error } = await supabase.from('cartera_fiados').update({ cliente_id: clienteId }).in('id', ids).eq('empresa_id', getEmpresaId())
    if (error) { alert('No se pudo ligar: ' + error.message); return }
    setLigando(null)
    cargarFiados()
  }

  // El cliente no existe todavia (rutas sin rutero cargado): se crea con el
  // nombre del credito en su ruta; el dia de visita se le pone en Rutas.
  const crearYLigar = async () => {
    const f = ligando.items[0]
    const nombre = buscaCliente.trim() || f.nombre_cliente
    if (ligando.mover && !buscaCliente.trim()) { alert('Escriba el nombre del cliente al que pasa el crédito.'); return }
    const { data: c, error } = await supabase.from('clientes').insert({
      empresa_id: getEmpresaId(), nombre, ruta_id: f.ruta_id || null, vendedor_id: f.vendedor_id || null, estado: true,
    }).select('id').single()
    if (error) { alert('No se pudo crear el cliente: ' + error.message); return }
    setTodosClientes([])
    if (ligando.mover) { await moverA(c.id, nombre); return }
    await ligarA(c.id)
  }

  // Estado de cuenta para mandar por WhatsApp (o copiar si no hay telefono).
  const textoEstadoCuenta = (g) => {
    const nombreEmp = (empresa?.nombre || 'Maissy').replace(/ SAS$/i, '')
    const lineas = g.items.map(f => {
      const dias = f.fecha_pago ? diasEntre(hoy, f.fecha_pago) : null
      const cuando = dias == null ? '' : dias < 0 ? ` · venció el ${fechaCorta(f.fecha_pago)}` : dias === 0 ? ' · vence hoy' : ` · vence el ${fechaCorta(f.fecha_pago)}`
      return `• Crédito del ${fechaCorta(f.fecha_fiado)}: ${pesos(f.saldo)}${(f.valor_original || 0) > (f.saldo || 0) ? ` (de ${pesos(f.valor_original)})` : ''}${cuando}`
    })
    return [`Hola ${g.nombre}, le saludamos de ${nombreEmp}.`, '', 'Este es su estado de cuenta a hoy:', ...lineas, '', `*Total pendiente: ${pesos(g.total)}*`, '', 'Si ya realizó el pago, por favor ignore este mensaje. ¡Gracias por preferir Maissy!'].join('\n')
  }
  const enviarEstado = async (g) => {
    const texto = textoEstadoCuenta(g)
    const tel = soloDigitos(g.cliente?.telefono).slice(-10)
    if (tel.length === 10) { window.open(`https://wa.me/57${tel}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener'); return }
    try { await navigator.clipboard.writeText(texto); alert('El cliente no tiene teléfono. Copié el estado de cuenta para que lo pegues donde quieras.') }
    catch { window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener') }
  }

  // Estado de cuenta en PDF presentable: créditos con lo abonado, abonos y cómo pagar.
  const estadoCuentaPdf = async (g) => {
    const ids = g.items.map(f => f.id)
    const [{ data: abonos }, { data: bancos }] = await Promise.all([
      supabase.from('abonos_cartera').select('cartera_fiado_id, fecha, valor, nota, cuentas(nombre)').in('cartera_fiado_id', ids).eq('empresa_id', getEmpresaId()).order('fecha'),
      supabase.from('cuentas').select('nombre, banco, numero, llaves, tipo').eq('empresa_id', getEmpresaId()).eq('estado', true).neq('tipo', 'efectivo'),
    ])
    const vencido = g.items.filter(f => f.fecha_pago && f.fecha_pago < hoy).reduce((s, f) => s + (f.saldo || 0), 0)
    const comoPagar = (bancos || []).filter(b => b.numero || b.llaves).map(b => [b.banco, b.numero, b.llaves ? `Llave ${b.llaves}` : null, b.nombre].filter(Boolean).join(' · '))
    abrirPdf({
      titulo: 'Estado de cuenta', empresa: empresa?.nombre, logo: empresa?.logo_url,
      periodo: `${g.nombre} · corte al ${new Date(hoy + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}`,
      secciones: [
        { kpis: [
          { rotulo: 'Saldo pendiente', valor: pesos(g.total), valorNumero: g.total },
          { rotulo: 'Vencido', valor: pesos(vencido), valorNumero: vencido },
          { rotulo: 'Cliente', valor: g.nombre, nota: [g.cliente?.direccion, g.cliente?.barrio, etiquetaOrigen(g.items[0])].filter(Boolean).join(' · ') },
        ] },
        { titulo: 'Compras a crédito sin pagar', tabla: {
          columnas: [{ titulo: 'Fecha' }, { titulo: 'Valor', tipo: 'pesos' }, { titulo: 'Abonado', tipo: 'pesos' }, { titulo: 'Saldo', tipo: 'pesos' }, { titulo: 'Vence' }],
          filas: g.items.map(f => [fechaCorta(f.fecha_fiado), f.valor_original || f.saldo, (f.valor_original || f.saldo) - (f.saldo || 0), f.saldo || 0,
            f.fecha_pago ? `${fechaCorta(f.fecha_pago)}${f.fecha_pago < hoy ? ' · vencido' : ''}` : 'Sin fecha']),
          total: ['Total', g.items.reduce((s, f) => s + (f.valor_original || f.saldo || 0), 0), g.items.reduce((s, f) => s + ((f.valor_original || f.saldo || 0) - (f.saldo || 0)), 0), g.total, ''] } },
        ...((abonos || []).length ? [{ titulo: 'Abonos recibidos', tabla: { columnas: [{ titulo: 'Fecha' }, { titulo: 'Forma' }, { titulo: 'Valor', tipo: 'pesos' }],
          filas: abonos.map(a => [fechaCorta(a.fecha), [a.cuentas?.nombre, a.nota].filter(Boolean).join(' · ') || 'Abono', a.valor]) } }] : []),
        { titulo: 'Cómo pagar', nota: comoPagar.length ? `Al vendedor de la ruta, o por transferencia: ${comoPagar.join(' — ')}. Si ya pagó, mande el comprobante y lo descontamos.` : 'Al vendedor de la ruta o en el punto de venta. Si ya pagó, mande el comprobante y lo descontamos.' },
      ],
    }, router)
  }
  // Toda la cartera por cobrar, para el PDF y el Excel del encabezado.
  const reporteCartera = () => {
    const gs = agruparPorCliente(deClientes, hoy).sort((a, b) => a.estado.peor - b.estado.peor || b.total - a.total)
    const total = gs.reduce((s, x) => s + x.total, 0)
    const venc = deClientes.filter(f => f.fecha_pago && f.fecha_pago < hoy).reduce((s, f) => s + (f.saldo || 0), 0)
    return {
      titulo: 'Cartera por cobrar', empresa: empresa?.nombre, logo: empresa?.logo_url,
      periodo: `Corte al ${new Date(hoy + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}`,
      secciones: [
        { kpis: [{ rotulo: 'Por cobrar', valor: pesos(total), valorNumero: total }, { rotulo: 'Vencido', valor: pesos(venc), valorNumero: venc }, { rotulo: 'Clientes', valor: gs.length, valorNumero: gs.length }] },
        { titulo: 'Por origen', tabla: { columnas: [{ titulo: 'Ruta o punto' }, { titulo: 'Créditos', tipo: 'num' }, { titulo: 'Por cobrar', tipo: 'pesos' }], filas: origenes.map(o => [o.nombre, o.n, o.total]), total: ['Total', origenes.reduce((s, o) => s + o.n, 0), total] } },
        { titulo: 'Clientes', tabla: { columnas: [{ titulo: 'Cliente' }, { titulo: 'Ruta o punto' }, { titulo: 'Créditos', tipo: 'num' }, { titulo: 'Saldo', tipo: 'pesos' }, { titulo: 'Estado' }],
          filas: gs.map(x => [x.nombre, etiquetaOrigen(x.items[0]), x.items.length, x.total, x.estado.texto]), total: ['Total', '', deClientes.length, total, ''] } },
      ],
    }
  }

  if (!usuario) return null

  // ---- calculos ----
  const q = busqueda.trim().toLowerCase()
  const esInterna = (f) => !!interna({ cliente_nombre: f.clientes?.nombre || f.nombre_cliente, empresa_id: f.empresa_id })
  const deClientes = fiados.filter(f => !esInterna(f))
  const deGrupo = fiados.filter(esInterna)
  const total = deClientes.reduce((s, f) => s + (f.saldo || 0), 0)
  const vencidos = deClientes.filter(f => f.fecha_pago && f.fecha_pago < hoy)
  const semana = deClientes.filter(f => f.fecha_pago && f.fecha_pago >= hoy && diasEntre(hoy, f.fecha_pago) <= 7)
  const sinCliente = deClientes.filter(f => !f.cliente_id)
  const antig = [0, 0, 0, 0]
  deClientes.forEach(f => { const e = diasEntre(f.fecha_fiado || hoy, hoy); antig[e <= 7 ? 0 : e <= 15 ? 1 : e <= 30 ? 2 : 3] += f.saldo || 0 })
  const origenes = Object.values(deClientes.reduce((m, f) => {
    const o = origenDe(f); const x = (m[o.key] = m[o.key] || { ...o, total: 0, n: 0 })
    x.total += f.saldo || 0; x.n++; return m
  }, {})).sort((a, b) => b.total - a.total)

  const pasa = (f) => (!q || [f.nombre_cliente, f.clientes?.nombre, f.clientes?.apto, f.clientes?.edificio, f.clientes?.barrio].some(t => (t || '').toLowerCase().includes(q)))
    && (!origenFiltro || origenDe(f).key === origenFiltro)
  let grupos = agruparPorCliente(deClientes.filter(pasa), hoy)
  if (estadoFiltro === 'vencidos') grupos = grupos.filter(g => g.estado.peor < 0)
  if (estadoFiltro === 'atrasados') grupos = grupos.filter(g => g.estado.peor < -8)
  if (estadoFiltro === 'semana') grupos = grupos.filter(g => g.estado.peor >= 0 && g.estado.peor <= 7)
  if (estadoFiltro === 'sinCliente') grupos = grupos.filter(g => g.sinCliente)
  grupos.sort(orden === 'deuda' ? (a, b) => b.total - a.total : orden === 'nombre' ? (a, b) => a.nombre.localeCompare(b.nombre) : (a, b) => a.estado.peor - b.estado.peor || b.total - a.total)
  const gruposGrupo = agruparPorCliente(deGrupo, hoy)

  // ---- piezas ----
  const chip = (activo, onClick, contenido, key) => (
    <button key={key} onClick={onClick} aria-pressed={activo} className="shrink-0 px-3 min-h-[36px] rounded-full text-[13px] font-bold whitespace-nowrap"
      style={activo ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: '#fff', color: C.gris }}>{contenido}</button>
  )
  const kpi = (et, va, sub, color) => (
    <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-0.5 min-w-0">
      <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>{et}</span>
      <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: color || C.tinta }}>{va}</span>
      {sub && <span className="text-[12.5px]" style={{ color: C.gris }}>{sub}</span>}
    </div>
  )

  const panelAbono = (key) => abonando?.key === key && (
    <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.fondo }}>
      <div className="flex gap-2 items-end">
        <label className="flex-1 min-w-0 text-[12.5px] font-bold" style={{ color: C.gris }}>
          {abonando.items.length > 1 ? `Abono a ${plural(abonando.items.length, 'crédito', 'créditos')} por ${pesos(abonando.total)}` : 'Valor del abono'}
          <InputDinero value={valorAbono} onChange={e => setValorAbono(e.target.value)} placeholder="0"
            className={input + ' font-bold mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
        </label>
        <button type="button" onClick={() => setValorAbono(String(abonando.total))} className="shrink-0 bg-white px-4 min-h-[44px] rounded-xl text-sm font-bold">Todo</button>
      </div>
      <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>A qué cuenta entra
        <select value={cuentaAbono} onChange={e => setCuentaAbono(e.target.value)} className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }}>
          <option value="">Selecciona cuenta</option>
          {cuentas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </label>
      {cuentas.find(c => c.id === cuentaAbono)?.tipo && cuentas.find(c => c.id === cuentaAbono)?.tipo !== 'efectivo' && (
        <div className="flex flex-col gap-1">
          <div className="flex gap-1 rounded-xl p-1 self-start bg-white" role="group" aria-label="¿Ya llegó la transferencia?">
            {[[false, 'Ya llegó'], [true, 'Por verificar']].map(([v, t]) => (
              <button key={t} type="button" aria-pressed={abonoPorVerificar === v} onClick={() => setAbonoPorVerificar(v)} className="rounded-lg min-h-[34px] px-3 text-[13px] font-bold"
                style={abonoPorVerificar === v ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>{t}</button>
            ))}
          </div>
          {abonoPorVerificar && <p className="text-[12.5px]" style={{ color: C.gris }}>Baja la deuda, pero la plata entra a la cuenta cuando se marque Llegó en Transferencias.</p>}
        </div>
      )}
      <input type="text" value={notaAbono} onChange={e => setNotaAbono(e.target.value)} placeholder="Nota (opcional)" className={input} style={{ borderColor: C.linea, color: C.tinta }} />
      {parseFloat(valorAbono) > 0 && parseFloat(valorAbono) <= abonando.total && (
        <p className="text-[13px]" style={{ color: C.gris }}>{abonando.items.length > 1 && parseFloat(valorAbono) < abonando.total && (() => {
          const { pagados, parcial } = repartoAbono(abonando.items, parseFloat(valorAbono))
          return [pagados > 0 && `Paga ${pagados === 1 ? 'el crédito más antiguo' : `los ${pagados} créditos más antiguos`}`, parcial && `${pagados > 0 ? 'abona' : 'Abona'} ${pesos(parcial.valor)} al del ${fechaCorta(parcial.fecha)}`].filter(Boolean).join(' y ') + '. '
        })()}{parseFloat(valorAbono) >= abonando.total ? 'Queda pagado.' : `Queda debiendo ${pesos(abonando.total - parseFloat(valorAbono))}.`}</p>
      )}
      <div className="flex gap-2">
        <button onClick={() => setAbonando(null)} className="flex-1 bg-white min-h-[44px] rounded-xl text-sm font-bold">Cancelar</button>
        <button onClick={registrarAbono} disabled={marcandoId === key} className="flex-1 min-h-[44px] rounded-xl text-sm font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>
          {marcandoId === key ? 'Guardando…' : 'Registrar abono'}
        </button>
      </div>
    </div>
  )

  const panelLigar = (grupo) => {
    if (ligando?.key !== grupo.key) return null
    const qq = buscaCliente.trim().toLowerCase()
    const rutaCredito = grupo.items[0]?.ruta_id
    const opciones = todosClientes
      .filter(c => !qq || [c.nombre, c.apto, c.edificio, c.direccion, c.barrio].some(t => (t || '').toLowerCase().includes(qq)))
      .sort((a, b) => (b.ruta_id === rutaCredito) - (a.ruta_id === rutaCredito))
      .slice(0, 12)
    return (
      <div className="rounded-2xl p-3 flex flex-col gap-2" style={{ background: C.ambarF }}>
        <p className="text-sm font-extrabold">{ligando.mover ? `¿A qué cliente pasa el crédito del ${fechaCorta(grupo.items[0].fecha_fiado)} por ${pesos(grupo.items[0].saldo)}?` : `¿Quién es «${grupo.nombre}»?`}</p>
        <input autoFocus value={buscaCliente} onChange={e => setBuscaCliente(e.target.value)} placeholder="Buscar cliente…" className={input} style={{ borderColor: C.linea }} />
        <div className="bg-white rounded-xl divide-y" style={{ borderColor: C.linea }}>
          {opciones.length === 0 && <p className="text-[13px] p-3" style={{ color: C.gris }}>Sin coincidencias</p>}
          {opciones.map(c => (
            <button key={c.id} onClick={() => ligarA(c.id)} disabled={ligando.mover && c.id === grupo.items[0].cliente_id} className="w-full text-left px-3 py-2 flex justify-between gap-3 hover:bg-[#F3F1EA]">
              <span className="min-w-0">
                <span className="text-sm font-bold">{c.nombre}</span>
                <span className="block text-xs truncate" style={{ color: C.gris }}>{[c.edificio, c.apto, c.direccion, c.barrio].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="text-xs shrink-0" style={{ color: c.ruta_id === rutaCredito ? C.tinta : C.gris, fontWeight: c.ruta_id === rutaCredito ? 700 : 400 }}>{c.rutas?.nombre || 'Sin ruta'}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={() => setLigando(null)} className="flex-1 bg-white min-h-[44px] rounded-xl text-sm font-bold">Cancelar</button>
          <button onClick={crearYLigar} className="flex-[2] min-h-[44px] rounded-xl text-sm font-bold px-3" style={{ background: '#fff', color: C.tinta }}>{ligando.mover ? (buscaCliente.trim() ? `Crear «${buscaCliente.trim()}» y pasarle el crédito` : 'Escriba el nombre si no está') : `Crear «${buscaCliente.trim() || grupo.nombre}» y ligar`}</button>
        </div>
      </div>
    )
  }

  const listaAbonos = (f) => verAbonos === f.id && (
    <div className="mt-2 rounded-xl px-3 py-1" style={{ background: C.fondo }}>
      {!abonosPorFiado[f.id] ? <p className="text-xs py-1.5" style={{ color: C.gris }}>Cargando…</p>
        : abonosPorFiado[f.id].length === 0 ? <p className="text-xs py-1.5" style={{ color: C.gris }}>Sin abonos</p>
          : abonosPorFiado[f.id].map((a, i) => (
            <div key={i} className="flex justify-between gap-3 py-1.5 text-xs">
              <span className="min-w-0" style={{ color: C.gris }}>{fechaCorta(a.fecha)}{a.detalle ? ` · ${a.detalle}` : ''}</span>
              <b className="shrink-0 tabular-nums">{pesos(a.valor)}</b>
            </div>
          ))}
    </div>
  )

  const botonMover = (f, g) => usuario?.rol === 'admin' && f.estado === 'pendiente' && (
    <>{' · '}<button onClick={() => abrirMover(f, g.nombre)} className="underline font-bold" style={{ color: C.tinta }}>cambiar de cliente</button></>
  )
  const panelMover = (f, g) => panelLigar({ key: 'f:' + f.id, nombre: g.nombre, items: [f] })

  const esGerencia = !!usuario?.gerencia
  const puedeCerrar = esGerencia || ['admin', 'auxiliar'].includes(usuario?.rol)
  const botonCerrar = (f) => puedeCerrar && f.estado === 'pendiente' && (
    <>{' · '}<button onClick={() => abrirCerrar(f)} className="underline font-bold" style={{ color: C.tinta }}>{cerrando?.f.id === f.id ? 'cancelar' : 'cobrar al vendedor u otro cierre'}</button></>
  )
  const panelCerrar = (f) => {
    if (cerrando?.f.id !== f.id) return null
    const { modo } = cerrando
    const set = (x) => { setErrorCierre(''); setCerrando(c => ({ ...c, ...x })) }
    const opciones = [['vendedor', 'Cobrar al vendedor', 'Se descuenta en su nómina'], ...(esGerencia ? [['pagado', 'Ya se pagó', 'Nunca se registró; no mueve plata'], ['perdida', 'Pérdida', 'No se va a cobrar; queda como gasto']] : [])]
    const quien = empleadosCobro.find(e => e.id === cerrando.empleadoId)
    return (
      <div className="rounded-2xl p-3 flex flex-col gap-2.5" style={{ background: C.fondo }}>
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }} role="radiogroup" aria-label="Cómo se cierra">
          {opciones.map(([k, t, sub]) => (
            <button key={k} type="button" role="radio" aria-checked={modo === k} onClick={() => set({ modo: k })} className="rounded-xl px-3 py-2 text-left min-h-[52px]"
              style={modo === k ? { background: '#fff', boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave }}>
              <b className="block text-[13.5px]">{t}</b><span className="text-[12px]" style={{ color: C.gris }}>{sub}</span>
            </button>
          ))}
        </div>
        {modo === 'vendedor' && <>
          <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>A quién se le cobra</span>
          <div className="flex flex-wrap gap-1.5">
            {empleadosCobro.map(e => (
              <button key={e.id} type="button" onClick={() => set({ empleadoId: e.id })} className="px-3 min-h-[36px] rounded-full text-[13px] font-bold border"
                style={cerrando.empleadoId === e.id ? { background: C.tinta, color: '#fff', borderColor: C.tinta } : { background: '#fff', borderColor: C.linea }}>{e.nombre.split(' ').slice(0, 2).join(' ')}</button>
            ))}
          </div>
          <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Valor a cobrar (saldo {pesos(f.saldo)})
            <InputDinero value={cerrando.valor} onChange={e => set({ valor: e.target.value })} className={input + ' font-bold mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
          </label>
        </>}
        <input value={cerrando.motivo} onChange={e => set({ motivo: e.target.value })} placeholder={modo === 'vendedor' ? 'Nota (opcional)' : 'Motivo (obligatorio)'} aria-label="Motivo" className={input} style={{ borderColor: C.linea, color: C.tinta }} />
        <span className="text-[12.5px]" style={{ color: C.gris }}>
          {modo === 'vendedor' ? (parseFloat(cerrando.valor) < Number(f.saldo) ? `El crédito queda debiendo ${pesos(Number(f.saldo) - (parseFloat(cerrando.valor) || 0))}.` : 'El crédito se cierra como cobrado al vendedor. Si el cliente paga después, se le devuelve.')
            : modo === 'pagado' ? `Se cierra el crédito de ${pesos(f.saldo)} sin entrada de plata a ninguna cuenta.` : `Se cierra el crédito y se registra un gasto de ${pesos(f.saldo)} en Cartera incobrable.`}
        </span>
        {errorCierre && <b className="text-[13px]" style={{ color: C.rojo }}>{errorCierre}</b>}
        <div className="flex gap-2">
          <button onClick={() => setCerrando(null)} className="flex-1 min-h-[42px] rounded-xl font-bold bg-white">Cancelar</button>
          <button onClick={confirmarCierre} disabled={guardandoCierre || (modo === 'vendedor' && !quien)} className="flex-1 min-h-[42px] rounded-xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>
            {guardandoCierre ? 'Guardando…' : modo === 'vendedor' ? (quien ? `Cobrar a ${quien.nombre.split(' ')[0]}` : 'Cobrar') : modo === 'pagado' ? 'Cerrar como pagado' : 'Registrar pérdida'}
          </button>
        </div>
      </div>
    )
  }

  const filaCredito = (f, pagado, g) => {
    const dias = f.fecha_pago ? diasEntre(hoy, f.fecha_pago) : null
    const abonado = (f.valor_original || 0) - (f.saldo || 0)
    return (
      <div key={f.id} className="py-2.5 flex flex-col gap-1.5" style={{ borderTop: `1px solid ${C.linea}` }}>
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0 text-[13px] leading-snug">
            <span className="font-bold">Crédito del {fechaCorta(f.fecha_fiado)}</span>
            {pagado
              ? <span style={{ color: C.verde }}> · pagado {f.fecha_pagado ? fechaCorta(f.fecha_pagado) : ''}</span>
              : dias != null && <span style={{ color: dias < 0 ? C.rojo : dias <= 7 ? C.ambar : C.gris, fontWeight: dias <= 0 ? 700 : 400 }}> · {dias < 0 ? `venció el ${fechaCorta(f.fecha_pago)}` : dias === 0 ? 'vence hoy' : `vence el ${fechaCorta(f.fecha_pago)}`}</span>}
            <span className="block" style={{ color: C.gris }}>
              {etiquetaOrigen(f)}{f.es_saldo_inicial ? ' · saldo anterior' : ''}
              {' · '}<button onClick={() => toggleAbonos(f)} className="underline font-bold" style={{ color: C.tinta }}>{abonado > 0 && !pagado ? `abonado ${pesos(abonado)}` : 'ver abonos'}</button>
              {!pagado && g && botonMover(f, g)}
              {!pagado && botonCerrar(f)}
            </span>
          </div>
          <div className="text-right shrink-0 tabular-nums">
            <b className="block" style={{ color: !pagado && dias != null && dias < 0 ? C.rojo : C.tinta }}>{pesos(pagado ? f.valor_original : f.saldo)}</b>
            {!pagado && abonado > 0 && <span className="text-xs" style={{ color: C.gris }}>de {pesos(f.valor_original)}</span>}
          </div>
          {!pagado && (
            <button onClick={() => abrirAbono(f.id, [f], f.saldo || 0)} disabled={marcandoId === f.id} className="shrink-0 px-3 min-h-[36px] rounded-lg text-[13px] font-bold disabled:opacity-50" style={{ background: C.fondo }}>Abonar</button>
          )}
        </div>
        {panelAbono(f.id)}
        {g && panelMover(f, g)}
        {!pagado && panelCerrar(f)}
        {listaAbonos(f)}
      </div>
    )
  }

  const tarjetaCliente = (g, pagado) => {
    const abiertoEste = abierto === g.key || g.items.length === 1 || !!q
    const lugar = [g.cliente?.edificio, g.cliente?.apto, g.cliente?.barrio].filter(Boolean).join(' · ')
    return (
      <article key={g.key} className="bg-white rounded-[18px] p-3.5 flex flex-col gap-2 min-w-0">
        <button onClick={() => setAbierto(abierto === g.key ? null : g.key)} className="flex items-start gap-3 text-left w-full">
          <div className="flex-1 min-w-0">
            <h3 className="font-extrabold text-[17px] leading-tight" style={titulo}>{g.nombre}</h3>
            <p className="text-[12.5px] truncate" style={{ color: C.gris }}>
              {[lugar, etiquetaOrigen(g.items[0]), g.items.length > 1 ? plural(g.items.length, 'crédito', 'créditos') : null].filter(Boolean).join(' · ')}
            </p>
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {!pagado && <span className="text-[12px] font-bold px-2 py-0.5 rounded-full" style={{ background: g.estado.fondo, color: g.estado.color }}>{g.estado.texto}</span>}
              {g.sinCliente && <span className="text-[12px] font-bold px-2 py-0.5 rounded-full" style={{ background: C.ambarF, color: C.ambar }}>Sin cliente ligado</span>}
            </div>
          </div>
          <div className="text-right shrink-0">
            <span className="block font-extrabold text-[20px] tabular-nums" style={{ ...titulo, color: !pagado && g.estado.peor < 0 ? C.rojo : C.tinta }}>
              {pesos(pagado ? g.items.reduce((s, f) => s + (f.valor_original || 0), 0) : g.total)}
            </span>
            {g.items.length > 1 && <span className="text-[12px] font-bold" style={{ color: C.gris }}>{abiertoEste ? 'Ocultar' : 'Ver créditos'}</span>}
          </div>
        </button>

        {!pagado && (
          <div className="flex flex-wrap gap-2">
            {g.items.length > 1 && <button onClick={() => abrirAbono(g.key, g.items, g.total)} disabled={marcandoId === g.key} className="px-3 min-h-[38px] rounded-lg text-[13px] font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>Abonar</button>}
            {g.items.length === 1 && <button onClick={() => abrirAbono(g.items[0].id, g.items, g.total)} disabled={marcandoId === g.items[0].id} className="px-3 min-h-[38px] rounded-lg text-[13px] font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>Abonar</button>}
            <button onClick={() => enviarEstado(g)} className="px-3 min-h-[38px] rounded-lg text-[13px] font-bold" style={{ background: C.fondo }}>
              {soloDigitos(g.cliente?.telefono).length >= 10 ? 'Estado de cuenta por WhatsApp' : 'Copiar estado de cuenta'}
            </button>
            <button onClick={() => estadoCuentaPdf(g)} className="px-3 min-h-[38px] rounded-lg text-[13px] font-bold" style={{ background: C.fondo }}>Estado de cuenta en PDF</button>
            {g.sinCliente && <button onClick={() => abrirLigar(g)} className="px-3 min-h-[38px] rounded-lg text-[13px] font-bold" style={{ background: C.ambarF, color: C.ambar }}>Ligar a cliente</button>}
          </div>
        )}
        {panelLigar(g)}
        {g.items.length > 1 && panelAbono(g.key)}
        {abiertoEste && <div>{g.items.map(f => g.items.length === 1 && !pagado ? (
          <div key={f.id} className="flex flex-col gap-2">
            <p className="text-[12.5px]" style={{ color: C.gris }}>
              Crédito del {fechaCorta(f.fecha_fiado)}{f.fecha_pago ? ` · ${f.fecha_pago < hoy ? 'venció' : 'vence'} el ${fechaCorta(f.fecha_pago)}` : ''}{(f.valor_original || 0) > (f.saldo || 0) ? ` · abonado ${pesos(f.valor_original - f.saldo)} de ${pesos(f.valor_original)}` : ''}{f.es_saldo_inicial ? ' · saldo anterior' : ''}
              {' · '}<button onClick={() => toggleAbonos(f)} className="underline font-bold" style={{ color: C.tinta }}>{verAbonos === f.id ? 'ocultar abonos' : 'ver abonos'}</button>
              {botonMover(f, g)}
              {botonCerrar(f)}
            </p>
            {panelAbono(f.id)}{panelMover(f, g)}{panelCerrar(f)}{listaAbonos(f)}
          </div>
        ) : filaCredito(f, pagado, g))}</div>}
      </article>
    )
  }

  const totalAntig = antig.reduce((s, v) => s + v, 0) || 1

  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader title="Cartera" subtitle={empresa?.nombre}
        actions={<>{usuario.rol === 'admin' && !deudaForm ? <button onClick={abrirDeudaAnterior} className="px-3 min-h-[36px] rounded-lg text-sm font-bold" style={{ background: C.fondo }}>Cargar deuda anterior</button> : null}{vista === 'pendientes' && <Exportar armar={reporteCartera} />}</>} />

      <div className="p-4 max-w-5xl mx-auto flex flex-col gap-4">
        <div className="flex gap-1 bg-white rounded-full p-1 self-start max-w-full overflow-x-auto" role="tablist">
          {[['pendientes', 'Por cobrar'], ['grupo', 'Entre empresas'], ['transferencias', 'Transferencias'], ['historial', 'Pagados']].map(([v, t]) => (
            <button key={v} role="tab" aria-selected={vista === v} onClick={() => irA(v)} className="px-4 min-h-[38px] rounded-full text-[13.5px] font-bold whitespace-nowrap"
              style={vista === v ? { background: C.tinta, color: '#fff' } : { color: C.gris }}>
              {t}{v === 'transferencias' && transfPendientes > 0 && <span className="ml-1.5 text-[11px] font-extrabold rounded-full px-1.5 py-0.5" style={{ background: 'var(--acento)', color: C.tinta }}>{transfPendientes}</span>}
            </button>
          ))}
        </div>

        {deudaForm && (
          <section className="bg-white rounded-[18px] p-4 flex flex-col gap-2.5">
            <div>
              <h2 className="font-extrabold text-[19px]" style={titulo}>Deuda anterior</h2>
            </div>
            <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Cliente registrado (opcional)
              <div className="mt-1 font-normal"><BuscarCliente clientes={clientes} value={deudaForm.cliente_id} onChange={id => elegirClienteDeuda(id || '')} placeholder="Buscar cliente (si no está, déjelo vacío)" className={input} style={{ borderColor: C.linea, color: C.tinta }} /></div>
            </label>
            <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Nombre del cliente
              <input type="text" value={deudaForm.nombre_cliente} list="deudores-cartera" placeholder="Escribe y escoge si ya debe"
                onChange={e => setDeudaForm({ ...deudaForm, nombre_cliente: e.target.value })} onBlur={e => elegirNombreDeuda(e.target.value)}
                className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
              <datalist id="deudores-cartera">{Object.values(deudores()).map(d => <option key={d.nombre} value={d.nombre}>{`Ya debe ${pesos(d.total)}`}</option>)}</datalist>
              {(() => { const d = deudores()[normNombre(deudaForm.nombre_cliente)]; return d ? <span className="block mt-1 font-normal" style={{ color: C.gris }}>Ya debe {pesos(d.total)}. Se suma a su misma cuenta.</span> : null })()}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Valor que debe
                <InputDinero value={deudaForm.valor} onChange={e => setDeudaForm({ ...deudaForm, valor: e.target.value })} className={input + ' font-bold mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
              </label>
              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Fecha del crédito
                <CampoFecha value={deudaForm.fecha_fiado} onChange={e => setDeudaForm({ ...deudaForm, fecha_fiado: e.target.value })} className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
              </label>
              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Fecha de pago acordada
                <CampoFecha value={deudaForm.fecha_pago} onChange={e => setDeudaForm({ ...deudaForm, fecha_pago: e.target.value })} className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }} />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Ruta (opcional)
                <select value={deudaForm.ruta_id} onChange={e => setDeudaForm({ ...deudaForm, ruta_id: e.target.value })} className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }}>
                  <option value="">Sin ruta</option>
                  {rutas.map(r => <option key={r.id} value={r.id}>{r.nombre}</option>)}
                </select>
              </label>
              <label className="text-[12.5px] font-bold" style={{ color: C.gris }}>Vendedor que cobra (opcional)
                <select value={deudaForm.vendedor_id} onChange={e => setDeudaForm({ ...deudaForm, vendedor_id: e.target.value })} className={input + ' mt-1'} style={{ borderColor: C.linea, color: C.tinta }}>
                  <option value="">Sin vendedor</option>
                  {vendedores.map(v => <option key={v.id} value={v.id}>{v.nombre}</option>)}
                </select>
              </label>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button onClick={() => setDeudaForm(null)} className="flex-1 min-h-[44px] rounded-xl text-sm font-bold" style={{ background: C.fondo }}>Cerrar</button>
              <button onClick={() => guardarDeudaAnterior(true)} disabled={guardandoDeuda} className="flex-1 min-h-[44px] rounded-xl text-sm font-bold disabled:opacity-50" style={{ background: C.suave, color: C.tinta }}>{guardandoDeuda ? 'Guardando…' : 'Guardar y cargar otra'}</button>
              <button onClick={() => guardarDeudaAnterior(false)} disabled={guardandoDeuda} className="flex-1 min-h-[44px] rounded-xl text-sm font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>Guardar</button>
            </div>
          </section>
        )}

        {vista === 'transferencias' && <div className="bg-white rounded-[18px] p-3"><TransferenciasPorVerificar usuario={usuario} onCambio={setTransfPendientes} /></div>}

        {vista === 'pendientes' && !cargando && (
          <>
            <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
              {kpi('Por cobrar a clientes', pesos(total), `${plural(deClientes.length, 'crédito', 'créditos')}`)}
              {kpi('Vencido', pesos(vencidos.reduce((s, f) => s + (f.saldo || 0), 0)), plural(new Set(vencidos.map(f => f.cliente_id || f.nombre_cliente)).size, 'cliente', 'clientes'), vencidos.length ? C.rojo : null)}
              {kpi('Vence esta semana', pesos(semana.reduce((s, f) => s + (f.saldo || 0), 0)), plural(semana.length, 'crédito', 'créditos'))}
              {deGrupo.length > 0
                ? kpi('Entre empresas del grupo', pesos(deGrupo.reduce((s, f) => s + (f.saldo || 0), 0)), gruposGrupo.map(g => g.nombre).join(', ') + ' · aparte')
                : kpi('Sin cliente ligado', String(sinCliente.length), sinCliente.length ? 'Ligarlos para cobrar por cliente' : 'Todo ligado')}
            </div>

            {total > 0 && (
              <div className="bg-white rounded-[18px] p-3.5 flex flex-col gap-2">
                <div className="flex flex-wrap justify-between gap-2"><b>Antigüedad de la cartera</b></div>
                <div className="flex h-3.5 rounded-full overflow-hidden gap-[2px]" role="img" aria-label={'Antigüedad: ' + RANGOS.map((r, i) => `${r} ${pesos(antig[i])}`).join(', ')}>
                  {antig.map((v, i) => v > 0 && <div key={i} style={{ width: `${(v / totalAntig) * 100}%`, background: COLORES.antiguedad[i] }} />)}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12.5px]">
                  {RANGOS.map((r, i) => (
                    <span key={r} className="flex items-center gap-1.5" style={{ color: C.gris }}>
                      <i className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: COLORES.antiguedad[i] }} />{r}
                      <b className="ml-auto tabular-nums" style={{ color: C.tinta }}>{pesos(antig[i])}</b>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {vista === 'historial' && <Pagados hoy={hoy} empresa={empresa} />}

        {vista === 'grupo' && (
          <EntreEmpresas usuario={usuario} onCambio={() => { cargarDebemosGrupo(); cargarFiados() }} producto={deGrupo.reduce((t, f) => t + (f.saldo || 0), 0)} debemosProducto={debemosGrupo?.reduce((t, f) => t + f.valor, 0)}>
            {gruposGrupo.length > 0 && <div className="grid gap-3 md:grid-cols-2 items-start">{gruposGrupo.map(g => tarjetaCliente(g, false))}</div>}
          </EntreEmpresas>
        )}

        {vista === 'pendientes' && (
          <div className="flex flex-col gap-2.5">
            <input id="cartera-buscar" type="search" value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar cliente, apto, edificio o barrio…"
              className={input} style={{ borderColor: C.linea, color: C.tinta }} />
            {vista === 'pendientes' && origenes.length > 1 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                {chip(!origenFiltro, () => setOrigenFiltro(''), 'Todas las rutas', 'todas')}
                {origenes.map(o => chip(origenFiltro === o.key, () => setOrigenFiltro(origenFiltro === o.key ? '' : o.key), <>{o.nombre} <span className="opacity-70 tabular-nums">{pesos(o.total)}</span></>, o.key))}
              </div>
            )}
            {vista === 'pendientes' && (
              <div className="flex flex-wrap gap-1.5 items-center">
                {chip(!estadoFiltro, () => setEstadoFiltro(''), 'Todos', 'e0')}
                {chip(estadoFiltro === 'vencidos', () => setEstadoFiltro(estadoFiltro === 'vencidos' ? '' : 'vencidos'), 'Vencidos', 'e1')}
                {chip(estadoFiltro === 'atrasados', () => setEstadoFiltro(estadoFiltro === 'atrasados' ? '' : 'atrasados'), 'Más de 8 días', 'e1b')}
                {chip(estadoFiltro === 'semana', () => setEstadoFiltro(estadoFiltro === 'semana' ? '' : 'semana'), 'Vencen esta semana', 'e2')}
                {sinCliente.length > 0 && chip(estadoFiltro === 'sinCliente', () => setEstadoFiltro(estadoFiltro === 'sinCliente' ? '' : 'sinCliente'), `Sin cliente (${sinCliente.length})`, 'e3')}
                <select value={orden} onChange={e => setOrden(e.target.value)} aria-label="Ordenar" className="ml-auto bg-white rounded-full px-3 min-h-[36px] text-[13px] font-bold outline-none" style={{ color: C.gris }}>
                  <option value="vencido">Más atrasado primero</option>
                  <option value="deuda">Mayor deuda primero</option>
                  <option value="nombre">Por nombre</option>
                </select>
              </div>
            )}
          </div>
        )}

        {vista === 'pendientes' && (cargando ? (
          <p className="text-sm py-10 text-center" style={{ color: C.gris }}>Cargando…</p>
        ) : grupos.length === 0 ? (
          <p className="text-sm py-10 text-center" style={{ color: C.gris }}>
            {deClientes.length ? 'Ningún cliente coincide con los filtros.' : 'No hay créditos pendientes.'}
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 items-start">
            {grupos.map(g => tarjetaCliente(g, false))}
          </div>
        ))}

        {vista === 'pendientes' && !cargando && cobrados.length > 0 && !q && !origenFiltro && !estadoFiltro && (
          <section className="bg-white rounded-[18px] p-3.5 flex flex-col">
            <h2 className="font-extrabold text-[17px] pb-1" style={titulo}>Cobrados al vendedor</h2>
            {cobrados.map(c => (
              <div key={c.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5" style={{ borderTop: `1px solid ${C.linea}` }}>
                <span className="flex-1 min-w-[200px] text-[13px] leading-snug">
                  <b className="block">{c.cartera_fiados?.clientes?.nombre || c.cartera_fiados?.nombre_cliente || 'Cliente'}</b>
                  <span style={{ color: C.gris }}>{c.empleados?.nombre} · {fechaCorta(c.fecha)} · {c.estado === 'cargado' ? 'se descuenta en la próxima nómina' : 'descontado en nómina'}</span>
                </span>
                <b className="tabular-nums">{pesos(c.valor)}</b>
                <span className="flex gap-2">
                  <button onClick={() => clientePago(c)} className="px-3 min-h-[36px] rounded-lg text-[13px] font-bold" style={{ background: C.fondo }}>El cliente pagó</button>
                  {esGerencia && c.estado === 'cargado' && <button onClick={() => anularCobro(c)} className="px-3 min-h-[36px] rounded-lg text-[13px] font-bold" style={{ background: C.fondo }}>Anular</button>}
                </span>
              </div>
            ))}
          </section>
        )}

        {vista === 'pendientes' && !cargando && gruposGrupo.length > 0 && !q && !origenFiltro && !estadoFiltro && (
          <section className="flex flex-col gap-2.5">
            <div>
              <h2 className="font-extrabold text-[19px]" style={titulo}>Entre empresas del grupo</h2>
            </div>
            <div className="grid gap-3 md:grid-cols-2 items-start">{gruposGrupo.map(g => tarjetaCliente(g, false))}</div>
          </section>
        )}
      </div>
    </div>
  )
}
