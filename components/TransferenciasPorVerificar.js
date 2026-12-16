'use client'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import ConciliacionBanco from '@/components/ConciliacionBanco'
import BuscarCliente from '@/components/BuscarCliente'
import { paginado } from '../lib/paginar'
import CampoFecha from '@/components/CampoFecha'

const CLASES_H = [['todas', 'Todas'], ['recibida', 'Llegaron'], ['verificada', 'En liquidación'], ['a_cartera', 'Pasaron a Cartera'], ['perdida', 'Pérdida'], ['descontada', 'Descontadas en nómina']]
const fmt = (v) => `$${Math.round(v || 0).toLocaleString('es-CO')}`

// Cartera > Transferencias: lo que los vendedores reportaron como pagado por
// transferencia y aun no se ha visto en el banco. Un admin marca "Llego"
// (entra a Caja y Bancos). Si vence la fecha limite sin llegar sigue
// pendiente: el admin decide si se le carga al vendedor, y solo las cargadas
// se descuentan en la nomina.
export default function TransferenciasPorVerificar({ usuario, onCambio }) {
  const [pendientes, setPendientes] = useState([])
  const [resueltas, setResueltas] = useState([])
  const [cuentas, setCuentas] = useState([])
  const [cargando, setCargando] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [marcando, setMarcando] = useState({}) // id -> true mientras se guarda
  const [ruta, setRuta] = useState('todas')
  const [abiertas, setAbiertas] = useState({}) // ruta -> abierta
  const [clientes, setClientes] = useState([])
  const [aCartera, setACartera] = useState(null) // { t, clienteId, nombre, fechaPago }
  const [conciliando, setConciliando] = useState(false)
  const [cargando1, setCargando1] = useState(null) // transferencia que se va a cargar al vendedor
  const [noLlego, setNoLlego] = useState(null) // { t, opcion, motivo }: qué pasa con una transferencia que no llegó
  const hoy = obtenerFechaActual()
  const esAdmin = usuario?.rol === 'admin'
  const esGerencia = !!usuario?.gerencia

  useEffect(() => { cargar() }, [])

  // Historial: todo lo ya resuelto entre dos fechas, con buscador y clasificación.
  const hace30 = new Date(Date.now() - 30 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  const [filtroH, setFiltroH] = useState({ desde: hace30, hasta: hoy, texto: '', clase: 'todas' })
  const [cargandoH, setCargandoH] = useState(false)
  const [verH, setVerH] = useState(100) // se muestran de a 100
  const traerHistorial = async (empresaId, desde, hasta) => {
    const { data } = await paginado(() => supabase.from('transferencias_ruta').select('*, vendedores(nombre), rutas(nombre)')
      .eq('empresa_id', empresaId).in('estado', ['recibida', 'verificada', 'descontada', 'a_cartera', 'perdida'])
      .gte('fecha', desde || '2000-01-01').lte('fecha', hasta || hoy).order('fecha', { ascending: false }))
    return data || []
  }
  const cambiarFechasH = async (cambio) => {
    const f = { ...filtroH, ...cambio }
    setFiltroH(f)
    setCargandoH(true)
    setResueltas(await traerHistorial(getEmpresaId(), f.desde, f.hasta))
    setCargandoH(false)
  }

  const cargar = async ({ silencio } = {}) => {
    if (!silencio) setCargando(true)
    const empresaId = getEmpresaId()
    const [{ data: pend }, res, { data: cue }, { data: cls }] = await Promise.all([
      supabase.from('transferencias_ruta').select('*, vendedores(nombre), rutas(nombre, cuenta_id)')
        .eq('empresa_id', empresaId).in('estado', ['por_verificar', 'cargada']).order('fecha_limite'),
      traerHistorial(empresaId, filtroH.desde, filtroH.hasta),
      supabase.from('cuentas').select('id, nombre').eq('empresa_id', empresaId).eq('tipo', 'banco').eq('estado', true).order('nombre'),
      paginado(() => supabase.from('clientes').select('id, nombre, dias_credito, apto, edificio, barrio, telefono, nit, rutas(nombre)').eq('empresa_id', empresaId).eq('estado', true).order('nombre')),
    ])
    setClientes(cls || [])
    setPendientes(pend || [])
    setResueltas(res)
    setCuentas(cue || [])
    setCargando(false)
    onCambio?.((pend || []).filter(t => t.estado !== 'cargada').length)
  }

  // La cuenta sale de una vez: la de la transferencia o la de su ruta; se cambia
  // en el selector si llegó a otra.
  const [cuentaDe, setCuentaDe] = useState({})
  const cuentaPara = (t) => cuentaDe[t.id] ?? (t.cuenta_id || t.rutas?.cuenta_id || '')
  // valorLlego: lo que de verdad llegó, si fue menos que lo anotado (la
  // diferencia la maneja marcarOtroValor). nota: se agrega a la referencia.
  const marcarLlego = async (t, { valorLlego, nota } = {}) => {
    const cuentaId = cuentaPara(t)
    if (!cuentas.some(c => c.id === cuentaId)) { alert('Elige a qué cuenta llegó'); return false }
    const confirmando = { cuentaId }
    const monto = valorLlego ?? Number(t.valor)
    setMarcando(m => ({ ...m, [t.id]: true }))
    const empresaId = getEmpresaId()
    const { error } = await supabase.from('transferencias_ruta').update({
      estado: 'recibida', cuenta_id: confirmando.cuentaId, verificada_por: usuario.nombre, verificada_at: new Date().toISOString(),
      ...(valorLlego != null ? { valor: valorLlego } : {}), ...(nota ? { referencia: [t.referencia, nota].filter(Boolean).join(' · ') } : {}),
    }).eq('id', t.id).eq('empresa_id', empresaId).in('estado', ['por_verificar', 'cargada'])
    if (error) { alert('Error: ' + error.message); setMarcando(m => ({ ...m, [t.id]: false })); return false }
    const { error: errTes } = await supabase.from('movimientos_tesoreria').insert({
      empresa_id: empresaId, cuenta_id: confirmando.cuentaId, fecha: hoy, tipo: 'entrada', monto,
      concepto: t.vendedor_id
        ? `Transferencia verificada - ${t.vendedores?.nombre || ''} (${t.rutas?.nombre || ''}, ${t.fecha})${t.referencia ? ' ref ' + t.referencia : ''}`
        : `Transferencia verificada - ${t.referencia || 'venta'} (${t.fecha})`,
      referencia_tipo: 'transferencia_ruta', referencia_id: t.id,
    })
    if (errTes) alert('Quedó como recibida, pero no se pudo registrar la entrada en Caja y Bancos: ' + errTes.message)
    // Venta de mostrador o domicilio: queda con la cuenta a la que llegó.
    if (t.venta_encab_id) await supabase.from('ventas_encab').update({ cuenta_id: confirmando.cuentaId }).eq('id', t.venta_encab_id).eq('empresa_id', empresaId)
    // Abono de Cartera: el abono queda con la cuenta a la que llegó.
    if (t.abono_cartera_id) await supabase.from('abonos_cartera').update({ cuenta_id: confirmando.cuentaId }).eq('id', t.abono_cartera_id).eq('empresa_id', empresaId)
    // Sin recargar la lista: la fila queda en su lugar, marcada como llegada.
    const nombreCuenta = cuentas.find(c => c.id === cuentaId)?.nombre || ''
    setMarcando(m => ({ ...m, [t.id]: false }))
    setPendientes(prev => {
      const n = prev.map(x => x.id === t.id ? { ...x, llego: nombreCuenta, valor: monto } : x)
      onCambio?.(n.filter(x => !x.llego && !x.aCartera && !x.perdida && x.estado !== 'cargada').length)
      return n
    })
    return true
  }

  // Llegó otro valor. Menos: entra lo que llegó y la diferencia va a la
  // Cartera del cliente, se le carga al vendedor o sigue por verificar. Más:
  // entra lo anotado y el sobrante se abona a lo que debe el cliente o queda
  // anotado como sobrante. Antes solo se podía marcar el valor completo y la
  // diferencia la terminaba poniendo el titular de la cuenta.
  const [otroValor, setOtroValor] = useState(null) // { t, recibido, destino }
  const nombreDe = (t) => ((t.referencia || '').match(/^Ticket #\d+\s+(.+)$/) || (t.referencia || '').match(/^Pago crédito:\s*(.+)$/) || (t.referencia || '').match(/^Mostrador CV-\d+\s+(.+)$/) || (t.referencia || '').match(/^Domicilio #\d+\s+(.+)$/) || (t.referencia || '').match(/^Abono crédito:\s*(.+)$/) || [])[1]?.split(' · ')[0]?.trim() || ''
  const marcarOtroValor = async () => {
    const { t, destino } = otroValor
    const esperado = Number(t.valor), recibido = Number(String(otroValor.recibido).replace(/\D/g, ''))
    if (!(recibido > 0) || recibido === esperado) { alert('Escriba cuánto llegó (distinto de lo anotado).'); return }
    const empresaId = getEmpresaId()
    if (recibido < esperado) {
      const dif = esperado - recibido
      if (!destino) { alert('Escoja qué pasa con la diferencia.'); return }
      if (destino === 'vendedor' && !t.vendedor_id) { alert('Esta transferencia no es de un vendedor.'); return }
      // A Cartera: la diferencia queda a nombre de un cliente registrado, que se busca aquí mismo.
      const cli = destino === 'cartera' ? clientes.find(c => c.id === otroValor.clienteId) : null
      if (destino === 'cartera' && !cli) { alert('Busque el cliente al que se le carga la diferencia en Cartera.'); return }
      const ok = await marcarLlego(t, { valorLlego: recibido, nota: `llegó ${fmt(recibido)} de ${fmt(esperado)}` })
      if (!ok) return
      if (cli) {
        const plazo = Number(cli.dias_credito) || 7
        const f = new Date(hoy + 'T12:00:00'); f.setDate(f.getDate() + plazo)
        const { data: cf, error: eCf } = await supabase.from('cartera_fiados').insert({
          empresa_id: empresaId, ruta_id: t.ruta_id || null, vendedor_id: t.vendedor_id || null, despacho_id: t.despacho_id || null,
          cliente_id: cli.id, nombre_cliente: cli.nombre, valor_original: dif, saldo: dif, venta_id: t.venta_encab_id || null,
          fecha_fiado: t.fecha || hoy, fecha_pago: f.toLocaleDateString('en-CA'), estado: 'pendiente',
        }).select('id').single()
        if (eCf) { alert('Lo que llegó quedó registrado, pero no se pudo dejar la diferencia en Cartera: ' + eCf.message); setOtroValor(null); return }
        const { error: eDif } = await supabase.from('transferencias_ruta').insert({
          empresa_id: empresaId, despacho_id: t.despacho_id || null, vendedor_id: t.vendedor_id || null, ruta_id: t.ruta_id || null,
          fecha: t.fecha, valor: dif, referencia: `${t.referencia ? t.referencia + ' · ' : ''}faltaron ${fmt(dif)}`, origen: t.origen || 'manual',
          estado: 'a_cartera', cartera_fiados_id: cf.id, fecha_limite: t.fecha_limite || hoy, venta_encab_id: t.venta_encab_id || null,
          registrado_por: usuario.nombre, verificada_por: usuario.nombre, verificada_at: new Date().toISOString(),
        })
        if (eDif) alert('La diferencia quedó en Cartera, pero no se pudo anotar en Transferencias: ' + eDif.message)
        setOtroValor(null)
        return
      }
      const { data: nueva, error } = await supabase.from('transferencias_ruta').insert({
        empresa_id: empresaId, despacho_id: t.despacho_id || null, vendedor_id: t.vendedor_id || null, ruta_id: t.ruta_id || null,
        fecha: t.fecha, valor: dif, referencia: `${t.referencia ? t.referencia + ' · ' : ''}faltaron ${fmt(dif)}`, origen: t.origen || 'manual',
        estado: destino === 'vendedor' ? 'cargada' : 'por_verificar', fecha_limite: t.fecha_limite || hoy, venta_encab_id: t.venta_encab_id || null,
        registrado_por: usuario.nombre, ...(destino === 'vendedor' ? { cargada_por: usuario.nombre, cargada_at: new Date().toISOString() } : {}),
      }).select('*, vendedores(nombre), rutas(nombre, cuenta_id)').single()
      if (error) { alert('Lo que llegó quedó registrado, pero no se pudo dejar la diferencia: ' + error.message); setOtroValor(null); return }
      setOtroValor(null)
      setPendientes(prev => [...prev, nueva])
      return
    }
    // Llegó de más
    const sobra = recibido - esperado
    if (!destino) { alert('Escoja qué pasa con el sobrante.'); return }
    const ok = await marcarLlego(t, { nota: `llegó ${fmt(recibido)}, ${fmt(sobra)} de más` })
    if (!ok) return
    const cuentaId = cuentaPara(t)
    if (destino === 'abono') {
      const nombre = nombreDe(t)
      const cli = nombre && clientes.find(c => sinTildes(c.nombre) === sinTildes(nombre))
      const { data: deudas } = await supabase.from('cartera_fiados').select('id, saldo').eq('empresa_id', empresaId).eq('estado', 'pendiente').gt('saldo', 0)
        .or(cli ? `cliente_id.eq.${cli.id},nombre_cliente.eq.${cli.nombre}` : `nombre_cliente.eq.${nombre}`).order('fecha_fiado')
      let resta = sobra
      for (const d of deudas || []) {
        if (resta <= 0) break
        const v = Math.min(resta, Number(d.saldo))
        const { error } = await supabase.rpc('abonar_cartera', { p_cartera_id: d.id, p_valor: v, p_cuenta_id: cuentaId, p_fecha: hoy, p_nota: `Sobrante de la transferencia ${t.referencia || ''}`.trim(), p_usuario: usuario.nombre })
        if (error) { alert('No se pudo abonar el sobrante: ' + error.message); break }
        resta -= v
      }
      if (resta > 0) await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuentaId, fecha: hoy, tipo: 'entrada', monto: resta, concepto: `Sobrante de transferencia${nombre ? ' de ' + nombre : ''} (no tenía más deuda)`, referencia_tipo: 'transferencia_ruta', referencia_id: t.id })
    } else if (destino === 'propina' && t.vendedor_id) {
      // Propina del cliente: entra a la cuenta porque llegó al banco, y queda a
      // favor del vendedor para pagársela en la nómina (no es plata de la empresa).
      const vendedor = t.vendedores?.nombre || 'el vendedor'
      await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuentaId, fecha: hoy, tipo: 'entrada', monto: sobra, concepto: `Propina de cliente para ${vendedor} (se le paga en la nómina)`, referencia_tipo: 'transferencia_ruta', referencia_id: t.id })
      const { data: emp } = await supabase.from('empleados').select('id').eq('vendedor_id', t.vendedor_id).eq('empresa_id', empresaId).eq('activo', true).limit(1).maybeSingle()
      const { error: eFav } = await supabase.from('nomina_a_favor').insert({
        empresa_id: empresaId, vendedor_id: t.vendedor_id, empleado_id: emp?.id || null, fecha: t.fecha || hoy, valor: sobra, origen: 'propina',
        concepto: `Propina de cliente${nombreDe(t) ? ' ' + nombreDe(t) : ''} (${t.rutas?.nombre || 'ruta'}, ${t.fecha})`, transferencia_id: t.id, registrado_por: usuario.nombre,
      })
      if (eFav) alert('La transferencia quedó registrada, pero la propina no se pudo dejar a favor del vendedor: ' + eFav.message)
    } else {
      await supabase.from('movimientos_tesoreria').insert({ empresa_id: empresaId, cuenta_id: cuentaId, fecha: hoy, tipo: 'entrada', monto: sobra, concepto: `Sobrante de transferencia: ${t.referencia || t.vendedores?.nombre || ''}`.trim(), referencia_tipo: 'transferencia_ruta', referencia_id: t.id })
    }
    setOtroValor(null)
  }

  // No llegó: pasa a Cartera como crédito pendiente del cliente. El nombre sale
  // de la referencia del ticket o del pago de crédito si se puede.
  const sinTildes = (x) => (x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  const abrirCartera = (t) => {
    const ref = t.referencia || ''
    const nombre = (ref.match(/^Ticket #\d+\s+(.+)$/) || ref.match(/^Pago crédito:\s*(.+)$/) || ref.match(/^Mostrador CV-\d+\s+(.+)$/) || ref.match(/^Domicilio #\d+\s+(.+)$/) || ref.match(/^Abono crédito:\s*(.+)$/) || [])[1]?.split(' · ')[0]?.trim() || ''
    const cli = nombre && clientes.find(c => sinTildes(c.nombre) === sinTildes(nombre))
    const plazo = Number(cli?.dias_credito) || 7
    const f = new Date(hoy + 'T12:00:00'); f.setDate(f.getDate() + plazo)
    setACartera({ t, clienteId: cli?.id || '', nombre: cli ? cli.nombre : nombre, fechaPago: f.toLocaleDateString('en-CA') })
  }
  const pasarACartera = async () => {
    const { t, clienteId, fechaPago } = aCartera
    const cli = clientes.find(c => c.id === clienteId)
    const nombre = (cli?.nombre || aCartera.nombre || '').trim()
    if (!nombre) { alert('Escriba a nombre de quién queda el crédito'); return }
    setMarcando(m => ({ ...m, [t.id]: true }))
    const empresaId = getEmpresaId()
    const { data: cf, error } = await supabase.from('cartera_fiados').insert({
      empresa_id: empresaId, ruta_id: t.ruta_id || null, vendedor_id: t.vendedor_id || null, despacho_id: t.despacho_id || null,
      cliente_id: cli?.id || null, nombre_cliente: nombre, valor_original: Number(t.valor), saldo: Number(t.valor), venta_id: t.venta_encab_id || null,
      fecha_fiado: t.fecha || hoy, fecha_pago: fechaPago || null, estado: 'pendiente',
    }).select('id').single()
    if (error) { alert('No se pudo crear el crédito: ' + error.message); setMarcando(m => ({ ...m, [t.id]: false })); return }
    const { error: e2 } = await supabase.from('transferencias_ruta').update({
      estado: 'a_cartera', cartera_fiados_id: cf.id, verificada_por: usuario.nombre, verificada_at: new Date().toISOString(),
    }).eq('id', t.id).eq('empresa_id', empresaId).in('estado', ['por_verificar', 'cargada'])
    if (e2) alert('El crédito quedó en Cartera, pero la transferencia no se pudo marcar: ' + e2.message)
    setMarcando(m => ({ ...m, [t.id]: false }))
    setACartera(null)
    setPendientes(prev => {
      const n = prev.map(x => x.id === t.id ? { ...x, aCartera: nombre } : x)
      onCambio?.(n.filter(x => !x.llego && !x.aCartera && !x.perdida && x.estado !== 'cargada').length)
      return n
    })
  }

  // No llegó y se da por perdida (solo Gerencia): queda como gasto de la empresa
  // en "Transferencias no recibidas", cargado a la ruta, sin mover Caja y Bancos
  // (la plata nunca entró). Se puede devolver a por verificar si aparece.
  const darPorPerdida = async () => {
    const { t } = noLlego
    const motivo = (noLlego.motivo || '').trim()
    if (!esGerencia) return
    if (!motivo) { alert('Escriba el motivo de la pérdida.'); return }
    setMarcando(m => ({ ...m, [t.id]: true }))
    const empresaId = getEmpresaId()
    const quien = t.vendedores?.nombre ? `${t.vendedores.nombre}${t.rutas?.nombre ? ', ' + t.rutas.nombre : ''}` : (t.referencia || 'venta')
    const { data: g, error } = await supabase.from('gastos_admin').insert({
      empresa_id: empresaId, fecha: t.fecha || hoy, categoria: 'Transferencias no recibidas', valor: Number(t.valor), ruta_id: t.ruta_id || null,
      descripcion: `Transferencia no recibida (${quien}, ${t.fecha})${t.referencia && t.vendedores?.nombre ? ' ref ' + t.referencia : ''}. Motivo: ${motivo}`,
      registrado_por: usuario.nombre,
    }).select('id').single()
    if (error) { alert('No se pudo registrar la pérdida: ' + error.message); setMarcando(m => ({ ...m, [t.id]: false })); return }
    const { error: e2 } = await supabase.from('transferencias_ruta').update({
      estado: 'perdida', motivo_perdida: motivo, gasto_admin_id: g.id, cargada_por: null, cargada_at: null,
      verificada_por: usuario.nombre, verificada_at: new Date().toISOString(),
    }).eq('id', t.id).eq('empresa_id', empresaId).in('estado', ['por_verificar', 'cargada'])
    if (e2) {
      await supabase.from('gastos_admin').update({ anulado: true, anulado_por: usuario.nombre, anulado_motivo: 'No se pudo marcar la transferencia como perdida' }).eq('id', g.id).eq('empresa_id', empresaId)
      alert('No se pudo marcar la transferencia como perdida: ' + e2.message)
      setMarcando(m => ({ ...m, [t.id]: false }))
      return
    }
    setMarcando(m => ({ ...m, [t.id]: false }))
    setNoLlego(null)
    setPendientes(prev => {
      const n = prev.map(x => x.id === t.id ? { ...x, perdida: motivo } : x)
      onCambio?.(n.filter(x => !resuelta(x) && x.estado !== 'cargada').length)
      return n
    })
  }
  // Se marcó "Llegó" por error (Gerencia): vuelve a por verificar, sale la
  // entrada que se registró en el banco y queda la corrección con motivo.
  const [devolviendo, setDevolviendo] = useState(null) // { t, motivo }
  const volverAPorVerificar = async () => {
    const { t, motivo } = devolviendo
    if (!esGerencia) return
    if (!motivo.trim()) { alert('Escriba el motivo.'); return }
    setGuardando(true)
    const empresaId = getEmpresaId()
    const { data: movs } = await supabase.from('movimientos_tesoreria').select('id, cuenta_id, fecha, monto')
      .eq('empresa_id', empresaId).eq('referencia_tipo', 'transferencia_ruta').eq('referencia_id', t.id)
    const { data: hecho, error } = await supabase.from('transferencias_ruta').update({ estado: 'por_verificar', verificada_por: null, verificada_at: null })
      .eq('id', t.id).eq('empresa_id', empresaId).eq('estado', 'recibida').select('id')
    if (error || !hecho?.length) { setGuardando(false); alert('No se pudo: ' + (error?.message || 'la transferencia ya cambió de estado')); return }
    if (movs?.length) {
      const { error: e2 } = await supabase.from('movimientos_tesoreria').delete().in('id', movs.map(m => m.id))
      if (e2) alert('Volvió a por verificar, pero no se pudo quitar la entrada del banco: ' + e2.message + '. Revísela en Caja y bancos.')
    }
    const nombreCuenta = cuentas.find(c => c.id === t.cuenta_id)?.nombre || ''
    await supabase.from('correcciones').insert({
      empresa_id: empresaId, tipo: 'transferencia', referencia_id: t.id, motivo: motivo.trim(), usuario: usuario.nombre,
      antes: { estado: 'recibida', valor: Number(t.valor), cuenta: nombreCuenta, verificada_por: t.verificada_por, verificada_at: t.verificada_at, movimientos: movs || [] },
      despues: { estado: 'por_verificar' },
    })
    setGuardando(false)
    setDevolviendo(null)
    cargar({ silencio: true })
  }

  // Apareció la plata o se clasificó mal: vuelve a por verificar y el gasto queda anulado.
  const quitarPerdida = async (t) => {
    if (!esGerencia) return
    setGuardando(true)
    const empresaId = getEmpresaId()
    const { error } = await supabase.from('transferencias_ruta').update({ estado: 'por_verificar', motivo_perdida: null, gasto_admin_id: null, verificada_por: null, verificada_at: null })
      .eq('id', t.id).eq('empresa_id', empresaId).eq('estado', 'perdida')
    if (!error && t.gasto_admin_id) await supabase.from('gastos_admin').update({ anulado: true, anulado_por: usuario.nombre, anulado_motivo: 'La transferencia volvió a por verificar' }).eq('id', t.gasto_admin_id).eq('empresa_id', empresaId)
    setGuardando(false)
    if (error) { alert('Error: ' + error.message); return }
    cargar({ silencio: true })
  }

  // Cargar al vendedor (o quitarle el cargo): solo pasa a la nomina lo cargado.
  const cambiarCargo = async (t, si) => {
    setGuardando(true)
    const { error } = await supabase.from('transferencias_ruta').update(si
      ? { estado: 'cargada', cargada_por: usuario.nombre, cargada_at: new Date().toISOString() }
      : { estado: 'por_verificar', cargada_por: null, cargada_at: null })
      .eq('id', t.id).eq('empresa_id', getEmpresaId()).eq('estado', si ? 'por_verificar' : 'cargada')
    setGuardando(false)
    if (error) { alert('Error: ' + error.message); return }
    setCargando1(null)
    cargar({ silencio: true })
  }

  // La nómina se pagó por fuera de MaissyPOS y ahí ya se le descontó: se cierra
  // aquí para que no vuelva a salir (1 dic: $2.000 de Yeimer).
  const yaDescontada = async (t) => {
    if (!confirm(`¿Ya se le descontaron ${fmt(t.valor)} a ${t.vendedores?.nombre || 'el vendedor'} en una nómina pagada por fuera de MaissyPOS? Deja de salir aquí y no se descuenta otra vez.`)) return
    setGuardando(true)
    const { error } = await supabase.from('transferencias_ruta').update({ estado: 'descontada', verificada_por: usuario.nombre, verificada_at: new Date().toISOString() })
      .eq('id', t.id).eq('empresa_id', getEmpresaId()).eq('estado', 'cargada')
    setGuardando(false)
    if (error) { alert('Error: ' + error.message); return }
    cargar({ silencio: true })
  }

  const resuelta = (t) => t.llego || t.aCartera || t.perdida
  // Las cobradas al vendedor ya están decididas: van en su propio grupo, cerrado,
  // hasta que la nómina las descuente; no cuentan como por verificar.
  const cargadas = pendientes.filter(t => !resuelta(t) && t.estado === 'cargada')
  const abiertasLista = pendientes.filter(t => !resuelta(t) && t.estado !== 'cargada')
  const porVerificar = abiertasLista.filter(t => t.estado === 'por_verificar')
  const llegaronHoy = pendientes.filter(t => t.llego)
  const aCarteraHoy = pendientes.filter(t => t.aCartera)
  // Por ruta: cada ruta con lo que reportó, de la liquidación más antigua a la más reciente.
  // Las de Mostrador y Domicilios no son de una ruta: van en su propio grupo.
  const nombreRuta = (t) => t.rutas?.nombre || (t.origen === 'mostrador' ? 'Mostrador' : t.origen === 'domicilio' ? 'Domicilios' : t.origen === 'cartera' ? 'Abonos de Cartera' : 'Sin ruta')
  const grupos = Object.values(pendientes.filter(t => t.estado !== 'cargada' || resuelta(t)).reduce((m, t) => {
    const k = nombreRuta(t)
    ;(m[k] = m[k] || { ruta: k, items: [] }).items.push(t)
    return m
  }, {})).map(g => ({ ...g, items: g.items.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || Number(b.valor) - Number(a.valor)),
    pendientes: g.items.filter(t => !resuelta(t)), total: g.items.filter(t => !resuelta(t)).reduce((s, t) => s + Number(t.valor), 0) }))
    .sort((a, b) => b.pendientes.length - a.pendientes.length || a.ruta.localeCompare(b.ruta))
  if (cargadas.length) grupos.push({ ruta: 'Cobradas al vendedor', cobradas: true, items: [...cargadas].sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '')), pendientes: cargadas, total: cargadas.reduce((s, t) => s + Number(t.valor), 0) })
  const visibles = ruta === 'todas' ? grupos : grupos.filter(g => g.ruta === ruta)
  const estaAbierta = (g) => abiertas[g.ruta] ?? (ruta !== 'todas' || (visibles.length === 1 && !g.cobradas))
  const totalPendiente = porVerificar.reduce((s, t) => s + Number(t.valor), 0)
  const vencidas = porVerificar.filter(t => t.fecha_limite && t.fecha_limite < hoy)
  const textoH = sinTildes(filtroH.texto)
  const digitosH = filtroH.texto.replace(/\D/g, '')
  const historialBuscado = resueltas.filter(t => !textoH || sinTildes([t.vendedores?.nombre, t.rutas?.nombre, t.referencia, t.verificada_por, t.motivo_perdida].filter(Boolean).join(' ')).includes(textoH)
    || (digitosH.length >= 3 && String(Math.round(Number(t.valor || 0))).includes(digitosH)))
  const historialVisible = filtroH.clase === 'todas' ? historialBuscado : historialBuscado.filter(t => t.estado === filtroH.clase)
  const fechaLinda = (f) => f ? new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }) : '—'

  if (cargando) return <p className="text-gray-400 text-center py-10">Cargando...</p>

  return (
    <div>
      <div className="bg-white rounded-xl shadow-sm p-4 mb-4 flex justify-between items-center">
        <div>
          <p className="text-xs text-gray-500">Transferencias por verificar</p>
          <p className="text-2xl font-black text-gray-800">{fmt(totalPendiente)}</p>
        </div>
        <div className="text-xs font-bold text-right flex flex-col gap-0.5">
          {vencidas.length > 0 && <span className="text-brand">{vencidas.length} vencida{vencidas.length > 1 ? 's' : ''} por decidir</span>}
          {cargadas.length > 0 && <span className="text-gray-600">{cargadas.length} cargada{cargadas.length > 1 ? 's' : ''} al vendedor · {fmt(cargadas.reduce((s, t) => s + Number(t.valor), 0))}</span>}
        </div>
      </div>

      {esAdmin && pendientes.length > 0 && !conciliando && (
        <button onClick={() => setConciliando(true)}
          className="w-full mb-4 bg-secondary hover:bg-black text-white font-bold py-3 rounded-xl text-sm">
          Conciliar con el banco (pantallazos de movimientos)
        </button>
      )}
      {conciliando && (
        <ConciliacionBanco pendientes={pendientes} cuentas={cuentas} usuario={usuario}
          onTerminar={(recargar) => { setConciliando(false); if (recargar !== false) cargar() }} />
      )}

      {pendientes.length === 0 ? (
        <div className="bg-white rounded-xl p-8 text-center shadow-sm mb-4">
          <p className="text-gray-500">No hay transferencias pendientes de verificar</p>
        </div>
      ) : (
        <>
          <div className="flex gap-1.5 overflow-x-auto pb-2 mb-2" role="group" aria-label="Ruta">
            {[{ ruta: 'todas', pendientes: abiertasLista, total: totalPendiente }, ...grupos].map(g => (
              <button key={g.ruta} type="button" onClick={() => setRuta(g.ruta)} aria-pressed={ruta === g.ruta}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold border-2 ${ruta === g.ruta ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
                {g.ruta === 'todas' ? 'Todas' : g.ruta} · {g.pendientes.length}
              </button>
            ))}
          </div>
          {llegaronHoy.length > 0 && (
            <p className="text-xs font-bold text-emerald-700 mb-2 px-1">Marcadas ahora: {llegaronHoy.length} · {fmt(llegaronHoy.reduce((s, t) => s + Number(t.valor), 0))}</p>
          )}
          {aCarteraHoy.length > 0 && (
            <p className="text-xs font-bold text-gray-600 mb-2 px-1">Pasadas a Cartera: {aCarteraHoy.length} · {fmt(aCarteraHoy.reduce((s, t) => s + Number(t.valor), 0))}</p>
          )}
          {visibles.map(g => {
            const abierta = estaAbierta(g)
            const porFecha = Object.entries(g.items.reduce((m, t) => { (m[t.fecha] = m[t.fecha] || []).push(t); return m }, {}))
            return (
              <section key={g.ruta} className="bg-white rounded-xl shadow-sm mb-3 overflow-hidden" aria-label={g.ruta}>
                <button type="button" onClick={() => setAbiertas(m => ({ ...m, [g.ruta]: !abierta }))} aria-expanded={abierta}
                  className="w-full flex justify-between items-center gap-3 p-4 text-left">
                  <span className="min-w-0">
                    <span className="block font-black text-gray-900">{g.ruta}</span>
                    <span className="block text-xs text-gray-500">{[...new Set(g.items.map(t => t.vendedores?.nombre).filter(Boolean))].join(', ')}</span>
                  </span>
                  <span className="text-right shrink-0">
                    <span className="block font-black text-gray-900">{fmt(g.total)}</span>
                    <span className="block text-xs font-bold text-amber-600">{g.cobradas ? 'Se descuentan en la próxima nómina' : g.pendientes.length ? `${g.pendientes.length} por verificar` : 'Todas verificadas'}</span>
                  </span>
                </button>
                {abierta && porFecha.map(([fecha, items]) => (
                  <div key={fecha} className="border-t border-gray-100">
                    <p className="px-4 pt-3 text-xs font-bold text-gray-500">{items[0]?.despacho_id ? 'Liquidación' : 'Ventas del'} {fechaLinda(fecha)}{g.cobradas ? '' : ` · ${items.filter(t => !resuelta(t)).length} por verificar`}</p>
                    <div className="divide-y divide-gray-100">
                      {items.map(t => {
                        if (t.aCartera) return (
                          <div key={t.id} className="px-4 py-2.5 flex justify-between items-center gap-3 bg-gray-50">
                            <p className="text-sm font-bold text-gray-700 min-w-0">No llegó · crédito de {t.aCartera} en Cartera</p>
                            <p className="font-black text-gray-700 shrink-0">{fmt(t.valor)}</p>
                          </div>
                        )
                        if (t.perdida) return (
                          <div key={t.id} className="px-4 py-2.5 flex justify-between items-center gap-3 bg-gray-50">
                            <p className="text-sm font-bold text-gray-700 min-w-0">No llegó · pérdida de la empresa<span className="font-normal text-gray-500"> · {t.perdida}</span></p>
                            <p className="font-black text-gray-700 shrink-0">{fmt(t.valor)}</p>
                          </div>
                        )
                        if (t.llego) return (
                          <div key={t.id} className="px-4 py-2.5 flex justify-between items-center gap-3 bg-emerald-50">
                            <p className="text-sm font-bold text-emerald-800 min-w-0">Llegó a {t.llego}{t.referencia ? <span className="font-normal text-emerald-700"> · ref {t.referencia}</span> : null}</p>
                            <p className="font-black text-emerald-800 shrink-0">{fmt(t.valor)}</p>
                          </div>
                        )
                        const cargada = t.estado === 'cargada'
                        const vencida = !cargada && t.fecha_limite && t.fecha_limite < hoy
                        const preguntando = cargando1 === t.id || aCartera?.t.id === t.id || otroValor?.t.id === t.id || noLlego?.t.id === t.id
                        return (
                          <div key={t.id} className={`px-4 py-3 ${vencida ? 'bg-brand/5' : ''}`}>
                            <div className="flex justify-between items-start gap-3">
                              <div className="min-w-0">
                                <p className="font-bold text-gray-800">{t.vendedores?.nombre || t.referencia || 'Venta'}</p>
                                <p className="text-xs text-gray-500">{[t.referencia && `ref ${t.referencia}`, t.banco].filter(Boolean).join(' · ') || 'Sin referencia'}</p>
                                {t.destino && <p className="text-xs text-gray-400">→ {t.destino}{t.cuenta_maissy === false ? ' · no coincidía con cuentas Maissy' : ''}</p>}
                                <p className={`text-xs font-bold ${cargada ? 'text-gray-600' : vencida ? 'text-brand' : 'text-amber-600'}`}>
                                  {cargada ? `Cargada al vendedor${t.cargada_por ? ` por ${t.cargada_por}` : ''} · se descuenta en la próxima nómina`
                                    : vencida ? `Venció el ${fechaLinda(t.fecha_limite)} · sigue pendiente` : `Fecha límite: ${fechaLinda(t.fecha_limite)}`}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="font-black text-gray-800">{fmt(t.valor)}</p>
                                {esAdmin && !preguntando && (
                                  <div className="mt-1 flex flex-wrap justify-end gap-1.5">
                                    {vencida && t.vendedor_id && <button onClick={() => setCargando1(t.id)} className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold px-3 py-1.5 rounded-lg">Cargar al vendedor</button>}
                                    {cargada && <button onClick={() => yaDescontada(t)} disabled={guardando} className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold px-3 py-1.5 rounded-lg disabled:opacity-50">Ya se descontó</button>}
                                    {cargada && <button onClick={() => cambiarCargo(t, false)} disabled={guardando} className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold px-3 py-1.5 rounded-lg disabled:opacity-50">Quitar cargo</button>}
                                  </div>
                                )}
                              </div>
                            </div>
                            {esAdmin && !preguntando && (
                              <div className="mt-2 flex gap-2 items-center">
                                <select value={cuentaPara(t)} onChange={e => setCuentaDe(m => ({ ...m, [t.id]: e.target.value }))} aria-label={`Cuenta a la que llegó la transferencia de ${t.vendedores?.nombre || 'el vendedor'}`}
                                  className="flex-1 min-w-0 border-2 border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 focus:border-brand focus:outline-none">
                                  <option value="">¿A qué cuenta llegó?</option>
                                  {cuentas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                                </select>
                                <button onClick={() => marcarLlego(t)} disabled={!!marcando[t.id]} className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold px-4 py-2 rounded-lg disabled:opacity-50">{marcando[t.id] ? '...' : 'Llegó'}</button>
                                <button onClick={() => setOtroValor({ t, recibido: '', destino: '' })} disabled={!!marcando[t.id]} className="shrink-0 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-bold px-3 py-2 rounded-lg disabled:opacity-50">Otro valor</button>
                                <button onClick={() => setNoLlego({ t, opcion: '', motivo: '' })} disabled={!!marcando[t.id]} className="shrink-0 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-bold px-3 py-2 rounded-lg disabled:opacity-50">No llegó</button>
                              </div>
                            )}
                            {otroValor?.t.id === t.id && (() => {
                              const recibido = Number(String(otroValor.recibido).replace(/\D/g, '')) || 0
                              const dif = recibido - Number(t.valor)
                              const op = (v, txt) => (
                                <button key={v} type="button" onClick={() => setOtroValor(o => {
                                  // Al escoger Cartera se propone el cliente de la referencia, si está registrado.
                                  if (v !== 'cartera' || o.clienteId) return { ...o, destino: v }
                                  const nombre = nombreDe(t)
                                  const cli = nombre && clientes.find(c => sinTildes(c.nombre) === sinTildes(nombre))
                                  return { ...o, destino: v, clienteId: cli?.id || '' }
                                })} aria-pressed={otroValor.destino === v}
                                  className={`text-left text-sm font-bold px-3 py-2 rounded-lg border-2 ${otroValor.destino === v ? 'border-gray-900 bg-white text-gray-900' : 'border-gray-200 bg-white text-gray-600'}`}>{txt}</button>
                              )
                              return (
                                <div className="mt-3 rounded-lg bg-gray-50 p-3 flex flex-col gap-2">
                                  <label className="flex items-center gap-2 text-sm text-gray-700">¿Cuánto llegó? (se anotó {fmt(t.valor)})
                                    <input inputMode="numeric" value={otroValor.recibido} onChange={e => setOtroValor(o => ({ ...o, recibido: e.target.value.replace(/\D/g, ''), destino: '' }))} placeholder="Valor que llegó"
                                      className="flex-1 min-w-0 border-2 border-gray-200 rounded-lg px-3 py-2 text-sm font-bold text-gray-800 focus:border-brand focus:outline-none" />
                                  </label>
                                  {recibido > 0 && dif < 0 && (<>
                                    <p className="text-sm text-gray-700">Faltaron <b>{fmt(-dif)}</b>. ¿Qué pasa con esa diferencia?</p>
                                    <div className="flex flex-col gap-1.5">
                                      {op('cartera', 'Queda en Cartera a nombre del cliente')}
                                      {t.vendedor_id && op('vendedor', `Se le carga a ${t.vendedores?.nombre || 'el vendedor'} (se descuenta en su nómina)`)}
                                      {op('pendiente', 'Sigue por verificar (el cliente manda el resto)')}
                                    </div>
                                    {otroValor.destino === 'cartera' && (<>
                                      <BuscarCliente clientes={clientes} value={otroValor.clienteId || ''} onChange={id => setOtroValor(o => ({ ...o, clienteId: id || '' }))}
                                        placeholder="Buscar el cliente" ariaLabel="Cliente al que se le carga la diferencia"
                                        className="border-2 border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 focus:border-brand focus:outline-none" />
                                      {!otroValor.clienteId && <p className="text-xs text-gray-500">La diferencia solo puede quedar a nombre de un cliente registrado.</p>}
                                    </>)}
                                  </>)}
                                  {recibido > 0 && dif > 0 && (<>
                                    <p className="text-sm text-gray-700">Llegaron <b>{fmt(dif)}</b> de más. ¿Qué se hace con eso?</p>
                                    <div className="flex flex-col gap-1.5">
                                      {t.vendedor_id && op('propina', `Es propina de ${t.vendedores?.nombre || 'el vendedor'} (se le paga en la nómina)`)}
                                      {op('abono', `Abonar a lo que debe ${nombreDe(t) || 'el cliente'} en Cartera`)}
                                      {op('sobrante', 'Dejarlo como sobrante (entra a la cuenta)')}
                                    </div>
                                  </>)}
                                  <div className="flex gap-2">
                                    <button onClick={() => setOtroValor(null)} className="flex-1 bg-white border border-gray-200 text-gray-600 text-sm font-bold px-4 py-2 rounded-lg">Cancelar</button>
                                    <button onClick={marcarOtroValor} disabled={!!marcando[t.id] || !recibido || dif === 0 || !otroValor.destino || (dif < 0 && otroValor.destino === 'cartera' && !otroValor.clienteId)}className="flex-1 bg-emerald-600 text-white text-sm font-bold px-4 py-2 rounded-lg disabled:opacity-50">{marcando[t.id] ? '...' : 'Confirmar'}</button>
                                  </div>
                                </div>
                              )
                            })()}
                            {noLlego?.t.id === t.id && (
                              <div className="mt-3 rounded-lg bg-gray-50 p-3 flex flex-col gap-2">
                                <p className="text-sm text-gray-700">No llegó {fmt(t.valor)}. ¿Qué pasa con esa plata?</p>
                                <div className="flex flex-col gap-1.5">
                                  <button type="button" onClick={() => { setNoLlego(null); abrirCartera(t) }}
                                    className="text-left text-sm font-bold px-3 py-2 rounded-lg border-2 border-gray-200 bg-white text-gray-600">La debe el cliente: pasa a Cartera</button>
                                  {t.vendedor_id && t.estado === 'por_verificar' && (
                                    <button type="button" onClick={() => { setNoLlego(null); setCargando1(t.id) }}
                                      className="text-left text-sm font-bold px-3 py-2 rounded-lg border-2 border-gray-200 bg-white text-gray-600">Se le cobra a {t.vendedores?.nombre || 'el vendedor'} (se descuenta en su nómina)</button>
                                  )}
                                  {esGerencia && (
                                    <button type="button" onClick={() => setNoLlego(n => ({ ...n, opcion: 'perdida' }))} aria-pressed={noLlego.opcion === 'perdida'}
                                      className={`text-left text-sm font-bold px-3 py-2 rounded-lg border-2 bg-white ${noLlego.opcion === 'perdida' ? 'border-gray-900 text-gray-900' : 'border-gray-200 text-gray-600'}`}>Pérdida: la asume la empresa</button>
                                  )}
                                </div>
                                {noLlego.opcion === 'perdida' && (
                                  <label className="flex flex-col gap-1 text-sm text-gray-700">Motivo
                                    <input value={noLlego.motivo} onChange={e => setNoLlego(n => ({ ...n, motivo: e.target.value }))} placeholder="Por qué se da por perdida" maxLength={200}
                                      className="border-2 border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 focus:border-brand focus:outline-none" />
                                  </label>
                                )}
                                <div className="flex gap-2">
                                  <button onClick={() => setNoLlego(null)} className="flex-1 bg-white border border-gray-200 text-gray-600 text-sm font-bold px-4 py-2 rounded-lg">Cancelar</button>
                                  {noLlego.opcion === 'perdida' && <button onClick={darPorPerdida} disabled={!!marcando[t.id] || !noLlego.motivo?.trim()} className="flex-1 bg-gray-900 text-white text-sm font-bold px-4 py-2 rounded-lg disabled:opacity-50">{marcando[t.id] ? '...' : 'Registrar pérdida'}</button>}
                                </div>
                              </div>
                            )}
                            {aCartera?.t.id === t.id && (
                              <div className="mt-3 rounded-lg bg-gray-50 p-3 flex flex-col gap-2">
                                <p className="text-sm text-gray-700">Pasa a Cartera como crédito pendiente por {fmt(t.valor)}.</p>
                                <BuscarCliente clientes={clientes} value={aCartera.clienteId} onChange={id => setACartera(a => ({ ...a, clienteId: id || '' }))}
                                  libre={aCartera.nombre} onLibre={t => setACartera(a => ({ ...a, nombre: t, clienteId: '' }))} placeholder="Buscar cliente o escribir el nombre"
                                  className="border-2 border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 focus:border-brand focus:outline-none" />
                                {!aCartera.clienteId && aCartera.nombre?.trim() && <p className="text-xs text-gray-500">Cliente sin registrar: queda en Cartera con este nombre.</p>}
                                <label className="flex items-center gap-2 text-sm text-gray-700">Fecha de pago
                                  <input type="date" value={aCartera.fechaPago} onChange={e => setACartera(a => ({ ...a, fechaPago: e.target.value }))}
                                    className="flex-1 border-2 border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 focus:border-brand focus:outline-none" />
                                </label>
                                <div className="flex gap-2">
                                  <button onClick={() => setACartera(null)} className="flex-1 bg-white border border-gray-200 text-gray-600 text-sm font-bold px-4 py-2 rounded-lg">Cancelar</button>
                                  <button onClick={pasarACartera} disabled={!!marcando[t.id]} className="flex-1 bg-gray-900 text-white text-sm font-bold px-4 py-2 rounded-lg disabled:opacity-50">{marcando[t.id] ? '...' : 'Pasar a Cartera'}</button>
                                </div>
                              </div>
                            )}
                            {cargando1 === t.id && (
                              <div className="mt-3 rounded-lg bg-gray-50 p-3 flex flex-col md:flex-row md:items-center gap-2">
                                <p className="flex-1 text-sm text-gray-700">¿Cargarle {fmt(t.valor)} a {t.vendedores?.nombre || 'el vendedor'}? Se le descuenta en la próxima nómina. Si después llega, se marca Llegó y se le quita.</p>
                                <div className="flex gap-2">
                                  <button onClick={() => setCargando1(null)} className="flex-1 bg-white border border-gray-200 text-gray-600 text-sm font-bold px-4 py-2 rounded-lg">Cancelar</button>
                                  <button onClick={() => cambiarCargo(t, true)} disabled={guardando} className="flex-1 bg-brand text-white text-sm font-bold px-4 py-2 rounded-lg disabled:opacity-50">{guardando ? '...' : 'Cargar'}</button>
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </section>
            )
          })}
        </>
      )}
      {!esAdmin && pendientes.length > 0 && <p className="text-xs text-gray-400 mb-4 px-1">Solo un administrador puede confirmar que una transferencia llegó.</p>}

      <section aria-label="Historial de transferencias" className="mt-2">
          <p className="text-sm font-black text-gray-900 mb-2 px-1">Historial de transferencias</p>
          <div className="flex flex-col gap-2 mb-2">
            <input value={filtroH.texto} onChange={e => setFiltroH(f => ({ ...f, texto: e.target.value }))} placeholder="Buscar por vendedor, ruta, cliente, referencia o valor" aria-label="Buscar transferencia"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white" />
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span>Desde</span><CampoFecha value={filtroH.desde} onChange={e => cambiarFechasH({ desde: e.target.value })} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white" />
              <span>hasta</span><CampoFecha value={filtroH.hasta} onChange={e => cambiarFechasH({ hasta: e.target.value })} className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white" />
              {cargandoH && <span>Cargando…</span>}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Clasificación">
              {CLASES_H.map(([c, nombre]) => {
                const n = c === 'todas' ? historialBuscado.length : historialBuscado.filter(t => t.estado === c).length
                return (
                  <button key={c} type="button" onClick={() => setFiltroH(f => ({ ...f, clase: c }))} aria-pressed={filtroH.clase === c}
                    className={`rounded-full px-3 py-1.5 text-xs font-bold border-2 ${filtroH.clase === c ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
                    {nombre} · {n}
                  </button>
                )
              })}
            </div>
            {historialVisible.length > 0 && <p className="text-xs font-bold text-gray-600 px-1">{historialVisible.length} transferencia{historialVisible.length === 1 ? '' : 's'} · {fmt(historialVisible.reduce((s, t) => s + Number(t.valor || 0), 0))}</p>}
          </div>
          {historialVisible.length === 0 ? (
            <p className="bg-white rounded-xl p-6 text-center text-sm text-gray-500 shadow-sm">{cargandoH ? 'Cargando…' : 'No hay transferencias con ese filtro'}</p>
          ) : (
          <div className="bg-white rounded-xl shadow-sm divide-y divide-gray-100">
            {historialVisible.slice(0, verH).map(t => (
              <div key={t.id} className="p-3 text-sm">
              <div className="flex justify-between items-center gap-3">
                <div className="min-w-0">
                  <p className="text-gray-700">{[t.vendedores?.nombre, t.rutas?.nombre, fechaLinda(t.fecha)].filter(Boolean).join(' · ')}{t.referencia ? ` · ${t.referencia}` : ''}</p>
                  <p className={`text-xs font-bold ${t.estado === 'recibida' ? 'text-emerald-600' : t.estado === 'a_cartera' || t.estado === 'perdida' ? 'text-gray-600' : 'text-brand'}`}>
                    {t.estado === 'verificada' ? 'Verificada en la liquidación · se corrige desde la liquidación' : t.estado === 'recibida' ? `Llegó · confirmó ${t.verificada_por || ''}${t.cuenta_id && cuentas.find(c => c.id === t.cuenta_id) ? ' · ' + cuentas.find(c => c.id === t.cuenta_id).nombre : ''}` : t.estado === 'a_cartera' ? `No llegó · pasó a Cartera · ${t.verificada_por || ''}`
                      : t.estado === 'perdida' ? `No llegó · pérdida de la empresa · ${t.verificada_por || ''}${t.motivo_perdida ? ' · ' + t.motivo_perdida : ''}` : 'No llegó · descontada en nómina'}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-bold text-gray-700">{fmt(t.valor)}</p>
                  {t.estado === 'perdida' && esGerencia && <button onClick={() => quitarPerdida(t)} disabled={guardando} className="mt-1 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold px-3 py-1.5 rounded-lg disabled:opacity-50">Volver a por verificar</button>}
                  {t.estado === 'recibida' && esGerencia && devolviendo?.t.id !== t.id && <button onClick={() => setDevolviendo({ t, motivo: '' })} disabled={guardando} className="mt-1 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold px-3 py-1.5 rounded-lg disabled:opacity-50">Volver a por verificar</button>}
                </div>
              </div>
              {devolviendo?.t.id === t.id && (
                <div className="mt-2 flex flex-col gap-2">
                  <p className="text-xs text-gray-600">Vuelve a por verificar y se quita la entrada de {fmt(t.valor)} que se registró en el banco.</p>
                  <input value={devolviendo.motivo} onChange={e => setDevolviendo(d => ({ ...d, motivo: e.target.value }))} placeholder="Motivo" aria-label="Motivo"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                  <div className="flex gap-2">
                    <button onClick={() => setDevolviendo(null)} disabled={guardando} className="flex-1 bg-gray-100 text-gray-800 text-xs font-bold py-2 rounded-lg">Cancelar</button>
                    <button onClick={volverAPorVerificar} disabled={guardando || !devolviendo.motivo.trim()} className="flex-1 bg-gray-900 text-white text-xs font-bold py-2 rounded-lg disabled:opacity-40">{guardando ? 'Guardando…' : 'Confirmar'}</button>
                  </div>
                </div>
              )}
              </div>
            ))}
          </div>
          )}
          {historialVisible.length > verH && <button type="button" onClick={() => setVerH(n => n + 100)} className="w-full mt-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-bold py-2.5 rounded-xl">Ver más ({historialVisible.length - verH} restantes)</button>}
      </section>
    </div>
  )
}
