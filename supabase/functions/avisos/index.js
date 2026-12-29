// Manda los avisos al celular. La base de datos la llama (0192) con un secreto
// que solo conocen las dos; quien recibe cada aviso lo decide la base.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { enviar, generarClaves } from './push.js'
import { festivo } from './festivos.js'

const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const CONTACTO = 'https://maissypos.com'
const ok = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })
const igual = (a, b) => { if (!a || !b || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0 }

Deno.serve(async (req) => {
  if (req.method !== 'POST') return ok({ error: 'No permitido' }, 405)
  const { data: conf } = await db.from('avisos_config').select('secreto, clave_publica, clave_privada').maybeSingle()
  if (!igual(req.headers.get('x-avisos') || '', conf?.secreto || '')) return ok({ error: 'No autorizado' }, 401)
  const b = await req.json().catch(() => ({}))

  if (b.accion === 'preparar') {
    if (conf.clave_publica) return ok({ listo: true })
    const c = await generarClaves()
    const { error } = await db.from('avisos_config').update({ clave_publica: c.publica, clave_privada: c.privada }).is('clave_publica', null).eq('id', true)
    return error ? ok({ error: error.message }, 500) : ok({ listo: true })
  }

  if (b.accion === 'diario') {
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
    if (festivo(hoy)) return ok({ festivo: true })
    const { error } = await db.rpc('_avisos_diario')
    return error ? ok({ error: error.message }, 500) : ok({ listo: true })
  }

  if (!conf.clave_publica || !Array.isArray(b.dispositivos) || !b.dispositivos.length) return ok({ enviados: 0 })
  const { data: disp } = await db.from('avisos_dispositivos').select('id, endpoint, p256dh, auth, ocultar_valores').in('id', b.dispositivos)
  const claves = { publica: conf.clave_publica, privada: conf.clave_privada }
  const res = await Promise.all((disp || []).map(d => enviar(d, {
    titulo: b.titulo, cuerpo: d.ocultar_valores ? (b.cuerpo_corto || 'Abra MaissyPOS para ver el detalle') : b.cuerpo, url: b.url, etiqueta: b.etiqueta,
  }, claves, CONTACTO)))
  // 404 y 410: el celular ya no recibe avisos (se desinstalo o se apago el permiso).
  const fuera = res.filter(r => r.estado === 404 || r.estado === 410).map(r => r.id)
  const bien = res.filter(r => r.estado >= 200 && r.estado < 300).map(r => r.id)
  const mal = res.filter(r => !fuera.includes(r.id) && !bien.includes(r.id))
  await Promise.all([
    fuera.length && db.from('avisos_dispositivos').delete().in('id', fuera),
    bien.length && db.from('avisos_dispositivos').update({ ultimo_envio: new Date().toISOString(), ultimo_error: null }).in('id', bien),
    ...mal.map(r => db.from('avisos_dispositivos').update({ ultimo_error: `${r.estado} ${r.error || ''}`.trim() }).eq('id', r.id)),
  ])
  return ok({ enviados: bien.length, retirados: fuera.length, fallidos: mal.map(r => ({ estado: r.estado, error: r.error })) })
})
