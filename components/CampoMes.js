'use client'

// Campo de mes de MaissyPOS: muestra "diciembre 2026" con flechas para ir al mes
// anterior o al siguiente. Reemplaza <input type="month">, que Safari en el
// computador muestra como texto suelto ("2026-12"). onChange entrega el mismo
// evento de siempre (e.target.value = 'AAAA-MM'). min y max en 'AAAA-MM'.
const nombre = (m) => {
  if (!/^\d{4}-\d{2}$/.test(m || '')) return 'Escoger mes'
  const d = new Date(`${m}-15T12:00:00`)
  const mes = d.toLocaleDateString('es-CO', { month: 'long' })
  return `${mes.charAt(0).toUpperCase()}${mes.slice(1)} ${d.getFullYear()}`
}
const mover = (m, n) => {
  const [a, mm] = m.split('-').map(Number)
  const d = new Date(a, mm - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const Flecha = ({ izq }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={izq ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} />
  </svg>
)

export default function CampoMes({ value, onChange, min, max, className = '', style, disabled, 'aria-label': etiqueta = 'Mes' }) {
  const hoy = new Date()
  const actual = /^\d{4}-\d{2}$/.test(value || '') ? value : `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`
  const antes = mover(actual, -1), despues = mover(actual, 1)
  const puedeAntes = !disabled && (!min || antes >= min)
  const puedeDespues = !disabled && (!max || despues <= max)
  const ir = (m) => onChange?.({ target: { value: m }, currentTarget: { value: m } })
  const boton = 'shrink-0 w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-25 hover:bg-black/5'
  return (
    <div role="group" aria-label={etiqueta} className={`${className} !flex items-center gap-1 !px-1 min-w-[11.5rem]`} style={{ ...style, opacity: disabled ? 0.55 : style?.opacity }}>
      <button type="button" className={boton} onClick={() => ir(antes)} disabled={!puedeAntes} aria-label="Mes anterior"><Flecha izq /></button>
      <span className="flex-1 min-w-0 text-center truncate whitespace-nowrap" aria-live="polite">{nombre(value)}</span>
      <button type="button" className={boton} onClick={() => ir(despues)} disabled={!puedeDespues} aria-label="Mes siguiente"><Flecha /></button>
    </div>
  )
}
