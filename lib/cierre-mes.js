import { supabase } from './supabase'
import { todas } from './paginar'
import { tipoMovimiento } from './tesoreria-tipos'

// Cierre de mes con revisión previa (borrador).
//
// Reúne cada movimiento del mes que toca plata o deuda en una empresa, le pone
// las alertas (posible repetido, valor fuera de lo habitual, sin soporte de
// plata) y compara lo que se deben las empresas del grupo. Las ventas, las
// liquidaciones, las transferencias de ruta y los abonos de cartera no se
// revisan uno por uno: los cubren los pasos de liquidación y transferencias.

export const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export const nombreMes = (mes) => `${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`
export const finDeMes = (mes) => { const [y, m] = mes.split('-').map(Number); return `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }
const restarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10) }
const dias = (a, b) => Math.round(Math.abs(new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 864e5)
const num = (n) => Number(n || 0)
const pesos = (n) => '$' + Math.round(num(n)).toLocaleString('es-CO')
const limpio = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

export const SECCIONES = {
  gastos: 'Gastos de oficina',
  ruta: 'Gastos de ruta',
  pagos: 'Pagos a proveedores',
  nomina: 'Nómina y préstamos',
  grupo: 'Entre empresas',
  deuda: 'Compras a crédito y cruces',
  otros: 'Ajustes y otros movimientos',
}

// Gasto desde el que se pide mirar la factura (editable en Configuración).
export const REVISAR_DESDE = 200000

// Partidas que el sistema ya respalda con otro registro: no se marcan una por una.
export const SOPORTES = {
  proveedor: 'Compras del mes ya pagadas al proveedor', nomina: 'Pagos liquidados en Nómina', liquidacion: 'Gastos aprobados en la liquidación de la ruta',
  rutina: 'Rutina: mismo valor y mismo responsable en los últimos 90 días', foto: 'Gastos con foto del soporte', menor: 'Gastos menores al valor de revisión', grupo: 'Cubiertas por la comparación entre empresas',
}

export const MARCAS = {
  revisado: { nombre: 'Revisado', tono: 'verde' },
  repetido: { nombre: 'Repetido', tono: 'rojo' },
  mal_clasificado: { nombre: 'Mal clasificado', tono: 'ambar' },
}

// Movimientos de caja que se revisan en otro paso (no partida por partida).
const AUTOMATICOS = new Set(['liquidacion', 'transferencia_ruta', 'venta', 'abono_cartera', 'base_despacho', 'traslado', 'anulacion_venta', 'arqueo'])
const SECCION_MOV = {
  abono_proveedor: 'pagos', compra: 'pagos', nomina: 'nomina', prestamo_empleado: 'nomina', seguridad_social: 'nomina', incapacidad: 'nomina',
  interempresa: 'grupo', obligacion_pago: 'pagos', obligacion: 'otros', ajuste: 'otros', retiro_socios: 'otros', devolucion_cliente: 'otros',
}
// Pérdidas que no son salida de plata (producto dañado, transferencia que no llegó).
const SIN_PLATA = /perdida|transferencias no recibidas|botada|reproceso/
// Gastos de vehículo: sin placa no se puede decir que dos sean el mismo.
const DE_VEHICULO = /gasolina|combustible|tanque|lavad|parqueader|peaje|mantenimiento del carro|llanta|aceite del carro|transporte/

export async function cargarCierre(empresaId, mes) {
  const desde = `${mes}-01`, hasta = finDeMes(mes), historia = restarDias(desde, 90)
  const sel = (tabla, campos, armar) => todas(() => armar(supabase.from(tabla).select(campos).eq('empresa_id', empresaId)))
  const [movs, gastos, liqGastos, compras, abonosProv, deudas, cuentas, vehiculos, proveedores, vendedores, empleados, rutas, despachos, { data: conf }] = await Promise.all([
    sel('movimientos_tesoreria', 'id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id, created_at', q => q.gte('fecha', historia).lte('fecha', hasta)),
    sel('gastos_admin', 'id, fecha, categoria, descripcion, valor, cuenta_id, empleado_id, ruta_id, vehiculo_id, soporte_url, registrado_por, created_at', q => q.eq('anulado', false).gte('fecha', historia).lte('fecha', hasta)),
    sel('liquidaciones_gastos', 'id, fecha, despacho_id, vendedor_id, concepto, categoria, valor, de_empresa, vehiculo_id, ruta_id, created_at', q => q.gte('fecha', historia).lte('fecha', hasta)),
    sel('compras_encab', 'id, proveedor_id, fecha, estado, estado_pago, total, created_at', q => q.neq('estado', 'cancelada').gte('fecha', desde).lte('fecha', hasta)),
    sel('abonos_proveedores', 'id, proveedor_id, fecha, valor, cuenta_id, nota, registrado_por, pagado_por_empresa_id, despacho_id, created_at', q => q.gte('fecha', desde).lte('fecha', hasta)),
    todas(() => supabase.from('deudas_entre_empresas').select('id, acreedora_id, deudora_id, fecha, tipo, concepto, valor, estado, registrado_por, created_at').or(`acreedora_id.eq.${empresaId},deudora_id.eq.${empresaId}`).gte('fecha', desde).lte('fecha', hasta)),
    sel('cuentas', 'id, nombre', q => q),
    sel('vehiculos', 'id, placa', q => q),
    sel('proveedores', 'id, nombre, empresa_grupo_id', q => q),
    sel('vendedores', 'id, nombre', q => q),
    sel('empleados', 'id, nombre', q => q),
    sel('rutas', 'id, nombre', q => q),
    sel('despachos_encab', 'id, ruta_id, vendedor_id, fecha, estado', q => q.gte('fecha', restarDias(historia, 5)).lte('fecha', hasta)),
    supabase.from('configuracion').select('valor').eq('empresa_id', empresaId).eq('parametro', 'cierre_revisar_desde').maybeSingle(),
  ])
  const revisarDesde = Number(conf?.valor) > 0 ? Number(conf.valor) : REVISAR_DESDE
  const porId = (l) => Object.fromEntries(l.map(x => [x.id, x]))
  const cta = porId(cuentas), veh = porId(vehiculos), prov = porId(proveedores), vend = porId(vendedores), emp = porId(empleados), ruta = porId(rutas), desp = porId(despachos)
  const gastoPorId = porId(gastos), abonoPorId = porId(abonosProv)
  const delMes = (f) => f >= desde && f <= hasta

  const partidas = []
  const agregar = (p) => partidas.push({ alertas: [], ...p })

  // 1. Movimientos de caja y bancos (los gastos con cuenta se muestran como gasto).
  const automaticos = {}
  const movsMes = movs.filter(m => delMes(m.fecha))
  // Un pago anulado y su anulación se cancelan (misma cuenta, mismo valor, mismo
  // registro de origen): no se revisan como partidas ni cuentan como repetido.
  const anulados = new Set()
  movsMes.filter(m => /^anulaci/.test(limpio(m.concepto)) && m.referencia_id && !AUTOMATICOS.has(m.referencia_tipo)).forEach(an => {
    const orig = movsMes.find(o => !anulados.has(o.id) && o.id !== an.id && o.referencia_id === an.referencia_id && o.cuenta_id === an.cuenta_id && num(o.monto) === num(an.monto) && o.tipo !== an.tipo)
    if (orig) { anulados.add(orig.id); anulados.add(an.id) }
  })
  movsMes.forEach(m => {
    if (anulados.has(m.id)) {
      const k = `anulado|${m.tipo}`
      automaticos[k] = automaticos[k] || { tipo: 'anulado', nombre: 'Registrado y anulado', sentido: m.tipo, n: 0, total: 0 }
      automaticos[k].n++; automaticos[k].total += num(m.monto)
      return
    }
    if (AUTOMATICOS.has(m.referencia_tipo)) {
      const k = `${m.referencia_tipo}|${m.tipo}`
      automaticos[k] = automaticos[k] || { tipo: m.referencia_tipo, sentido: m.tipo, n: 0, total: 0 }
      automaticos[k].n++; automaticos[k].total += num(m.monto)
      return
    }
    if (m.referencia_tipo === 'gasto' && gastoPorId[m.referencia_id]) return
    const seccion = m.referencia_tipo === 'gasto' ? 'gastos' : (SECCION_MOV[m.referencia_tipo] || 'otros')
    agregar({
      clave: 'mov:' + m.id, seccion, fecha: m.fecha, sentido: m.tipo, valor: num(m.monto),
      tipo: tipoMovimiento(m.referencia_tipo), detalle: m.concepto || '', cuenta: cta[m.cuenta_id]?.nombre || '',
      contraparte: limpio(m.concepto).replace(/\d+/g, '').slice(0, 60), refTipo: m.referencia_tipo, refId: m.referencia_id, proveedorId: m.referencia_tipo === 'abono_proveedor' ? abonoPorId[m.referencia_id]?.proveedor_id : null, creado: m.created_at,
      corregirEn: m.referencia_tipo === 'abono_proveedor' ? '/compras' : m.referencia_tipo === 'nomina' || m.referencia_tipo === 'prestamo_empleado' ? '/nomina' : '/caja',
    })
  })

  // 2. Gastos de oficina (con cuenta o sin ella; pueden salir de varias).
  const cuentasGasto = {}
  movs.filter(m => m.referencia_tipo === 'gasto' && m.tipo === 'salida' && m.referencia_id).forEach(m => (cuentasGasto[m.referencia_id] = cuentasGasto[m.referencia_id] || new Set()).add(cta[m.cuenta_id]?.nombre || ''))
  gastos.filter(g => delMes(g.fecha)).forEach(g => {
    agregar({
      clave: 'gasto:' + g.id, seccion: 'gastos', fecha: g.fecha, sentido: 'salida', valor: num(g.valor),
      tipo: g.categoria || 'Gasto', detalle: g.descripcion || '', cuenta: g.cuenta_id ? ([...(cuentasGasto[g.id] || [])].filter(Boolean).join(' y ') || cta[g.cuenta_id]?.nombre || '') : SIN_PLATA.test(limpio(g.categoria)) ? 'Pérdida: no mueve plata' : 'Sin cuenta',
      vehiculo: veh[g.vehiculo_id]?.placa || null, persona: emp[g.empleado_id]?.nombre || null, ruta: ruta[g.ruta_id]?.nombre || null,
      categoria: limpio(g.categoria), registradoPor: g.registrado_por, creado: g.created_at, sinSoporte: !g.soporte_url, corregirEn: '/caja',
    })
    if (!g.cuenta_id && !SIN_PLATA.test(limpio(g.categoria))) partidas[partidas.length - 1].alertas.push({ tipo: 'sin_plata', texto: 'Gasto sin cuenta: no muestra de dónde salió la plata' })
  })

  // 3. Gastos que el vendedor descontó en su liquidación.
  liqGastos.filter(g => delMes(g.fecha)).forEach(g => {
    const d = desp[g.despacho_id]
    agregar({
      clave: 'ruta:' + g.id, seccion: 'ruta', fecha: g.fecha, sentido: 'salida', valor: num(g.valor),
      tipo: g.categoria || 'Gasto de ruta', detalle: g.concepto || '', cuenta: g.de_empresa ? 'Plata de la ruta · gasto de la empresa' : 'Plata de la ruta',
      vehiculo: veh[g.vehiculo_id]?.placa || null, persona: vend[g.vendedor_id || d?.vendedor_id]?.nombre || null,
      ruta: ruta[g.ruta_id || d?.ruta_id]?.nombre || null, categoria: limpio(g.categoria), aprobado: d?.estado === 'liquidado', creado: g.created_at, corregirEn: '/liquidacion',
    })
  })

  // 4. Deuda con proveedores: compras a crédito y pagos sin salida de plata.
  compras.filter(c => c.estado_pago === 'cuenta_por_pagar').forEach(c => agregar({
    clave: 'compra:' + c.id, seccion: 'deuda', fecha: c.fecha, sentido: 'deuda', valor: num(c.total),
    tipo: 'Compra a crédito', detalle: prov[c.proveedor_id]?.nombre || 'Proveedor', cuenta: 'Sube lo que se debe', contraparte: 'prov' + c.proveedor_id,
    proveedorId: c.proveedor_id, pagada: c.estado === 'pagada', creado: c.created_at, corregirEn: '/compras',
  }))
  abonosProv.filter(a => !a.cuenta_id).forEach(a => {
    const p = prov[a.proveedor_id]
    const item = {
      clave: 'cruce:' + a.id, seccion: 'deuda', fecha: a.fecha, sentido: 'deuda', valor: -num(a.valor),
      tipo: a.pagado_por_empresa_id ? 'Pago hecho por la otra empresa' : a.despacho_id ? 'Cruce con liquidación' : 'Abono sin salida de plata',
      detalle: [p?.nombre, a.nota].filter(Boolean).join(' · '), cuenta: 'Baja lo que se debe', contraparte: 'prov' + a.proveedor_id, proveedorId: a.proveedor_id,
      registradoPor: a.registrado_por, creado: a.created_at, corregirEn: '/compras',
    }
    agregar(item)
    if (!a.despacho_id && !a.pagado_por_empresa_id) {
      partidas[partidas.length - 1].alertas.push({ tipo: 'sin_plata', texto: p?.empresa_grupo_id
        ? 'Abono a la otra empresa sin salida de plata: confirmar que no incluya pagos ya cruzados'
        : 'Abono sin salida de plata: confirmar a qué pagos corresponde' })
    }
  })

  // 5. Deudas entre empresas que no son venta de producto. Cuando la empresa
  // pagó de su caja algo de la otra, la salida de plata y la deuda son el mismo
  // hecho: se muestran como una sola partida.
  const pagosGrupo = {}
  partidas.filter(p => p.clave.startsWith('mov:')).forEach(p => {
    const k = `${p.fecha}|${Math.abs(p.valor)}|${limpio(p.detalle)}`
    ;(pagosGrupo[k] = pagosGrupo[k] || []).push(p)
  })
  deudas.forEach(d => {
    const par = pagosGrupo[`${d.fecha}|${num(d.valor)}|${limpio(d.concepto)}`]?.shift()
    if (par) {
      const otra = d.acreedora_id === empresaId ? 'Nos deben' : 'Debemos'
      par.cuenta = `${par.cuenta} · ${otra}: ${d.estado === 'pagada' ? 'pagada' : 'pendiente'}`
      par.deudaGrupo = d.id
      return
    }
    agregar({
      clave: 'deuda_grupo:' + d.id, seccion: 'grupo', fecha: d.fecha, sentido: 'deuda',
      valor: (d.acreedora_id === empresaId ? 1 : -1) * num(d.valor),
      tipo: d.acreedora_id === empresaId ? 'Nos deben' : 'Debemos', detalle: d.concepto || '', cuenta: d.estado === 'pagada' ? 'Pagada' : 'Pendiente',
      contraparte: limpio(d.concepto).slice(0, 60), registradoPor: d.registrado_por, creado: d.created_at, corregirEn: '/financiero',
    })
  })

  // Historia para saber qué es rutina y cuánto vale normalmente cada cosa.
  const historiaGastos = [
    ...gastos.filter(g => g.fecha < desde).map(g => ({ fecha: g.fecha, valor: num(g.valor), categoria: limpio(g.categoria), vehiculo: veh[g.vehiculo_id]?.placa || null, persona: emp[g.empleado_id]?.nombre || null })),
    ...liqGastos.filter(g => g.fecha < desde).map(g => ({ fecha: g.fecha, valor: num(g.valor), categoria: limpio(g.categoria), vehiculo: veh[g.vehiculo_id]?.placa || null, persona: vend[g.vendedor_id || desp[g.despacho_id]?.vendedor_id]?.nombre || null })),
  ]
  const historiaMovs = movs.filter(m => m.fecha < desde && !AUTOMATICOS.has(m.referencia_tipo)).map(m => ({ fecha: m.fecha, valor: num(m.monto), contraparte: limpio(m.concepto).replace(/\d+/g, '').slice(0, 60) }))
  marcarAlertas(partidas, historiaGastos, historiaMovs)
  respaldar(partidas, { prov, revisarDesde })

  partidas.sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.creado).localeCompare(String(b.creado)))
  return { partidas, automaticos: Object.values(automaticos).sort((a, b) => b.total - a.total), desde, hasta, revisarDesde }
}

const mediana = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }

// Reglas de alerta. Lo que el usuario confirmó que NO es repetido:
// - lavadas o gasolinas de carros distintos, o sin placa (al principio no se
//   podía escoger la placa): sin la misma placa no se comparan;
// - valores de rutina (el préstamo de Jaime, el tanqueo de $100.000): si el
//   mismo valor para la misma persona o carro se repite en días distintos en
//   los últimos 90 días, es rutina; solo cuenta como repetido el mismo día.
function marcarAlertas(partidas, historiaGastos, historiaMovs) {
  const esGasto = (p) => p.seccion === 'gastos' || p.seccion === 'ruta'
  const quien = (p) => p.vehiculo || p.persona || ''

  // Valor habitual por categoría y carro (o persona).
  const habitual = {}
  historiaGastos.forEach(h => { const k = h.categoria + '|' + (h.vehiculo || h.persona || ''); (habitual[k] = habitual[k] || []).push(h.valor) })
  partidas.filter(esGasto).forEach(p => {
    // Solo se compara contra el mismo carro o la misma persona: una categoría
    // general mezcla gastos distintos y todo lo grande parecería fuera de lo normal.
    const l = quien(p) ? habitual[p.categoria + '|' + quien(p)] || [] : []
    if (l.length >= 4) {
      const m = mediana(l)
      if (m > 0 && p.valor > m * 1.8 && p.valor - m >= 20000) p.alertas.push({ tipo: 'alto', texto: `Valor mayor que lo habitual: normalmente ${pesos(m)}${quien(p) ? ` para ${quien(p)}` : ''}` })
    }
  })

  // Rutina: mismo valor y misma persona, carro o concepto en días distintos.
  const diasRutina = {}
  const anotar = (k, f) => { (diasRutina[k] = diasRutina[k] || new Set()).add(f) }
  historiaGastos.forEach(h => anotar(`g|${h.categoria}|${h.vehiculo || h.persona || ''}|${h.valor}`, h.fecha))
  historiaMovs.forEach(h => anotar(`m|${h.contraparte}|${h.valor}`, h.fecha))
  const llaveRutina = (p) => esGasto(p) ? `g|${p.categoria}|${quien(p)}|${p.valor}` : `m|${p.contraparte}|${p.valor}`
  partidas.forEach(p => { if ((diasRutina[llaveRutina(p)]?.size || 0) >= 3) p.rutina = true })

  // Posibles repetidos.
  for (let i = 0; i < partidas.length; i++) {
    const a = partidas[i]
    for (let j = i + 1; j < partidas.length; j++) {
      const b = partidas[j]
      if (Math.abs(a.valor) !== Math.abs(b.valor) || a.valor === 0) continue
      const d = dias(a.fecha, b.fecha)
      if (d > 1) continue
      // Un mismo pago repartido entre dos cuentas no es un pago repetido.
      if (a.clave.startsWith('mov:') && b.clave.startsWith('mov:') && a.cuenta !== b.cuenta && ((a.refId && a.refId === b.refId) || a.creado === b.creado)) continue
      let razon = null
      if (esGasto(a) && esGasto(b)) {
        if (a.categoria !== b.categoria && !(DE_VEHICULO.test(a.categoria) && DE_VEHICULO.test(b.categoria))) continue
        if (DE_VEHICULO.test(a.categoria) || a.vehiculo || b.vehiculo) {
          if (!a.vehiculo || !b.vehiculo || a.vehiculo !== b.vehiculo) continue
          razon = `mismo valor y mismo carro (${a.vehiculo})`
        } else {
          if ((a.persona || '') !== (b.persona || '')) continue
          if ((a.rutina || b.rutina) && d > 0) continue
          razon = a.persona ? `mismo valor y misma persona (${a.persona})` : 'mismo valor y misma categoría'
        }
        if (a.seccion !== b.seccion) razon += ', uno en Caja y otro en la liquidación'
        else if (d > 0) continue
      } else if (a.seccion === b.seccion && a.contraparte && a.contraparte === b.contraparte) {
        if (d > 0) continue
        razon = 'mismo valor, mismo concepto y mismo día'
      } else continue
      a.alertas.push({ tipo: 'repetido', texto: `Posible repetido con la partida del ${b.fecha.slice(8)}: ${razon}`, otra: b.clave })
      b.alertas.push({ tipo: 'repetido', texto: `Posible repetido con la partida del ${a.fecha.slice(8)}: ${razon}`, otra: a.clave })
    }
  }

  partidas.filter(p => p.seccion === 'otros' && p.refTipo === 'ajuste').forEach(p => p.alertas.push({ tipo: 'ajuste', texto: 'Ajuste de saldo: necesita soporte y motivo' }))
}

// Contra qué se certifica cada partida. Lo que otro registro ya respalda queda
// con su soporte; lo demás se agrupa por tercero para compararlo de una vez con
// el documento que corresponde (el estado de cuenta del proveedor, la colilla
// del empleado) en vez de marcarlo renglón por renglón. Una alerta siempre se
// mira, tenga o no soporte.
function respaldar(partidas, { prov, revisarDesde }) {
  const saldado = {}
  partidas.filter(p => p.clave.startsWith('compra:')).forEach(p => { saldado[p.proveedorId] = saldado[p.proveedorId] !== false && p.pagada })
  const empleadoDe = (t) => (/^pr[eé]stamo a ([^-·]+)/i.exec(t || '')?.[1] || /-\s*([^-]+)$/.exec(t || '')?.[1] || '').trim()
  partidas.forEach(p => {
    const esGasto = p.seccion === 'gastos' || p.seccion === 'ruta'
    let s = null
    if (p.proveedorId && saldado[p.proveedorId]) s = { tipo: 'proveedor', texto: `Las compras del mes a ${prov[p.proveedorId]?.nombre || 'este proveedor'} quedaron pagadas` }
    else if (['nomina', 'seguridad_social'].includes(p.refTipo) && p.refId) s = { tipo: 'nomina', texto: 'Liquidado y pagado en Nómina' }
    else if (p.seccion === 'grupo' && p.clave.startsWith('deuda_grupo:')) s = { tipo: 'grupo', texto: 'Las dos empresas ven el mismo registro' }
    else if (esGasto && p.sinSoporte === false) s = { tipo: 'foto', texto: 'Tiene foto del soporte' }
    else if (p.rutina) s = { tipo: 'rutina', texto: SOPORTES.rutina }
    else if (p.seccion === 'ruta' && p.aprobado && p.valor < revisarDesde) s = { tipo: 'liquidacion', texto: 'Aprobado en la liquidación de la ruta' }
    else if (esGasto && p.valor < revisarDesde) s = { tipo: 'menor', texto: `Menor a ${pesos(revisarDesde)}` }
    p.soporte = p.alertas.length ? null : s
    if (p.soporte) return
    const emp = p.seccion === 'nomina' ? empleadoDe(p.detalle) : ''
    p.grupo = p.proveedorId ? { clave: 'prov:' + p.proveedorId, titulo: prov[p.proveedorId]?.nombre || 'Proveedor', contra: prov[p.proveedorId]?.empresa_grupo_id ? 'Cartera de la otra empresa' : 'Estado de cuenta o facturas del proveedor' }
      : emp ? { clave: 'emp:' + limpio(emp), titulo: emp, contra: 'Colilla o recibo firmado por el empleado' }
      : p.refTipo === 'obligacion_pago' ? { clave: 'obl:' + p.contraparte, titulo: p.detalle, contra: 'Extracto del crédito' }
      : p.seccion === 'grupo' ? { clave: 'grupo', titulo: 'Entre empresas', contra: 'Extracto de la cuenta y registro de la otra empresa' }
      : { clave: p.clave, titulo: p.detalle || p.tipo, contra: /prestamo/.test(p.categoria || '') ? 'Colilla o recibo firmado por el empleado' : esGasto ? 'Factura o recibo del gasto' : 'Extracto del banco o recibo' }
  })
}

// Lo que se deben las empresas del grupo según cada una. Distri compra a
// Arepas (Compras › proveedor) y Arepas lo cobra (Cartera › cliente).
export async function compararGrupo(empresaId) {
  const { data: empresas } = await supabase.from('empresas').select('id, nombre')
  const otras = (empresas || []).filter(e => e.id !== empresaId)
  const nombre = Object.fromEntries((empresas || []).map(e => [e.id, e.nombre]))
  const filas = []
  for (const o of otras) {
    for (const [paga, cobra] of [[empresaId, o.id], [o.id, empresaId]]) {
      const [{ data: provs, error: e1 }, { data: clis, error: e2 }] = await Promise.all([
        supabase.from('proveedores').select('id').eq('empresa_id', paga).eq('empresa_grupo_id', cobra),
        supabase.from('clientes').select('id').eq('empresa_id', cobra).eq('empresa_grupo_id', paga),
      ])
      if (e1 || e2) return { error: 'Sin acceso a las dos empresas' }
      if (!provs?.length && !clis?.length) continue
      const [fact, fiados] = await Promise.all([
        provs?.length ? todas(() => supabase.from('facturas_proveedores').select('id, total_pendiente').in('proveedor_id', provs.map(p => p.id))) : [],
        clis?.length ? todas(() => supabase.from('cartera_fiados').select('id, saldo').in('cliente_id', clis.map(c => c.id)).eq('estado', 'pendiente')) : [],
      ])
      const segunPaga = fact.reduce((s, f) => s + num(f.total_pendiente), 0)
      const segunCobra = fiados.reduce((s, f) => s + num(f.saldo), 0)
      if (!segunPaga && !segunCobra) continue
      filas.push({ paga: nombre[paga], cobra: nombre[cobra], segunPaga, segunCobra, diferencia: segunCobra - segunPaga })
    }
  }
  return { filas, otras: otras.map(o => o.nombre) }
}

// Revisión guardada en la base (0181): marcas por partida, flujo del mes y
// diferencia entre empresas aceptada. El responsable lo pone la base.
export async function cargarEstado(empresaId, mes) {
  const [marcas, { data: flujo, error }] = await Promise.all([
    todas(() => supabase.from('cierres_mes_revision').select('clave, estado, nota, responsable, updated_at').eq('empresa_id', empresaId).eq('mes', mes)),
    supabase.from('cierres_mes_flujo').select('*').eq('empresa_id', empresaId).eq('mes', mes).maybeSingle(),
  ])
  if (error) throw error
  return {
    marcas: Object.fromEntries(marcas.map(m => [m.clave, { estado: m.estado, nota: m.nota || '', responsable: m.responsable, at: m.updated_at }])),
    flujo: flujo?.estado || 'revision',
    motivoGrupo: flujo?.motivo_grupo ? { texto: flujo.motivo_grupo, por: flujo.motivo_grupo_por, at: flujo.motivo_grupo_at } : null,
    enviado: flujo?.enviado_at ? { por: flujo.enviado_por, at: flujo.enviado_at } : null,
    devuelto: flujo?.devuelto_at ? { por: flujo.devuelto_por, at: flujo.devuelto_at, motivo: flujo.devuelto_motivo } : null,
  }
}

export async function guardarMarcas(empresaId, mes, claves, estado, nota = '') {
  for (let i = 0; i < claves.length; i += 400) {
    const parte = claves.slice(i, i + 400)
    const { error } = estado
      ? await supabase.from('cierres_mes_revision').upsert(parte.map(clave => ({ empresa_id: empresaId, mes, clave, estado, nota: nota || null })), { onConflict: 'empresa_id,mes,clave' })
      : await supabase.from('cierres_mes_revision').delete().eq('empresa_id', empresaId).eq('mes', mes).in('clave', parte)
    if (error) throw error
  }
}

const rpc = async (fn, args) => { const { error } = await supabase.rpc(fn, args); if (error) throw error }
export const aceptarDiferencia = (empresaId, mes, motivo) => rpc('cierre_aceptar_diferencia', { p_empresa: empresaId, p_mes: mes, p_motivo: motivo })
export const enviarAGerencia = (empresaId, mes) => rpc('cierre_enviar', { p_empresa: empresaId, p_mes: mes })
export const devolverARevision = (empresaId, mes, motivo) => rpc('cierre_devolver', { p_empresa: empresaId, p_mes: mes, p_motivo: motivo })
export const cerrarMes = (empresaId, mes, resumen) => rpc('cierre_cerrar', { p_empresa: empresaId, p_mes: mes, p_resumen: resumen })
export const reabrirMes = (empresaId, mes, motivo) => rpc('cierre_reabrir', { p_empresa: empresaId, p_mes: mes, p_motivo: motivo })
