'use client'
import InputDinero from './InputDinero'
import { C, $, campo, campoEstilo } from '@/app/(app)/gastos/ui'
import { repartir, partesNuevas } from '@/lib/cuentas-varias'

// De qué cuenta sale un pago, con la opción de repartirlo entre varias. Con
// `entra`, a qué cuenta llega la plata recibida.
//   partes, onPartes   estado de lib/cuentas-varias.js (partesNuevas)
//   total              valor del pago
//   fija               la primera cuenta no se cambia (hoja de una cuenta en Caja)
//   vacio              texto cuando no se ha escogido cuenta
//   extras             otras opciones que solo valen con una cuenta: [{ id, nombre }]
export default function CuentasPago({ cuentas = [], partes, onPartes, total, fija = false, vacio = 'Escoger cuenta', extras = [], entra = false, etiqueta = entra ? 'Entra a la cuenta' : 'Sale de la cuenta', disabled = false }) {
  const varias = partes.length > 1
  const { valores, falta } = repartir(partes, total)
  const cambiar = (i, campos) => onPartes(partes.map((x, j) => j === i ? { ...x, ...campos } : x))
  const quitar = (i) => {
    const quedan = partes.filter((_, j) => j !== i)
    onPartes(quedan.length === 1 ? partesNuevas(quedan[0].cuentaId) : quedan)
  }
  const conExtra = extras.some(x => x.id === partes[0].cuentaId)
  const agregar = !disabled && !conExtra && partes.length < cuentas.length && (
    <button type="button" onClick={() => onPartes([...partes, { cuentaId: '', valor: '', manual: false }])}
      className="self-start min-h-[36px] text-[13.5px] font-bold underline underline-offset-2" style={{ color: C.tinta }}>Otra cuenta</button>
  )
  if (fija && !varias) return agregar || null

  return (
    <div className="flex flex-col gap-1 min-w-0 w-full max-w-[640px] @container" role="group" aria-label={etiqueta}>
      <span className="text-[13px] font-bold" style={{ color: C.gris }}>{varias ? (entra ? 'Entra a estas cuentas' : 'Sale de estas cuentas') : etiqueta}</span>
      <div className="flex flex-col gap-3 @min-[430px]:gap-2">
        {partes.map((x, i) => (
          <div key={i} className={varias ? 'grid gap-1.5 items-center grid-cols-[minmax(0,1fr)_40px] @min-[430px]:grid-cols-[minmax(0,1fr)_150px_40px]' : ''}>
            {fija && i === 0
              ? <span className="text-[15px] font-semibold leading-tight break-words px-3.5 col-span-2 @min-[430px]:col-span-1">{cuentas.find(c => c.id === x.cuentaId)?.nombre || 'Esta cuenta'}</span>
              : (
                <select value={x.cuentaId} disabled={disabled} onChange={e => cambiar(i, { cuentaId: e.target.value })} aria-label={varias ? `Cuenta ${i + 1}` : etiqueta} className={campo} style={campoEstilo}>
                  <option value="">{varias ? 'Escoger cuenta' : vacio}</option>
                  {cuentas.filter(c => c.id === x.cuentaId || !partes.some(p => p.cuentaId === c.id)).map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                  {!varias && extras.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
              )}
            {varias && !(fija && i === 0) && (
              <button type="button" disabled={disabled} aria-label="Quitar esta cuenta" onClick={() => quitar(i)} className="h-11 w-10 rounded-lg text-[20px] font-bold @min-[430px]:order-last" style={{ color: C.gris }}>×</button>
            )}
            {varias && (
              <InputDinero value={valores[i]} disabled={disabled} placeholder="$" aria-label={`Valor que ${entra ? 'entra a' : 'sale de'} la cuenta ${i + 1}`} className={campo + ' tabular-nums col-span-2 @min-[430px]:col-span-1'} style={campoEstilo}
                onChange={e => cambiar(i, { valor: e.target.value, manual: true })}
                onBlur={() => { if (x.manual && !x.valor) cambiar(i, { manual: false }) }} />
            )}
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-x-3 flex-wrap items-center">
        {agregar || <span />}
        {varias && Math.abs(falta) > 0.5 && <b className="text-[13.5px] whitespace-nowrap" style={{ color: C.rojo }} role="status">{falta > 0 ? `Falta por repartir ${$(falta)}` : `Sobran ${$(-falta)}`}</b>}
      </div>
    </div>
  )
}
