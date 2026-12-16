'use client'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { getEmpresaId } from '@/lib/empresa'
import { CLASES_HORA, valorHoras, TIPOS_INCAPACIDAD } from '@/lib/nomina'
import { subirSoporte } from '@/lib/soportes'
import InputDinero from '@/components/InputDinero'
import CampoFecha from '@/components/CampoFecha'
import { C, $, Boton, campo, campoEstilo, Campo, Segmento } from '../gastos/ui'

// Dentro de la liquidación de un empleado: registrar una novedad, una
// incapacidad o incluir la prima, para que todo salga en el mismo pago y la
// misma colilla. Lo registrado aquí también aparece en su pestaña.
const novedadVacia = () => ({ tipo: 'bonificacion', concepto: '', valor: '', salarial: false, horas: '', clase: 'extra_diurna' })

export default function AgregarEnNomina({ e, mes, q, p, usuario, desde, hasta, incapacidades, primas, primaValores, setPrimaValor, onCambio }) {
  const [abierto, setAbierto] = useState(null) // 'novedad' | 'incapacidad' | 'prima'
  const [nov, setNov] = useState(novedadVacia())
  const [inc, setInc] = useState({ tipo: 'general', desde, hasta: desde, entidad: '', numero: '', foto: null })
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const abrir = (x) => { setAbierto(abierto === x ? null : x); setError('') }
  const valorCalc = nov.tipo === 'horas' ? valorHoras(e.salario_base, nov.horas, nov.clase, p) : null

  const guardarNovedad = async () => {
    const valor = nov.tipo === 'horas' ? valorCalc : Number(nov.valor)
    const concepto = nov.tipo === 'horas' ? `${CLASES_HORA[nov.clase].nombre} · ${String(nov.horas).replace('.', ',')} h` : nov.concepto.trim()
    if (!concepto || !(valor > 0)) { setError(nov.tipo === 'horas' ? 'Escriba las horas.' : 'Escriba el concepto y el valor.'); return }
    setGuardando(true); setError('')
    const { error: e1 } = await supabase.from('nomina_novedades').insert({
      empresa_id: getEmpresaId(), empleado_id: e.id, periodo: mes, quincena: q, tipo: nov.tipo, concepto, valor,
      salarial: nov.tipo === 'horas' ? true : nov.tipo === 'bonificacion' && nov.salarial,
      horas: nov.tipo === 'horas' ? parseFloat(String(nov.horas).replace(',', '.')) : null, clase: nov.tipo === 'horas' ? nov.clase : null,
      registrado_por: usuario.nombre,
    })
    setGuardando(false)
    if (e1) { setError('No se pudo registrar: ' + e1.message); return }
    setNov({ ...novedadVacia(), tipo: nov.tipo }); setAbierto(null); onCambio()
  }

  const guardarIncapacidad = async () => {
    if (!inc.desde || !inc.hasta || inc.hasta < inc.desde) { setError('Revise las fechas.'); return }
    if (incapacidades.some(i => !i.anulada && i.empleado_id === e.id && i.desde <= inc.hasta && i.hasta >= inc.desde)) { setError('Ya tiene una incapacidad en esas fechas.'); return }
    setGuardando(true); setError('')
    try {
      const soporte_url = inc.foto ? await subirSoporte(inc.foto, 'incapacidades') : null
      const { error: e1 } = await supabase.from('nomina_incapacidades').insert({
        empresa_id: getEmpresaId(), empleado_id: e.id, tipo: inc.tipo, desde: inc.desde, hasta: inc.hasta, prorroga_de: null,
        entidad: inc.entidad.trim() || null, numero: inc.numero.trim() || null, soporte_url, registrado_por: usuario.nombre,
      })
      if (e1) throw new Error(e1.message)
      setAbierto(null); onCambio()
    } catch (x) { setError('No se pudo guardar: ' + x.message) }
    setGuardando(false)
  }

  const conSaldo = primas.filter(x => x.saldo && x.saldo.saldo > 0)
  const incluida = conSaldo.some(x => Number(primaValores?.[x.key] || 0) > 0)

  return (
    <div className="flex flex-col gap-2 mb-3">
      <div className="flex flex-wrap gap-2 items-center">
        <span className="text-[12px] font-extrabold uppercase tracking-wider" style={{ color: C.gris }}>Agregar a esta nómina</span>
        {[['novedad', 'Novedad'], ['incapacidad', 'Incapacidad'], ['prima', incluida ? 'Prima incluida' : 'Prima']].map(([k, t]) => (
          <button key={k} type="button" onClick={() => abrir(k)} aria-pressed={abierto === k} className="rounded-full px-3 min-h-[34px] text-[13px] font-bold"
            style={abierto === k ? { background: C.tinta, color: '#fff' } : { background: '#fff', color: C.tinta, boxShadow: `inset 0 0 0 1.5px ${C.linea}` }}>{t}</button>
        ))}
      </div>

      {abierto === 'novedad' && (
        <div className="flex flex-col gap-2 rounded-xl p-3 bg-white">
          <Segmento etiqueta="Tipo de novedad" opciones={[['bonificacion', 'Bonificación'], ['descuento', 'Descuento'], ['horas', 'Horas extra o recargo']]} valor={nov.tipo} onCambio={v => setNov({ ...nov, tipo: v })} />
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }}>
            {nov.tipo === 'horas' ? (<>
              <Campo etiqueta="Clase">
                <select value={nov.clase} onChange={x => setNov({ ...nov, clase: x.target.value })} className={campo} style={campoEstilo}>
                  {Object.entries(CLASES_HORA).map(([k, c]) => <option key={k} value={k}>{c.nombre} ({c.extra ? '+' : ''}{p.recargos[k]}%)</option>)}
                </select>
              </Campo>
              <Campo etiqueta="Horas"><input inputMode="decimal" value={nov.horas} onChange={x => setNov({ ...nov, horas: x.target.value.replace(/[^\d.,]/g, '') })} className={campo} style={campoEstilo} /></Campo>
            </>) : (<>
              <Campo etiqueta="Concepto"><input value={nov.concepto} onChange={x => setNov({ ...nov, concepto: x.target.value })} className={campo} style={campoEstilo} /></Campo>
              <Campo etiqueta="Valor"><InputDinero value={nov.valor} onChange={x => setNov({ ...nov, valor: x.target.value })} placeholder="$" className={campo} style={campoEstilo} /></Campo>
            </>)}
          </div>
          {nov.tipo === 'horas' && valorCalc ? <span className="text-sm">Valor a pagar: <b>{$(valorCalc)}</b></span> : null}
          {nov.tipo === 'bonificacion' && (
            <label className="flex gap-2 items-center text-sm cursor-pointer w-max">
              <input type="checkbox" checked={nov.salarial} onChange={x => setNov({ ...nov, salarial: x.target.checked })} className="w-[18px] h-[18px]" style={{ accentColor: C.tinta }} />
              Bonificación salarial (suma a la base de salud y pensión)
            </label>
          )}
          <div className="flex justify-end"><Boton tono="rojo" onClick={guardarNovedad} disabled={guardando}>{guardando ? 'Registrando…' : 'Registrar novedad'}</Boton></div>
        </div>
      )}

      {abierto === 'incapacidad' && (
        <div className="flex flex-col gap-2 rounded-xl p-3 bg-white">
          <Campo etiqueta="Tipo">
            <select value={inc.tipo} onChange={x => setInc({ ...inc, tipo: x.target.value })} className={campo} style={campoEstilo}>
              {Object.entries(TIPOS_INCAPACIDAD).map(([k, t]) => <option key={k} value={k}>{t.nombre}</option>)}
            </select>
          </Campo>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }}>
            <Campo etiqueta="Desde"><CampoFecha value={inc.desde} onChange={x => setInc({ ...inc, desde: x.target.value })} className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Hasta"><CampoFecha value={inc.hasta} onChange={x => setInc({ ...inc, hasta: x.target.value })} className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Entidad (EPS o ARL)"><input value={inc.entidad} onChange={x => setInc({ ...inc, entidad: x.target.value })} className={campo} style={campoEstilo} /></Campo>
            <Campo etiqueta="Número"><input value={inc.numero} onChange={x => setInc({ ...inc, numero: x.target.value })} className={campo} style={campoEstilo} /></Campo>
          </div>
          <Campo etiqueta="Soporte (foto, opcional)"><input type="file" accept="image/*,application/pdf" onChange={x => setInc({ ...inc, foto: x.target.files?.[0] || null })} className="text-sm" /></Campo>
          <div className="flex justify-end"><Boton tono="rojo" onClick={guardarIncapacidad} disabled={guardando}>{guardando ? 'Guardando…' : 'Registrar incapacidad'}</Boton></div>
        </div>
      )}

      {abierto === 'prima' && (
        <div className="flex flex-col gap-2 rounded-xl p-3 bg-white">
          {conSaldo.length === 0 ? <span className="text-sm" style={{ color: C.gris }}>No tiene prima pendiente.</span> : conSaldo.map(x => (
            <div key={x.key} className="grid gap-2 items-end" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }}>
              <div className="flex flex-col gap-0.5 text-sm min-w-0">
                <b>Prima {x.etiqueta}</b>
                <span style={{ color: C.gris }}>{x.saldo.dias} días · base {$(x.saldo.base)} · total {$(x.saldo.total)}{x.saldo.abonado ? ` · abonado ${$(x.saldo.abonado)}` : ''}</span>
                <span>Debe <b>{$(x.saldo.saldo)}</b></span>
              </div>
              <Campo etiqueta="Pagar en esta nómina"><InputDinero value={primaValores?.[x.key] ?? ''} placeholder="$0" onChange={ev => setPrimaValor(x.key, ev.target.value)} className={campo} style={campoEstilo} /></Campo>
              <div className="flex gap-2">
                <Boton onClick={() => setPrimaValor(x.key, String(x.saldo.saldo))}>Todo</Boton>
                <Boton onClick={() => setPrimaValor(x.key, '')}>Quitar</Boton>
              </div>
            </div>
          ))}
          <span className="text-[12.5px]" style={{ color: C.gris }}>Queda como abono en Primas al pagar la nómina. No suma a salud ni pensión.</span>
        </div>
      )}
      {error && <b className="text-[13px]" style={{ color: C.rojo }}>{error}</b>}
    </div>
  )
}
