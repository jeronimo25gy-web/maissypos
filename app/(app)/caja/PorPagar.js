'use client'
import { useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { puedeAnular } from '@/lib/permisos'
import { nombreMes, anularSeguridadSocial, corregirSeguridadSocial } from '@/lib/salidas'
import { partesDe, salidasDe, textoCuentas } from '@/lib/cuentas-varias'
import InputDinero from '@/components/InputDinero'
import CuentasPago from '@/components/CuentasPago'
import { C, $, titulo, fechaCorta, Boton, campo, campoEstilo, Campo, Segmento } from '../gastos/ui'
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
  const proximos = pendientes.filter(i => i.estado !== 'vencido')
  const vistaProximos = todo ? proximos : proximos.slice(0, 6)
  const total = suma(pendientes) + suma(pagados)
  const avance = total > 0 ? Math.round((suma(pagados) / total) * 100) : 0
  const cuenta = (l) => `${l.length} ${l.length === 1 ? 'pago' : 'pagos'}`

  const anularPila = async (item) => {
    const pagos = salidas.pila.pagos.filter(x => x.periodo === item.ref.periodo)
    if (!pagos.length || !confirm(`¿Anular la seguridad social de ${nombreMes(item.ref.periodo)} (${$(item.valor)})? La plata vuelve a ${pagos.some(x => x.cuentas?.length > 1) ? 'las cuentas' : 'la cuenta'} de donde salió.`)) return
    setOcupado(true)
    try { for (const x of pagos) await anularSeguridadSocial(x.id, usuario.nombre) } catch (e) { alert(e.message) }
    setOcupado(false)
    onCambio()
  }

  const fila = (i, n, enRojo) => i.tipo === 'pila' && i.ref?.calculo
    ? <div key={i.id} className="flex flex-col"><Fila i={i} primera={n === 0} enRojo={enRojo} usuario={usuario} ocupado={ocupado} onPagar={onPagar} onAnular={anularPila} /><CalculoPila i={i} cuentas={datos.cuentas} usuario={usuario} onCambio={onCambio} /></div>
    : <Fila key={i.id} i={i} primera={n === 0} enRojo={enRojo} usuario={usuario} ocupado={ocupado} onPagar={onPagar} onAnular={anularPila} />

  return (
    <div className="bg-white rounded-[18px] p-4 flex flex-col gap-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-[21px] leading-[26px] font-extrabold m-0 first-letter:uppercase" style={titulo}>Por pagar en {nombreMes(salidas.mes)}</h2>
        <Boton onClick={() => setProgramar(!programar)} aria-pressed={programar}>{programar ? 'Cerrar' : '+ Pago mensual'}</Boton>
      </div>

      {items.length > 0 && (
        <div className="flex flex-col gap-1.5 min-w-0">
          <span className="text-[13px] font-bold" style={{ color: C.gris }}>Pendiente del mes · {cuenta(pendientes)}</span>
          <span className="cifra-caja"><b className="cifra leading-tight tabular-nums" style={{ ...titulo, color: C.tinta, '--cifra-max': '30px' }}>{$(suma(pendientes))}</b></span>
          <span className="block h-1.5 rounded-full overflow-hidden mt-1" style={{ background: C.suave }} role="progressbar" aria-valuenow={avance} aria-valuemin={0} aria-valuemax={100} aria-label="Avance de pagos del mes">
            <span className="block h-full rounded-full" style={{ width: `${avance}%`, background: C.verde }} />
          </span>
          <span className="text-[12.5px]" style={{ color: C.gris }}>Pagado {$(suma(pagados))} · {cuenta(pagados)}</span>
        </div>
      )}

      {programar && <Programar datos={datos} onListo={() => { setProgramar(false); onCambio() }} onRecargar={onCambio} />}
      {items.length === 0 && <span className="text-[13.5px]" style={{ color: C.gris }}>Sin pagos programados este mes</span>}

      {vencidos.length > 0 && (
        <div className="rounded-[14px] px-3 py-2.5 flex flex-col" style={{ background: C.rojoF }}>
          <b className="text-[13px] pb-1" style={{ color: C.rojo }}>Vencido · {$(suma(vencidos))}</b>
          {vencidos.map((i, n) => fila(i, n, true))}
        </div>
      )}

      {vistaProximos.length > 0 && (
        <div className="flex flex-col">
          <span className="text-[13px] font-bold pb-1" style={{ color: C.gris }}>Próximos</span>
          {vistaProximos.map((i, n) => fila(i, n))}
        </div>
      )}

      {todo && pagados.length > 0 && (
        <div className="flex flex-col">
          <span className="text-[13px] font-bold pb-1" style={{ color: C.gris }}>Pagados</span>
          {pagados.map((i, n) => fila(i, n))}
        </div>
      )}

      {(pagados.length > 0 || proximos.length > 6) && (
        <button type="button" onClick={() => setTodo(!todo)} className="self-start rounded-lg min-h-[34px] px-3 text-[13px] font-bold" style={{ background: C.suave }}>
          {todo ? 'Ver solo lo pendiente' : `Ver todo el mes (${items.length})`}
        </button>
      )}
    </div>
  )
}

// Una fila compacta: nombre y fecha a la izquierda, valor a la derecha.
// Los vencidos llevan botón Pagar; los demás se abren tocando la fila.
function Fila({ i, primera, enRojo, usuario, ocupado, onPagar, onAnular }) {
  const pagado = i.estado === 'pagado'
  const desdeCaja = ['programado', 'cuota', 'pila'].includes(i.tipo)
  const cuando = pagado ? (i.pagadoEl ? `Pagado ${fechaCorta(i.pagadoEl)}` : 'Pagado')
    : i.estado === 'vencido' ? `Venció ${fechaCorta(i.fecha)}` : i.estado === 'hoy' ? 'Vence hoy' : fechaCorta(i.fecha)
  const colorCuando = pagado ? C.verde : i.estado === 'vencido' ? C.rojo : i.estado === 'hoy' ? C.ambar : C.gris
  const borde = primera ? 0 : `1px solid ${enRojo ? 'rgba(0,0,0,.08)' : C.linea}`

  const izquierda = (
    <span className="min-w-0 flex flex-col gap-0.5">
      <span className="text-[14.5px] font-bold leading-tight break-words">{i.titulo}</span>
      <span className="text-[12.5px] leading-snug" style={{ color: C.gris }}>
        <span className="font-bold" style={{ color: colorCuando }}>{cuando}</span>{i.detalle ? ` · ${i.detalle}` : ''}
      </span>
    </span>
  )
  const monto = <b className="tabular-nums text-[15px] whitespace-nowrap">{i.estimado ? '≈ ' : ''}{$(i.valor)}</b>
  const flecha = <span aria-hidden="true" className="text-[18px] leading-none" style={{ color: C.gris }}>›</span>
  const clase = 'grid gap-3 items-center py-2.5 w-full text-left'
  const estilo = { gridTemplateColumns: 'minmax(0,1fr) auto', borderTop: borde, opacity: pagado ? 0.7 : 1 }

  if (pagado) {
    return (
      <div data-fila className={clase} style={estilo}>
        {izquierda}
        <span className="flex flex-col items-end gap-1">
          {monto}
          {i.tipo === 'pila' && puedeAnular(usuario) && <button type="button" disabled={ocupado} onClick={() => onAnular(i)} className="text-[13px] font-bold" style={{ color: C.gris }}>Anular</button>}
        </span>
      </div>
    )
  }
  if (enRojo && desdeCaja) {
    return (
      <div data-fila className={clase} style={estilo}>
        {izquierda}
        <span className="flex items-center gap-2">{monto}<Boton tono="tinta" className="!min-h-[34px] !px-3.5 !text-[13px]" onClick={() => onPagar(i)}>Pagar</Boton></span>
      </div>
    )
  }
  if (i.href) {
    return <Link data-fila href={i.href} className={clase} style={estilo} aria-label={`${i.titulo}: ir a Nómina`}>{izquierda}<span className="flex items-center gap-2">{monto}{flecha}</span></Link>
  }
  if (desdeCaja) {
    return <button data-fila type="button" onClick={() => onPagar(i)} className={clase} style={estilo} aria-label={`Pagar ${i.titulo}`}>{izquierda}<span className="flex items-center gap-2">{monto}{flecha}</span></button>
  }
  return <div data-fila className={clase} style={estilo}>{izquierda}{monto}</div>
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

// Cómo sale la seguridad social del mes: cada empleado con su IBC y cada
// aporte. Si ya se registró la planilla, la diferencia con el cálculo y, para
// Gerencia, corregir el valor registrado.
const pct = (v) => String(v).replace('.', ',') + '%'
function CalculoPila({ i, cuentas, usuario, onCambio }) {
  const [abierto, setAbierto] = useState(false)
  const [corrigiendo, setCorrigiendo] = useState(null) // { id, valor, motivo, partes }
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const c = i.ref.calculo
  const p = c.p
  const planillas = i.ref.planillas || []
  const registrado = planillas.reduce((s, x) => s + Number(x.valor || 0), 0)
  const diferencia = registrado - c.total
  const exonerado = c.filas.some(f => f.exento)

  const guardar = async () => {
    const valor = parseFloat(corrigiendo.valor)
    if (!(valor > 0)) { setError('Escriba el valor real de la planilla.'); return }
    if (!corrigiendo.motivo.trim()) { setError('Escriba por qué se corrige.'); return }
    setGuardando(true); setError('')
    try { await corregirSeguridadSocial(corrigiendo.id, valor, corrigiendo.motivo.trim(), usuario.nombre, salidasDe(corrigiendo.partes, valor)); setCorrigiendo(null); onCambio() } catch (e) { setError(e.message) }
    setGuardando(false)
  }

  return (
    <div className="flex flex-col gap-2 pb-2.5">
      <button type="button" onClick={() => setAbierto(!abierto)} aria-expanded={abierto} className="self-start text-[13px] font-bold underline" style={{ color: C.gris }}>
        {abierto ? 'Ocultar el cálculo' : 'Ver cómo se calcula'}
      </button>
      {abierto && (
        <div className="rounded-[14px] p-3 flex flex-col gap-3" style={{ background: C.fondo }}>
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-4">
            {[['IBC del mes', c.ibc], ['Del empleador', c.empleador], ['Del empleado', c.empleado], ['Total calculado', c.total]].map(([et, v]) => (
              <span key={et} className="flex flex-col min-w-0">
                <span className="text-[12px] font-bold" style={{ color: C.gris }}>{et}</span>
                <b className="tabular-nums text-[16px]" style={titulo}>{$(v)}</b>
              </span>
            ))}
          </div>
          {planillas.length > 0 && (
            <div className="rounded-xl bg-white px-3 py-2.5 flex flex-col gap-1.5">
              <span className="flex flex-wrap justify-between gap-2 text-[13.5px]">
                <span>Registrado en Caja <b className="tabular-nums">{$(registrado)}</b></span>
                <b className="tabular-nums" style={{ color: Math.abs(diferencia) < 1000 ? C.verde : C.rojo }}>
                  {Math.abs(diferencia) < 1000 ? 'Coincide con el cálculo' : `${diferencia < 0 ? 'Menos' : 'Más'} que el cálculo: ${$(Math.abs(diferencia))}`}
                </b>
              </span>
              {planillas.map(x => (
                <div key={x.id} className="flex flex-col gap-2" style={{ borderTop: `1px solid ${C.linea}`, paddingTop: 6 }}>
                  <span className="flex flex-wrap justify-between items-center gap-2 text-[12.5px]" style={{ color: C.gris }}>
                    <span>{fechaCorta(x.fecha)}{x.planilla ? ` · Planilla ${x.planilla}` : ''} · {x.registrado_por} · <b className="tabular-nums" style={{ color: C.tinta }}>{$(x.valor)}</b>{x.cuentas?.length ? <span className="block">Salió de {textoCuentas(x.cuentas, cuentas)}</span> : null}</span>
                    {puedeAnular(usuario) && corrigiendo?.id !== x.id && <button type="button" onClick={() => { setCorrigiendo({ id: x.id, valor: String(x.valor), motivo: '', partes: partesDe(x.cuentas, x.cuenta_id || '') }); setError('') }} className="font-bold underline" style={{ color: C.tinta }}>Corregir</button>}
                  </span>
                  {corrigiendo?.id === x.id && (
                    <div className="flex flex-col gap-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Campo etiqueta="Valor real de la planilla"><InputDinero value={corrigiendo.valor} onChange={e => setCorrigiendo({ ...corrigiendo, valor: e.target.value })} placeholder="$" className={campo} style={campoEstilo} /></Campo>
                        <Campo etiqueta="Motivo"><input value={corrigiendo.motivo} onChange={e => setCorrigiendo({ ...corrigiendo, motivo: e.target.value })} placeholder="Obligatorio" className={campo} style={campoEstilo} /></Campo>
                      </div>
                      <CuentasPago cuentas={cuentas} partes={corrigiendo.partes} onPartes={partes => setCorrigiendo({ ...corrigiendo, partes })} total={parseFloat(corrigiendo.valor) || 0} vacio="Sin registrar en una cuenta" etiqueta="Salió de la cuenta" disabled={guardando} />
                      {error && <span className="text-[13px] font-bold" style={{ color: C.rojo }}>{error}</span>}
                      <div className="flex gap-2">
                        <Boton onClick={() => setCorrigiendo(null)}>Cancelar</Boton>
                        <Boton tono="tinta" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar corrección'}</Boton>
                      </div>
                      <span className="text-[12.5px]" style={{ color: C.gris }}>Cambia también lo que salió de cada cuenta. Queda en el historial de correcciones.</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-col">
            {c.filas.map((f, n) => (
              <div key={f.id} className="py-2.5 flex flex-col gap-1" style={{ borderTop: n ? `1px solid ${C.linea}` : 0 }}>
                <span className="grid gap-3 items-baseline" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
                  <b className="text-[14px] leading-tight break-words">{f.nombre}</b>
                  <b className="tabular-nums text-[14.5px]">{$(f.total)}</b>
                </span>
                <span className="text-[12.5px]" style={{ color: C.gris }}>IBC <b className="tabular-nums" style={{ color: C.tinta }}>{$(f.ibc)}</b> · {f.dias} días · {f.origen}</span>
                <span className="text-[12.5px] tabular-nums flex flex-wrap gap-x-3 gap-y-0.5" style={{ color: C.gris }}>
                  <span>Pensión {pct(p.pension_empleador)} {$(f.pension)}</span>
                  {!f.exento && <span>Salud {pct(p.salud_empleador)} {$(f.salud)}</span>}
                  <span>ARL nivel {f.nivelArl} {pct(f.tarifaArl)} {$(f.arl)}</span>
                  <span>Caja {pct(p.caja)} {$(f.caja)}</span>
                  {!f.exento && <span>SENA e ICBF {pct(p.sena + p.icbf)} {$(f.parafiscales)}</span>}
                  <span>Empleado: salud y pensión {pct(p.salud_empleado + p.pension_empleado)} {$(f.empleado)}</span>
                </span>
              </div>
            ))}
          </div>
          <span className="text-[12.5px]" style={{ color: C.gris }}>
            {exonerado ? 'Empresa exonerada de salud, SENA e ICBF del empleador (art. 114-1 E.T.). ' : ''}Sin redondeo de planilla. Empleados sin seguridad social no entran. Salario, nivel de ARL y seguridad social se ajustan en Nómina › Empleados.
          </span>
        </div>
      )}
    </div>
  )
}
