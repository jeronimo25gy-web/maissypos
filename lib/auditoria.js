import { supabase } from './supabase'
import { todas } from './paginar'
import { calcularStockPorSku } from './inventario-helpers'

// Auditoría (borrador): reúne en un solo registro los cambios, correcciones y
// anulaciones que hoy quedan repartidos en cada módulo, y corre las
// validaciones que cruzan módulos (lo que debía cuadrar y no cuadra).
// En el diseño final esto lo alimenta la bitácora de la base (ver Arquitectura);
// aquí se lee de las tablas que ya guardan quién y por qué.

export const MODULOS_AUDITORIA = {
  despacho: 'Despacho', liquidacion: 'Liquidación', compras: 'Compras', cambios: 'Cambios', mostrador: 'Mostrador',
  caja: 'Caja', nomina: 'Nómina', transferencias: 'Transferencias', maestros: 'Maestros', inventario: 'Inventario',
  cartera: 'Cartera', produccion: 'Producción',
}

const TIPO_CORRECCION = {
  despacho: { modulo: 'despacho', accion: 'Corrección de despacho' },
  compra: { modulo: 'compras', accion: 'Corrección de compra' },
  cambio: { modulo: 'cambios', accion: 'Corrección de cambio' },
  abono_proveedor: { modulo: 'compras', accion: 'Corrección de pago a proveedor' },
  transferencia: { modulo: 'transferencias', accion: 'Transferencia devuelta a por verificar' },
  cerrar_credito: { modulo: 'cartera', accion: 'Crédito cerrado' },
  nomina_pago: { modulo: 'nomina', accion: 'Corrección de pago de nómina' },
  seguridad_social: { modulo: 'nomina', accion: 'Corrección de seguridad social' },
  pago_grupo: { modulo: 'cartera', accion: 'Pago entre empresas anulado' },
}
const ETIQUETA = { valor: 'Valor', estado: 'Estado', saldo: 'Saldo', cantidad: 'Cantidad', total: 'Total', monto: 'Monto', cuenta: 'Cuenta', fecha: 'Fecha', neto_a_pagar: 'Neto a pagar', total_descuentos: 'Descuentos', precio: 'Precio' }
const ESTADO = { por_verificar: 'por verificar', recibida: 'recibida', verificada: 'verificada', pendiente: 'pendiente', cobrado_vendedor: 'cobrado al vendedor', pagado: 'pagado' }
const MONEDA = new Set(['valor', 'saldo', 'total', 'monto', 'neto_a_pagar', 'total_descuentos', 'precio'])
// Antes y después guardados como objeto: solo los campos simples que cambiaron.
const diferenciasObjeto = (a, d) => {
  if (!a || !d || typeof a !== 'object' || typeof d !== 'object') return []
  const fmt = (k, v) => v == null ? '—' : MONEDA.has(k) ? pesos(v) : k === 'estado' ? (ESTADO[v] || String(v).replace(/_/g, ' ')) : typeof v === 'number' ? txt(v) : String(v)
  return Object.keys(ETIQUETA).filter(k => k in d && typeof d[k] !== 'object' && String(a[k] ?? '') !== String(d[k] ?? ''))
    .map(k => ({ que: ETIQUETA[k], antes: fmt(k, a[k]), despues: fmt(k, d[k]) }))
}

const CAMPO_PRECIO = { precio_venta: 'Precio de venta', precio_empleado: 'Precio de empleado', precio_mostrador: 'Precio de mostrador', costo_compra: 'Costo de compra' }
const num = (n) => Number(n || 0)
const txt = (n) => num(n).toLocaleString('es-CO', { maximumFractionDigits: 2 })
const pesos = (n) => (num(n) < 0 ? '−' : '') + '$' + Math.abs(Math.round(num(n))).toLocaleString('es-CO')

// Un motivo que no explica nada ("J", "Yo", "Error") cuenta como insuficiente.
export const calidadMotivo = (m) => {
  const t = String(m || '').trim()
  if (!t) return 'sin'
  if (t.length < 10 || /^(error|errores|mal|ok|yo|j|ajuste|corrección|correccion)$/i.test(t)) return 'debil'
  return 'ok'
}

export async function cargarRegistro(empresaId, desde) {
  const desdeTs = `${desde}T00:00:00`
  const sel = (tabla, campos, armar) => todas(() => armar(supabase.from(tabla).select(campos).eq('empresa_id', empresaId)))
  const [corr, reap, ventas, gastos, cargos, transf, precios, prods, diverg, arqueos, cartera, cochadas, vends, bitacora] = await Promise.all([
    sel('correcciones', 'id, tipo, referencia_id, motivo, antes, despues, usuario, created_at', q => q.gte('created_at', desdeTs)),
    sel('liquidaciones_reaperturas', 'id, despacho_id, fecha_ruta, motivo, estado, solicitado_por, abierta_por, abierta_at, cerrada_at, mismo_dia, revisada_por, revisada_at, antes, despues, created_at', q => q.gte('created_at', desdeTs)),
    sel('ventas_encab', 'id, numero, cliente_nombre, total, registrado_por, anulada_por, anulada_at, motivo_anulacion', q => q.eq('estado', 'anulada').gte('anulada_at', desdeTs)),
    sel('gastos_admin', 'id, categoria, descripcion, valor, anulado_por, anulado_motivo, created_at', q => q.eq('anulado', true).gte('created_at', desdeTs)),
    sel('cargos_empleado', 'id, concepto, valor, anulado_por, motivo_anulacion, created_at', q => q.not('anulado_por', 'is', null).gte('created_at', desdeTs)),
    sel('transferencias_ruta', 'id, vendedor_id, fecha, valor, estado, motivo_perdida, cargada_por, cargada_at, created_at', q => q.in('estado', ['perdida', 'descontada']).gte('fecha', desde)),
    sel('productos_precios_historial', 'id, producto_id, campo, antes, despues, usuario, created_at', q => q.gte('created_at', desdeTs)),
    sel('productos', 'id, sku, nombre', q => q),
    sel('divergencias_inventario', 'id, sku, diferencia, cantidad_corregida, estado, registrado_por, revisado_por, motivo_ajuste, motivo_rechazo, revisado_en, created_at', q => q.in('estado', ['aprobado', 'rechazado']).gte('created_at', desdeTs)),
    sel('arqueos', 'id, fecha, diferencia, decision, motivo, usuario, created_at', q => q.neq('diferencia', 0).gte('created_at', desdeTs)),
    sel('cartera_fiados', 'id, nombre_cliente, saldo, valor_original, estado, cerrado_por, cierre_motivo, fecha_pagado, created_at', q => q.not('cerrado_por', 'is', null).gte('created_at', `${desde.slice(0, 4)}-01-01`)),
    sel('produccion_cochadas', 'id, fecha, cantidad, anulada_por, created_at', q => q.eq('anulada', true).gte('created_at', desdeTs)),
    sel('vendedores', 'id, nombre', q => q),
    // Bitácora de la base (desde el 17-dic-2026). Si aún no existe, sigue sin ella.
    todas(() => supabase.from('auditoria_registro').select('id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id, transaccion, created_at').eq('empresa_id', empresaId).gte('created_at', desdeTs)).catch(() => []),
  ])

  const prod = Object.fromEntries(prods.map(p => [p.id, p]))
  const porSku = Object.fromEntries(prods.map(p => [p.sku, p.nombre]))
  const vendedor = Object.fromEntries(vends.map(v => [v.id, v.nombre]))

  // Ruta y fecha de los despachos corregidos o reabiertos.
  const idsDesp = [...new Set([...corr.filter(c => c.tipo === 'despacho').map(c => c.referencia_id), ...reap.map(r => r.despacho_id), ...bitacora.map(b => b.contexto?.despacho_id).filter(Boolean)])]
  const desp = {}
  for (let i = 0; i < idsDesp.length; i += 80) {
    const { data } = await supabase.from('despachos_encab').select('id, fecha, rutas(nombre), vendedores(nombre)').in('id', idsDesp.slice(i, i + 80))
    ;(data || []).forEach(d => { desp[d.id] = d })
  }
  const deDespacho = (id) => { const d = desp[id]; return d ? `${d.rutas?.nombre || 'Ruta'} · ${d.vendedores?.nombre || ''} · ${d.fecha}` : '' }

  const ev = []
  corr.forEach(c => {
    const t = TIPO_CORRECCION[c.tipo] || { modulo: 'caja', accion: 'Corrección' }
    ev.push({
      id: 'c' + c.id, fecha: c.created_at, modulo: t.modulo, accion: t.accion,
      persona: c.usuario, motivo: c.motivo, contexto: c.tipo === 'despacho' ? deDespacho(c.referencia_id) : c.tipo === 'pago_grupo' ? [c.antes?.concepto, c.antes?.cuenta].filter(Boolean).join(' · ') : '',
      despachoId: c.tipo === 'despacho' ? c.referencia_id : null, compraId: c.tipo === 'compra' ? c.referencia_id : null,
      cambios: Array.isArray(c.despues)
        ? c.despues.map((d, i) => ({ que: d.nombre || porSku[d.sku] || d.sku, antes: txt(c.antes?.[i]?.cantidad), despues: txt(d.cantidad) }))
        : diferenciasObjeto(c.antes, c.despues),
    })
  })
  reap.forEach(r => {
    const a = num(r.antes?.diferencia), d = num(r.despues?.diferencia)
    ev.push({
      id: 'r' + r.id, fecha: r.abierta_at || r.created_at, modulo: 'liquidacion', accion: 'Reapertura de liquidación',
      persona: r.abierta_por || r.solicitado_por, motivo: r.motivo, contexto: deDespacho(r.despacho_id) || r.fecha_ruta,
      cambios: r.despues ? [{ que: 'Diferencia del vendedor', antes: pesos(a), despues: pesos(d) }] : [],
      valor: null, estado: r.estado === 'cerrada' ? (r.revisada_por ? `Revisada por ${r.revisada_por}` : 'Sin revisar por Gerencia') : 'Abierta',
      pendiente: r.estado === 'cerrada' && !r.revisada_por, mismoDia: r.estado === 'cerrada' && !!r.mismo_dia,
      revisadoPor: r.revisada_por || null, revisadoAt: r.revisada_at || null,
    })
  })
  ventas.forEach(v => ev.push({
    id: 'v' + v.id, fecha: v.anulada_at, modulo: 'mostrador', accion: 'Venta anulada', persona: v.anulada_por, motivo: v.motivo_anulacion,
    contexto: `Venta ${v.numero ? '#' + v.numero : ''} · ${v.cliente_nombre || 'Cliente general'}${v.registrado_por ? ` · registrada por ${v.registrado_por}` : ''}`, valor: -num(v.total),
  }))
  gastos.forEach(g => ev.push({ id: 'g' + g.id, fecha: g.created_at, modulo: 'caja', accion: 'Gasto anulado', persona: g.anulado_por, motivo: g.anulado_motivo, contexto: [g.categoria, g.descripcion].filter(Boolean).join(' · '), valor: -num(g.valor) }))
  cargos.forEach(c => ev.push({ id: 'k' + c.id, fecha: c.created_at, modulo: 'nomina', accion: 'Cargo a empleado anulado', persona: c.anulado_por, motivo: c.motivo_anulacion, contexto: c.concepto, valor: -num(c.valor) }))
  transf.forEach(t => ev.push({
    id: 't' + t.id, fecha: t.cargada_at || t.created_at, modulo: 'transferencias', accion: t.estado === 'perdida' ? 'Transferencia registrada como pérdida' : 'Transferencia cobrada al vendedor',
    persona: t.cargada_por, motivo: t.motivo_perdida, contexto: `${vendedor[t.vendedor_id] || 'Vendedor'} · ${t.fecha}`, valor: -num(t.valor),
  }))
  // Los precios que la misma persona cambió seguidos son una sola actualización.
  const tandas = []
  ;[...precios].sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach(p => {
    const t = tandas.at(-1)
    if (t && t.campo === p.campo && (t.usuario || '') === (p.usuario || '') && new Date(p.created_at) - new Date(t.fecha) < 600000) { t.l.push(p); t.fecha = p.created_at } else tandas.push({ campo: p.campo, usuario: p.usuario, fecha: p.created_at, l: [p] })
  })
  tandas.forEach(({ campo, usuario, fecha, l }) => ev.push({
    id: 'p' + l[0].id + (l.length > 1 ? `-${l.length}` : ''), fecha, modulo: 'maestros',
    accion: `${CAMPO_PRECIO[campo] ? `Cambio de ${CAMPO_PRECIO[campo].toLowerCase()}` : 'Cambio de precio'}${l.length > 1 ? ` · ${l.length} productos` : ''}`,
    persona: usuario, motivo: null, contexto: l.length > 1 ? '' : prod[l[0].producto_id]?.nombre || '',
    cambios: l.map(p => ({ que: l.length > 1 ? (prod[p.producto_id]?.nombre || 'Producto') : (CAMPO_PRECIO[campo] || campo), antes: pesos(p.antes), despues: pesos(p.despues) })),
  }))
  diverg.forEach(d => ev.push({
    id: 'd' + d.id, fecha: d.revisado_en || d.created_at, modulo: 'inventario', accion: d.estado === 'aprobado' ? 'Ajuste de inventario aprobado' : 'Ajuste de inventario rechazado',
    persona: d.registrado_por, motivo: d.estado === 'aprobado' ? d.motivo_ajuste : d.motivo_rechazo, contexto: porSku[d.sku] || d.sku, ajuste: d.estado, aprobado: !!d.revisado_por,
    cambios: [{ que: 'Diferencia', antes: txt(d.diferencia), despues: d.cantidad_corregida != null ? txt(d.cantidad_corregida) : txt(d.diferencia) }],
  }))
  arqueos.forEach(a => ev.push({ id: 'a' + a.id, fecha: a.created_at, modulo: 'caja', accion: 'Arqueo con diferencia', persona: a.usuario, motivo: a.motivo, contexto: `${a.fecha} · ${a.decision === 'ajuste' ? 'ajustado' : a.decision === 'revision' ? 'en revisión' : a.decision || ''}`, valor: num(a.diferencia) }))
  cartera.forEach(c => ev.push({ id: 'f' + c.id, fecha: c.fecha_pagado || c.created_at, modulo: 'cartera', accion: 'Crédito cerrado sin cobro al cliente', persona: c.cerrado_por, motivo: c.cierre_motivo, contexto: c.nombre_cliente, valor: -num(c.valor_original) }))
  cochadas.forEach(c => ev.push({ id: 'h' + c.id, fecha: c.created_at, modulo: 'produccion', accion: 'Cochada anulada', persona: c.anulada_por, motivo: null, contexto: `${c.fecha} · ${txt(c.cantidad)} bultos` }))

  const { data: ctas } = await supabase.from('cuentas').select('id, nombre').eq('empresa_id', empresaId)
  unirBitacora(ev, bitacora, { porSku, vendedor, deDespacho, fechaDespacho: (id) => desp[id]?.fecha || null, cuenta: Object.fromEntries((ctas || []).map(c => [c.id, c.nombre])) })

  // Estado de las compras corregidas: sirve para saber si el cambio ya quedó
  // respaldado por el pago o si fue el ajuste al recibir el pedido.
  const idsCompra = [...new Set(ev.map(e => e.compraId).filter(Boolean))]
  const compra = {}
  for (let i = 0; i < idsCompra.length; i += 80) {
    const { data } = await supabase.from('compras_encab').select('id, fecha, estado, total, created_at, proveedores(nombre)').in('id', idsCompra.slice(i, i + 80))
    ;(data || []).forEach(c => { compra[c.id] = c })
  }
  const { data: jefes } = await supabase.from('usuarios').select('nombre').eq('rol', 'gerencia')
  const gerencia = new Set((jefes || []).map(j => j.nombre))
  ev.forEach(e => {
    const c = compra[e.compraId]
    if (c) { e.compra = c; e.contexto = [c.proveedores?.nombre, c.fecha, e.contexto].filter(Boolean).join(' · ') }
    e.deGerencia = gerencia.has(e.persona)
  })

  return ev.filter(e => e.fecha && e.fecha >= desdeTs).map(e => ({ ...e, calidad: calidadMotivo(e.motivo) }))
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1))
}

// ── Bitácora ────────────────────────────────────────────────────────────
// Cada fila es un campo cambiado o un registro borrado. Lo que ya se ve en otra
// fuente (la corrección de despacho, la venta o el gasto anulado, el cambio de
// precio) no se repite: se le pasa el motivo si no lo tenía. El resto se agrupa
// por operación (lo que se guardó junto es un solo cambio).
const ACCION_TABLA = {
  despachos_detalle: 'Cambio en despacho', despachos_encab: 'Cambio en despacho', liquidaciones: 'Cambio en liquidación cerrada',
  liquidaciones_detalle: 'Cambio en liquidación cerrada', liquidaciones_gastos: 'Gasto de ruta en liquidación cerrada', liquidaciones_fiados: 'Crédito en liquidación cerrada',
  liquidaciones_descuentos: 'Descuento en liquidación cerrada', transferencias_ruta: 'Cambio en transferencia', cartera_fiados: 'Cambio en crédito', abonos_cartera: 'Abono de cartera',
  abonos_proveedores: 'Pago a proveedor', compras: 'Cambio en compra', compras_encab: 'Cambio en compra', movimientos_tesoreria: 'Movimiento de caja o banco', gastos_admin: 'Gasto',
  ventas_encab: 'Cambio en venta', ventas_detalle: 'Producto de una venta', inventario_mov: 'Movimiento de inventario', nomina_pagos: 'Pago de nómina', productos: 'Cambio en producto',
  auditoria_reglas: 'Regla de motivo obligatorio',
}
const CAMPO = {
  total: 'Cantidad', sku: 'Producto', precio_unitario: 'Precio', despachado: 'Despachado', devuelto: 'Devuelto', cambio: 'Cambio', vendido_neto: 'Vendido',
  efectivo_esperado: 'Debía entregar', efectivo_real: 'Entregó', efectivo: 'Efectivo', transferencias_bancarias: 'Transferencias', total_fiados: 'Créditos',
  total_pagos_fiados: 'Abonos', total_gastos: 'Gastos', diferencia: 'Diferencia', valor: 'Valor', monto: 'Monto', concepto: 'Concepto', categoria: 'Categoría',
  cantidad: 'Cantidad', fecha: 'Fecha', estado: 'Estado', precio_venta: 'Precio de venta', precio_empleado: 'Precio de empleado', precio_mostrador: 'Precio de mostrador', precio_operario: 'Precio de operario',
  costo_compra: 'Costo de compra', nombre: 'Nombre', valor_original: 'Valor', nombre_cliente: 'Cliente', neto_a_pagar: 'Neto a pagar', exigir_motivo: 'Exigir motivo',
  anulado: 'Anulado', descripcion: 'Descripción', referencia: 'Referencia', banco: 'Banco', tipo: 'Tipo', saldo_nuevo: 'Saldo', cuenta_id: 'Cuenta',
}
const PLATA = new Set(['precio_unitario', 'efectivo_esperado', 'efectivo_real', 'efectivo', 'transferencias_bancarias', 'total_fiados', 'total_pagos_fiados', 'total_gastos',
  'diferencia', 'valor', 'monto', 'precio_venta', 'precio_empleado', 'precio_mostrador', 'precio_operario', 'costo_compra', 'valor_original', 'neto_a_pagar', 'total_descuentos', 'comision'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i

function unirBitacora(ev, filas, { porSku, vendedor, deDespacho, fechaDespacho, cuenta }) {
  if (!filas.length) return
  const porId = Object.fromEntries(ev.map(e => [e.id, e]))
  const fmt = (k, v) => v == null || v === '' ? '—' : k === 'cuenta_id' ? (cuenta[v] || 'Otra cuenta') : PLATA.has(k) ? pesos(v) : k === 'sku' ? (porSku[v] || v) : typeof v === 'boolean' ? (v ? 'Sí' : 'No')
    : typeof v === 'number' ? txt(v) : k === 'estado' ? (ESTADO[v] || String(v).replace(/_/g, ' ')) : UUID.test(String(v)) ? '' : String(v)
  // La bitácora anota quién tenía la sesión abierta: ese nombre manda sobre el
  // que guardó la pantalla.
  const darMotivo = (e, m, f) => {
    if (!e) return
    if (m && !e.motivo) e.motivo = m
    if (f?.auth_user_id && f.responsable) e.persona = f.responsable
  }
  const grupos = new Map()
  for (const f of filas) {
    const corr = /^correccion:(.+)$/.exec(f.origen || '')
    if (corr && porId['c' + corr[1]]) { darMotivo(porId['c' + corr[1]], f.motivo, f); continue }
    // Lo que se cambió con la liquidación reabierta va dentro de esa reapertura.
    const rea = /^reapertura:(.+)$/.exec(f.origen || '')
    if (rea && porId['r' + rea[1]]) {
      const e = porId['r' + rea[1]]
      e.cambiosDetalle = (e.cambiosDetalle || 0) + 1
      if (f.tabla === 'despachos_encab') darMotivo(e, f.motivo, f)
      continue
    }
    if (f.tabla === 'ventas_encab' && f.despues?.estado === 'anulada' && porId['v' + f.registro_id]) { darMotivo(porId['v' + f.registro_id], f.motivo, f); continue }
    if (f.tabla === 'gastos_admin' && f.despues?.anulado === true && porId['g' + f.registro_id]) { darMotivo(porId['g' + f.registro_id], f.motivo, f); continue }
    if (f.tabla === 'productos' && f.despues && Object.keys(f.despues).every(k => k in CAMPO_PRECIO || k === 'precio_operario')) {
      const t = new Date(f.created_at).getTime()
      const igual = ev.filter(e => e.id[0] === 'p' && Math.abs(new Date(e.fecha).getTime() - t) < 120000)
      if (igual.length) { igual.forEach(e => darMotivo(e, f.motivo)); continue }
    }
    // Una compra se corrige producto por producto: es un solo cambio por día.
    const compraId = f.tabla === 'compras_encab' ? f.registro_id : f.tabla === 'compras' ? f.contexto?.compra_id : null
    const k = compraId ? `compra|${compraId}|${f.created_at.slice(0, 10)}` : `${f.transaccion}`
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k).push(f)
  }
  for (const fs of grupos.values()) {
    // Lo que se guardó junto se nombra por el registro principal, no por su movimiento de caja.
    const f0 = fs.find(f => !['movimientos_tesoreria', 'inventario_mov'].includes(f.tabla)) || fs[0]
    const ctx = f0.contexto || {}
    const partes = []
    if (ctx.despacho_id) partes.push(deDespacho(ctx.despacho_id))
    if (ctx.vendedor_id && vendedor[ctx.vendedor_id]) partes.push(vendedor[ctx.vendedor_id])
    for (const c of [...(f0.tabla === 'compras' ? [] : ['sku']), 'nombre', 'nombre_cliente', 'concepto', 'categoria', 'descripcion', 'referencia', 'tabla']) if (ctx[c]) partes.push(c === 'sku' ? (porSku[ctx[c]] || ctx[c]) : ctx[c])
    if (ctx.fecha && !ctx.despacho_id) partes.push(ctx.fecha)
    if (ctx.periodo) partes.push(`${ctx.periodo} · quincena ${ctx.quincena || ''}`)
    const borrado = fs.every(f => f.accion === 'borrar')
    const agregado = fs.every(f => f.accion === 'agregar')
    const compraId = fs.map(f => f.tabla === 'compras_encab' ? f.registro_id : f.contexto?.compra_id).find(Boolean) || null
    const deCompra = f0.tabla === 'compras' || f0.tabla === 'compras_encab'
    const cambios = []
    let valor = 0
    for (const f of fs) {
      if (f.accion === 'agregar') {
        const a = f.despues || {}
        const que = porSku[a.sku] || a.concepto || a.nombre_cliente || a.descripcion || 'Registro'
        const m = ['valor', 'monto', 'efectivo_esperado', 'valor_original'].find(x => a[x] != null)
        cambios.push({ que, antes: 'No existía', despues: m ? pesos(a[m]) : a.total != null ? txt(a.total) : a.cantidad != null ? txt(a.cantidad) : 'Agregado' })
        if (m) valor += num(a[m])
      } else if (f.accion === 'borrar') {
        const a = f.antes || {}
        const que = porSku[a.sku] || a.concepto || a.nombre_cliente || a.descripcion || CAMPO[Object.keys(a).find(x => PLATA.has(x))] || 'Registro'
        const m = ['valor', 'monto', 'efectivo_esperado', 'valor_original'].find(x => a[x] != null)
        cambios.push({ que, antes: m ? pesos(a[m]) : a.total != null ? txt(a.total) : a.cantidad != null ? txt(a.cantidad) : 'existía', despues: 'Borrado' })
        if (m) valor -= num(a[m])
      } else {
        for (const [c, v] of Object.entries(f.despues || {})) {
          const antes = fmt(c, f.antes?.[c]), despues = fmt(c, v)
          if (antes === '' && despues === '') continue
          if (deCompra && c === 'fecha' && cambios.some(x => x.que === 'Fecha')) continue
          cambios.push({ que: deCompra && c !== 'fecha' ? `${porSku[f.contexto?.sku] || ''} ${(CAMPO[c] || c).toLowerCase()}`.trim() : CAMPO[c] || c.replace(/_/g, ' '), antes, despues })
          if (['valor', 'monto', 'diferencia', 'efectivo_esperado'].includes(c)) valor += num(v) - num(f.antes?.[c])
        }
      }
    }
    ev.push({
      id: 'b' + Math.min(...fs.map(f => f.id)) + (deCompra && fs.length > 1 ? `-${fs.length}` : ''), fecha: f0.created_at, modulo: MODULOS_AUDITORIA[f0.modulo] ? f0.modulo : (f0.modulo === 'auditoria' ? 'maestros' : 'caja'),
      accion: (ACCION_TABLA[f0.tabla] || 'Cambio') + (borrado ? ' borrado' : agregado ? ' agregado' : ''), persona: f0.responsable,
      motivo: fs.find(f => f.motivo)?.motivo || null, contexto: partes.filter(Boolean).join(' · '), cambios: cambios.slice(0, 12),
      valor: valor || null, bitacora: true, compraId: deCompra ? compraId : null, despachoId: ctx.despacho_id || null,
      fechaRuta: fechaDespacho(ctx.despacho_id), llego: fs.map(f => /^lleg[oó] /i.test(f.despues?.referencia || '') ? f.despues.referencia : null).find(Boolean) || null,
      soloTexto: fs.every(f => f.accion === 'editar' && Object.keys(f.despues || {}).every(c => ['referencia', 'descripcion', 'nota'].includes(c))),
    })
  }
}

// ── Validaciones ────────────────────────────────────────────────────────
// Cada una devuelve { hallazgos: [{ titulo, detalle, valor }], valor } y
// lleva cómo correría en el diseño final (frecuencia y aviso).
export const VALIDACIONES = [
  { id: 'despacho_liquidacion', nombre: 'Despacho contra liquidación', frecuencia: 'Al guardar y cada 15 minutos', aviso: 'inmediato', modulos: 'Despacho · Liquidación · Transferencias' },
  { id: 'reaperturas', nombre: 'Liquidaciones reabiertas sin revisar', frecuencia: 'Al cerrar la reapertura', aviso: 'inmediato', modulos: 'Liquidación' },
  { id: 'motivos', nombre: 'Cambios sin motivo o sin responsable',frecuencia: 'Al guardar', aviso: 'resumen', modulos: 'Todos los módulos' },
  { id: 'anuladas_propias', nombre: 'Ventas anuladas por quien las registró', frecuencia: 'Al anular', aviso: 'inmediato', modulos: 'Mostrador' },
  { id: 'transferencias', nombre: 'Transferencias sin verificar (más de 3 días)', frecuencia: 'Diaria, 7:00 a. m.', aviso: 'resumen', modulos: 'Transferencias · Caja' },
  { id: 'faltantes', nombre: 'Faltantes de liquidación del mes', frecuencia: 'Al aprobar cada liquidación', aviso: 'inmediato', modulos: 'Liquidación · Nómina' },
  { id: 'inventario', nombre: 'Inventario en negativo', frecuencia: 'Cada hora', aviso: 'resumen', modulos: 'Inventario · Despacho · Compras' },
]

const restarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA') }

export async function correrValidaciones(empresaId, hoy, registro, solo = null) {
  const desde = restarDias(hoy, 60)
  const mes = hoy.slice(0, 7) + '-01'
  const sel = (tabla, campos, armar) => todas(() => armar(supabase.from(tabla).select(campos).eq('empresa_id', empresaId)))
  const r = {}
  const correr = async (id, fn) => { if (solo && !solo.includes(id)) return; try { r[id] = await fn() } catch (e) { r[id] = { error: e.message, hallazgos: [], valor: 0 } } }

  const [vends, prods] = await Promise.all([sel('vendedores', 'id, nombre', q => q), sel('productos', 'sku, nombre', q => q)])
  const vendedor = Object.fromEntries(vends.map(v => [v.id, v.nombre]))
  const nombre = Object.fromEntries(prods.map(p => [p.sku, p.nombre]))

  await Promise.all([
    correr('despacho_liquidacion', async () => {
      const [det, liq, tm, encab] = await Promise.all([
        sel('despachos_detalle', 'despacho_id, sku, total, precio_unitario, despachos_encab!inner(fecha, estado)', q => q.eq('despachos_encab.estado', 'liquidado').gte('despachos_encab.fecha', desde)),
        sel('liquidaciones', 'despacho_id, sku, despachado, vendido_neto, efectivo_esperado, fecha', q => q.gte('fecha', desde)),
        sel('transferencias_mercancia', 'fecha, sku, cantidad, vendedor_origen_id, vendedor_destino_id', q => q.eq('estado', 'aplicada').gte('fecha', desde)),
        sel('despachos_encab', 'id, fecha, vendedor_id, rutas(nombre)', q => q.eq('estado', 'liquidado').gte('fecha', desde)),
      ])
      const enc = Object.fromEntries(encab.map(e => [e.id, e]))
      const tras = {}
      tm.forEach(t => {
        const k1 = `${t.fecha}|${t.sku}|${t.vendedor_destino_id}`, k2 = `${t.fecha}|${t.sku}|${t.vendedor_origen_id}`
        tras[k1] = (tras[k1] || 0) + num(t.cantidad); tras[k2] = (tras[k2] || 0) - num(t.cantidad)
      })
      const filas = {}
      det.forEach(d => { if (!enc[d.despacho_id]) return; const k = `${d.despacho_id}|${d.sku}`; const f = (filas[k] = filas[k] || { despacho: d.despacho_id, sku: d.sku, desp: 0, liq: 0, precio: num(d.precio_unitario) }); f.desp += num(d.total) })
      liq.forEach(l => { if (!enc[l.despacho_id]) return; const k = `${l.despacho_id}|${l.sku}`; const f = (filas[k] = filas[k] || { despacho: l.despacho_id, sku: l.sku, desp: 0, liq: 0, precio: 0 }); f.liq += num(l.despachado); if (num(l.vendido_neto) > 0) f.precio = num(l.efectivo_esperado) / num(l.vendido_neto) })
      const hallazgos = Object.values(filas).map(f => {
        const e = enc[f.despacho]
        const resto = f.desp + (tras[`${e.fecha}|${f.sku}|${e.vendedor_id}`] || 0) - f.liq
        return { ...f, e, resto }
      }).filter(f => Math.abs(f.resto) > 1e-9).map(f => ({
        clave: `dl${f.despacho}|${f.sku}`,
        titulo: `${f.e.rutas?.nombre || 'Ruta'} · ${vendedor[f.e.vendedor_id] || ''} · ${f.e.fecha}`,
        detalle: `${nombre[f.sku] || f.sku}: despachado ${txt(f.desp)}, liquidado ${txt(f.liq)}`,
        valor: f.resto * f.precio,
      }))
      return { hallazgos, valor: hallazgos.reduce((s, h) => s + h.valor, 0), revisado: `${encab.length} liquidaciones de los últimos 60 días` }
    }),
    correr('reaperturas', async () => {
      const rs = await sel('liquidaciones_reaperturas', 'id, despacho_id, fecha_ruta, motivo, cerrada_por, antes, despues', q => q.eq('estado', 'cerrada').eq('mismo_dia', false).is('revisada_at', null))
      // El cambio de diferencia no es dinero en riesgo (muchas veces es una
      // liquidación guardada incompleta): se muestra, pero no se suma.
      const hallazgos = rs.sort((a, b) => (a.fecha_ruta < b.fecha_ruta ? 1 : -1)).map(x => ({ clave: 'r' + x.id, titulo: `Ruta del ${x.fecha_ruta} · reabierta por ${x.cerrada_por || 'sin dato'}`, detalle: `Diferencia del vendedor ${pesos(x.antes?.diferencia)} → ${pesos(x.despues?.diferencia)} · Motivo: ${x.motivo}`, valor: null }))
      return { hallazgos, valor: 0, revisado: 'Reaperturas cerradas otro día' }
    }),
    correr('anuladas_propias', async () => {
      const vs = await sel('ventas_encab', 'id, numero, cliente_nombre, total, registrado_por, anulada_por, anulada_at, motivo_anulacion', q => q.eq('estado', 'anulada').gte('fecha', restarDias(hoy, 90)))
      const hallazgos = vs.filter(v => v.registrado_por && v.registrado_por === v.anulada_por).map(v => ({ clave: 'v' + v.id, titulo: `Venta #${v.numero || ''} · ${v.anulada_por}`, detalle: `${v.cliente_nombre || 'Cliente general'} · ${v.motivo_anulacion || 'sin motivo'}`, valor: num(v.total) }))
      return { hallazgos, valor: hallazgos.reduce((s, h) => s + h.valor, 0), revisado: `${vs.length} ventas anuladas en 90 días` }
    }),
    correr('transferencias', async () => {
      const ts = await sel('transferencias_ruta', 'vendedor_id, fecha, valor', q => q.eq('estado', 'por_verificar').lt('fecha', restarDias(hoy, 3)))
      const por = {}
      ts.forEach(t => { const k = vendedor[t.vendedor_id] || 'Sin vendedor'; const g = (por[k] = por[k] || { n: 0, v: 0, desde: t.fecha }); g.n++; g.v += num(t.valor); if (t.fecha < g.desde) g.desde = t.fecha })
      const hallazgos = Object.entries(por).map(([k, g]) => ({ titulo: k, detalle: `${g.n} ${g.n === 1 ? 'transferencia' : 'transferencias'} desde el ${g.desde}`, valor: g.v })).sort((a, b) => b.valor - a.valor)
      return { hallazgos, valor: hallazgos.reduce((s, h) => s + h.valor, 0), revisado: 'Transferencias de rutas por verificar' }
    }),
    correr('faltantes', async () => {
      const ls = await sel('liquidaciones_detalle', 'vendedor_id, fecha, diferencia', q => q.lt('diferencia', -1).gte('fecha', mes))
      const por = {}
      ls.forEach(l => { const k = vendedor[l.vendedor_id] || 'Sin vendedor'; const g = (por[k] = por[k] || { n: 0, v: 0 }); g.n++; g.v += -num(l.diferencia) })
      const hallazgos = Object.entries(por).map(([k, g]) => ({ titulo: k, detalle: `${g.n} ${g.n === 1 ? 'liquidación' : 'liquidaciones'} con faltante este mes`, valor: g.v })).sort((a, b) => b.valor - a.valor)
      return { hallazgos, valor: hallazgos.reduce((s, h) => s + h.valor, 0), revisado: 'Liquidaciones del mes' }
    }),
    correr('inventario', async () => {
      const stock = await calcularStockPorSku({ empresaId })
      const hallazgos = Object.entries(stock).filter(([, s]) => num(s.stockActual) < -1e-9).map(([sku, s]) => ({ titulo: nombre[sku] || sku, detalle: `Existencia en el sistema: ${txt(s.stockActual)}`, valor: null }))
      return { hallazgos, valor: 0, revisado: `${Object.keys(stock).length} productos` }
    }),
  ])

  // Regla: todo cambio posterior al registro original lleva motivo y quién.
  const reg = (await registro) || []
  const debiles = reg.filter(e => e.calidad !== 'ok' || !e.persona)
  r.motivos = {
    hallazgos: debiles.map(e => ({ clave: e.id, titulo: `${e.accion} · ${e.persona || 'sin usuario registrado'}`, detalle: [e.contexto, e.motivo ? `Motivo registrado: "${e.motivo}"` : 'Sin motivo'].filter(Boolean).join(' · '), valor: null })),
    valor: 0, revisado: `${reg.length} cambios del periodo`,
  }
  return r
}

// ── Qué queda por revisar ───────────────────────────────────────────────
// Cada cambio se compara primero con lo que el sistema ya sabe. Si otro registro
// lo respalda, o no tuvo efecto, sale de la lista con la razón a la vista. Lo
// que queda es lo que alguien tiene que mirar, y dice contra qué documento.
export const INICIO_BITACORA = '2026-12-18'
export const RESPALDOS = {
  cuadra: 'Cuadran con otro registro', aprobado: 'Aprobados en su módulo', gerencia: 'Hechos por Gerencia con motivo',
  rutina: 'Rutina o sin efecto', antes: 'Anteriores al registro obligatorio de cambios (18 de diciembre)',
}
export const CONTRA = {
  compras: ['Factura o remisión del proveedor', '/compras'], despacho: ['Hoja de despacho firmada', '/liquidacion'], liquidacion: ['Hoja de liquidación de la ruta', '/liquidacion'],
  caja: ['Recibo o extracto del banco', '/caja'], transferencias: ['Comprobante o extracto del banco', '/cartera?vista=transferencias'], cartera: ['Recibo de pago o confirmación del cliente', '/cartera'],
  mostrador: ['Factura de la venta anulada', '/ventas?vista=historial'], inventario: ['Conteo físico', '/inventario?vista=conteo'], maestros: ['Lista de precios vigente', '/maestros'],
  nomina: ['Colilla firmada', '/nomina'], cambios: ['Producto devuelto o nota del proveedor', '/cambios?vista=historial'], produccion: ['Hoja de producción', '/produccion'],
}
export function respaldoDe(e, valid) {
  if (e.revisadoPor) return null
  if (String(e.fecha).slice(0, 10) < INICIO_BITACORA) return { tipo: 'antes', texto: 'Anterior al registro obligatorio' }
  if (e.mismoDia) return { tipo: 'rutina', texto: 'Reabierta y cerrada el mismo día' }
  if (e.soloTexto) return { tipo: 'rutina', texto: 'Solo cambió la referencia o la nota' }
  if (e.ajuste === 'rechazado') return { tipo: 'rutina', texto: 'Rechazado: no movió el inventario' }
  if (e.ajuste === 'aprobado' && e.aprobado) return { tipo: 'aprobado', texto: 'Ajuste aprobado al revisar el conteo' }
  if (e.llego) return { tipo: 'cuadra', texto: `Se registró el valor que entró al banco: ${e.llego}` }
  if (e.modulo === 'liquidacion' && e.bitacora && e.fechaRuta && new Date(e.fecha).toLocaleDateString('en-CA') === e.fechaRuta) return { tipo: 'rutina', texto: 'Se completó el mismo día de la ruta' }
  if (e.compra) {
    if (e.compra.estado === 'cancelada') return { tipo: 'rutina', texto: 'La compra se canceló' }
    if (e.compra.estado === 'pagada') return { tipo: 'cuadra', texto: 'La compra ya se pagó completa' }
    if (new Date(e.fecha) - new Date(e.compra.created_at) <= 2 * 864e5) return { tipo: 'rutina', texto: 'Ajuste del pedido al recibirlo' }
  }
  if (e.modulo === 'despacho' && e.despachoId && valid?.despacho_liquidacion && !valid.despacho_liquidacion.error
    && !valid.despacho_liquidacion.hallazgos.some(h => h.clave.startsWith(`dl${e.despachoId}|`))) return { tipo: 'cuadra', texto: 'El despacho cuadra con su liquidación' }
  if (e.calidad === 'ok' && (e.deGerencia || /^(Sistema|Claude)/.test(e.persona || ''))) return { tipo: 'gerencia', texto: 'Hecho por Gerencia con motivo' }
  return null
}

// ── Revisiones ──────────────────────────────────────────────────────────
// Estado vigente de cada clave (su última revisión) y el historial completo.
export async function cargarRevisiones(empresaId) {
  const filas = await todas(() => supabase.from('auditoria_revisiones').select('id, fuente, clave, titulo, estado, nota, revisado_por, created_at').eq('empresa_id', empresaId))
  filas.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  const vigente = {}
  filas.forEach(f => { if (!vigente[f.clave]) vigente[f.clave] = f })
  return { vigente, filas }
}

// Un cambio está revisado si su última revisión lo dice, o si la reapertura
// ya se revisó en Liquidación.
export const estaRevisado = (clave, rev, e) => rev?.vigente[clave]?.estado === 'revisado' || (!rev?.vigente[clave] && !!e?.revisadoPor)

// Los cambios que nadie ha revisado y ningún otro registro respalda.
export const cambiosPorRevisar = (registro, rev) => registro.filter(e => !e.respaldo && !estaRevisado(e.id, rev, e))

// El mismo conteo de "Cambios por revisar", para la campanita y el menú. Lo
// anterior a la bitácora nunca queda pendiente, así que no se vuelve a leer; el
// cruce de despachos solo se corre si hay un cambio de despacho por comparar.
const conteos = new Map()
export async function contarPorRevisar(empresaId, hoy) {
  const g = conteos.get(empresaId)
  if (g && Date.now() - g.t < 300000) return g.v
  const v = (async () => {
    const hace90 = restarDias(hoy, 90)
    const [reg, rev] = await Promise.all([cargarRegistro(empresaId, hace90 > INICIO_BITACORA ? hace90 : INICIO_BITACORA), cargarRevisiones(empresaId)])
    let l = cambiosPorRevisar(reg.map(e => ({ ...e, respaldo: respaldoDe(e, null) })), rev)
    if (l.some(e => e.modulo === 'despacho')) {
      const valid = await correrValidaciones(empresaId, hoy, reg, ['despacho_liquidacion'])
      l = l.filter(e => !respaldoDe(e, valid))
    }
    const porModulo = l.reduce((m, e) => { m[e.modulo] = (m[e.modulo] || 0) + 1; return m }, {})
    return { cantidad: l.length, porModulo }
  })()
  conteos.set(empresaId, { t: Date.now(), v })
  v.catch(() => conteos.delete(empresaId))
  return v
}

export async function revisar(empresaId, items, estado, nota) {
  const { data, error } = await supabase.rpc('auditoria_revisar', { p_empresa: empresaId, p_items: items, p_estado: estado, p_nota: nota || null })
  if (error) throw new Error(error.message)
  conteos.delete(empresaId)
  return data
}
