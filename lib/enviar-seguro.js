// Envío de una operación completa a la base (rpc). Si se cae la señal, se
// repite solo hasta 3 veces. Usar únicamente con funciones que no duplican al
// repetirse (registrar_compra, corregir_compra).
const esCorte = (error) => !!error && !error.code && /fetch|load failed|network|conexi|timed? ?out|abort/i.test(error.message || '')

export async function enviarSeguro(enviar, { pausas = [1500, 4000] } = {}) {
  let r = null
  for (let i = 0; i <= pausas.length; i++) {
    try { r = await enviar() } catch (e) { r = { data: null, error: e } }
    if (!esCorte(r.error)) return { ...r, corte: false, repetido: i > 0 }
    if (i < pausas.length) await new Promise(ok => setTimeout(ok, pausas[i]))
  }
  return { ...r, corte: true, repetido: true }
}
