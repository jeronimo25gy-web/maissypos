'use client'
// Tarjeta del cliente para decidir con datos si se saca de la ruta o se busca la
// forma de no perderlo: cuánto y cada cuánto compraba, qué compra, cómo le han ido
// las visitas, si debe y si tiene descuento. Desde aquí la oficina le deja al
// vendedor un recordatorio para ese cliente ("ofrecerle...", "preguntar por qué...").
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { DIAS } from '@/lib/rutero'
import { NuevoRecordatorio } from '../../mi-ruta/Recordatorios'

const C = { tinta: '#1C1B19', gris: '#5A5750', fondo: '#F3F1EA', linea: '#E3E1D8', rojo: '#C41230', rojoF: '#FBE9E9', ambar: '#8A5A00', ambarF: '#FFF4CC', verde: '#2E5E3A', verdeF: '#E6F0E8', amarillo: '#F2B21B' }
const titulo = { fontFamily: 'var(--font-titulo), Georgia, serif' }
const fmt = (n) => '$' + Math.round(n || 0).toLocaleString('es-CO')
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000)
const fechaCorta = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })
const soloDigitos = (t) => (t || '').replace(/\D/g, '')
const VISITA = { compro: ['Compró', C.verde, C.verdeF], no_compro: ['No compró', C.rojo, C.rojoF], no_estaba: ['No estaba', C.ambar, C.ambarF], reprogramada: ['Reprogramada', C.gris, C.fondo] }

export default function TarjetaCliente({ clienteId, rutaId, motivo, usuario, acciones, onCerrar }) {
  const hoy = obtenerFechaActual()
  const [d, setD] = useState(null)
  const [vendedor, setVendedor] = useState(null)
  const [recordar, setRecordar] = useState(false)
  const [aviso, setAviso] = useState('')

  useEffect(() => {
    const empresaId = getEmpresaId()
    const desde = sumarDias(hoy, -180)
    Promise.all([
      supabase.from('clientes').select('id, nombre, telefono, direccion, apto, edificio, torre, barrio, notas, created_at, frecuencia_dias').eq('id', clienteId).eq('empresa_id', empresaId).maybeSingle(),
      supabase.from('rutero').select('dia_semana').eq('cliente_id', clienteId).eq('empresa_id', empresaId),
      supabase.from('ventas_ruta').select('id, fecha, total, forma_pago').eq('cliente_id', clienteId).eq('estado', 'activa').gte('fecha', desde).eq('empresa_id', empresaId).order('fecha', { ascending: false }),
      supabase.from('ventas_ruta').select('fecha').eq('cliente_id', clienteId).eq('estado', 'activa').eq('empresa_id', empresaId).order('fecha', { ascending: false }).limit(1),
      supabase.from('visitas_ruta').select('fecha, resultado, nota').eq('cliente_id', clienteId).eq('empresa_id', empresaId).order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(12),
      supabase.from('cartera_fiados').select('saldo, fecha_pago').eq('cliente_id', clienteId).eq('estado', 'pendiente').eq('empresa_id', empresaId),
      supabase.from('clientes_precios').select('sku, precio_especial').eq('cliente_id', clienteId).eq('empresa_id', empresaId),
      supabase.from('vendedores').select('id, nombre').eq('ruta_id', rutaId).eq('estado', true).eq('empresa_id', empresaId).order('nombre').limit(1),
      supabase.from('recordatorios_ruta').select('id, texto, fecha').eq('cliente_id', clienteId).is('hecho_at', null).eq('empresa_id', empresaId),
    ]).then(async ([{ data: cli }, { data: rt }, { data: vts }, { data: ultima }, { data: vis }, { data: cart }, { data: pre }, { data: vend }, { data: recs }]) => {
      const ventas = vts || []
      const ids = ventas.filter(v => v.fecha >= sumarDias(hoy, -90)).map(v => v.id)
      const { data: det } = ids.length ? await supabase.from('ventas_ruta_detalle').select('nombre, cantidad, subtotal').in('venta_id', ids).eq('empresa_id', empresaId) : { data: [] }
      const prods = {}
      ;(det || []).forEach(x => { const p = prods[x.nombre] = prods[x.nombre] || { nombre: x.nombre, cantidad: 0, valor: 0 }; p.cantidad += Number(x.cantidad || 0); p.valor += Number(x.subtotal || 0) })
      // Por mes, los últimos 6 meses (incluido el actual).
      const meses = []
      for (let i = 5; i >= 0; i--) { const m = new Date(hoy.slice(0, 7) + '-15T12:00:00'); m.setMonth(m.getMonth() - i); meses.push(m.toLocaleDateString('en-CA').slice(0, 7)) }
      const porMes = meses.map(m => ({ m, valor: ventas.filter(v => v.fecha.startsWith(m)).reduce((s, v) => s + Number(v.total || 0), 0) }))
      // Cada cuánto compraba: días promedio entre compras (fechas distintas).
      const fechas = [...new Set(ventas.map(v => v.fecha))].sort()
      const intervalo = fechas.length >= 3 ? Math.round(diasEntre(fechas[0], fechas[fechas.length - 1]) / (fechas.length - 1)) : null
      const ult = ultima?.[0]?.fecha || null
      const v90 = ventas.filter(v => v.fecha >= sumarDias(hoy, -90))
      setVendedor(vend?.[0] || null)
      setD({
        cli: cli || {}, dias: (rt || []).map(r => r.dia_semana).sort(), visitas: vis || [],
        deuda: (cart || []).reduce((s, c) => s + Number(c.saldo || 0), 0), vencida: (cart || []).some(c => c.fecha_pago && c.fecha_pago < hoy),
        descuento: (pre || []).length, recs: recs || [],
        v90: v90.reduce((s, v) => s + Number(v.total || 0), 0), n90: v90.length,
        ultima: ult, sinComprar: ult ? diasEntre(ult, hoy) : null, intervalo,
        productos: Object.values(prods).sort((a, b) => b.valor - a.valor).slice(0, 5),
        porMes, ventas: ventas.slice(0, 6), nFechas: fechas.length,
      })
    })
  }, [clienteId])

  const c = d?.cli || {}
  const tel = soloDigitos(c.telefono).slice(-10)
  const maxMes = d ? Math.max(1, ...d.porMes.map(x => x.valor)) : 1
  const ritmo = d && d.intervalo && d.sinComprar != null
    ? d.sinComprar > d.intervalo * 2 ? ['rojo', `Compraba cada ${d.intervalo} días y lleva ${d.sinComprar} sin comprar`]
      : d.sinComprar > d.intervalo ? ['ambar', `Compraba cada ${d.intervalo} días; lleva ${d.sinComprar}`]
        : ['verde', `Compra cada ${d.intervalo} días; va al día`]
    : d && d.sinComprar == null ? ['rojo', 'No tiene compras registradas']
      : d ? ['ambar', `${d.nFechas === 0 ? 'Sin compras' : d.nFechas === 1 ? 'Una sola compra' : `Solo ${d.nFechas} compras`} en 6 meses; la última hace ${d.sinComprar} días`] : null
  const tono = { rojo: [C.rojo, C.rojoF], ambar: [C.ambar, C.ambarF], verde: [C.verde, C.verdeF] }
  const tile = (rotulo, valor, nota, color) => (
    <div className="rounded-2xl p-3 flex flex-col gap-0.5 min-w-0" style={{ background: C.fondo }}>
      <span className="text-[11.5px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>{rotulo}</span>
      <span className="font-extrabold text-[22px] leading-tight tabular-nums truncate" style={{ ...titulo, color: color || C.tinta }}>{valor}</span>
      {nota && <span className="text-[12px] truncate" style={{ color: C.gris }}>{nota}</span>}
    </div>
  )

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center p-0 sm:p-4" style={{ background: 'rgba(28,27,25,.45)' }} onClick={onCerrar}>
      <div role="dialog" aria-modal="true" aria-label={`Cliente ${c.nombre || ''}`} onClick={e => e.stopPropagation()}
        className="bg-white w-full max-w-2xl rounded-t-3xl sm:rounded-3xl flex flex-col max-h-[94vh] overflow-hidden">
        {!d ? <p className="p-8 text-center" style={{ color: C.gris }}>Cargando...</p> : <>
          <div className="p-4 sm:p-5 flex flex-col gap-4 overflow-y-auto">
            <div className="flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-extrabold text-[22px] leading-tight" style={titulo}>{c.nombre}</p>
                <p className="text-[13.5px]" style={{ color: C.gris }}>{[c.edificio, c.torre, c.apto, c.direccion, c.barrio].filter(Boolean).join(' · ') || 'Sin dirección'}</p>
                <p className="text-[13px] mt-0.5" style={{ color: C.gris }}>
                  {d.dias.length ? 'Va los ' + d.dias.map(n => DIAS.find(x => x.n === n)?.nombre.toLowerCase()).join(', ') : 'No está en el rutero'}
                  {c.created_at ? ` · cliente desde ${new Date(c.created_at).toLocaleDateString('es-CO', { month: 'short', year: 'numeric' })}` : ''}
                </p>
              </div>
              <button onClick={onCerrar} className="min-h-[40px] px-3 rounded-xl font-bold text-sm shrink-0" style={{ background: C.fondo }}>Cerrar</button>
            </div>

            {motivo && <div className="rounded-2xl p-3 text-[14px]" style={{ background: C.ambarF }}><b style={{ color: C.ambar }}>{motivo.titulo}:</b> {motivo.texto}</div>}
            {ritmo && <div className="rounded-2xl p-3 text-[14px] font-bold" style={{ background: tono[ritmo[0]][1], color: tono[ritmo[0]][0] }}>{ritmo[1]}</div>}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {tile('Compró en 90 días', fmt(d.v90), `${d.n90} ${d.n90 === 1 ? 'compra' : 'compras'}`)}
              {tile('Compra promedio', d.n90 ? fmt(d.v90 / d.n90) : '—', null)}
              {tile('Última compra', d.ultima ? fechaCorta(d.ultima) : 'Nunca', d.sinComprar != null ? `hace ${d.sinComprar} días` : null)}
              {tile('Debe', d.deuda ? fmt(d.deuda) : 'Nada', d.vencida ? 'vencido' : d.descuento ? 'tiene descuento' : null, d.deuda ? C.rojo : null)}
            </div>

            <section className="flex flex-col gap-2">
              <p className="text-[13px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>Compras por mes</p>
              <div className="flex items-end gap-2 h-[110px]">
                {d.porMes.map(x => (
                  <div key={x.m} className="flex-1 min-w-0 flex flex-col items-center gap-1 h-full justify-end">
                    <span className="text-[11px] tabular-nums truncate max-w-full" style={{ color: C.gris }}>{x.valor ? fmt(x.valor).replace('$', '') : ''}</span>
                    <div className="w-full max-w-[44px] rounded-t-[4px]" style={{ height: `${Math.max(2, x.valor / maxMes * 70)}px`, background: x.valor ? (x.m === hoy.slice(0, 7) ? C.amarillo : C.tinta) : C.linea }} title={`${x.m}: ${fmt(x.valor)}`} />
                    <span className="text-[11.5px] font-bold" style={{ color: C.gris }}>{new Date(x.m + '-15T12:00:00').toLocaleDateString('es-CO', { month: 'short' }).replace('.', '')}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="flex flex-col gap-2">
              <p className="text-[13px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>Últimas visitas</p>
              {d.visitas.length === 0 ? <p className="text-sm" style={{ color: C.gris }}>Sin visitas marcadas</p> : (
                <div className="flex flex-wrap gap-1.5">
                  {d.visitas.map((v, i) => { const [t, col, bg] = VISITA[v.resultado] || [v.resultado, C.gris, C.fondo]; return (
                    <span key={i} className="text-[12px] font-bold px-2.5 py-1 rounded-full" style={{ background: bg, color: col }} title={v.nota || undefined}>{fechaCorta(v.fecha)} · {t}</span>
                  ) })}
                </div>
              )}
              {d.visitas.filter(v => v.nota).slice(0, 3).map((v, i) => <p key={i} className="text-[13px]" style={{ color: C.gris }}>{fechaCorta(v.fecha)}: {v.nota}</p>)}
            </section>

            {d.productos.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <p className="text-[13px] font-bold uppercase tracking-wider" style={{ color: C.gris }}>Lo que compra · 90 días</p>
                {d.productos.map(p => (
                  <div key={p.nombre} className="flex items-center gap-3 text-[14px]">
                    <span className="flex-1 min-w-0 truncate">{p.nombre}</span>
                    <span className="tabular-nums" style={{ color: C.gris }}>{Number(p.cantidad).toLocaleString('es-CO')} und</span>
                    <b className="tabular-nums w-[90px] text-right">{fmt(p.valor)}</b>
                  </div>
                ))}
              </section>
            )}

            {(c.notas || d.recs.length > 0) && (
              <section className="flex flex-col gap-1.5">
                {c.notas && <p className="text-[14px]"><b>Nota:</b> {c.notas}</p>}
                {d.recs.map(r => <p key={r.id} className="text-[14px]" style={{ color: C.ambar }}><b>Recordatorio pendiente:</b> {r.texto}{r.fecha ? ` · ${fechaCorta(r.fecha)}` : ''}</p>)}
              </section>
            )}
            {aviso && <p className="text-[14px] font-bold" style={{ color: C.verde }}>{aviso}</p>}
          </div>

          <div className="p-3 sm:p-4 flex flex-wrap gap-2 items-center" style={{ borderTop: `1px solid ${C.linea}`, paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))' }}>
            {tel && <a href={`tel:${tel}`} className="min-h-[46px] px-4 rounded-xl font-bold text-sm inline-flex items-center" style={{ background: C.fondo }}>Llamar</a>}
            {tel && <a href={`https://wa.me/57${tel}`} target="_blank" rel="noreferrer" className="min-h-[46px] px-4 rounded-xl font-bold text-sm inline-flex items-center" style={{ background: C.fondo }}>WhatsApp</a>}
            {vendedor && <button onClick={() => setRecordar(true)} className="min-h-[46px] px-4 rounded-xl font-bold text-sm" style={{ background: C.ambarF, color: C.ambar }}>Buscar oportunidad</button>}
            <span className="flex-1" />
            {acciones}
          </div>
        </>}
      </div>
      {recordar && vendedor && (
        <div onClick={e => e.stopPropagation()}>
          <NuevoRecordatorio inicial={{ cliente: { id: c.id, nombre: c.nombre } }} clientes={[]} vendedor={vendedor} usuario={usuario} deOficina
            onCerrar={() => setRecordar(false)}
            onGuardado={() => { setRecordar(false); setAviso(`Recordatorio enviado a ${vendedor.nombre}`); setD(x => ({ ...x })) }} />
        </div>
      )}
    </div>
  )
}
