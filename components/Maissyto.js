'use client'
import { useState, useEffect, useRef } from 'react'
import { XMarkIcon, PaperAirplaneIcon } from '@heroicons/react/24/outline'
import MaissytoLogo from '@/components/MaissytoLogo'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'

// Maissyto: asistente de consultas para gerencia. El boton solo aparece si el
// servidor confirma que el usuario esta habilitado (MAISSYTO_USUARIOS).
// Solo consulta; no cambia nada en MaissyPOS.
const C = { tinta: '#1C1B19', gris: '#5A5750', linea: '#E3E1D8', suave: '#EFEDE6', rojo: 'var(--rojo, #C41230)' }

const SUGERENCIAS = [
  '¿Cuánto se vendió este mes por ruta?',
  '¿Cuánto hay en cartera de fiados con más de 15 días?',
  '¿Cuáles son los 10 productos más vendidos del mes?',
  '¿Qué alertas hay sin atender esta semana?',
]

async function llamar(metodo, cuerpo) {
  const { data: { session } } = await supabase.auth.getSession()
  const r = await fetch('/api/maissyto', {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  })
  const datos = await r.json().catch(() => ({}))
  return { ok: r.ok, datos }
}

export default function Maissyto({ usuario }) {
  const [habilitado, setHabilitado] = useState(false)
  const [abierto, setAbierto] = useState(false)
  const [mensajes, setMensajes] = useState([]) // { rol: 'usuario' | 'maissyto', texto, error? }
  const [texto, setTexto] = useState('')
  const [pensando, setPensando] = useState(false)
  const lista = useRef(null)
  const campo = useRef(null)

  useEffect(() => {
    if (!usuario?.gerencia) { setHabilitado(false); return }
    let vivo = true
    llamar('GET').then(({ datos }) => { if (vivo) setHabilitado(!!datos.habilitado) }).catch(() => {})
    return () => { vivo = false }
  }, [usuario?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    lista.current?.scrollTo({ top: lista.current.scrollHeight, behavior: 'smooth' })
  }, [mensajes, pensando])

  useEffect(() => {
    if (abierto) setTimeout(() => campo.current?.focus(), 30)
  }, [abierto])

  if (!habilitado) return null

  const enviar = async (pregunta) => {
    const p = (pregunta ?? texto).trim()
    if (!p || pensando) return
    const historial = mensajes.filter((m) => !m.error).slice(-6).map(({ rol, texto }) => ({ rol, texto }))
    setMensajes((ms) => [...ms, { rol: 'usuario', texto: p }])
    setTexto('')
    setPensando(true)
    try {
      const { ok, datos } = await llamar('POST', { pregunta: p, historial, empresa_id: getEmpresaId() })
      setMensajes((ms) => [...ms, ok
        ? { rol: 'maissyto', texto: datos.respuesta }
        : { rol: 'maissyto', texto: datos.error || 'Maissyto no pudo responder. Intente de nuevo.', error: true }])
    } catch {
      setMensajes((ms) => [...ms, { rol: 'maissyto', texto: 'No hay conexión con el servidor. Intente de nuevo.', error: true }])
    } finally {
      setPensando(false)
    }
  }

  return (
    <>
      {!abierto && (
        <button
          onClick={() => setAbierto(true)}
          title="Pregunte a Maissyto"
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full pl-1.5 pr-4 py-1.5 text-white text-sm font-semibold"
          style={{ background: C.rojo, boxShadow: '0 10px 30px rgba(28,27,25,.25)' }}
        >
          <span className="w-9 h-9 rounded-full bg-white flex items-center justify-center"><MaissytoLogo size={28} /></span>
          Maissyto
        </button>
      )}

      {abierto && (
        <div
          className="fixed bottom-5 right-5 z-50 flex flex-col bg-white rounded-[20px] overflow-hidden w-[min(420px,calc(100vw-2.5rem))] h-[min(620px,calc(100vh-2.5rem))]"
          style={{ boxShadow: '0 20px 50px rgba(28,27,25,.25)', border: `1px solid ${C.linea}` }}
        >
          <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: `1px solid ${C.linea}` }}>
            <div className="flex items-center gap-2.5">
              <MaissytoLogo size={34} />
              <div>
                <div className="font-semibold" style={{ color: C.tinta }}>Maissyto</div>
                <div className="text-xs" style={{ color: C.gris }}>Asistente de consultas. Solo lectura.</div>
              </div>
            </div>
            <button onClick={() => setAbierto(false)} title="Cerrar" className="p-1 rounded-full hover:bg-black/5">
              <XMarkIcon className="w-5 h-5" style={{ color: C.gris }} />
            </button>
          </div>

          <div ref={lista} className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
            {mensajes.length === 0 && (
              <div className="space-y-2">
                <p className="text-sm" style={{ color: C.gris }}>
                  Buenas, {usuario?.nombre?.split(' ')[0] || ''}. Pregunte por ventas, clientes, inventario, rotación de productos, cartera, gastos, compras, caja, liquidaciones o alertas.
                </p>
                {SUGERENCIAS.map((s) => (
                  <button key={s} onClick={() => enviar(s)} className="block w-full text-left text-sm rounded-xl px-3 py-2 hover:opacity-80" style={{ background: C.suave, color: C.tinta }}>
                    {s}
                  </button>
                ))}
              </div>
            )}
            {mensajes.map((m, i) => (
              <div key={i} className={m.rol === 'usuario' ? 'flex justify-end' : 'flex justify-start'}>
                <div
                  className="max-w-[85%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap"
                  style={m.rol === 'usuario'
                    ? { background: C.tinta, color: '#fff' }
                    : { background: C.suave, color: m.error ? C.rojo : C.tinta }}
                >
                  {m.texto}
                </div>
              </div>
            ))}
            {pensando && <div className="text-sm" style={{ color: C.gris }}>Consultando…</div>}
          </div>

          <form
            onSubmit={(e) => { e.preventDefault(); enviar() }}
            className="flex items-end gap-2 px-3 py-3"
            style={{ borderTop: `1px solid ${C.linea}` }}
          >
            <textarea
              ref={campo}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar() } }}
              placeholder="Escriba su pregunta"
              maxLength={1000}
              rows={1}
              className="flex-1 resize-none rounded-xl px-3 py-2 text-sm outline-none"
              style={{ background: C.suave, color: C.tinta, maxHeight: 120 }}
            />
            <button
              type="submit"
              disabled={pensando || !texto.trim()}
              title="Enviar"
              className="rounded-full p-2 text-white disabled:opacity-40"
              style={{ background: C.rojo }}
            >
              <PaperAirplaneIcon className="w-5 h-5" />
            </button>
          </form>
        </div>
      )}
    </>
  )
}
