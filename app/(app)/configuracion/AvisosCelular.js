'use client'
import { Fragment, useCallback, useEffect, useState } from 'react'
import { TIPOS_AVISO, activarAvisos, apagarAvisos, cambiarAvisos, cargarAvisos, esIphone, instalada, permiteAvisos, probarAvisos, quitarAvisos } from '@/lib/avisos-celular'
import InputDinero from '@/components/InputDinero'
import { C, Tarjeta, H2, Boton, campo, campoEstilo } from '../gastos/ui'

const Interruptor = ({ nombre, prendido, onCambio, disabled }) => (
  <button type="button" role="switch" aria-checked={prendido} disabled={disabled} onClick={onCambio}
    className="flex items-center justify-between gap-3 w-full min-h-[48px] text-left text-[15px] font-semibold disabled:opacity-60" style={{ borderBottom: `1px solid ${C.linea}` }}>
    {nombre}
    <span aria-hidden="true" className="relative shrink-0 w-[46px] h-[28px] rounded-full transition-colors" style={{ background: prendido ? C.verde : '#C9C5B9' }}>
      <span className="absolute top-[3px] left-[3px] w-[22px] h-[22px] rounded-full bg-white transition-transform" style={{ transform: prendido ? 'translateX(18px)' : 'none' }} />
    </span>
  </button>
)

// Desde que valor avisa un gasto; se guarda al salir del campo.
function GastoDesde({ valor, onGuardar }) {
  const [v, setV] = useState(String(valor))
  const guardar = () => { const n = Number(v); if (!v || !(n >= 0)) setV(String(valor)); else if (n !== Number(valor)) onGuardar(n) }
  return (
    <label className="flex items-center justify-between gap-3 min-h-[56px] pl-4 text-[15px]" style={{ borderBottom: `1px solid ${C.linea}` }}>
      Desde
      <InputDinero entero value={v} onChange={e => setV(e.target.value)} onBlur={guardar} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className={campo + ' !w-[140px] text-right tabular-nums'} style={campoEstilo} />
    </label>
  )
}

const Pasos = ({ pasos }) => (
  <ol className="flex flex-col gap-2 m-0 p-0 list-none">
    {pasos.map((p, i) => (
      <li key={p} className="flex gap-3 items-start text-[15px]">
        <b className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[14px]" style={{ background: C.suave }}>{i + 1}</b>
        <span className="pt-0.5">{p}</span>
      </li>
    ))}
  </ol>
)

// Avisos en el celular de cada persona de Gerencia: activar, escoger cuales y
// apagar. Lo que se cambia aqui es solo de ese equipo.
export default function AvisosCelular() {
  const [datos, setDatos] = useState(null)
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState('')
  const cargar = useCallback(() => cargarAvisos().then(setDatos).catch(() => setDatos({ error: true })), [])
  useEffect(() => { cargar() }, [cargar])

  const hacer = async (fn, bien) => {
    setOcupado(true); setMensaje('')
    try {
      const r = await fn()
      if (r?.error) throw r.error
      if (bien) setMensaje(bien)
      await cargar()
    } catch (e) { setMensaje(e.message || 'No se pudo. Intente de nuevo.') }
    setOcupado(false)
  }

  if (!datos) return <Tarjeta><H2>Avisos en el celular</H2><p className="text-sm" style={{ color: C.gris }}>Cargando…</p></Tarjeta>
  if (datos.error) return <Tarjeta><H2>Avisos en el celular</H2><p className="text-sm">No se pudieron cargar los avisos.</p><div><Boton onClick={cargar}>Reintentar</Boton></div></Tarjeta>
  const { este, otros } = datos
  const permite = permiteAvisos()
  const cambiar = (cambios) => hacer(() => cambiarAvisos(este.id, cambios))

  return (
    <Tarjeta>
      <H2>Avisos en el celular</H2>
      {este ? (
        <>
          <div className="flex flex-col">
            {TIPOS_AVISO.map(([k, n]) => {
              const prendido = este.tipos.includes(k)
              return (
                <Fragment key={k}>
                  <Interruptor nombre={n} prendido={prendido} disabled={ocupado} onCambio={() => cambiar({ tipos: prendido ? este.tipos.filter(t => t !== k) : [...este.tipos, k] })} />
                  {k === 'gasto' && prendido && <GastoDesde valor={este.gasto_desde} onGuardar={v => cambiar({ gasto_desde: v })} />}
                </Fragment>
              )
            })}
            <div className="mt-3"><Interruptor nombre="Avisos sin cifras" prendido={este.ocultar_valores} disabled={ocupado} onCambio={() => cambiar({ ocultar_valores: !este.ocultar_valores })} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Boton disabled={ocupado} onClick={() => hacer(() => probarAvisos(este.id), 'Aviso de prueba enviado.')}>Enviar una prueba</Boton>
            <Boton disabled={ocupado} onClick={() => hacer(apagarAvisos, 'Avisos apagados en este equipo.')}>Apagar en este equipo</Boton>
          </div>
        </>
      ) : permite ? (
        <div><Boton tono="rojo" disabled={ocupado} onClick={() => hacer(activarAvisos, 'Avisos activos en este equipo.')}>{ocupado ? 'Activando…' : 'Activar avisos en este equipo'}</Boton></div>
      ) : esIphone() && !instalada() ? (
        <Pasos pasos={['Abra maissypos.com en Safari y toque Compartir.', 'Escoja “Agregar a pantalla de inicio”.', 'Entre a MaissyPOS desde el icono y vuelva a esta pantalla.']} />
      ) : <p className="text-[15px]">Este navegador no permite avisos. En iPhone se necesita iOS 16.4 o más reciente.</p>}
      {mensaje && <p role="status" className="text-sm font-bold">{mensaje}</p>}
      {otros.length > 0 && (
        <div className="flex flex-col">
          <b className="text-[13px]" style={{ color: C.gris }}>Otros equipos con avisos</b>
          {otros.map(d => (
            <div key={d.id} className="flex items-center justify-between gap-3 min-h-[52px] text-[15px]" style={{ borderBottom: `1px solid ${C.linea}` }}>
              <span className="min-w-0 truncate">{d.nombre || 'Equipo'} · {new Date(d.created_at).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })}</span>
              <Boton disabled={ocupado} onClick={() => hacer(() => quitarAvisos(d.id))}>Apagar</Boton>
            </div>
          ))}
        </div>
      )}
    </Tarjeta>
  )
}
