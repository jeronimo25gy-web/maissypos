'use client'
import { useState } from 'react'
import Link from 'next/link'
import { C, $, Boton } from '../gastos/ui'

// De qué se compone cada renglón del resultado de una ruta. Los datos vienen del
// mismo cálculo (lib/costos-distri), así que cada lista suma lo que dice arriba.
const dia = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '')
const pct = (n) => `${n.toLocaleString('es-CO', { maximumFractionDigits: 1 })}%`
const num = (n) => Number(n || 0).toLocaleString('es-CO', { maximumFractionDigits: 1 })
const suma = (l, f) => l.reduce((s, x) => s + f(x), 0)

const Fila = ({ children, href }) => {
  const s = { borderTop: `1px solid ${C.linea}` }, c = 'flex items-center justify-between gap-3 py-2 text-[13.5px] min-h-[44px]'
  return href ? <Link href={href} className={c + ' hover:bg-[#F7F5EF]'} style={s}>{children}</Link> : <div className={c} style={s}>{children}</div>
}
const Total = ({ children }) => <div className="flex justify-between gap-3 py-2 text-[13.5px] font-bold tabular-nums" style={{ borderTop: `1.5px solid ${C.tinta}` }}>{children}</div>
const Texto = ({ principal, nota, alerta }) => (
  <span className="min-w-0">
    <span className="block break-words">{principal}</span>
    {nota && <span className="block text-[12.5px]" style={{ color: C.gris }}>{nota}</span>}
    {alerta && <span className="block text-[12.5px] font-bold" style={{ color: C.rojo }}>{alerta}</span>}
  </span>
)

function Recorte({ lista, cuantos = 12, children }) {
  const [todo, setTodo] = useState(false)
  return <>
    {(todo ? lista : lista.slice(0, cuantos)).map(children)}
    {lista.length > cuantos && <div className="pt-2"><Boton onClick={() => setTodo(!todo)}>{todo ? 'Ver menos' : `Ver los ${lista.length}`}</Boton></div>}
  </>
}

function Gastos({ det, antes, mes, mesAntes }) {
  const porCat = (d) => (d?.gastos || []).reduce((m, g) => { m[g.categoria] = (m[g.categoria] || 0) + g.valor; return m }, {})
  const a = porCat(det), b = porCat(antes)
  const cats = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort((x, y) => (a[y] || 0) - (a[x] || 0))
  const lista = [...det.gastos].sort((x, y) => y.valor - x.valor)
  return (
    <div className="grid gap-x-6 gap-y-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] items-start">
      <div className="tabular-nums">
        <div className="grid grid-cols-[minmax(0,1fr)_70px_70px] sm:grid-cols-[minmax(0,1fr)_84px_84px] gap-1.5 sm:gap-2 pb-1 text-[12.5px] font-bold" style={{ color: C.gris }}><span>Categoría</span><span className="text-right first-letter:uppercase">{mes}</span><span className="text-right first-letter:uppercase">{mesAntes}</span></div>
        {cats.map(k => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_70px_70px] sm:grid-cols-[minmax(0,1fr)_84px_84px] gap-1.5 sm:gap-2 py-2 text-[13.5px]" style={{ borderTop: `1px solid ${C.linea}` }}>
            <span className="min-w-0 break-words">{k}</span><b className="text-right">{a[k] ? $(a[k]) : '—'}</b><span className="text-right" style={{ color: C.gris }}>{b[k] ? $(b[k]) : '—'}</span>
          </div>
        ))}
      </div>
      <div>
        <div className="pb-1 text-[12.5px] font-bold" style={{ color: C.gris }}>Cada gasto, de mayor a menor</div>
        <Recorte lista={lista}>{(g, i) => (
          <Fila key={i} href={g.despacho ? `/liquidacion?despacho=${g.despacho}` : null}>
            <Texto principal={g.concepto ? `${g.categoria}: ${g.concepto}` : g.categoria} nota={[dia(g.fecha), g.placa, g.origen, g.quien].filter(Boolean).join(' · ')}
              alerta={g.rutaCarro ? `El carro ${g.placa} es de ${g.rutaCarro}` : !g.concepto && g.valor >= 100000 ? 'Sin descripción' : null} />
            <b className="tabular-nums whitespace-nowrap">{$(g.valor)}</b>
          </Fila>
        )}</Recorte>
      </div>
    </div>
  )
}

function Productos({ det, antes, r, mesAntes }) {
  const lista = Object.values(det.productos).sort((a, b) => b.venta - a.venta)
  const cols = 'grid grid-cols-[minmax(0,1fr)_92px] md:grid-cols-[minmax(0,1.6fr)_80px_80px_110px_110px_110px_64px] gap-x-3'
  const descuentos = r.obsequios + r.descuentos
  return (
    <div className="tabular-nums">
      <div className={`${cols} hidden md:grid pb-1 text-[12.5px] font-bold text-right`} style={{ color: C.gris }}><span className="text-left">Producto</span><span>Unidades</span><span className="first-letter:uppercase">{mesAntes}</span><span>Venta</span><span>Costo</span><span>Margen</span><span>%</span></div>
      <Recorte lista={lista}>{x => {
        const m = x.venta - x.costo, p = x.venta && !x.sinCosto ? m / x.venta * 100 : null, ant = antes?.productos[x.sku]?.unidades
        return (
          <div key={x.sku} className={`${cols} py-2 text-[13.5px] items-center`} style={{ borderTop: `1px solid ${C.linea}` }}>
            <Texto principal={x.nombre} nota={<span className="md:hidden">{num(x.unidades)} und · venta {$(x.venta)}{ant != null ? ` · ${mesAntes} ${num(ant)} und` : ''}</span>} />
            <span className="hidden md:block text-right">{num(x.unidades)}</span>
            <span className="hidden md:block text-right" style={{ color: C.gris }}>{ant != null ? num(ant) : '—'}</span>
            <span className="hidden md:block text-right">{$(x.venta)}</span>
            <span className="hidden md:block text-right">{x.sinCosto ? 'Sin costo' : $(x.costo)}</span>
            <b className="text-right" style={{ color: m < 0 ? C.rojo : C.tinta }}>{x.sinCosto ? '—' : $(m)}<span className="md:hidden block text-[12.5px] font-normal" style={{ color: C.gris }}>{p == null ? '' : pct(p)}</span></b>
            <span className="hidden md:block text-right">{p == null ? '—' : pct(p)}</span>
          </div>
        )
      }}</Recorte>
      {descuentos > 0 && <div className="flex justify-between gap-3 py-2 mt-2 text-[13.5px]" style={{ borderTop: `1px solid ${C.linea}` }}><span>Obsequios y descuentos</span><b>{$(-descuentos)}</b></div>}
      <Total><span>Margen</span><span>{$(r.margen)}</span></Total>
    </div>
  )
}

function Dias({ det, r }) {
  const lista = Object.values(det.dias).sort((a, b) => b.fecha.localeCompare(a.fecha))
  const tope = Math.max(1, ...lista.map(d => d.venta))
  // Promedio de cada día de la semana, en orden de lunes a domingo.
  const semana = [1, 2, 3, 4, 5, 6, 0].map(n => {
    const l = lista.filter(d => new Date(d.fecha + 'T12:00:00').getDay() === n)
    const fechas = new Set(l.map(d => d.fecha)).size
    return { n, nombre: ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'][n], fechas, promedio: fechas ? suma(l, d => d.venta) / fechas : 0 }
  }).filter(x => x.fechas)
  const mejor = Math.max(...semana.map(x => x.promedio))
  return (
    <div>
      <div className="text-[12.5px] font-bold pb-1.5" style={{ color: C.gris }}>Promedio por día de la semana</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pb-4">
        {semana.map(x => {
          const m = x.promedio === mejor && semana.length > 1
          return (
            <div key={x.n} className="rounded-xl px-3 py-2 tabular-nums" style={{ border: `1.5px solid ${m ? C.tinta : C.linea}` }}>
              <span className="block text-[12.5px]" style={{ color: C.gris }}>{x.nombre}{m ? ' · el mejor' : ''}</span>
              <b className="block text-[14px]">{$(x.promedio)}</b>
            </div>
          )
        })}
      </div>
      <div className="text-[12.5px] font-bold pb-1" style={{ color: C.gris }}>Cada día</div>
      <Recorte lista={lista} cuantos={31}>{(d, i) => (
        <Fila key={i} href={d.despacho ? `/liquidacion?despacho=${d.despacho}` : null}>
          <span className="w-[92px] shrink-0">{dia(d.fecha)}</span>
          <span className="hidden sm:block w-[150px] shrink-0 truncate" style={{ color: C.gris }}>{d.quien || ''}</span>
          <span className="flex-1 min-w-0"><i className="block h-2 rounded-full" style={{ width: `${Math.max(1, d.venta / tope * 100)}%`, background: '#A9BDAE' }} /></span>
          <b className="tabular-nums whitespace-nowrap w-[92px] text-right">{$(d.venta)}</b>
        </Fila>
      )}</Recorte>
      <Total><span>{lista.length} {lista.length === 1 ? 'salida' : 'salidas'} · promedio {$(r.ventas / Math.max(1, lista.length))}</span><span>{$(r.ventas)}</span></Total>
    </div>
  )
}

const Vendedor = ({ det }) => det.vendedores.map(v => (
  <div key={v.nombre} className="tabular-nums">
    <b className="block text-[14px] pb-1.5">{v.nombre}</b>
    {v.partes.filter(([, x]) => x > 0).map(([n, x]) => <div key={n} className="flex justify-between gap-3 py-2 text-[13.5px]" style={{ borderTop: `1px solid ${C.linea}` }}><span>{n}</span><span>{$(x)}</span></div>)}
    <Total><span>{v.dias < v.diasMes ? `${v.dias} de ${v.diasMes} días del mes` : 'Mes completo'}</span><span>{$(v.total)}</span></Total>
  </div>
))

const Perdidas = ({ det }) => (
  <div>
    <Recorte lista={[...det.perdidas].sort((a, b) => b.valor - a.valor)}>{(p, i) => (
      <Fila key={i}><Texto principal={p.nombre} nota={`${dia(p.fecha)} · ${num(p.cantidad)} und`} /><b className="tabular-nums">{$(p.valor)}</b></Fila>
    )}</Recorte>
    <Total><span>Pérdidas</span><span>{$(suma(det.perdidas, p => p.valor))}</span></Total>
  </div>
)

const TITULOS = { dias: 'Ventas por día', productos: 'Productos vendidos', gastos: 'Gastos de ruta', vendedor: 'Costo del vendedor', perdidas: 'Pérdidas' }
export const tieneDetalle = (r, k) => !!r.det && ({ dias: Object.keys(r.det.dias), productos: Object.keys(r.det.productos), gastos: r.det.gastos, vendedor: r.det.vendedores, perdidas: r.det.perdidas }[k] || []).length > 0

export default function DetalleRenglon({ cual, r, antes, mes, mesAntes }) {
  const det = r.det
  return (
    <section className="bg-white rounded-2xl p-3.5 min-w-0" aria-label={TITULOS[cual]}>
      <h4 className="text-[15px] font-extrabold pb-2">{TITULOS[cual]}</h4>
      {cual === 'gastos' && <Gastos det={det} antes={antes?.det} mes={mes} mesAntes={mesAntes} />}
      {cual === 'productos' && <Productos det={det} antes={antes?.det} r={r} mesAntes={mesAntes} />}
      {cual === 'dias' && <Dias det={det} r={r} />}
      {cual === 'vendedor' && <Vendedor det={det} />}
      {cual === 'perdidas' && <Perdidas det={det} />}
    </section>
  )
}
