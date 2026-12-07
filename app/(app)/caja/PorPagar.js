'use client'
import { useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { puedeAnular } from '@/lib/permisos'
import { nombreMes, anularSeguridadSocial } from '@/lib/salidas'
import InputDinero from '@/components/InputDinero'
import { C, $, titulo, fechaCorta, Pill, Boton, campo, campoEstilo, Campo, Segmento } from '../gastos/ui'
import { NuevaCategoria } from '../gastos/Categorias'

// Lo que hay que pagar en el mes: gastos programados (arriendo, servicios),
// cuotas de obligaciones, seguridad social, nómina y prima. Lo que se paga
// desde aquí sale de la cuenta escogida con la fecha de la hoja.
export default function PorPagar({ salidas, datos, usuario, onPagar, onCambio }) {
  const [todo, setTodo] = useState(false)
  const [programar, setProgramar] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const items = salidas.items
  const pendientes = items.filter(i => i.estado !== 'pagado')
  const vencidos = pendientes.filter(i => i.estado === 'vencido')
  const pagados = items.filter(i => i.estado === 'pagado')
  const suma = (l) => l.reduce((s, i) => s + Number(i.valor || 0), 0)
  const vista = todo ? items : pendientes.slice(0, 6)

  const anularPila = async (item) => {
    const pagos = salidas.pila.pagos.filter(x => x.periodo === item.ref.periodo)
    if (!pagos.length || !confirm(`¿Anular la seguridad social de ${nombreMes(item.ref.periodo)} (${$(item.valor)})? La plata vuelve a la cuenta de donde salió.`)) return
    setOcupado(true)
    try { for (const x of pagos) await anularSeguridadSocial(x.id, usuario.nombre) } catch (e) { alert(e.message) }
    setOcupado(false)
    onCambio()
  }

  return (
    <div className="bg-white rounded-[18px] p-4 flex flex-col gap-3">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>Por pagar en {nombreMes(salidas.mes)}</h2>
        <Boton onClick={() => setProgramar(!programar)} aria-pressed={programar}>{programar ? 'Cerrar' : '+ Pago mensual'}</Boton>
      </div>
      <div className="grid gap-2 grid-cols-1 min-[420px]:grid-cols-3">
        <Cifra rotulo="Pendiente" valor={$(suma(pendientes))} nota={`${pendientes.length} ${pendientes.length === 1 ? 'pago' : 'pagos'}`} />
        <Cifra rotulo="Vencido" valor={$(suma(vencidos))} nota={vencidos.length ? `${vencidos.length} ${vencidos.length === 1 ? 'pago' : 'pagos'}` : 'Nada vencido'} rojo={vencidos.length > 0} />
        <Cifra rotulo="Pagado" valor={$(suma(pagados))} nota={`${pagados.length} ${pagados.length === 1 ? 'pago' : 'pagos'}`} />
      </div>
      {programar && <Programar datos={datos} onListo={() => { setProgramar(false); onCambio() }} onRecargar={onCambio} />}
      {items.length === 0 && <span className="text-[13.5px]" style={{ color: C.gris }}>Sin pagos programados este mes</span>}
      <div className="flex flex-col">
        {vista.map((i, n) => {
          const [tono, texto] = i.estado === 'pagado' ? ['verde', i.pagadoEl ? `Pagado ${fechaCorta(i.pagadoEl)}` : 'Pagado']
            : i.estado === 'vencido' ? ['rojo', `Vencido ${fechaCorta(i.fecha)}`] : i.estado === 'hoy' ? ['ambar', 'Vence hoy'] : ['gris', `Vence ${fechaCorta(i.fecha)}`]
          const desdeCaja = ['programado', 'cuota', 'pila'].includes(i.tipo)
          return (
            <div key={i.id} data-fila className="grid gap-3 items-center py-2.5" style={{ gridTemplateColumns: 'minmax(0,1fr) auto', borderTop: n ? `1px solid ${C.linea}` : 0, opacity: i.estado === 'pagado' ? 0.7 : 1 }}>
              <span className="min-w-0 flex flex-col gap-1 items-start">
                <b className="text-[14.5px] leading-tight break-words">{i.titulo}</b>
                <span className="text-[12.5px]" style={{ color: C.gris }}>{i.detalle}</span>
                <Pill tono={tono}>{texto}</Pill>
              </span>
              <span className="flex flex-col items-end gap-1.5">
                <b className="tabular-nums text-[16px]">{i.estimado ? '≈ ' : ''}{$(i.valor)}</b>
                {i.estado !== 'pagado' && desdeCaja && <Boton tono="tinta" className="!min-h-[36px] !px-4 !text-[13px]" onClick={() => onPagar(i)}>Pagar</Boton>}
                {i.estado !== 'pagado' && i.href && <Link href={i.href} className="rounded-xl min-h-[36px] px-4 text-[13px] font-bold inline-flex items-center" style={{ background: C.suave, color: C.tinta }}>Ir a Nómina</Link>}
                {i.estado === 'pagado' && i.tipo === 'pila' && puedeAnular(usuario) && <button type="button" disabled={ocupado} onClick={() => anularPila(i)} className="text-[13px] font-bold" style={{ color: C.gris }}>Anular</button>}
              </span>
            </div>
          )
        })}
      </div>
      {(pagados.length > 0 || pendientes.length > 6) && (
        <button type="button" onClick={() => setTodo(!todo)} className="self-start rounded-lg min-h-[34px] px-3 text-[13px] font-bold" style={{ background: C.suave }}>
          {todo ? 'Ver solo lo pendiente' : `Ver todo el mes (${items.length})`}
        </button>
      )}
    </div>
  )
}

function Cifra({ rotulo, valor, nota, rojo }) {
  return (
    <div className="rounded-[14px] p-3 flex flex-col gap-0.5 min-w-0" style={{ background: C.suave }}>
      <span className="text-[12.5px] font-bold" style={{ color: C.gris }}>{rotulo}</span>
      <b className="text-[22px] leading-tight tabular-nums break-all" style={{ ...titulo, color: rojo ? C.rojo : C.tinta }}>{valor}</b>
      {nota && <span className="text-[12px]" style={{ color: C.gris }}>{nota}</span>}
    </div>
  )
}

// Pago que se repite cada mes (arriendo, internet, vigilancia…).
function Programar({ datos, onListo, onRecargar }) {
  const [f, setF] = useState({ nombre: '', categoria: '', valor: '', variable: false, dia: '' })
  const [creandoCat, setCreandoCat] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const guardar = async () => {
    const valor = parseFloat(f.valor) || 0, dia = parseInt(f.dia)
    if (!f.nombre.trim()) { setError('Escriba qué se paga.'); return }
    if (!f.categoria) { setError('Escoja la categoría.'); return }
    if (!(valor > 0)) { setError('Escriba el valor.'); return }
    if (!(dia >= 1 && dia <= 31)) { setError('Escriba el día del mes en que se paga.'); return }
    setGuardando(true); setError('')
    const { error: e } = await supabase.from('gastos_programados').insert({ empresa_id: getEmpresaId(), nombre: f.nombre.trim(), categoria: f.categoria, valor, valor_variable: f.variable, dia, activo: true })
    setGuardando(false)
    if (e) { setError('No se pudo guardar: ' + e.message); return }
    onListo()
  }
  return (
    <div className="rounded-[16px] p-3.5 flex flex-col gap-3" style={{ background: C.fondo }}>
      <b className="text-[15px]">Pago que se repite cada mes</b>
      <div className="grid gap-2 grid-cols-1 min-[480px]:grid-cols-2">
        <Campo etiqueta="Qué se paga"><input value={f.nombre} onChange={e => setF({ ...f, nombre: e.target.value })} placeholder="Arriendo bodega, internet…" className={campo} style={campoEstilo} /></Campo>
        <Campo etiqueta="Categoría">
          <select value={creandoCat ? '__nueva' : f.categoria} onChange={e => { if (e.target.value === '__nueva') { setCreandoCat(true); return } setCreandoCat(false); setF({ ...f, categoria: e.target.value }) }} className={campo} style={campoEstilo}>
            <option value="">Escoger</option>
            {datos.cats.filter(c => c.estado).map(c => <option key={c.id} value={c.nombre}>{c.nombre}</option>)}
            <option value="__nueva">Nueva categoría…</option>
          </select>
        </Campo>
        <Campo etiqueta="Valor"><InputDinero value={f.valor} onChange={e => setF({ ...f, valor: e.target.value })} placeholder="$" className={campo} style={campoEstilo} /></Campo>
        <Campo etiqueta="Día de pago"><input inputMode="numeric" value={f.dia} onChange={e => setF({ ...f, dia: e.target.value.replace(/\D/g, '').slice(0, 2) })} placeholder="1 a 31" className={campo} style={campoEstilo} /></Campo>
      </div>
      {creandoCat && <NuevaCategoria cats={datos.cats} produce={datos.produce} onCancelar={() => setCreandoCat(false)} onCreada={async (n) => { setCreandoCat(false); setF(x => ({ ...x, categoria: n })); await onRecargar() }} />}
      <Segmento etiqueta="Valor" opciones={[[false, 'Siempre el mismo valor'], [true, 'Cambia cada mes']]} valor={f.variable} onCambio={v => setF({ ...f, variable: v })} />
      {error && <b className="text-[13.5px]" style={{ color: C.rojo }}>{error}</b>}
      <div className="flex gap-2 flex-wrap"><Boton tono="tinta" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar pago mensual'}</Boton></div>
    </div>
  )
}
