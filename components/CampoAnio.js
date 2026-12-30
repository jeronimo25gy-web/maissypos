'use client'

// Año con flechas, hermano de CampoMes.
const Flecha = ({ izq }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={izq ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} /></svg>
)

export default function CampoAnio({ value, onChange, min = '2026', max }) {
  const boton = 'shrink-0 w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-25 hover:bg-black/5'
  return (
    <div role="group" aria-label="Año" className="h-11 rounded-xl border-2 text-sm font-bold bg-white flex items-center gap-1 px-1" style={{ borderColor: '#E3E1D8' }}>
      <button type="button" className={boton} onClick={() => onChange(String(Number(value) - 1))} disabled={value <= min} aria-label="Año anterior"><Flecha izq /></button>
      <span className="min-w-[4rem] text-center tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className={boton} onClick={() => onChange(String(Number(value) + 1))} disabled={value >= max} aria-label="Año siguiente"><Flecha /></button>
    </div>
  )
}
