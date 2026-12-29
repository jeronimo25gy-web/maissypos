// Quincenas del calendario (1 al 15 y 16 a fin de mes), como se descuentan en
// la nómina. Clave: 'AAAA-MM-1' o 'AAAA-MM-2'.
export const quincenaDe = (f) => `${f.slice(0, 7)}-${Number(f.slice(8, 10)) <= 15 ? 1 : 2}`
export const finDe = (q) => { const [y, m, n] = q.split('-').map(Number); return `${y}-${String(m).padStart(2, '0')}-${n === 1 ? '15' : new Date(y, m, 0).getDate()}` }
export const nombreQuincena = (q) => { const fin = finDe(q), n = q.endsWith('-1') ? 1 : 16; return `${n} al ${Number(fin.slice(8))} de ${new Date(fin + 'T12:00:00').toLocaleDateString('es-CO', { month: 'long' })}` }
// Último día de la quincena que ya terminó.
export const finUltimaCerrada = (hoy) => { const [y, m, d] = hoy.split('-').map(Number); if (d > 15) return `${hoy.slice(0, 7)}-15`; const f = new Date(y, m - 1, 0); return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${f.getDate()}` }
