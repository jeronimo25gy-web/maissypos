'use client'
import { cuentasDeRegistros, textoCuentas } from './cuentas-varias'
import { supabase } from './supabase'
import { getEmpresaId } from './empresa'
import { obtenerFechaActual } from './supabase-helpers'
import { cargarContextoPreciosRuta, precioEfectivo } from './precios-ruta-helpers'
import { cargarParametros, costoLaboral } from './nomina'
import { paginado } from './paginar'

// Costos de una distribuidora: no fabrica, compra y reparte. Costo = lo que
// se pagó por el producto (última compra) + lo que cuesta sacar la ruta.
// Lo que no está registrado queda null ("sin dato").

// Un préstamo no es gasto de la ruta, ni lo que la ruta pagó por la otra empresa
// del grupo (se cruza contra lo que se le debe).
const CATEGORIAS_NO_COSTO = ['prestamo al vendedor', 'por cuenta de otra empresa']
const normal = (t) => (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
const moda = (l) => { const c = {}; l.forEach(v => { c[v] = (c[v] || 0) + 1 }); const [p, n] = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return { precio: Number(p), n } }

export async function cargarCostosDistri(mes, empresaId = getEmpresaId()) {
  const [y, m] = mes.split('-').map(Number)
  const diasMes = new Date(y, m, 0).getDate()
  const desde = `${mes}-01`, hasta = `${mes}-${String(diasMes).padStart(2, '0')}`
  const hoy = obtenerFechaActual()
  const dias = hoy.slice(0, 7) === mes ? Number(hoy.slice(8, 10)) : diasMes
  // El costo es el de ese mes: la última compra hasta el cierre del mes, no la de hoy.
  const hace60 = new Date(new Date(desde + 'T12:00:00').getTime() - 60 * 86400000).toLocaleDateString('en-CA')

  const q = await Promise.all([
    supabase.from('productos').select('id, sku, nombre, precio_venta, costo_compra, tipo, estado').eq('empresa_id', empresaId).neq('tipo', 'materia_prima'),
    paginado(() => supabase.from('compras').select('sku, precio_unitario, fecha').eq('empresa_id', empresaId).gt('precio_unitario', 0).gte('fecha', hace60).lte('fecha', hasta).order('fecha', { ascending: false })),
    supabase.from('clientes_precios').select('sku, precio_especial').eq('empresa_id', empresaId),
    paginado(() => supabase.from('liquidaciones').select('fecha, despacho_id, vendedor_id, sku, vendido_neto, efectivo_esperado').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('despachos_encab').select('id, ruta_id, vendedor_id, vendedores(nombre)').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('rutas').select('id, nombre, tipo').eq('empresa_id', empresaId),
    paginado(() => supabase.from('liquidaciones_gastos').select('fecha, despacho_id, valor, categoria, concepto, de_empresa, vehiculo_id, ruta_id').eq('empresa_id', empresaId).is('sku', null).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('obsequios').select('despacho_id, cantidad, valor_unitario').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta),
    paginado(() => supabase.from('novedades').select('fecha, vendedor_id, valor, tipo, sku, cantidad').eq('empresa_id', empresaId).eq('tipo', 'perdida_negocio').not('anulado', 'is', true).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('empleados').select('nombre, salario_base, vendedor_id, riesgo_arl, con_auxilio, con_seguridad_social, con_prestaciones').eq('empresa_id', empresaId).eq('activo', true).not('vendedor_id', 'is', null),
    paginado(() => supabase.from('ventas_encab').select('id, fecha, ventas_detalle(sku, cantidad, subtotal)').eq('empresa_id', empresaId).eq('estado', 'confirmada').gte('fecha', desde).lte('fecha', hasta)),
    paginado(() => supabase.from('cartera_fiados').select('ruta_id, saldo, fecha_pago, estado').eq('empresa_id', empresaId).gt('saldo', 0)),
    supabase.from('categorias_gasto').select('nombre, tipo_costo').eq('empresa_id', empresaId).eq('tipo', 'admin'),
    paginado(() => supabase.from('gastos_admin').select('id, fecha, categoria, descripcion, valor, ruta_id, vehiculo_id, registrado_por, cuentas(nombre)').eq('empresa_id', empresaId).eq('anulado', false).gte('fecha', desde).lte('fecha', hasta)),
    // Bolsas de reparto que salieron con cada despacho, y su costo.
    paginado(() => supabase.from('inventario_mov').select('fecha, sku, cantidad, tipo_movimiento, despacho_id').eq('empresa_id', empresaId).like('referencia', 'Bolsas de reparto%').gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('productos').select('sku, costo_compra').eq('empresa_id', empresaId).like('sku', 'BOL-%'),
    supabase.from('compras').select('sku, precio_unitario, fecha').eq('empresa_id', empresaId).like('sku', 'BOL-%').gt('precio_unitario', 0).order('fecha', { ascending: false }).limit(50),
    paginado(() => supabase.from('liquidaciones_descuentos').select('despacho_id, valor').eq('empresa_id', empresaId).gte('fecha', desde).lte('fecha', hasta)),
    supabase.from('vehiculos').select('id, placa, ruta_id').eq('empresa_id', empresaId),
  ])
  const err = q.find(r => r.error)
  if (err) throw new Error(err.error.message)
  const parametros = await cargarParametros(empresaId)
  const [{ data: productos }, { data: compras }, { data: cp }, { data: liqs }, { data: desps }, { data: rutasData }, { data: gastosRuta }, { data: obsequios }, { data: perdidas }, { data: emps }, { data: ventasMost }, { data: cartera }, { data: cats }, { data: gastos }, { data: movBolsas }, { data: prodBolsas }, { data: compBolsas }, { data: descuentos }, { data: carros }] = q

  // Costo de cada producto: la última compra de los últimos 60 días o el de Maestros.
  const costo = {}
  ;(productos || []).forEach(p => {
    const c = (compras || []).find(x => x.sku === p.sku)
    costo[p.sku] = c ? { valor: Number(c.precio_unitario), fuente: 'compra', fecha: c.fecha } : (Number(p.costo_compra) ? { valor: Number(p.costo_compra), fuente: 'maestros' } : null)
  })
  const pactado = {}
  ;(cp || []).forEach(x => { (pactado[x.sku] = pactado[x.sku] || []).push(Number(x.precio_especial)) })
  const prodPorSku = Object.fromEntries((productos || []).map(p => [p.sku, p]))

  // Lo vendido en rutas (liquidaciones) con el precio de su ruta.
  const ctx = await cargarContextoPreciosRuta((liqs || []).map(l => l.despacho_id))
  const despacho = Object.fromEntries((desps || []).map(d => [d.id, d]))
  const rutas = Object.fromEntries((rutasData || []).map(r => [r.id, { ...r, ventas: 0, mercancia: 0, sinCosto: 0, gastos: 0, gastosAnotados: false, obsequios: 0, descuentos: 0, perdidas: 0, vendedor: null, porCobrar: 0, vencido: 0 }]))
  // De qué se compone cada renglón de la ruta (lo abre Finanzas): se llena con los
  // mismos valores que suman arriba, para que el detalle siempre cuadre.
  const detalleVacio = () => ({ dias: {}, productos: {}, gastos: [], perdidas: [], vendedores: [] })
  Object.values(rutas).forEach(r => { r.det = detalleVacio() })
  const carro = Object.fromEntries((carros || []).map(c => [c.id, c]))
  const conCarro = (g, rid) => { const c = carro[g.vehiculo_id]; return { placa: c?.placa || null, rutaCarro: c?.ruta_id && c.ruta_id !== rid ? rutas[c.ruta_id]?.nombre || null : null } }
  const sumarDia = (det, id, base, valor) => { const d = (det.dias[id] = det.dias[id] || { ...base, venta: 0 }); d.venta += valor }
  const sumarProducto = (det, sku, n, venta, c) => {
    const x = (det.productos[sku] = det.productos[sku] || { sku, nombre: prodPorSku[sku]?.nombre || sku, unidades: 0, venta: 0, costo: 0, sinCosto: false })
    x.unidades += n; x.venta += venta; if (c != null) x.costo += n * c; else x.sinCosto = true
  }
  const porProducto = {}
  const vendedoresRuta = {} // vendedor -> { ruta -> despachos }
  ;(liqs || []).forEach(l => {
    const p = prodPorSku[l.sku]
    const n = Number(l.vendido_neto || 0)
    // Lo vendido es lo que quedó en la liquidación (precio de ese día); el precio
    // de hoy solo si no se guardó.
    const venta = l.efectivo_esperado != null ? Number(l.efectivo_esperado) : n * precioEfectivo(l.despacho_id, l.sku, Number(p?.precio_venta || 0), ctx)
    if (!n && !venta) return
    const c = costo[l.sku]?.valor
    const pp = (porProducto[l.sku] = porProducto[l.sku] || { unidades: 0, ventas: 0, mercancia: 0 })
    pp.unidades += n; pp.ventas += venta; pp.mercancia += c != null ? n * c : 0
    const rid = despacho[l.despacho_id]?.ruta_id
    if (rid && rutas[rid]) { rutas[rid].ventas += venta; if (c != null) rutas[rid].mercancia += n * c; else rutas[rid].sinCosto += venta
      sumarDia(rutas[rid].det, l.despacho_id, { fecha: l.fecha, despacho: l.despacho_id, quien: despacho[l.despacho_id]?.vendedores?.nombre }, venta)
      sumarProducto(rutas[rid].det, l.sku, n, venta, c)
    }
  })
  ;(desps || []).forEach(d => { if (d.vendedor_id && d.ruta_id) { const v = (vendedoresRuta[d.vendedor_id] = vendedoresRuta[d.vendedor_id] || {}); v[d.ruta_id] = (v[d.ruta_id] || 0) + 1 } })
  const rutaDeVendedor = (vid) => { const v = vendedoresRuta[vid]; return v ? Object.entries(v).sort((a, b) => b[1] - a[1])[0][0] : null }

  // Gasto de un carro: lo asume la ruta del carro (puede no ser la que lo pagó);
  // si el carro no tiene ruta, va con los gastos de distribución de la empresa.
  let carrosSinRuta = 0
  ;(gastosRuta || []).forEach(g => {
    const pago = despacho[g.despacho_id]?.ruta_id
    if (pago && rutas[pago]) rutas[pago].gastosAnotados = true
    if (g.de_empresa) return // lo pagó la ruta pero es de la empresa: va con los gastos de la empresa
    if (CATEGORIAS_NO_COSTO.includes(normal(g.categoria))) return
    const rid = g.vehiculo_id ? g.ruta_id : pago
    if (rid && rutas[rid]) {
      rutas[rid].gastos += Number(g.valor || 0)
      rutas[rid].det.gastos.push({ fecha: g.fecha, categoria: g.categoria, concepto: g.concepto, valor: Number(g.valor || 0), despacho: g.despacho_id, origen: 'Liquidación', quien: despacho[g.despacho_id]?.vendedores?.nombre, ...conCarro(g, rid) })
    }
    else if (g.vehiculo_id) carrosSinRuta += Number(g.valor || 0)
  })
  ;(obsequios || []).forEach(o => { const rid = despacho[o.despacho_id]?.ruta_id; if (rid && rutas[rid]) { const v = Number(o.cantidad || 0) * Number(o.valor_unitario || 0); rutas[rid].obsequios += v; if (rutas[rid].det.dias[o.despacho_id]) rutas[rid].det.dias[o.despacho_id].venta -= v } })
  ;(descuentos || []).forEach(x => { const rid = despacho[x.despacho_id]?.ruta_id; if (rid && rutas[rid]) { rutas[rid].descuentos += Number(x.valor || 0); if (rutas[rid].det.dias[x.despacho_id]) rutas[rid].det.dias[x.despacho_id].venta -= Number(x.valor || 0) } })
  // Bolsas de reparto: costo de la ruta (no se le cobran); al costo de la última compra.
  const costoBolsa = {}
  ;(prodBolsas || []).forEach(b => { if (Number(b.costo_compra) > 0) costoBolsa[b.sku] = Number(b.costo_compra) })
  ;[...(compBolsas || [])].reverse().forEach(c => { costoBolsa[c.sku] = Number(c.precio_unitario) })
  ;(movBolsas || []).forEach(m => {
    const rid = despacho[m.despacho_id]?.ruta_id
    if (!rid || !rutas[rid]) return
    const n = (m.tipo_movimiento === 'salida' ? 1 : -1) * Number(m.cantidad || 0), valor = n * (costoBolsa[m.sku] || 0)
    rutas[rid].gastos += valor
    if (valor) rutas[rid].det.gastos.push({ fecha: m.fecha, categoria: 'Bolsas de reparto', concepto: `${n.toLocaleString('es-CO')} bolsas`, valor, despacho: m.despacho_id, origen: 'Despacho' })
  })
  ;(perdidas || []).forEach(x => { const rid = rutaDeVendedor(x.vendedor_id); if (rid && rutas[rid]) { rutas[rid].perdidas += Number(x.valor || 0); rutas[rid].det.perdidas.push({ fecha: x.fecha, nombre: prodPorSku[x.sku]?.nombre || x.sku, cantidad: Number(x.cantidad || 0), valor: Number(x.valor || 0) }) } })
  // Costo laboral del vendedor (salario, auxilio, aportes y prestaciones) en su ruta
  // (la que más sacó en el mes), en proporción a los días.
  ;(emps || []).forEach(e => { const rid = rutaDeVendedor(e.vendedor_id); if (rid && rutas[rid]) {
    const c = costoLaboral(e, parametros), parte = dias / diasMes
    rutas[rid].vendedor = (rutas[rid].vendedor || 0) + c.total * parte
    const p = c.partes
    rutas[rid].det.vendedores.push({ nombre: e.nombre, dias, diasMes, total: c.total * parte, partes: [['Salario', c.salario], ['Auxilio de transporte', p.auxilio], ['Seguridad social y parafiscales', p.pension + p.salud + p.arl + p.caja + p.parafiscales], ['Prestaciones', p.prima + p.cesantias + p.intereses + p.vacaciones]].map(([n, v]) => [n, v * parte]) })
  } })
  ;(cartera || []).forEach(c => { if (!c.ruta_id || !rutas[c.ruta_id]) return; rutas[c.ruta_id].porCobrar += Number(c.saldo); if (c.fecha_pago && c.fecha_pago < hoy) rutas[c.ruta_id].vencido += Number(c.saldo) })

  // Mostrador: una fila más, con lo vendido en la bodega.
  let mostrador = null
  const det = (ventasMost || []).flatMap(v => (v.ventas_detalle || []).map(x => ({ ...x, fecha: v.fecha })))
  if (det.length) {
    mostrador = { id: 'mostrador', nombre: 'Mostrador', tipo: 'mostrador', ventas: 0, mercancia: 0, sinCosto: 0, gastos: 0, gastosAnotados: true, obsequios: 0, descuentos: 0, perdidas: 0, vendedor: null, porCobrar: 0, vencido: 0, det: detalleVacio() }
    ;(det || []).forEach(x => {
      const c = costo[x.sku]?.valor, n = Number(x.cantidad || 0)
      mostrador.ventas += Number(x.subtotal || 0)
      if (c != null) mostrador.mercancia += n * c; else mostrador.sinCosto += Number(x.subtotal || 0)
      sumarDia(mostrador.det, x.fecha, { fecha: x.fecha }, Number(x.subtotal || 0))
      sumarProducto(mostrador.det, x.sku, n, Number(x.subtotal || 0), c)
      const pp = (porProducto[x.sku] = porProducto[x.sku] || { unidades: 0, ventas: 0, mercancia: 0 })
      pp.unidades += n; pp.ventas += Number(x.subtotal || 0); pp.mercancia += c != null ? n * c : 0
    })
  }

  const filasProducto = (productos || []).filter(p => p.estado !== false).map(p => {
    const c = costo[p.sku], lista = Number(p.precio_venta || 0), pp = porProducto[p.sku]
    return {
      sku: p.sku, nombre: p.nombre, costo: c, lista, pactado: pactado[p.sku] ? moda(pactado[p.sku]) : null,
      margenPct: c && lista ? (lista - c.valor) / lista * 100 : null,
      unidades: pp?.unidades || 0, deja: pp && c ? pp.ventas - pp.mercancia : null,
    }
  }).sort((a, b) => (b.deja ?? -1) - (a.deja ?? -1) || b.unidades - a.unidades)

  const tipoCat = Object.fromEntries((cats || []).map(c => [c.nombre, c.tipo_costo]))
  // Gastos de la empresa que se pagaron con la plata de una ruta: como un gasto sin ruta.
  const gastosEmpresa = [...(gastos || []), ...(gastosRuta || []).filter(g => g.de_empresa).map(g => ({ fecha: g.fecha, categoria: g.categoria, descripcion: g.concepto, valor: g.valor, vehiculo_id: g.vehiculo_id, despacho: g.despacho_id, ruta_id: g.vehiculo_id ? g.ruta_id : null }))]
  const cuentasGasto = await cuentasDeRegistros('gasto', (gastos || []).filter(g => g.ruta_id && g.cuentas).map(g => g.id)).catch(() => ({}))
  // Gastos de distribución asignados a una ruta van a esa ruta; sin ruta, a los fijos.
  ;gastosEmpresa.filter(g => tipoCat[g.categoria] === 'distribucion' && g.ruta_id && rutas[g.ruta_id]).forEach(g => {
    rutas[g.ruta_id].gastos += Number(g.valor || 0)
    rutas[g.ruta_id].det.gastos.push({ fecha: g.fecha, categoria: g.categoria, concepto: g.descripcion, valor: Number(g.valor || 0), despacho: g.despacho || null, origen: g.despacho ? 'Liquidación' : textoCuentas(cuentasGasto[g.id], null, false) || g.cuentas?.nombre || 'Oficina', quien: g.registrado_por, ...conCarro(g, g.ruta_id) })
  })

  const filasRuta = [...Object.values(rutas).filter(r => r.ventas > 0 || r.porCobrar > 0), ...(mostrador ? [mostrador] : [])]
    .map(r => ({ ...r, repartir: r.gastos + (r.vendedor || 0), deja: r.ventas - r.mercancia - r.gastos - (r.vendedor || 0) - r.obsequios - r.descuentos - r.perdidas }))
    .sort((a, b) => b.ventas - a.ventas)

  const fijos = carrosSinRuta + gastosEmpresa.filter(g => ['costo_fijo', 'administrativo'].includes(tipoCat[g.categoria]) || (tipoCat[g.categoria] === 'distribucion' && !(g.ruta_id && rutas[g.ruta_id]))).reduce((s, g) => s + Number(g.valor || 0), 0)

  return {
    mes, filasProducto, filasRuta, fijos,
    sinCompraReciente: filasProducto.filter(f => f.costo?.fuente === 'maestros' && f.unidades > 0).length,
    sinCosto: filasProducto.filter(f => !f.costo && f.unidades > 0),
    rutasSinVendedor: filasRuta.filter(r => r.tipo !== 'mostrador' && r.vendedor == null && r.ventas > 0).map(r => r.nombre),
    rutasSinGastos: filasRuta.filter(r => r.tipo === 'ruta' && !r.gastosAnotados && r.ventas > 0).map(r => r.nombre),
  }
}
