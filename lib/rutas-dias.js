import { festivo } from './festivos'

// ¿La ruta sale este día? Según sus días de operación ("Lunes a Viernes",
// "Lunes, Martes y Viernes"...). Sin días anotados sale de lunes a sábado.
// Lo usan Despacho y el aviso de rutas sin despachar, para que coincidan.
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']

export function rutaSaleEseDia(ruta, diaSemana) {
  const t = (ruta?.dias_operacion || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  if (!t) return diaSemana !== 0
  const idx = (n) => DIAS.findIndex(d => n.includes(d))
  const rango = t.match(/(\w+)\s+a\s+(\w+)/)
  if (rango) { const a = idx(rango[1]), b = idx(rango[2]); return a >= 0 && b >= 0 && diaSemana >= a && diaSemana <= b }
  return t.split(/[,y]/).some(x => idx(x.trim()) === diaSemana)
}

// Días en que la empresa opera: lunes a sábado sin festivos. Con esto se miden
// el avance de las metas, el promedio por día y las comparaciones, para que un
// domingo o un festivo no cuente como un día sin ventas.
const suma = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
export const esDiaDeOperacion = (f) => new Date(f + 'T12:00:00').getDay() !== 0 && !festivo(f)
export function diasDeOperacion(desde, hasta, ruta = null) {
  let n = 0
  for (let f = desde; f <= hasta; f = suma(f, 1)) if (esDiaDeOperacion(f) && (!ruta || rutaSaleEseDia(ruta, new Date(f + 'T12:00:00').getDay()))) n++
  return n
}
// El último día de operación antes de la fecha.
export function operacionAnterior(f) { let x = suma(f, -1); while (!esDiaDeOperacion(x)) x = suma(x, -1); return x }
// Avance del mes en días de operación (0 a 100).
export function ritmoDelMes(mes, hoy, ruta = null) {
  const [y, m] = mes.split('-').map(Number)
  const desde = `${mes}-01`, hasta = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
  if (hoy < desde) return 0
  if (hoy >= hasta) return 100
  const total = diasDeOperacion(desde, hasta, ruta)
  return total ? diasDeOperacion(desde, hoy, ruta) / total * 100 : 0
}
