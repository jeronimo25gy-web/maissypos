'use client'
import Link from 'next/link'
import { getEmpresaId, setEmpresaId } from '@/lib/empresa'

// Lo que le falta a un resultado para ser definitivo, con el enlace a donde se
// registra y cómo quedaría. La lista sale de lib/informe-periodo.js.
const GRIS = '#5A5750', LINEA = '#E3E1D8'
const $ = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')

// Desde el grupo, lo de otra empresa abre esa empresa (con el aviso de siempre).
const abrir = (e, f) => {
  if (!f.empresa || f.empresa.id === getEmpresaId()) return
  e.preventDefault()
  setEmpresaId(f.empresa.id)
  try { sessionStorage.setItem('maissy_aviso_empresa', f.empresa.nombre) } catch { /* sin aviso */ }
  window.location.href = f.href
}

export default function FaltaPorRegistrar({ falta, resultado, conEmpresa }) {
  if (!falta) return null
  const estimado = falta.reduce((s, f) => s + (f.valor || 0), 0), quedaria = resultado - estimado
  return (
    <section className="bg-white rounded-[18px] p-4 flex flex-col min-w-0">
      <h3 className="text-[17px] font-extrabold pb-1" style={{ fontFamily: 'var(--font-titulo), Georgia, serif' }}>Falta por registrar</h3>
      {!falta.length && <p className="text-sm py-2" style={{ color: GRIS }}>Nada pendiente en el periodo</p>}
      {falta.map((f, i) => (
        <Link key={i} href={f.href} onClick={e => abrir(e, f)} className="flex justify-between gap-3 py-2.5 border-t text-sm" style={{ borderColor: LINEA }}>
          <span className="min-w-0"><b className="underline underline-offset-4 decoration-1">{f.titulo}</b>
            <span className="block text-[13px]" style={{ color: GRIS }}>{conEmpresa ? `${f.empresa.nombre.replace(/ S\.?A\.?S\.?$/i, '')} · ` : ''}{f.detalle}</span></span>
          <b className="tabular-nums shrink-0">{f.valor ? $(-f.valor) : 'Sin valor'}</b>
        </Link>
      ))}
      {estimado > 0 && (
        <div className="flex justify-between gap-3 pt-3 mt-auto border-t-2 text-[15px]" style={{ borderColor: '#1C1B19' }}>
          <b>Resultado estimado con lo que falta</b><b className="tabular-nums shrink-0" style={{ color: quedaria < 0 ? 'var(--rojo)' : undefined }}>{$(quedaria)}</b>
        </div>
      )}
    </section>
  )
}

// Con qué quedó la empresa al final del periodo, por grupos (lib/informe-periodo.js).
export function CierreDelPeriodo({ grupos, fecha, conEmpresa }) {
  if (!grupos.length) return null
  const dia = new Date(fecha + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })
  return (
    <div className="grid gap-3 lg:grid-cols-2 items-start">
      {grupos.map(g => (
        <section key={g.tipo} className="bg-white rounded-[18px] p-4 flex flex-col min-w-0">
          <div className="flex justify-between items-baseline gap-2 flex-wrap pb-1">
            <h3 className="text-[17px] font-extrabold" style={{ fontFamily: 'var(--font-titulo), Georgia, serif' }}>{g.titulo}{g.tipo !== 'averiguar' && <span className="text-[13px] font-normal" style={{ color: GRIS, fontFamily: 'var(--font-sans, inherit)' }}> al {dia}</span>}</h3>
            {g.tipo !== 'averiguar' && <b className="tabular-nums text-[15px]">{$(g.suma)}</b>}
          </div>
          {g.l.map((x, i) => (
            <Link key={i} href={x.href} onClick={e => abrir(e, x)} className="flex justify-between gap-3 py-2.5 border-t text-sm" style={{ borderColor: LINEA }}>
              <span className="min-w-0"><b className="underline underline-offset-4 decoration-1">{x.titulo}</b>
                <span className="block text-[13px]" style={{ color: GRIS }}>{conEmpresa ? `${x.empresa.nombre.replace(/ S\.?A\.?S\.?$/i, '')} · ` : ''}{x.detalle}</span></span>
              <b className="tabular-nums shrink-0">{x.valor == null ? 'Sin valor' : $(x.valor)}</b>
            </Link>
          ))}
          {g.nota && <p className="text-[13px] pt-2.5 border-t whitespace-pre-line" style={{ color: GRIS, borderColor: LINEA }}><b>Nota:</b> {g.nota}</p>}
        </section>
      ))}
    </div>
  )
}
