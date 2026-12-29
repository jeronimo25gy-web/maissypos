import { nombreQuincena } from './quincenas'

// Reporte para mandarle a la otra empresa: cuánto se le descuenta a cada
// empleado en la nómina, cada compra y el neto entre las dos. Sirve en los dos
// sentidos; `cuentas` = una o varias quincenas (ver Cartera, Entre empresas).
const $ = (n) => (n < 0 ? '−$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO')
const dia = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }).replace('.', '').replace(' de ', ' ').replace(' ', '\u00a0')
const leer = (c) => { const m = (c || '').match(/^(.+?) compró (.+) x([\d.,]+) en .+ \((CV-\d+)\)/); return m ? { quien: m[1], producto: m[2], cantidad: Number(m[3]), factura: m[4].replace(/-0+/, '\u2011') } : null }
const inicio = (q) => nombreQuincena(q).replace(/ al \d+/, '')
const suma = (l) => l.reduce((s, d) => s + Number(d.valor), 0)

export function reporteEntreEmpresas(cuentas, { yo, nombre }) {
  const varias = cuentas.length > 1
  const otra = cuentas[0].otra
  const lista = cuentas.filter(c => c.otra === otra).flatMap(c => c.items.map(d => ({ ...d, q: c.q, ...leer(d.concepto) }))).sort((a, b) => a.fecha.localeCompare(b.fecha))
  const lados = [[otra, yo], [yo, otra]].map(([debe, cobra]) => ({ debe, cobra, l: lista.filter(d => d.deudora_id === debe) })).filter(x => x.l.length)
  const neto = suma(lista.filter(d => d.acreedora_id === yo)) - suma(lista.filter(d => d.deudora_id === yo))
  const secciones = [{
    kpis: [
      ...lados.map(x => ({ rotulo: `${nombre(x.debe)} le debe a ${nombre(x.cobra)}`, valor: $(suma(x.l)), valorNumero: suma(x.l) })),
      ...(lados.length > 1 ? [{ rotulo: 'Neto', valor: $(Math.abs(neto)), valorNumero: Math.abs(neto), nota: `Lo debe ${nombre(neto >= 0 ? otra : yo)}` }] : []),
    ],
  }]
  lados.forEach(({ debe, cobra, l }) => {
    const compras = l.filter(d => d.quien), otros = l.filter(d => !d.quien)
    if (compras.length) {
      const porPersona = Object.values(compras.reduce((m, d) => {
        const k = d.quien + (varias ? '|' + d.q : ''), x = (m[k] = m[k] || { quien: d.quien, q: d.q, n: 0, v: 0 })
        x.n += 1; x.v += Number(d.valor); return m
      }, {})).sort((a, b) => a.quien.localeCompare(b.quien) || a.q.localeCompare(b.q))
      secciones.push({
        titulo: `Descuento en nómina ${nombre(debe)}`,
        tabla: {
          columnas: [{ titulo: 'Empleado' }, ...(varias ? [{ titulo: 'Quincena' }] : []), { titulo: 'Compras', tipo: 'num' }, { titulo: 'Valor a descontar', tipo: 'pesos' }],
          filas: porPersona.map(x => [x.quien, ...(varias ? [nombreQuincena(x.q)] : []), x.n, x.v]),
          total: ['Total', ...(varias ? [''] : []), compras.length, suma(compras)],
        },
      }, {
        titulo: `Compras en ${nombre(cobra)}`,
        tabla: {
          columnas: [{ titulo: 'Empleado' }, { titulo: 'Fecha' }, { titulo: 'Producto' }, { titulo: 'Cantidad', tipo: 'num' }, { titulo: 'Factura' }, { titulo: 'Valor', tipo: 'pesos' }],
          filas: [...compras].sort((a, b) => a.quien.localeCompare(b.quien) || a.fecha.localeCompare(b.fecha)).map(d => [d.quien, dia(d.fecha), d.producto, d.cantidad, d.factura, Number(d.valor)]),
          total: ['Total', '', '', '', '', suma(compras)],
        },
      })
    }
    if (otros.length) secciones.push({
      titulo: `Otros conceptos a cargo de ${nombre(debe)}`,
      tabla: { columnas: [{ titulo: 'Fecha' }, { titulo: 'Concepto' }, { titulo: 'Valor', tipo: 'pesos' }], filas: otros.map(d => [dia(d.fecha), d.concepto, Number(d.valor)]), total: ['Total', '', suma(otros)] },
    })
  })
  const anio = lista[0].fecha.slice(0, 4)
  return {
    titulo: 'Cuenta entre empresas', empresa: `${nombre(yo)} y ${nombre(otra)}`,
    periodo: varias ? `${inicio(cuentas[0].q)} al ${nombreQuincena(cuentas[cuentas.length - 1].q).replace(/^\d+ al /, '')} de ${anio}` : `${nombreQuincena(cuentas[0].q)} de ${anio}`,
    secciones,
  }
}
