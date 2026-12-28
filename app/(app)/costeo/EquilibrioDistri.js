'use client'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { obtenerFechaActual } from '@/lib/supabase-helpers'
import { cargarResultado, cargarEmpresa, rango, mesAnterior } from '@/lib/finanzas'
import { C, titulo } from './Paneles'
import CampoMes from '@/components/CampoMes'
import { diasDeOperacion } from '@/lib/rutas-dias'

// El mes de una distribuidora: desglose de costos (variables y fijos) y punto
// de equilibrio. Variables: lo que crece con cada venta (mercancía, cambios,
// diferencias de inventario, gastos de ruta, distribución y comisiones).
// Fijos: lo que se paga venda o no venda (nómina sin comisiones con sus
// prestaciones, administración, planta y financieros).
const $ = (n) => (n < 0 ? '−$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')
const pct = (n) => `${(n || 0).toLocaleString('es-CO', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

export default function EquilibrioDistri() {
  const hoy = obtenerFechaActual()
  const [mes, setMes] = useState(hoy.slice(0, 7))
  const [d, setD] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let vivo = true
    setD(null); setError('')
    ;(async () => {
      try {
        const empresa = await cargarEmpresa()
        const enCurso = mes === hoy.slice(0, 7)
        const [r, { data: cats }, previo] = await Promise.all([
          cargarResultado(mes, empresa),
          supabase.from('categorias_gasto').select('nombre, tipo_costo').eq('empresa_id', getEmpresaId()).eq('tipo', 'admin'),
          enCurso ? cargarResultado(mesAnterior(mes), empresa) : null,
        ])
        if (vivo) setD({ r, previo, tipo: Object.fromEntries((cats || []).map(c => [c.nombre, c.tipo_costo])) })
      } catch (e) { if (vivo) setError(e.message || String(e)) }
    })()
    return () => { vivo = false }
  }, [mes])

  const selector = <CampoMes value={mes} max={hoy.slice(0, 7)} onChange={e => e.target.value && setMes(e.target.value)} aria-label="Mes" className="h-10 rounded-xl px-3 text-sm font-bold bg-white" style={{ border: `2px solid ${C.linea}` }} />
  if (error) return <div className="rounded-2xl px-4 py-3 text-sm font-bold" style={{ background: C.rojoF, color: C.rojo }}>No se pudo cargar: {error}</div>
  if (!d) return <div className="flex flex-col gap-3"><div className="flex justify-end">{selector}</div><p className="text-center py-16" style={{ color: C.gris }}>Cargando…</p></div>

  const { r, tipo, previo } = d
  const { variables, fijos } = partir(r, tipo)
  // Mes en curso: los fijos (nómina, arriendo…) se pagan a lo largo del mes;
  // el punto de equilibrio se mide con los fijos del mes anterior.
  const fijosRef = previo ? partir(previo, tipo).fijos.reduce((s, x) => s + x[1], 0) : null
  const totalVar = variables.reduce((s, x) => s + x[1], 0)
  const totalFijo = fijos.reduce((s, x) => s + x[1], 0)
  const ventas = r.ventas
  const contribucion = ventas - totalVar
  const pctContrib = ventas > 0 ? contribucion / ventas * 100 : 0
  const fijosPE = fijosRef != null ? Math.max(fijosRef, totalFijo) : totalFijo
  const equilibrio = pctContrib > 0 ? fijosPE / (pctContrib / 100) : null
  const resultado = contribucion - totalFijo
  const { dias: diasCalendario } = rango(mes)
  const enCurso = mes === hoy.slice(0, 7)
  // En días de operación: los domingos y festivos no venden ni cuentan.
  const desdeMes = `${mes}-01`, finMes = `${mes}-${String(diasCalendario).padStart(2, '0')}`
  const dias = diasDeOperacion(desdeMes, finMes)
  const transcurridos = enCurso ? diasDeOperacion(desdeMes, hoy) : dias
  const quedan = dias - transcurridos
  const faltan = equilibrio != null ? Math.max(0, equilibrio - ventas) : null
  const avance = equilibrio ? Math.min(100, ventas / equilibrio * 100) : 0
  const proyectado = enCurso && transcurridos > 0 ? ventas / transcurridos * dias : null
  const nombre = `${NOMBRE_MES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>{nombre}</h2>
        {selector}
      </div>

      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))' }}>
        <Tarjeta rotulo="Ventas del mes" valor={$(ventas)} nota={proyectado ? `Al ritmo actual cierra en ${$(proyectado)}` : `${transcurridos} días de operación`} />
        <Tarjeta rotulo="Punto de equilibrio" valor={equilibrio != null ? $(equilibrio) : 'Sin margen'} nota={equilibrio != null ? `${$(equilibrio / dias)} por día${fijosRef != null && fijosPE > totalFijo ? ` · con los fijos de ${NOMBRE_MES[Number(mesAnterior(mes).slice(5, 7)) - 1]}, ${$(fijosPE)}` : ''}` : 'Los variables superan las ventas'} />
        <Tarjeta rotulo="Margen de contribución" valor={pct(pctContrib)} nota={`Deja ${$(contribucion)} para cubrir los fijos`} />
        <Tarjeta rotulo={enCurso ? 'Resultado a hoy' : 'Resultado del mes'} valor={$(resultado)} rojo={resultado < 0} oscura nota={enCurso ? 'Sin los fijos que faltan por pagar' : null} />
      </div>

      {equilibrio != null && (
        <div className="bg-white rounded-[18px] p-4 flex flex-col gap-2">
          <div className="flex justify-between items-baseline gap-2 flex-wrap">
            <b className="text-[16px]">Ventas contra el punto de equilibrio</b>
            <span className="text-[14px] tabular-nums" style={{ color: faltan ? C.gris : C.verde }}><b>{pct(ventas / equilibrio * 100)}</b> del punto de equilibrio</span>
          </div>
          <div className="relative h-4 rounded-full overflow-hidden" style={{ background: C.suave }} role="img" aria-label={`Ventas ${$(ventas)} de ${$(equilibrio)}`}>
            <div className="h-full rounded-full" style={{ width: `${avance}%`, background: faltan ? C.tinta : C.verde }} />
          </div>
          <span className="text-[14px]">{faltan
            ? <>Faltan <b className="tabular-nums">{$(faltan)}</b> en ventas para cubrir los costos fijos{enCurso && quedan > 0 ? <>: <b className="tabular-nums">{$(faltan / quedan)}</b> por día en los {quedan} días de operación que quedan</> : ''}.</>
            : <>Los costos fijos están cubiertos. Cada venta adicional deja <b>{pct(pctContrib)}</b> de utilidad.</>}</span>
        </div>
      )}

      <div className="grid gap-3 items-start" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))' }}>
        <Desglose titulo="Costos variables" filas={variables} total={totalVar} ventas={ventas} />
        <Desglose titulo={enCurso ? 'Costos fijos pagados a hoy' : 'Costos fijos'} filas={fijos} total={totalFijo} ventas={ventas} />
      </div>
    </div>
  )
}

function partir(r, tipo) {
  const suma = (l) => l.reduce((s, [, v]) => s + v, 0)
  const adminDistribucion = r.admin.filter(([c]) => tipo[c] === 'distribucion')
  const adminFijo = r.admin.filter(([c]) => tipo[c] !== 'distribucion' && tipo[c] !== 'financiero')
  const adminFinanciero = r.admin.filter(([c]) => tipo[c] === 'financiero')
  const variables = [
    ['Mercancía vendida', r.costo.valor, r.costo.incompleto ? 'Hay productos sin costo de compra' : null],
    ['Cambios por calidad', r.cambios?.valor || 0],
    ['Diferencias de inventario', r.inventario?.valor || 0],
    ['Gastos de las rutas', suma(r.gastosRuta)],
    ['Distribución pagada por la oficina', suma(adminDistribucion)],
    ['Comisiones de vendedores', r.comisiones || 0],
  ].filter(([, v]) => Math.abs(v) >= 1)
  const fijos = [
    ['Nómina y prestaciones', r.nomina - (r.comisiones || 0), r.nominaPagos ? null : 'Sin nómina pagada en el mes'],
    ...adminFijo.map(([c, v]) => [c, v]),
    ['Gastos de planta', suma(r.planta)],
    ['Intereses de obligaciones', r.financieros + suma(adminFinanciero)],
  ].filter(([, v]) => Math.abs(v) >= 1)
  return { variables, fijos }
}

function Tarjeta({ rotulo, valor, nota, rojo, oscura }) {
  return (
    <div className="rounded-[18px] p-3.5 flex flex-col gap-1 min-w-0" style={oscura ? { background: C.tinta, color: '#fff' } : { background: '#fff' }}>
      <span className="text-[13px] font-bold" style={{ color: oscura ? 'rgba(255,255,255,.72)' : C.gris }}>{rotulo}</span>
      <span className="cifra-caja"><b className="cifra leading-tight tabular-nums" style={{ ...titulo, color: rojo ? '#FF8A80' : undefined, '--cifra-max': '24px' }}>{valor}</b></span>
      {nota && <span className="text-[13px]" style={{ color: oscura ? 'rgba(255,255,255,.72)' : C.gris }}>{nota}</span>}
    </div>
  )
}

function Desglose({ titulo: t, filas, total, ventas }) {
  const max = Math.max(1, ...filas.map(f => Math.abs(f[1])))
  return (
    <div className="bg-white rounded-[18px] p-4 flex flex-col gap-1 min-w-0">
      <div className="flex justify-between items-baseline gap-2 pb-2" style={{ borderBottom: `1.5px solid ${C.tinta}` }}>
        <b className="text-[17px]" style={titulo}>{t}</b>
        <span className="tabular-nums text-[15px]"><b>{$(total)}</b> <span style={{ color: C.gris }}>· {ventas > 0 ? pct(total / ventas * 100) : '—'}</span></span>
      </div>
      {filas.length === 0 && <span className="text-[13.5px] py-2" style={{ color: C.gris }}>Sin registros en el mes</span>}
      {[...filas].sort((a, b) => b[1] - a[1]).map(([n, v, aviso]) => (
        <div key={n} className="flex flex-col gap-1 py-2" style={{ borderBottom: `1px solid ${C.linea}` }}>
          <div className="flex justify-between gap-3 text-[14px]">
            <span className="min-w-0 leading-tight">{n}{aviso && <span className="block text-[12px]" style={{ color: C.ambar }}>{aviso}</span>}</span>
            <span className="tabular-nums shrink-0"><b>{$(v)}</b> <span className="text-[12.5px]" style={{ color: C.gris }}>{ventas > 0 ? pct(v / ventas * 100) : ''}</span></span>
          </div>
          <div className="h-1.5 rounded-full" style={{ background: C.suave }}><div className="h-full rounded-full" style={{ width: `${Math.max(0, v) / max * 100}%`, background: C.tinta }} /></div>
        </div>
      ))}
    </div>
  )
}
