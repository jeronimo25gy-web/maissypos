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

const CAMPO_PRECIO = { precio_venta: 'Precio de venta', precio_empleado: 'Precio de empleado', costo_compra: 'Costo de compra' }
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
    sel('liquidaciones_reaperturas', 'id, despacho_id, fecha_ruta, motivo, estado, solicitado_por, abierta_por, abierta_at, cerrada_at, revisada_por, revisada_at, antes, despues, created_at', q => q.gte('created_at', desdeTs)),
    sel('ventas_encab', 'id, numero, cliente_nombre, total, registrado_por, anulada_por, anulada_at, motivo_anulacion', q => q.eq('estado', 'anulada').gte('anulada_at', desdeTs)),
    sel('gastos_admin', 'id, categoria, descripcion, valor, anulado_por, anulado_motivo, created_at', q => q.eq('anulado', true).gte('created_at', desdeTs)),
    sel('cargos_empleado', 'id, concepto, valor, anulado_por, motivo_anulacion, created_at', q => q.not('anulado_por', 'is', null).gte('created_at', desdeTs)),
    sel('transferencias_ruta', 'id, vendedor_id, fecha, valor, estado, motivo_perdida, cargada_por, cargada_at, created_at', q => q.in('estado', ['perdida', 'descontada']).gte('fecha', desde)),
    sel('productos_precios_historial', 'id, producto_id, campo, antes, despues, usuario, created_at', q => q.gte('created_at', desdeTs)),
    sel('productos', 'id, sku, nombre', q => q),
    sel('divergencias_inventario', 'id, sku, diferencia, cantidad_corregida, estado, registrado_por, motivo_ajuste, motivo_rechazo, revisado_en, created_at', q => q.in('estado', ['aprobado', 'rechazado']).gte('created_at', desdeTs)),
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
      persona: c.usuario, motivo: c.motivo, contexto: c.tipo === 'despacho' ? deDespacho(c.referencia_id) : '',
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
      pendiente: r.estado === 'cerrada' && !r.revisada_por,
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
  precios.forEach(p => ev.push({
    id: 'p' + p.id, fecha: p.created_at, modulo: 'maestros', accion: CAMPO_PRECIO[p.campo] ? `Cambio de ${CAMPO_PRECIO[p.campo].toLowerCase()}` : 'Cambio de precio',
    persona: p.usuario, motivo: null, contexto: prod[p.producto_id]?.nombre || '', cambios: [{ que: CAMPO_PRECIO[p.campo] || p.campo, antes: pesos(p.antes), despues: pesos(p.despues) }],
  }))
  diverg.forEach(d => ev.push({
    id: 'd' + d.id, fecha: d.revisado_en || d.created_at, modulo: 'inventario', accion: d.estado === 'aprobado' ? 'Ajuste de inventario aprobado' : 'Ajuste de inventario rechazado',
    persona: d.registrado_por, motivo: d.estado === 'aprobado' ? d.motivo_ajuste : d.motivo_rechazo, contexto: porSku[d.sku] || d.sku,
    cambios: [{ que: 'Diferencia', antes: txt(d.diferencia), despues: d.cantidad_corregida != null ? txt(d.cantidad_corregida) : txt(d.diferencia) }],
  }))
  arqueos.forEach(a => ev.push({ id: 'a' + a.id, fecha: a.created_at, modulo: 'caja', accion: 'Arqueo con diferencia', persona: a.usuario, motivo: a.motivo, contexto: `${a.fecha} · ${a.decision === 'ajuste' ? 'ajustado' : a.decision || ''}`, valor: num(a.diferencia) }))
  cartera.forEach(c => ev.push({ id: 'f' + c.id, fecha: c.fecha_pagado || c.created_at, modulo: 'cartera', accion: 'Crédito cerrado sin cobro al cliente', persona: c.cerrado_por, motivo: c.cierre_motivo, contexto: c.nombre_cliente, valor: -num(c.valor_original) }))
  cochadas.forEach(c => ev.push({ id: 'h' + c.id, fecha: c.created_at, modulo: 'produccion', accion: 'Cochada anulada', persona: c.anulada_por, motivo: null, contexto: `${c.fecha} · ${txt(c.cantidad)} bultos` }))

  unirBitacora(ev, bitacora, { porSku, vendedor, deDespacho })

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
  cantidad: 'Cantidad', fecha: 'Fecha', estado: 'Estado', precio_venta: 'Precio de venta', precio_empleado: 'Precio de empleado', precio_operario: 'Precio de operario',
  costo_compra: 'Costo de compra', nombre: 'Nombre', valor_original: 'Valor', nombre_cliente: 'Cliente', neto_a_pagar: 'Neto a pagar', exigir_motivo: 'Exigir motivo',
  anulado: 'Anulado', descripcion: 'Descripción', referencia: 'Referencia', banco: 'Banco', tipo: 'Tipo', saldo_nuevo: 'Saldo',
}
const PLATA = new Set(['precio_unitario', 'efectivo_esperado', 'efectivo_real', 'efectivo', 'transferencias_bancarias', 'total_fiados', 'total_pagos_fiados', 'total_gastos',
  'diferencia', 'valor', 'monto', 'precio_venta', 'precio_empleado', 'precio_operario', 'costo_compra', 'valor_original', 'neto_a_pagar', 'total_descuentos', 'comision'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i

function unirBitacora(ev, filas, { porSku, vendedor, deDespacho }) {
  if (!filas.length) return
  const porId = Object.fromEntries(ev.map(e => [e.id, e]))
  const fmt = (k, v) => v == null || v === '' ? '—' : PLATA.has(k) ? pesos(v) : k === 'sku' ? (porSku[v] || v) : typeof v === 'boolean' ? (v ? 'Sí' : 'No')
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
    const k = `${f.transaccion}|${f.tabla}`
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k).push(f)
  }
  for (const fs of grupos.values()) {
    const f0 = fs[0]
    const ctx = f0.contexto || {}
    const partes = []
    if (ctx.despacho_id) partes.push(deDespacho(ctx.despacho_id))
    if (ctx.vendedor_id && vendedor[ctx.vendedor_id]) partes.push(vendedor[ctx.vendedor_id])
    for (const c of ['sku', 'nombre', 'nombre_cliente', 'concepto', 'categoria', 'descripcion', 'referencia', 'tabla']) if (ctx[c]) partes.push(c === 'sku' ? (porSku[ctx[c]] || ctx[c]) : ctx[c])
    if (ctx.fecha && !ctx.despacho_id) partes.push(ctx.fecha)
    if (ctx.periodo) partes.push(`${ctx.periodo} · quincena ${ctx.quincena || ''}`)
    const borrado = fs.every(f => f.accion === 'borrar')
    const agregado = fs.every(f => f.accion === 'agregar')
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
          cambios.push({ que: CAMPO[c] || c.replace(/_/g, ' '), antes, despues })
          if (['valor', 'monto', 'diferencia', 'efectivo_esperado'].includes(c)) valor += num(v) - num(f.antes?.[c])
        }
      }
    }
    ev.push({
      id: 'b' + Math.min(...fs.map(f => f.id)), fecha: f0.created_at, modulo: MODULOS_AUDITORIA[f0.modulo] ? f0.modulo : (f0.modulo === 'auditoria' ? 'maestros' : 'caja'),
      accion: (ACCION_TABLA[f0.tabla] || 'Cambio') + (borrado ? ' borrado' : agregado ? ' agregado' : ''), persona: f0.responsable,
      motivo: fs.find(f => f.motivo)?.motivo || null, contexto: partes.filter(Boolean).join(' · '), cambios: cambios.slice(0, 12),
      valor: valor || null, bitacora: true,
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

export async function correrValidaciones(empresaId, hoy, registro) {
  const desde = restarDias(hoy, 60)
  const mes = hoy.slice(0, 7) + '-01'
  const sel = (tabla, campos, armar) => todas(() => armar(supabase.from(tabla).select(campos).eq('empresa_id', empresaId)))
  const r = {}
  const correr = async (id, fn) => { try { r[id] = await fn() } catch (e) { r[id] = { error: e.message, hallazgos: [], valor: 0 } } }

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
      const rs = await sel('liquidaciones_reaperturas', 'id, despacho_id, fecha_ruta, motivo, cerrada_por, antes, despues', q => q.eq('estado', 'cerrada').is('revisada_at', null))
      // El cambio de diferencia no es dinero en riesgo (muchas veces es una
      // liquidación guardada incompleta): se muestra, pero no se suma.
      const hallazgos = rs.sort((a, b) => (a.fecha_ruta < b.fecha_ruta ? 1 : -1)).map(x => ({ clave: 'r' + x.id, titulo: `Ruta del ${x.fecha_ruta} · reabierta por ${x.cerrada_por || 'sin dato'}`, detalle: `Diferencia del vendedor ${pesos(x.antes?.diferencia)} → ${pesos(x.despues?.diferencia)} · Motivo: ${x.motivo}`, valor: null }))
      return { hallazgos, valor: 0, revisado: 'Todas las reaperturas cerradas' }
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
  const debiles = (registro || []).filter(e => e.calidad !== 'ok' || !e.persona)
  r.motivos = {
    hallazgos: debiles.map(e => ({ clave: e.id, titulo: `${e.accion} · ${e.persona || 'sin usuario registrado'}`, detalle: [e.contexto, e.motivo ? `Motivo registrado: "${e.motivo}"` : 'Sin motivo'].filter(Boolean).join(' · '), valor: null })),
    valor: 0, revisado: `${(registro || []).length} cambios del periodo`,
  }
  return r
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

export async function revisar(empresaId, items, estado, nota) {
  const { data, error } = await supabase.rpc('auditoria_revisar', { p_empresa: empresaId, p_items: items, p_estado: estado, p_nota: nota || null })
  if (error) throw new Error(error.message)
  return data
}
