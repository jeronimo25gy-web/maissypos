'use client'
import { rutaSaleEseDia } from '@/lib/rutas-dias'
import { useAtras } from '@/lib/atras'
import { useState, useEffect, useRef, Fragment } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { guardarOperacion, retomar, leer } from '@/lib/operacion'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { grupoDespacho } from '@/lib/orden-productos'
import { calcularStockPorSku, filasDiferenciaDespacho } from '@/lib/inventario-helpers'
import { puedeVerModulo } from '@/lib/permisos'
import Stepper from '@/components/Stepper'
import { PageHeader } from '@/components/ui'
import InputDinero from '@/components/InputDinero'
import { cargarLotes, etiquetaLote, nombreLote, AVISO_DIAS, DIAS_FUERA_NEVERA } from '@/lib/lotes'
import { festivo, festivosAntes } from '@/lib/festivos'
import { cuentaEfectivoGeneral } from '@/lib/cuenta-pago'
import Corregir from './Corregir'
import OtroDia from './OtroDia'

export default function Despacho() {
  const [usuario, setUsuario] = useState(null)
  const [rutas, setRutas] = useState([])
  const [vendedores, setVendedores] = useState([])
  const [borradores, setBorradores] = useState([])
  const [despachoIdActual, setDespachoIdActual] = useState(null)
  const [rutaSeleccionada, setRutaSeleccionada] = useState(null)
  const [vendedorSeleccionado, setVendedorSeleccionado] = useState(null)
  const [productos, setProductos] = useState([])
  const [cantidades, setCantidades] = useState({})
  const [modoAgregar, setModoAgregar] = useState(false)
  const [existentePorSku, setExistentePorSku] = useState({})
  const [cargaEstandarPorSku, setCargaEstandarPorSku] = useState({})
  const [avisoFestivo, setAvisoFestivo] = useState('')
  // Después de un festivo: la carga de cada día por separado, para escoger de
  // qué día es este despacho (null = todas sumadas).
  const [cargasPorDia, setCargasPorDia] = useState({})
  const [diaCarga, setDiaCarga] = useState(null)
  const escogerDiaCarga = (dia) => {
    setDiaCarga(dia)
    const mapa = {}
    Object.entries(cargasPorDia).filter(([d]) => dia == null || Number(d) === dia).forEach(([, m]) => Object.entries(m).forEach(([sku, n]) => { mapa[sku] = (mapa[sku] || 0) + n }))
    setCargaEstandarPorSku(mapa)
  }
  const [baseEntregada, setBaseEntregada] = useState('')
  // Bolsas de reparto (Distri): salen del inventario de bolsas con el despacho, no se cobran a la ruta.
  const [bolsasProd, setBolsasProd] = useState([])
  const [bolsas, setBolsas] = useState({})
  const [guardando, setGuardando] = useState(false)
  const [guardado, setGuardado] = useState(false)
  const router = useRouter()
  const hayEdicionUsuario = useRef(false)
  // Borrador local recuperable (de una sesion que se dejo a medias en este
  // navegador). Se ofrece con un aviso dentro del formulario, no con confirm().
  const [autosavePendiente, setAutosavePendiente] = useState(null)
  // Tablero del dia y ayudas de la carga.
  const [ultimoPorRuta, setUltimoPorRuta] = useState({}) // ruta_id -> ultimo despacho confirmado
  const [esProduccion, setEsProduccion] = useState(false)
  const [corrigiendo, setCorrigiendo] = useState(null) // despacho que Gerencia está corrigiendo
  const [otroDia, setOtroDia] = useState(false) // Gerencia: escoger un despacho de otro día
  const [stockSku, setStockSku] = useState({})
  // Arepas: lotes por dia de produccion y regla de la ruta (viejo/fresco).
  const [lotes, setLotes] = useState({})
  const [preferencia, setPreferencia] = useState('viejo')
  const [cargandoRuta, setCargandoRuta] = useState(false)

  useEffect(() => {
    const u = localStorage.getItem('maissy_usuario')
    if (!u) { router.push('/entrar'); return }
    const parsed = JSON.parse(u)
    if (!puedeVerModulo(parsed, 'despacho', ['admin', 'auxiliar'])) { router.push('/kiosco'); return }
    setUsuario(parsed)
    supabase.from('empresas').select('modelos').eq('id', getEmpresaId()).maybeSingle().then(({ data }) => setEsProduccion((data?.modelos || []).includes('produccion')))
    cargarRutas()
    cargarVendedores()
    cargarBorradores()
  }, [])

  const cargarRutas = async () => {
    const { data } = await supabase.from('rutas').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    if (data) setRutas(data)
  }

  const cargarVendedores = async () => {
    const { data } = await supabase.from('vendedores').select('*').eq('estado', true).eq('empresa_id', getEmpresaId()).order('nombre')
    if (data) setVendedores(data)
  }

  const cargarBorradores = async () => {
    const fecha = obtenerFechaActual()
    const { data } = await supabase
      .from('despachos_encab')
      .select('*, rutas(nombre), vendedores(nombre)')
      .eq('fecha', fecha)
      .neq('estado', 'cancelado')
      .eq('empresa_id', getEmpresaId())
      .order('created_at', { ascending: false })
    if (data) setBorradores(data)
    // El ultimo despacho de cada ruta: su vendedor, su base y su carga sirven de punto de partida.
    const desde = new Date(new Date(fecha + 'T12:00:00').getTime() - 30 * 864e5).toLocaleDateString('en-CA')
    const { data: previos } = await supabase.from('despachos_encab').select('id, ruta_id, vendedor_id, fecha, total_und, created_at')
      .gte('fecha', desde).lt('fecha', fecha).in('estado', ['despachado', 'por_aprobar', 'liquidado']).eq('empresa_id', getEmpresaId())
      .order('fecha', { ascending: false }).order('created_at', { ascending: false })
    const m = {}
    ;(previos || []).forEach(d => { if (!m[d.ruta_id]) m[d.ruta_id] = d })
    setUltimoPorRuta(m)
  }

  const claveAutosaveNuevo = (rutaId) => `despacho_borrador_nuevo_${rutaId}`
  const claveAutosaveExistente = (id) => `despacho_borrador_${id}`

  useEffect(() => {
    if (!rutaSeleccionada || !hayEdicionUsuario.current) return
    const clave = despachoIdActual ? claveAutosaveExistente(despachoIdActual) : claveAutosaveNuevo(rutaSeleccionada.id)
    const snapshot = { fecha: obtenerFechaActual(), guardadoEn: Date.now(), vendedorId: vendedorSeleccionado?.id || null, baseEntregada, cantidades }
    localStorage.setItem(clave, JSON.stringify(snapshot))
  }, [rutaSeleccionada, despachoIdActual, vendedorSeleccionado, baseEntregada, cantidades])

  // Solo se marca en true desde una edicion real del usuario (elegir vendedor, escribir base
  // o cantidades), nunca durante la carga inicial de una ruta o de un borrador -- si no, el
  // efecto de arriba deja siempre un autoguardado "de hoy" apenas se abre un despacho, y el
  // recuperador de abajo lo detecta como "cambios sin guardar" aunque nadie haya tocado nada.
  //
  // Antes salia un confirm() bloqueante cada vez que en este navegador quedaba
  // un formulario a medias (bastaba con elegir vendedor y salir por el menu).
  // Ahora solo se ofrece si habia unidades o base digitadas, y se descarta solo
  // si esa ruta ya tiene un despacho guardado despues de ese borrador.
  const ofrecerRestaurarAutosave = (clave, listaVendedores, despachoGuardadoEn) => {
    setAutosavePendiente(null)
    const guardado = localStorage.getItem(clave)
    if (!guardado) return
    try {
      const snap = JSON.parse(guardado)
      if (snap.fecha !== obtenerFechaActual()) { localStorage.removeItem(clave); return }
      const unidades = Object.values(snap.cantidades || {}).reduce((s, c) => s + (parseFloat(c?.viejo) || 0) + (parseFloat(c?.nuevo) || 0), 0)
      const base = parseFloat(snap.baseEntregada) || 0
      const yaSeGuardoDespues = despachoGuardadoEn && (!snap.guardadoEn || new Date(despachoGuardadoEn).getTime() >= snap.guardadoEn)
      if ((unidades === 0 && base === 0) || yaSeGuardoDespues) { localStorage.removeItem(clave); return }
      setAutosavePendiente({ clave, snap, unidades, base, vendedor: listaVendedores.find(x => x.id === snap.vendedorId) || null })
    } catch {
      localStorage.removeItem(clave)
    }
  }

  const recuperarAutosave = () => {
    const { snap, vendedor } = autosavePendiente
    if (vendedor) setVendedorSeleccionado(vendedor)
    if (snap.baseEntregada) setBaseEntregada(snap.baseEntregada)
    if (snap.cantidades) setCantidades(prev => ({ ...prev, ...snap.cantidades }))
    hayEdicionUsuario.current = true
    setAutosavePendiente(null)
  }

  const descartarAutosave = () => {
    localStorage.removeItem(autosavePendiente.clave)
    setAutosavePendiente(null)
  }

  const cargarProductos = async (ruta) => {
    supabase.from('productos').select('sku, nombre').like('sku', 'BOL-%').eq('estado', true).eq('empresa_id', getEmpresaId()).order('sku').then(({ data }) => setBolsasProd(data || []))
    let query = supabase.from('productos').select('*').eq('estado', true).not('tipo', 'in', '(materia_prima,combo)').eq('empresa_id', getEmpresaId()).order('orden_despacho', { ascending: true, nullsFirst: false }).order('nombre')
    if (ruta.nombre === 'RUTA TAT MANRIQUE') {
      query = query.eq('categoria', 'Arepas TAT')
    } else {
      query = query.neq('categoria', 'Arepas TAT')
    }
    const { data } = await query
    if (data) {
      // Precio especial por ruta (Maestros > Rutas): si esta ruta tiene un
      // precio pactado para el sku, pisa el precio_venta de catalogo aqui
      // mismo -- asi todo lo que ya usa p.precio_venta abajo (totales,
      // precio_unitario guardado, display) queda correcto sin duplicar logica.
      if (ruta.id) {
        const { data: preciosRuta } = await supabase.from('rutas_precios').select('sku, precio_especial').eq('ruta_id', ruta.id)
        const preciosPorSku = Object.fromEntries((preciosRuta || []).map(p => [p.sku, p.precio_especial]))
        data.forEach(p => { if (preciosPorSku[p.sku] !== undefined) p.precio_venta = preciosPorSku[p.sku] })
      }
      setProductos(data)
      const initial = {}
      data.forEach(p => { initial[p.sku] = { viejo: '0', nuevo: '0' } })
      setCantidades(initial)
    }
    return data || []
  }

  const totalUnidades = () => productos.reduce((sum, p) => {
    return sum + parseFloat(cantidades[p.sku]?.viejo || 0) + parseFloat(cantidades[p.sku]?.nuevo || 0)
  }, 0)

  const totalValor = () => productos.reduce((sum, p) => {
    const t = parseFloat(cantidades[p.sku]?.viejo || 0) + parseFloat(cantidades[p.sku]?.nuevo || 0)
    return sum + t * (p.precio_venta || 0)
  }, 0)

  // Arepas: dos casillas por producto, lote anterior y lote del día. Lo del
  // lote anterior sale primero de lo más antiguo que haya en bodega (FIFO).
  const hoyStr = obtenerFechaActual()
  const ayerStr = (() => { const d = new Date(hoyStr + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toLocaleDateString('en-CA') })()
  const totalDe = (sku) => parseFloat(cantidades[sku]?.viejo || 0) + parseFloat(cantidades[sku]?.nuevo || 0)
  const anterioresDe = (sku) => (lotes[sku] || []).filter(l => l.fecha && l.fecha < hoyStr).sort((a, b) => a.fecha.localeCompare(b.fecha))
  const disponibleAnterior = (sku) => anterioresDe(sku).reduce((s, l) => s + l.cantidad, 0)
  const repartoDe = (sku) => {
    const viejo = parseFloat(cantidades[sku]?.viejo || 0) || 0
    const nuevo = parseFloat(cantidades[sku]?.nuevo || 0) || 0
    const out = []
    let resta = viejo
    for (const l of anterioresDe(sku)) {
      if (resta <= 0) break
      const q = Math.min(resta, l.cantidad)
      if (q > 0) { out.push({ fecha: l.fecha, cantidad: q }); resta -= q }
    }
    if (resta > 0) { const ult = out[out.length - 1]; if (ult) ult.cantidad += resta; else out.push({ fecha: ayerStr, cantidad: resta }) }
    if (nuevo > 0) out.push({ fecha: hoyStr, cantidad: nuevo })
    return out
  }
  const parte = (sku) => {
    if (!esProduccion) return { viejo: 0, nuevo: totalDe(sku) }
    return { viejo: parseFloat(cantidades[sku]?.viejo || 0) || 0, nuevo: parseFloat(cantidades[sku]?.nuevo || 0) || 0 }
  }
  // Al llenar con la carga estándar o el último despacho: según la ruta, primero
  // el lote anterior hasta donde alcance y el resto del lote del día, o todo del día.
  const dividir = (sku, total) => {
    const t = Number(total) || 0
    if (!esProduccion || !t || preferencia === 'fresco') return { viejo: '0', nuevo: String(t) }
    const v = Math.min(t, Math.max(0, disponibleAnterior(sku)))
    return { viejo: String(v), nuevo: String(t - v) }
  }

  // Stock (y lotes en Arepas) para mostrar en la carga.
  const prepararStock = async (despachoId) => {
    const stock = await calcularStockPorSku({ excluirDespachoId: despachoId, empresaId: getEmpresaId() })
    setStockSku(Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, v.stockActual])))
    setLotes(esProduccion ? await cargarLotes({ excluirDespachoId: despachoId }) : {})
  }

  const llenarConUltimo = async () => {
    const ult = ultimoPorRuta[rutaSeleccionada?.id]
    if (!ult) return
    const { data } = await supabase.from('despachos_detalle').select('sku, total').eq('despacho_id', ult.id).eq('empresa_id', getEmpresaId())
    hayEdicionUsuario.current = true
    setCantidades(prev => {
      const n = Object.fromEntries(Object.keys(prev).map(k => [k, { viejo: '0', nuevo: '0' }]))
      ;(data || []).forEach(d => { if (n[d.sku]) n[d.sku] = dividir(d.sku, d.total) })
      return n
    })
  }
  const llenarConEstandar = () => {
    hayEdicionUsuario.current = true
    setCantidades(prev => Object.fromEntries(Object.keys(prev).map(k => [k, dividir(k, cargaEstandarPorSku[k])])))
  }

  // otraPersona: segundo despacho de la misma ruta en el día para otro vendedor
  // (dos personas en un punto de venta). Cada uno liquida lo suyo.
  const seleccionarRuta = async (ruta, otraPersona) => {
    hayEdicionUsuario.current = false
    setDespachoIdActual(null)
    setVendedorSeleccionado(null)
    setBaseEntregada('')
    setModoAgregar(false)
    setExistentePorSku({})
    setCargaEstandarPorSku({})
    setRutaSeleccionada(ruta)
    setPreferencia(ruta.lote_preferencia || 'viejo')
    setCargandoRuta(true)
    await cargarProductos(ruta)
    // Vendedor y base: los del ultimo despacho de la ruta (o el vendedor ligado a ella).
    const ult = ultimoPorRuta[ruta.id]
    const ligados = vendedores.filter(v => v.ruta_id === ruta.id)
    const yaSalieron = new Set(borradores.filter(b => b.ruta_id === ruta.id).map(b => b.vendedor_id))
    setVendedorSeleccionado(otraPersona
      ? ligados.find(v => !yaSalieron.has(v.id)) || null
      : vendedores.find(v => v.id === ult?.vendedor_id) || (ligados.length === 1 ? ligados[0] : null))
    // Base: la configurada para la ruta (Configuración → Parámetros) o la del último despacho.
    const { data: bRuta } = await supabase.from('configuracion').select('valor').eq('parametro', 'base_ruta_' + ruta.id).eq('empresa_id', getEmpresaId()).maybeSingle()
    if (bRuta?.valor !== undefined && bRuta?.valor !== null && bRuta.valor !== '') setBaseEntregada(String(bRuta.valor))
    else if (ult) {
      const { data: b } = await supabase.from('configuracion').select('valor').eq('parametro', 'base_despacho_' + ult.id).eq('empresa_id', getEmpresaId()).maybeSingle()
      if (b?.valor) setBaseEntregada(String(b.valor))
    }
    await prepararStock(null)
    setCargandoRuta(false)

    const diaSemanaHoy = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Bogota' })).getDay()
    // Festivos: no salen rutas ni abren los puntos. El primer día después, los
    // puntos de venta llevan también la carga de los días festivos que pasaron.
    // La planta (Arepas) sí trabaja festivos.
    const hoyFecha = obtenerFechaActual()
    const antes = !esProduccion && ruta.tipo === 'punto_venta' ? festivosAntes(hoyFecha) : []
    setAvisoFestivo(esProduccion ? '' : festivo(hoyFecha) ? `Hoy es festivo (${festivo(hoyFecha)}): no salen rutas ni abren los puntos de venta.`
      : antes.length ? `Después del festivo: la carga estándar suma la del ${antes.map(f => `${DIAS_NOMBRE[f.diaSemana]} (${f.nombre})`).join(' y la del ')}.` : '')
    const { data: cargaEstandar } = await supabase
      .from('cargas_ruta')
      .select('sku, cantidad, dia_semana')
      .eq('ruta_id', ruta.id)
      .in('dia_semana', [diaSemanaHoy, ...antes.map(f => f.diaSemana)])
      .eq('empresa_id', getEmpresaId())
    setDiaCarga(null)
    const porDia = {}
    if (cargaEstandar && cargaEstandar.length > 0) {
      const mapa = {}
      cargaEstandar.forEach(c => {
        if (!(c.cantidad > 0)) return
        mapa[c.sku] = (mapa[c.sku] || 0) + Number(c.cantidad)
        const d = (porDia[c.dia_semana] = porDia[c.dia_semana] || {})
        d[c.sku] = (d[c.sku] || 0) + Number(c.cantidad)
      })
      setCargaEstandarPorSku(mapa)
    }
    // Escoger el día de la carga solo los martes después de un lunes festivo.
    setCargasPorDia(diaSemanaHoy === 2 && antes.length ? porDia : {})
    // Si otra sesion ya guardo hoy un despacho de esta ruta despues del
    // borrador local, ese borrador ya no aplica.
    const ultimoDeLaRuta = borradores.filter(b => b.ruta_id === ruta.id).map(b => b.created_at).sort().pop()
    ofrecerRestaurarAutosave(claveAutosaveNuevo(ruta.id), vendedores, ultimoDeLaRuta)
  }

  const resumirBorrador = async (d) => {
    hayEdicionUsuario.current = false
    const ruta = rutas.find(r => r.id === d.ruta_id) || d.rutas
    const vend = vendedores.find(v => v.id === d.vendedor_id) || null
    const esAgregar = d.estado === 'despachado'
    setDespachoIdActual(d.id)
    setModoAgregar(esAgregar)
    setCargaEstandarPorSku({})
    setCargasPorDia({}); setDiaCarga(d.dia_carga ?? null)
    setPreferencia(ruta?.lote_preferencia || 'viejo')
    setRutaSeleccionada({ id: d.ruta_id, nombre: d.rutas?.nombre || ruta?.nombre, lote_preferencia: ruta?.lote_preferencia })
    setVendedorSeleccionado(vend)
    const prods = await cargarProductos({ id: d.ruta_id, nombre: d.rutas?.nombre || ruta?.nombre })

    const { data: detalle } = await supabase.from('despachos_detalle').select('*').eq('despacho_id', d.id)
    const { data: config } = await supabase.from('configuracion').select('valor').eq('parametro', `base_despacho_${d.id}`).single()

    const nuevasCantidades = {}
    prods.forEach(p => { nuevasCantidades[p.sku] = { viejo: '0', nuevo: '0' } })
    const existente = {}
    ;(detalle || []).forEach(det => {
      existente[det.sku] = { viejo: det.lote_viejo_x || 0, nuevo: det.lote_nuevo_y || 0, total: det.total || 0 }
      if (!esAgregar) {
        nuevasCantidades[det.sku] = esProduccion ? { viejo: String(det.lote_viejo_x || 0), nuevo: String(det.lote_nuevo_y || 0) } : { viejo: '0', nuevo: String((det.lote_viejo_x || 0) + (det.lote_nuevo_y || 0)) }
      }
    })
    setExistentePorSku(existente)
    setCantidades(nuevasCantidades)
    if (config) setBaseEntregada(String(config.valor || ''))
    // Bolsas ya anotadas en este despacho (al agregar producto se parte de cero).
    if (!esAgregar) {
      const { data: yaB } = await supabase.from('inventario_mov').select('sku, cantidad, tipo_movimiento').eq('despacho_id', d.id).like('referencia', 'Bolsas de reparto%').eq('empresa_id', getEmpresaId())
      const b = {}
      ;(yaB || []).forEach(m => { b[m.sku] = (b[m.sku] || 0) + (m.tipo_movimiento === 'salida' ? 1 : -1) * Number(m.cantidad || 0) })
      setBolsas(Object.fromEntries(Object.entries(b).filter(([, v]) => v > 0).map(([k, v]) => [k, String(v)])))
    } else setBolsas({})
    ofrecerRestaurarAutosave(claveAutosaveExistente(d.id), vendedores, null)
    await prepararStock(esAgregar ? null : d.id)
  }

  // Misma formula que Inventario (lib/inventario-helpers): base = lo que el
  // sistema esperaba en el ultimo conteo + movimientos/devoluciones desde
  // entonces. Antes aqui se partia de lo contado y ademas se sumaba el ajuste
  // aprobado, asi que una diferencia aprobada quedaba contada dos veces.
  // En Distri, sin conteo fisico no se valida. En Arepas se valida tambien el
  // stock calculado desde produccion, pero solo como aviso (guardarComoBorrador).

  // La base sale de Efectivo cuando el despacho queda confirmado, y vuelve a
  // entrar dentro del efectivo de la liquidacion. Antes solo se registraba la
  // entrada, asi que cada base inflaba el saldo de Efectivo.
  const pasoSalidaBase = async (despachoId, fecha, empresaId, avisos) => {
    const monto = parseFloat(baseEntregada) || 0
    const tabla = 'movimientos_tesoreria'
    const existente = await leer(supabase.from(tabla).select('id, monto')
      .eq('referencia_tipo', 'base_despacho').eq('referencia_id', despachoId).eq('empresa_id', empresaId).maybeSingle())
    if (existente) {
      const donde = { id: existente.id, empresa_id: empresaId }
      if (monto <= 0) return { op: 'quitar', tabla, donde, minimo: 1 }
      return Number(existente.monto) === monto ? null : { op: 'cambiar', tabla, donde, valores: { monto }, minimo: 1 }
    }
    if (monto <= 0) return null
    const cuentaEfectivo = await cuentaEfectivoGeneral(empresaId, true)
    if (!cuentaEfectivo) { avisos.push('la salida de la base no quedó en Caja porque no hay cuenta de Efectivo configurada'); return null }
    return { op: 'crear', tabla, filas: [{
      empresa_id: empresaId, cuenta_id: cuentaEfectivo.id, fecha, tipo: 'salida', monto,
      concepto: `Base entregada ${rutaSeleccionada.nombre} - ${vendedorSeleccionado.nombre}`,
      referencia_tipo: 'base_despacho', referencia_id: despachoId
    }] }
  }

  const guardandoRef = useRef(false)
  const enviadoRef = useRef(null) // { despachoId, avisos } de lo último que se mandó
  const guardarComoBorrador = async (estadoFinal) => {
    if (guardandoRef.current) return
    guardandoRef.current = true
    try { await guardarUnaVez(estadoFinal) } catch (e) { alert(e.message) } finally { guardandoRef.current = false; setGuardando(false) }
  }
  const guardarUnaVez = async (estadoFinal) => {
    if (!rutaSeleccionada) { alert('Selecciona una ruta'); return }
    if (!vendedorSeleccionado) { alert('Selecciona el vendedor'); return }
    if (!baseEntregada) { alert('Ingresa la base entregada al vendedor'); return }
    const productosConCantidad = productos.filter(p => {
      return parseFloat(cantidades[p.sku]?.viejo || 0) + parseFloat(cantidades[p.sku]?.nuevo || 0) > 0
    })
    if (productosConCantidad.length === 0) { alert('Ingresa al menos un producto'); return }

    setGuardando(true)
    // Si el guardado anterior se quedó sin respuesta, primero se aclara ese:
    // el mismo no se repite, y las existencias ya lo verían descontado.
    const firma = JSON.stringify([despachoIdActual, modoAgregar, estadoFinal, rutaSeleccionada.id, vendedorSeleccionado.id, baseEntregada, cantidades, bolsas, lotes, preferencia, diaCarga])
    const previa = await retomar('despacho', firma)
    if (previa) { terminarGuardado(previa, estadoFinal); return }

    const [empresaRow, stockGuardar] = await Promise.all([
      leer(supabase.from('empresas').select('modelos').eq('id', getEmpresaId()).maybeSingle()),
      calcularStockPorSku({ excluirDespachoId: despachoIdActual }),
    ])
    const esProduccion = (empresaRow?.modelos || []).includes('produccion')
    const disponible = Object.fromEntries(productosConCantidad.map(p => [p.sku, stockGuardar[p.sku] && (esProduccion || !stockGuardar[p.sku].sinConteo) ? stockGuardar[p.sku].stockActual : null]))
    const faltantes = productosConCantidad
      .map(p => ({
        p,
        solicitado: parseFloat(cantidades[p.sku]?.viejo || 0) + parseFloat(cantidades[p.sku]?.nuevo || 0),
        disp: disponible[p.sku]
      }))
      .filter(f => f.disp !== null && f.solicitado > f.disp)
    if (faltantes.length > 0) {
      const detalle = faltantes.map(f => `${f.p.nombre}: disponible ${f.disp}, solicitado ${f.solicitado}`).join('\n')
      // En Arepas la produccion del dia se registra por tandas y a veces la
      // ruta sale antes de registrar lo que esta saliendo de la maquina: se
      // avisa pero se deja despachar (el inventario cuadra cuando se registre).
      if (!esProduccion) {
        alert('Stock insuficiente en bodega:\n' + detalle)
        return
      }
      if (!confirm('Stock insuficiente según la producción registrada:\n' + detalle +
        '\n\nSi hay producción pendiente por registrar, regístrela en Producción.\n\n¿Confirma el despacho?')) return
    }
    const fecha = obtenerFechaActual()
    const empresaId = getEmpresaId()
    const estadoGuardar = modoAgregar ? 'despachado' : estadoFinal

    // Todo se arma aquí y se manda en un solo envío: queda el despacho con sus
    // renglones, la base y las bolsas, o no queda nada.
    const despachoId = despachoIdActual || crypto.randomUUID()
    const avisos = []
    const pasos = []
    const cambioAfuera = 'Este despacho cambió mientras lo editaba. Vuelva a abrirlo.'
    let detalleExistente = []
    let estadoActual = null
    // Si mientras se llenaba la pantalla la ruta ya se liquidó, agregar aquí
    // la devolvería a "en la calle" y lo agregado no quedaría en la
    // liquidación. Lo que salió después de liquidar se arregla con Corregir.
    if (despachoIdActual) {
      const actual = await leer(supabase.from('despachos_encab').select('estado').eq('id', despachoId).maybeSingle())
      if (!actual || actual.estado === 'cancelado' || (modoAgregar && actual.estado !== 'despachado') || (!modoAgregar && !['borrador', 'despachado'].includes(actual.estado))) {
        alert(actual?.estado === 'liquidado' || actual?.estado === 'por_aprobar'
          ? `${rutaSeleccionada.nombre} ya se liquidó (o está por aprobar): no se le puede agregar producto desde aquí. Si de verdad salió más producto, Gerencia lo corrige con "Corregir otro día" para que cuadren el inventario y la liquidación.`
          : cambioAfuera)
        return
      }
      estadoActual = actual.estado
      detalleExistente = await leer(supabase.from('despachos_detalle').select('id, sku, lote_viejo_x, lote_nuevo_y, total, precio_unitario, created_at').eq('despacho_id', despachoId))
    }

    let totalExistenteUnd = 0
    let totalExistenteValor = 0
    if (modoAgregar) {
      detalleExistente.forEach(d => {
        totalExistenteUnd += d.total || 0
        totalExistenteValor += (d.total || 0) * (productos.find(p => p.sku === d.sku)?.precio_venta || 0)
      })
    }

    const payloadEncab = {
      empresa_id: empresaId,
      // Agregar producto no cambia el día del despacho (separaría su liquidación).
      ...(modoAgregar ? {} : { fecha }),
      ruta_id: rutaSeleccionada.id,
      vendedor_id: vendedorSeleccionado.id,
      estado: estadoGuardar,
      total_und: totalExistenteUnd + totalUnidades(),
      total_valor: totalExistenteValor + totalValor(),
      ...(modoAgregar ? {} : { hora_cargue: estadoGuardar === 'despachado' ? new Date().toISOString() : null, dia_carga: diaCarga })
    }

    pasos.push(despachoIdActual
      ? { op: 'cambiar', tabla: 'despachos_encab', donde: { id: despachoId, estado: estadoActual }, valores: payloadEncab, minimo: 1, aviso: cambioAfuera }
      : { op: 'crear', tabla: 'despachos_encab', filas: [{ id: despachoId, ...payloadEncab }] })

    // no se puede borrar despachos_detalle/configuracion (RLS solo permite update/insert),
    // asi que cada producto se actualiza si ya existia o se inserta si es nuevo
    const detalleExistentePorSku = {}
    detalleExistente.forEach(d => { detalleExistentePorSku[d.sku] = d })

    // Lo que no cambió no se vuelve a grabar.
    const nuevos = []
    const cambios = []
    for (const p of productos) {
      const adicionViejo = parte(p.sku).viejo
      const adicionNuevo = parte(p.sku).nuevo
      const previo = detalleExistentePorSku[p.sku]
      if (modoAgregar && adicionViejo + adicionNuevo === 0) continue
      const viejoFinal = (modoAgregar ? (previo?.lote_viejo_x || 0) : 0) + adicionViejo
      const nuevoFinal = (modoAgregar ? (previo?.lote_nuevo_y || 0) : 0) + adicionNuevo
      const payloadDetalle = {
        empresa_id: p.empresa_id,
        despacho_id: despachoId,
        sku: p.sku,
        lote_viejo_x: viejoFinal,
        lote_nuevo_y: nuevoFinal,
        total: viejoFinal + nuevoFinal,
        precio_unitario: p.precio_venta
      }
      if (previo) {
        const igual = Number(previo.lote_viejo_x || 0) === viejoFinal && Number(previo.lote_nuevo_y || 0) === nuevoFinal &&
          Number(previo.total || 0) === payloadDetalle.total && Number(previo.precio_unitario || 0) === Number(p.precio_venta || 0)
        if (!igual) cambios.push({ id: previo.id, payloadDetalle })
      } else if (payloadDetalle.total > 0) {
        nuevos.push(payloadDetalle)
      }
    }
    if (nuevos.length) pasos.push({ op: 'crear', tabla: 'despachos_detalle', filas: nuevos })
    const anterior = (id) => detalleExistente.find(d => d.id === id)
    cambios.forEach(c => pasos.push({ op: 'cambiar', tabla: 'despachos_detalle', donde: { id: c.id, total: anterior(c.id).total }, valores: c.payloadDetalle, minimo: 1, aviso: cambioAfuera }))
    // Un renglón que ya existía y que el último conteo ya tenía en cuenta:
    // la diferencia se anota aparte para que sí salga del inventario.
    if (estadoGuardar === 'despachado' && cambios.length) {
      pasos.push({ op: 'crear', tabla: 'inventario_mov', filas: await filasDiferenciaDespacho({
        empresaId, despacho: { id: despachoId, fecha },
        cambios: cambios.map(c => { const d = anterior(c.id); return { sku: d.sku, dif: c.payloadDetalle.total - Number(d.total || 0), creado: d.created_at } }),
        referencia: `Despacho · ${rutaSeleccionada.nombre} (agregado después del conteo)`,
      }) })
    }

    const parametroBase = `base_despacho_${despachoId}`
    const hayBase = despachoIdActual ? await leer(supabase.from('configuracion').select('id').eq('parametro', parametroBase).eq('empresa_id', empresaId).limit(1)) : []
    pasos.push(hayBase.length
      ? { op: 'cambiar', tabla: 'configuracion', donde: { parametro: parametroBase, empresa_id: empresaId }, valores: { valor: String(baseEntregada) }, minimo: 1 }
      : { op: 'crear', tabla: 'configuracion', filas: [{ empresa_id: empresaId, parametro: parametroBase, valor: String(baseEntregada) }] })

    if (estadoGuardar === 'despachado' && esProduccion) {
      // De que dia de produccion salio cada producto. Al confirmar se
      // reemplaza; al agregar producto se suma lo nuevo.
      if (!modoAgregar && despachoIdActual) pasos.push({ op: 'quitar', tabla: 'lotes_salida', donde: { despacho_id: despachoId, empresa_id: empresaId } })
      pasos.push({ op: 'crear', tabla: 'lotes_salida', filas: productos.flatMap(p => repartoDe(p.sku).map(x => ({ empresa_id: empresaId, despacho_id: despachoId, sku: p.sku, fecha_lote: x.fecha, cantidad: x.cantidad }))) })
    }
    if (estadoGuardar === 'despachado') {
      pasos.push(await pasoSalidaBase(despachoId, fecha, empresaId, avisos))
      // Bolsas de reparto: salida de inventario ligada al despacho. Los movimientos no se
      // borran: al reconfirmar se registra solo la diferencia contra lo ya anotado.
      const yaBolsas = await leer(supabase.from('inventario_mov').select('sku, cantidad, tipo_movimiento').eq('despacho_id', despachoId).like('referencia', 'Bolsas de reparto%').eq('empresa_id', empresaId))
      const previo = {}
      yaBolsas.forEach(m => { previo[m.sku] = (previo[m.sku] || 0) + (m.tipo_movimiento === 'salida' ? 1 : -1) * Number(m.cantidad || 0) })
      pasos.push({ op: 'crear', tabla: 'inventario_mov', filas: bolsasProd.map(b => {
        const nueva = parseFloat(bolsas[b.sku]) || 0
        const dif = modoAgregar ? nueva : nueva - (previo[b.sku] || 0)
        return dif ? { empresa_id: empresaId, sku: b.sku, cantidad: Math.abs(dif), fecha, tipo_movimiento: dif > 0 ? 'salida' : 'entrada', referencia: `Bolsas de reparto · ${rutaSeleccionada.nombre}${dif < 0 ? ' (corrección)' : ''}`, despacho_id: despachoId } : null
      }).filter(Boolean) })
    }

    enviadoRef.current = { despachoId, avisos }
    terminarGuardado(await guardarOperacion({ tipo: 'despacho', firma, empresaId, usuario: usuario?.nombre, pasos }), estadoFinal)
  }

  const terminarGuardado = (r, estadoFinal) => {
    if (!r.ok) {
      // Lo anterior sí entró pero con otros datos: se vuelve a la lista, para
      // que al abrirlo de nuevo se cambie ese y no se cree otro despacho.
      alert(r.anterior ? 'El despacho sí había quedado guardado, con los datos de antes de su último cambio. Ábralo de la lista para cambiarlo.' : r.mensaje)
      if (r.anterior) { hayEdicionUsuario.current = false; localStorage.removeItem(claveAutosaveNuevo(rutaSeleccionada.id)); setAutosavePendiente(null); setBolsas({}); volverAlInicio() }
      return
    }
    const { despachoId, avisos } = enviadoRef.current
    const estadoGuardar = modoAgregar ? 'despachado' : estadoFinal
    setDespachoIdActual(despachoId)
    if (estadoGuardar === 'despachado') setBolsas({})
    if (avisos.length) alert('El despacho quedó guardado. Revise: ' + avisos.join('; ') + '.')

    localStorage.removeItem(claveAutosaveNuevo(rutaSeleccionada.id))
    localStorage.removeItem(claveAutosaveExistente(despachoId))
    hayEdicionUsuario.current = false
    setAutosavePendiente(null)

    if (modoAgregar) {
      alert(`Se agregaron ${totalUnidades()} unidades adicionales a ${rutaSeleccionada.nombre}.`)
      setRutaSeleccionada(null)
      setVendedorSeleccionado(null)
      setDespachoIdActual(null)
      setBaseEntregada('')
      setModoAgregar(false)
      setExistentePorSku({})
      cargarBorradores()
    } else if (estadoGuardar === 'despachado') {
      setGuardado(true)
    } else {
      alert('Borrador guardado. Podes retomarlo mas tarde desde esta misma pantalla.')
      setRutaSeleccionada(null)
      setVendedorSeleccionado(null)
      setDespachoIdActual(null)
      setBaseEntregada('')
      cargarBorradores()
    }
  }

  // Grupos en el orden en que se carga el carro (lib/orden-productos).
  const categorias = [...new Set(productos.map(grupoDespacho))]

  // Navegacion tipo Excel en la grilla de cantidades.
  const navegarGrilla = (e, col, fila) => {
    const ir = (c, f) => {
      const el = document.querySelector(`[data-grilla="${c}"][data-fila="${f}"]`)
      // La pantalla acompaña, igual que en Liquidación y el resto del sistema.
      if (el) { e.preventDefault(); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); try { el.select() } catch { /* sin selección */ } }
    }
    if (e.key === 'Enter' || e.key === 'ArrowDown') ir(col, fila + 1)
    else if (e.key === 'ArrowUp') ir(col, fila - 1)
    else if (e.key === 'ArrowRight' && col === 'viejo') ir('nuevo', fila)
    else if (e.key === 'ArrowLeft' && col === 'nuevo') ir('viejo', fila)
  }

  // Ya estamos en /despacho: router.push a la misma ruta no remonta la
  // pantalla, asi que hay que limpiar el estado a mano para volver a la lista.
  const volverAlInicio = () => {
    setGuardado(false)
    setRutaSeleccionada(null)
    setVendedorSeleccionado(null)
    setDespachoIdActual(null)
    setBaseEntregada('')
    setModoAgregar(false)
    setExistentePorSku({})
    setCargaEstandarPorSku({})
    setCargasPorDia({}); setDiaCarga(null)
    cargarBorradores()
  }

  // ---------- pantalla (linea de Mi ruta) ----------
  const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: 'var(--hoja)', linea: '#E3E1D8', suave: '#EFEDE6', neutro: '#E9E4D6', rojo: 'var(--rojo)', rojoF: 'var(--rojo-suave)', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8' }
  const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
  const $ = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO')
  const millones = (n) => n >= 1e6 ? '$' + (n / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 2 }) + ' M' : $(n)
  const tarjeta = 'bg-white rounded-[18px] p-3.5 min-w-0'
  const pill = (texto, color, fondo, punto) => <span className="inline-flex items-center gap-1.5 text-[12px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap" style={{ color, background: fondo }}>{punto && <i className="w-[7px] h-[7px] rounded-full" style={{ background: 'var(--acento)' }} />}{texto}</span>
  const hora = (iso) => iso ? new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }) : ''
  const diaSemana = new Date(hoyStr + 'T12:00:00').getDay()
  const DIAS_NOMBRE = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
  // "Lunes a Viernes", "Lunes a Sabado", "Lunes, Miercoles"... sin dato = lunes a sabado.
  const saleHoy = (r) => rutaSaleEseDia(r, diaSemana)
  const colorLote = (l) => l.diasParaVencer != null && l.diasParaVencer <= AVISO_DIAS ? [C.rojo, C.rojoF] : l.fecha && l.fecha < hoyStr ? [C.ambar, C.ambarF] : [C.verde, C.verdeF]
  const textoReparto = (r) => r.map(x => `${x.cantidad} del ${nombreLote(x.fecha)}`).join(' + ')

  // Atrás (celular o navegador) vuelve a escoger la ruta.
  const atrasRuta = useAtras(!!rutaSeleccionada, () => {
    if (rutaSeleccionada) localStorage.removeItem(despachoIdActual ? claveAutosaveExistente(despachoIdActual) : claveAutosaveNuevo(rutaSeleccionada.id))
    setAutosavePendiente(null); setRutaSeleccionada(null); setModoAgregar(false); setExistentePorSku({}); setEditandoReparto(null)
  })
  if (guardado) return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: C.fondo, color: C.tinta }}>
      <div className="bg-white rounded-[22px] p-7 text-center max-w-md w-full flex flex-col items-center gap-3">
        <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{ background: C.verdeF }} aria-hidden="true">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke={C.verde} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg>
        </div>
        <h2 className="font-extrabold text-[24px]" style={titulo}>Despacho confirmado</h2>
        <p style={{ color: C.gris }}>{rutaSeleccionada?.nombre} · {vendedorSeleccionado?.nombre}</p>
        <p className="font-extrabold text-[28px] tabular-nums" style={titulo}>{totalUnidades().toLocaleString('es-CO')} unidades</p>
        <p className="text-[14px]" style={{ color: C.gris }}>Base {$(baseEntregada)}</p>
        <div className="grid grid-cols-2 gap-2 w-full">
          <button onClick={() => router.push(despachoIdActual ? `/imprimir?despacho=${despachoIdActual}` : '/imprimir')} className="min-h-[48px] rounded-2xl font-bold" style={{ background: C.fondo }}>Imprimir hoja</button>
          <button onClick={volverAlInicio} className="min-h-[48px] rounded-2xl font-bold text-white" style={{ background: 'var(--primario)' }}>Otra ruta</button>
        </div>
      </div>
    </div>
  )

  // ---------- 1. Tablero de rutas del dia ----------
  if (!rutaSeleccionada) {
    const deHoy = (rutaId) => borradores.filter(b => b.ruta_id === rutaId)
    const confirmados = borradores.filter(b => b.estado !== 'borrador')
    const salen = rutas.filter(saleHoy)
    const noSalen = rutas.filter(r => !saleHoy(r))
    const despachadas = salen.filter(r => deHoy(r.id).some(b => b.estado !== 'borrador')).length
    const estadoDe = (r) => {
      const ds = deHoy(r.id), conf = ds.filter(b => b.estado !== 'borrador')
      return conf.some(b => b.estado === 'liquidado') ? 'liquidada' : conf.some(b => b.estado === 'por_aprobar') ? 'aprobar' : conf.length ? 'calle' : ds.length ? 'borrador' : 'sin'
    }
    const COLOR_ESTADO = { liquidada: C.verde, aprobar: C.verde, calle: C.verde, borrador: C.ambar, sin: C.suave }
    const FONDO_ESTADO = { liquidada: C.verdeF, aprobar: 'var(--acento)', calle: 'var(--acento)', borrador: 'var(--acento)' }
    const siguiente = salen.find(r => estadoDe(r) === 'sin')?.id
    const faltan = salen.filter(r => ['sin', 'borrador'].includes(estadoDe(r)))
    const GRUPOS = [['Por despachar', ['sin', 'borrador']], ['En la calle', ['calle']], ['Por aprobar', ['aprobar']], ['Liquidadas', ['liquidada']]]
    const borradoresHoy = (l) => l.filter(b => b.estado === 'borrador').length
    const tarjetaRuta = (r) => {
      const ds = deHoy(r.id)
      const conf = ds.filter(b => b.estado !== 'borrador')
      const borr = ds.find(b => b.estado === 'borrador')
      const ult = ultimoPorRuta[r.id]
      const und = conf.reduce((s, b) => s + (b.total_und || 0), 0)
      const valor = conf.reduce((s, b) => s + (b.total_valor || 0), 0)
      const estado = conf.some(b => b.estado === 'liquidado') ? pill('Liquidada', C.verde, C.verdeF)
        : conf.some(b => b.estado === 'por_aprobar') ? pill('Por aprobar', C.ambar, C.ambarF)
          : conf.length ? pill('En la calle', C.tinta, C.neutro, true)
            : borr ? pill('Borrador', C.ambar, C.ambarF) : pill('Sin despachar', C.gris, C.suave)
      const nombresHoy = [...new Set([...conf, ...(borr ? [borr] : [])].map(b => b.vendedores?.nombre).filter(Boolean))]
      const vend = nombresHoy.join(' y ') || vendedores.find(v => v.id === ult?.vendedor_id)?.nombre || vendedores.filter(v => v.ruta_id === r.id).map(v => v.nombre).join(', ')
      // Nombre corto de cada persona; si dos empiezan igual, el nombre completo.
      const primeros = conf.map(b => b.vendedores?.nombre?.split(' ')[0] || '')
      const quien = (b) => { const p = b.vendedores?.nombre?.split(' ')[0] || ''; return primeros.filter(x => x === p).length > 1 ? b.vendedores?.nombre || '' : p }
      // Un "+ Agregar" por cada persona que ya salió hoy.
      const porPersona = Object.values(conf.filter(b => b.estado === 'despachado').reduce((m, b) => { if (!m[b.vendedor_id]) m[b.vendedor_id] = b; return m }, {}))
      return (
        <article data-fila key={r.id} className={tarjeta + ' flex flex-col gap-2.5'}>
          <div className="flex justify-between gap-3 items-start">
            <div className="min-w-0">
              <h3 className="font-extrabold text-[17px] leading-tight" style={titulo}>{r.nombre}</h3>
              <p className="text-[13px]" style={{ color: C.gris }}>
                {vend || 'Sin vendedor'}
                {conf.length ? ` · salió ${hora(conf[conf.length - 1].hora_cargue || conf[conf.length - 1].created_at)}` : borr ? ` · guardado ${hora(borr.created_at)}` : ''}
              </p>
            </div>
            {estado}
          </div>
          {!conf.length && !borr && ult && <p className="text-[13.5px]" style={{ color: C.gris }}>Última salida <b className="text-[17px] tabular-nums" style={{ ...titulo, color: C.tinta }}>{Number(ult.total_und).toLocaleString('es-CO')}</b> und</p>}
          {(conf.length > 0 || borr) && (
            <div className="grid grid-cols-2 gap-1.5">
              {[['Unidades', (conf.length ? und : borr.total_und || 0).toLocaleString('es-CO')], ['Valor', millones(conf.length ? valor : borr.total_valor || 0)]].map(([t, v]) => (
                <div key={t} className="rounded-xl px-2.5 py-1.5" style={{ background: FONDO_ESTADO[estadoDe(r)] || C.fondo, color: '#1C1B19' }}><span className="block text-[11.5px] font-bold">{t}</span><b className="tabular-nums text-[17px]" style={titulo}>{v}</b></div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {conf.length === 0 && !borr && <button onClick={() => seleccionarRuta(r)} className="px-4 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={r.id === siguiente ? { background: 'var(--primario)', color: '#fff' } : { background: C.suave, color: C.tinta }}>Despachar</button>}
            {borr && <button onClick={() => resumirBorrador(borr)} className="px-4 min-h-[40px] rounded-xl text-[13.5px] font-bold text-white" style={{ background: 'var(--primario)' }}>Terminar y despachar</button>}
            {conf.filter(b => b.dia_carga != null).map(b => <span key={'c' + b.id} className="self-center text-[12.5px] font-bold" style={{ color: C.gris }}>{b.vendedores?.nombre?.split(' ')[0]} · {DIAS_NOMBRE[b.dia_carga]}</span>)}
            {porPersona.map(b => <button key={b.id} onClick={() => resumirBorrador(b)} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>{porPersona.length > 1 ? `+ Agregar a ${quien(b)}`.trim() : '+ Agregar producto'}</button>)}
            {usuario?.gerencia && conf.filter(b => b.estado === 'despachado').map(b => <button key={'k' + b.id} onClick={() => { setCorrigiendo(b); window.scrollTo({ top: 0, behavior: 'smooth' }) }} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>{conf.length > 1 ? `Corregir ${quien(b)}`.trim() : 'Corregir'}</button>)}
            {conf.length > 0 && !borr && <button onClick={() => seleccionarRuta(r, true)} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>+ Otra persona</button>}
            {conf.map(b => <button key={'h' + b.id} onClick={() => router.push(`/imprimir?despacho=${b.id}`)} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave }}>{conf.length > 1 ? `Hoja ${quien(b)}`.trim() : 'Hoja'}</button>)}
          </div>
        </article>
      )
    }
    return (
      <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
        <PageHeader buscar="Despacho" title="Despacho" subtitle={new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })}
          actions={<>
            <button onClick={() => router.push('/despacho/cargas')} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Cargas base</button>
            {usuario?.gerencia && <button onClick={() => { setOtroDia(true); setCorrigiendo(null) }} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Corregir otro día</button>}
            {confirmados.length > 1 ? <button onClick={() => router.push(`/imprimir?fecha=${obtenerFechaActual()}`)} className="px-3 min-h-[40px] rounded-xl text-[13.5px] font-bold" style={{ background: C.suave, color: C.tinta }}>Hojas del día</button> : null}
          </>} />
        <div className="p-4 max-w-6xl mx-auto flex flex-col gap-4">
          {otroDia && !corrigiendo && <OtroDia onCorregir={b => { setCorrigiendo(b); window.scrollTo({ top: 0, behavior: 'smooth' }) }} onCerrar={() => setOtroDia(false)} />}
          {corrigiendo && <Corregir despacho={corrigiendo} esProduccion={esProduccion} usuario={usuario} onCerrar={() => setCorrigiendo(null)} onListo={() => { setCorrigiendo(null); cargarBorradores() }} />}
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className={tarjeta + ' flex flex-col gap-1.5 col-span-2 lg:col-span-1'}>
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Despachadas</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={titulo}>{despachadas} de {salen.length}</span>
              <div className="flex gap-1" role="img" aria-label={`${despachadas} de ${salen.length} rutas despachadas`}>
                {salen.map(r => <span key={r.id} title={r.nombre} className="flex-1 h-2.5 rounded-full" style={{ background: COLOR_ESTADO[estadoDe(r)] }} />)}
              </div>
            </div>
            <div className={tarjeta + ' flex flex-col gap-0.5'}>
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Por despachar</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={{ ...titulo, color: faltan.length ? C.rojo : C.verde }}>{faltan.length}</span>
              {borradoresHoy(borradores) > 0 && <span className="text-[12.5px]" style={{ color: C.gris }}>{borradoresHoy(borradores)} en borrador</span>}
            </div>
            <div className={tarjeta + ' flex flex-col gap-0.5'}>
              <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Unidades en ruta</span>
              <span className="font-extrabold text-[24px] tabular-nums leading-tight" style={titulo}>{confirmados.reduce((s, b) => s + (b.total_und || 0), 0).toLocaleString('es-CO')}</span>
              <span className="text-[12.5px]" style={{ color: C.gris }}>{millones(confirmados.reduce((s, b) => s + (b.total_valor || 0), 0))}</span>
            </div>
          </div>
          {GRUPOS.map(([nombre, estados]) => {
            const lista = salen.filter(r => estados.includes(estadoDe(r)))
            if (!lista.length) return null
            return (
              <section key={nombre} className="flex flex-col gap-2.5" aria-label={nombre}>
                <h2 className="m-0 flex items-center gap-2 font-extrabold text-[21px] leading-[26px]" style={titulo}>{nombre}<span className="text-[12.5px] font-extrabold rounded-full min-w-[24px] h-6 px-2 inline-flex items-center justify-center" style={{ background: 'var(--acento)', color: '#1C1B19', fontFamily: 'var(--font-texto), system-ui, sans-serif' }}>{lista.length}</span></h2>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 items-start">{lista.map(tarjetaRuta)}</div>
              </section>
            )
          })}
          {noSalen.length > 0 && (
            <div className="flex flex-col gap-2">
              <h2 className="m-0 font-extrabold text-[21px] leading-[26px]" style={{ ...titulo, color: C.gris }}>No salen hoy</h2>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 items-start opacity-80">{noSalen.map(tarjetaRuta)}</div>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ---------- 2. Cargar una ruta ----------
  const conCantidad = productos.filter(p => totalDe(p.sku) > 0)
  const noAlcanza = productos.filter(p => stockSku[p.sku] != null && totalDe(p.sku) > Math.max(0, stockSku[p.sku]))
  let fila = -1
  return (
    <div style={{ background: C.fondo, minHeight: '100vh', color: C.tinta }}>
      <PageHeader buscar="Despacho" title="Despacho" subtitle={`${rutaSeleccionada.nombre}${modoAgregar ? ' · agregar producto' : ''}`}
        onBack={atrasRuta} />
      <div className="p-4 max-w-6xl mx-auto flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-extrabold text-[24px] leading-tight" style={titulo}>{rutaSeleccionada.nombre}</h1>
            <p style={{ color: C.gris }}>{modoAgregar ? `Ya salió con ${Object.values(existentePorSku).reduce((s, e) => s + e.total, 0)} und · lo que pongas se suma` : `${DIAS_NOMBRE[diaSemana]} ${new Date(hoyStr + 'T12:00:00').getDate()}`}{rutaSeleccionada.nombre === 'RUTA TAT MANRIQUE' ? ' · solo referencias TAT' : ''}</p>
          </div>
        </div>

        {autosavePendiente && (
          <div className="rounded-2xl px-3.5 py-3 flex flex-wrap items-center justify-between gap-2" style={{ background: C.ambarF }}>
            <span className="text-[14px]" style={{ color: C.ambar }}><b>Quedó un despacho sin terminar en este navegador:</b> {autosavePendiente.unidades} und{autosavePendiente.base ? ` · base ${$(autosavePendiente.base)}` : ''}{autosavePendiente.vendedor ? ` · ${autosavePendiente.vendedor.nombre}` : ''}</span>
            <span className="flex gap-2"><button onClick={recuperarAutosave} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold" style={{ background: '#fff', color: C.tinta }}>Recuperar</button><button onClick={descartarAutosave} className="px-3 min-h-[36px] rounded-xl text-[13px] font-bold bg-white">Descartar</button></span>
          </div>
        )}

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_310px] items-start">
          <div className="flex flex-col gap-3 min-w-0">
            {!modoAgregar && (
              <div className={tarjeta + ' flex flex-col gap-2.5'}>
                <div className="flex justify-between gap-2 flex-wrap"><b>Vendedor</b></div>
                <div className="flex flex-wrap gap-1.5">
                  {vendedores.map(v => (
                    <button key={v.id} onClick={() => { hayEdicionUsuario.current = true; setVendedorSeleccionado(v) }} aria-pressed={vendedorSeleccionado?.id === v.id}
                      className="px-3 min-h-[36px] rounded-full text-[13px] font-bold" style={vendedorSeleccionado?.id === v.id ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave, color: C.gris }}>{v.nombre}</button>
                  ))}
                </div>
                {avisoFestivo && <div className="rounded-xl px-3 py-2 text-[13.5px] font-bold" style={{ background: '#FFF4CC', color: '#8A5A00' }}>{avisoFestivo}</div>}
                {Object.keys(cargasPorDia).length > 1 && (
                  <div className="flex flex-col gap-1.5">
                    <b>Día de la carga</b>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Día de la carga">
                      {(() => { const dias = Object.keys(cargasPorDia).map(Number).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); const may = (d) => DIAS_NOMBRE[d].replace(/^./, c => c.toUpperCase()); return [...dias.map(d => [d, may(d)]), [null, dias.map(d => DIAS_NOMBRE[d]).join(' y ').replace(/^./, c => c.toUpperCase())]] })().map(([d, t]) => (
                        <button key={t} type="button" aria-pressed={diaCarga === d} onClick={() => escogerDiaCarga(d)} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold"
                          style={diaCarga === d ? { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 2px ${C.tinta}` } : { background: C.suave, color: C.gris }}>{t}</button>
                      ))}
                    </div>
                  </div>
                )}
                <b className="mt-1">Llenar la tabla</b>
                <div className="flex flex-wrap gap-2">
                  {Object.keys(cargaEstandarPorSku).length > 0 && <button onClick={llenarConEstandar} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold" style={{ background: C.suave, color: C.tinta }}>Usar carga estándar {Object.keys(cargasPorDia).length > 1 ? (diaCarga == null ? `de ${Object.keys(cargasPorDia).map(Number).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => DIAS_NOMBRE[d]).join(' y ')}` : `del ${DIAS_NOMBRE[diaCarga]}`) : `del ${DIAS_NOMBRE[diaSemana]}`}</button>}
                  {ultimoPorRuta[rutaSeleccionada.id] && <button onClick={llenarConUltimo} className="px-3 min-h-[38px] rounded-xl text-[13px] font-bold" style={{ background: C.suave }}>Igual al último despacho ({new Date(ultimoPorRuta[rutaSeleccionada.id].fecha + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' })})</button>}
                  {!Object.keys(cargaEstandarPorSku).length && !ultimoPorRuta[rutaSeleccionada.id] && <span className="text-[13px]" style={{ color: C.gris }}>Esta ruta no tiene carga estándar ni despachos anteriores.</span>}
                </div>
              </div>
            )}

            <div className={tarjeta + ' flex flex-col gap-1'}>
              {cargandoRuta ? <p className="text-sm py-8 text-center" style={{ color: C.gris }}>Cargando…</p> : (
                <div className="overflow-x-auto -mx-1 px-1">
                  <table className="w-full text-[14px] tabular-nums" style={{ minWidth: esProduccion ? 600 : 420 }}>
                    <thead>
                      <tr className="text-[11.5px] uppercase tracking-wide" style={{ color: C.gris }}>
                        <th className="text-left font-bold py-1.5">Producto</th>
                        <th className="font-bold text-left">{esProduccion ? 'En bodega, por lote' : 'En bodega'}</th>
                        {!modoAgregar && <th className="font-bold">Estándar</th>}
                        {esProduccion ? <>
                          <th className="font-bold">{modoAgregar ? 'Agrega · ' : ''}Lote anterior</th>
                          <th className="font-bold">{modoAgregar ? 'Agrega · ' : ''}Lote del día</th>
                        </> : <th className="font-bold">{modoAgregar ? 'Agrega' : 'Sale'}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {categorias.map(cat => (
                        <Fragment key={cat}>
                          <tr><td colSpan={5} className="pt-3 pb-1 text-[11.5px] font-extrabold uppercase tracking-wider" style={{ color: C.gris }}>{cat}</td></tr>
                          {productos.filter(p => grupoDespacho(p) === cat).map(p => {
                            fila += 1
                            const i = fila
                            const total = totalDe(p.sku)
                            const stock = stockSku[p.sku]
                            const falta = stock != null && total > Math.max(0, stock)
                            const lts = lotes[p.sku] || []
                            const rep = esProduccion && total > 0 ? repartoDe(p.sku) : []
                            const viejo = parseFloat(cantidades[p.sku]?.viejo || 0) || 0
                            const dispAnt = disponibleAnterior(p.sku)
                            const anteriores = rep.filter(x => x.fecha < hoyStr)
                            const casilla = (col, valor) => (
                              <input type="text" inputMode="decimal" value={valor ?? ''} placeholder="0" data-grilla={col} data-fila={i} aria-label={`${col === 'viejo' ? 'Lote anterior' : esProduccion ? 'Lote del día' : 'Sale'} ${p.nombre}`}
                                onFocus={e => e.target.select()} onKeyDown={e => navegarGrilla(e, col, i)}
                                onChange={e => { hayEdicionUsuario.current = true; const v = e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''); setCantidades(prev => ({ ...prev, [p.sku]: { ...(prev[p.sku] || { viejo: '0', nuevo: '0' }), [col]: v } })) }}
                                className="w-[72px] text-center rounded-xl min-h-[40px] font-bold bg-white border outline-none focus:border-[#1C1B19]" style={{ borderColor: falta || (col === 'viejo' && viejo > dispAnt) ? C.rojo : C.linea }} />
                            )
                            return (
                              <Fragment key={p.sku}>
                                <tr style={{ borderTop: `1px solid ${C.linea}` }}>
                                  <td className="py-2 pr-2 min-w-[150px]">
                                    <b className="block leading-tight">{p.nombre}</b>
                                    <span className="text-[12px]" style={{ color: C.gris }}>{$(p.precio_venta)}{modoAgregar && existentePorSku[p.sku] ? ` · ya lleva ${existentePorSku[p.sku].total}` : ''}</span>
                                  </td>
                                  <td className="py-2">
                                    {esProduccion ? (
                                      <div className="flex flex-wrap gap-1">
                                        {lts.length === 0 ? <span className="text-[12.5px]" style={{ color: C.gris }}>{stock != null ? Math.max(0, stock) : '—'}</span>
                                          : lts.map(l => { const [c, f] = colorLote(l); return <span key={l.fecha || 'x'} className="text-[12px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ color: c, background: f }}>{l.cantidad} · {etiquetaLote(l.fecha)}</span> })}
                                      </div>
                                    ) : <span style={{ color: falta ? C.rojo : C.tinta, fontWeight: falta ? 700 : 400 }}>{stock != null ? Math.max(0, stock) : '—'}</span>}
                                  </td>
                                  {!modoAgregar && <td className="text-center" style={{ color: C.gris }}>{cargaEstandarPorSku[p.sku] || '—'}</td>}
                                  {esProduccion && <td className="text-center px-1">{casilla('viejo', cantidades[p.sku]?.viejo)}</td>}
                                  <td className="text-center px-1">{casilla('nuevo', cantidades[p.sku]?.nuevo)}</td>
                                </tr>
                                {(() => {
                                  const corto = rep.map(x => lts.find(l => (l.fecha || hoyStr) === x.fecha)).filter(l => l?.diasParaVencer != null && l.diasParaVencer < DIAS_FUERA_NEVERA)
                                  if (!corto.length) return null
                                  const min = Math.min(...corto.map(l => l.diasParaVencer))
                                  return <tr><td colSpan={5} className="pb-2 text-[12.5px] font-bold" style={{ color: C.ambar }}>Incluye unidades que vencen {min <= 0 ? 'hoy o ya vencidas' : `en ${min} día${min === 1 ? '' : 's'}`}; sin refrigeración duran máximo {DIAS_FUERA_NEVERA} días.</td></tr>
                                })()}
                                {esProduccion && viejo > 0 && (viejo > dispAnt || anteriores.length > 1) && <tr><td colSpan={5} className="pb-2 text-[12.5px] font-bold" style={{ color: viejo > dispAnt ? C.rojo : C.gris }}>{viejo > dispAnt ? `Lote anterior insuficiente. Disponible en bodega: ${Math.max(0, dispAnt)}, solicitado: ${viejo}.` : `Lote anterior: ${textoReparto(anteriores)}.`}</td></tr>}
                                {falta && <tr><td colSpan={5} className="pb-2 text-[12.5px] font-bold" style={{ color: C.rojo }}>Stock insuficiente. Disponible en bodega: {Math.max(0, stock)}, faltante: {total - Math.max(0, stock)}.{esProduccion ? ' Registre la producción pendiente.' : ''}</td></tr>}
                              </Fragment>
                            )
                          })}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <aside className="lg:sticky lg:top-24 flex flex-col gap-2">
            <div className={tarjeta + ' flex flex-col gap-2.5'}>
              <span className="text-[12px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>{rutaSeleccionada.nombre}{vendedorSeleccionado ? ` · ${vendedorSeleccionado.nombre}` : ''}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {[['Unidades', totalUnidades().toLocaleString('es-CO')], ['Valor', millones(totalValor())]].map(([t, v]) => (
                  <div key={t} className="rounded-xl px-2.5 py-1.5" style={{ background: C.fondo }}><span className="block text-[11.5px] font-bold" style={{ color: C.gris }}>{t}</span><b className="text-[18px] tabular-nums" style={titulo}>{v}</b></div>
                ))}
              </div>
              {!modoAgregar && (
                <label className="flex flex-col gap-1 text-[12.5px] font-bold" style={{ color: C.gris }} htmlFor="desp-base">Base para el vendedor
                  <InputDinero id="desp-base" value={baseEntregada} onChange={e => { hayEdicionUsuario.current = true; setBaseEntregada(e.target.value) }} placeholder="$0"
                    className="w-full text-center rounded-xl min-h-[50px] text-[22px] font-extrabold bg-white border outline-none focus:border-[#1C1B19]" style={{ ...titulo, borderColor: C.linea, color: C.tinta }} />
                </label>
              )}
              {bolsasProd.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>Bolsas de reparto</span>
                  {bolsasProd.map(b => (
                    <label key={b.sku} className="flex items-center gap-2 text-[13px]"><span className="flex-1 min-w-0">{b.nombre.replace(/^Bolsa /, '')}</span>
                      <input inputMode="numeric" value={bolsas[b.sku] || ''} onChange={e => { hayEdicionUsuario.current = true; setBolsas({ ...bolsas, [b.sku]: e.target.value.replace(/\D/g, '') }) }} aria-label={b.nombre} placeholder="0"
                        className="w-20 h-10 rounded-xl border text-center font-extrabold tabular-nums bg-white" style={{ ...titulo, borderColor: C.linea }} /></label>
                  ))}
                </div>
              )}
              {noAlcanza.length > 0 && <span className="rounded-xl px-3 py-2 text-[13px] font-bold" style={{ background: C.rojoF, color: C.rojo }}>{noAlcanza.length} producto{noAlcanza.length === 1 ? '' : 's'} con stock insuficiente en bodega</span>}
              {modoAgregar ? (
                <button onClick={() => guardarComoBorrador('despachado')} disabled={guardando || conCantidad.length === 0} className="min-h-[50px] rounded-2xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : 'Agregar al despacho'}</button>
              ) : (
                <>
                  <button onClick={() => guardarComoBorrador('despachado')} disabled={guardando} className="min-h-[50px] rounded-2xl font-bold text-white disabled:opacity-50" style={{ background: 'var(--primario)' }}>{guardando ? 'Guardando…' : 'Confirmar despacho'}</button>
                  <button onClick={() => guardarComoBorrador('borrador')} disabled={guardando} className="min-h-[44px] rounded-2xl font-bold disabled:opacity-50" style={{ background: C.suave }}>Guardar borrador</button>
                </>
              )}
            </div>
          </aside>
        </div>
      </div>

    </div>
  )
}
