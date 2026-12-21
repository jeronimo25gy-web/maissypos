import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// Estado de la conexión con WhatsApp (Meta Cloud API) para Auditoría › Alertas.
// Solo Gerencia. Solo consulta: no envía mensajes ni muestra el token.
const G = 'https://graph.facebook.com/v21.0'

export async function GET(request) {
  const token = (request.headers.get('authorization') || '').replace('Bearer ', '')
  if (!token) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  // Supabase valida la sesión; la marca de Gerencia viaja en el token ya validado.
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: { user } } = await sb.auth.getUser(token)
  if (!user) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  let claims = {}
  try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) } catch { /* token sin datos */ }
  if (claims.sub !== user.id || claims.app_metadata?.gerencia !== true) return NextResponse.json({ error: 'Solo Gerencia' }, { status: 403 })
  // La línea de WhatsApp es de Maissy Group: la Gerencia de otro cliente no la ve.
  const dueno = process.env.WHATSAPP_CLIENTE_ID || 'b2f90bf8-5554-44d1-843f-293a6bd574da'
  if (claims.app_metadata?.cliente_id !== dueno) return NextResponse.json({ error: 'Sin acceso' }, { status: 403 })

  const tk = process.env.WHATSAPP_ACCESS_TOKEN, telId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const destinos = (process.env.WHATSAPP_ALERTA_DESTINO || '').split(',').map(d => d.trim()).filter(Boolean)
  const out = {
    configurado: !!(tk && telId), destinos: destinos.map(d => '···' + d.slice(-4)),
    token: null, cuentas: [], numero: null, plantillas: [], errorNumero: null,
  }
  if (!tk) return NextResponse.json(out)
  const get = (url) => fetch(url, { headers: { Authorization: `Bearer ${tk}` }, cache: 'no-store' }).then(r => r.json()).catch(e => ({ error: { message: e.message } }))

  const dbg = (await get(`${G}/debug_token?input_token=${encodeURIComponent(tk)}`))?.data || {}
  out.token = { valido: !!dbg.is_valid, tipo: dbg.type || null, vence: dbg.expires_at ? (dbg.expires_at === 0 ? null : new Date(dbg.expires_at * 1000).toISOString()) : null, permisos: dbg.scopes || [] }
  const wabas = [...new Set((dbg.granular_scopes || []).flatMap(g => g.target_ids || []))]
  for (const w of wabas) {
    const info = await get(`${G}/${w}?fields=name`)
    const tels = await get(`${G}/${w}/phone_numbers?fields=id,display_phone_number,verified_name,name_status,quality_rating,code_verification_status`)
    const pls = await get(`${G}/${w}/message_templates?fields=name,status,category,language&limit=50`)
    out.cuentas.push({ id: w, nombre: info?.name || null, numeros: tels?.data || [] })
    out.plantillas.push(...(pls?.data || []).map(p => ({ nombre: p.name, estado: p.status, categoria: p.category, idioma: p.language })))
  }
  if (telId) {
    const n = await get(`${G}/${telId}?fields=display_phone_number,verified_name,name_status,quality_rating`)
    if (n?.error) out.errorNumero = n.error.message
    else out.numero = n
  }
  return NextResponse.json(out)
}
