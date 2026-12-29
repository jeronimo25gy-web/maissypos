// Envio de avisos al celular (Web Push) sin librerias: cifrado del mensaje
// (RFC 8291, aes128gcm) y firma del servidor (VAPID, RFC 8292), con WebCrypto.
const te = new TextEncoder()
export const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const deB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const unir = (...p) => { const r = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { r.set(x, i); i += x.length } return r }

const hkdf = async (salt, ikm, info, largo) => {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, largo * 8))
}

// `fijo` ({ par, salt }) solo lo usa la prueba con el ejemplo del estandar.
export async function cifrar(texto, p256dh, auth, fijo) {
  const destino = deB64(p256dh)
  const par = fijo?.par || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publica = new Uint8Array(await crypto.subtle.exportKey('raw', par.publicKey))
  const claveDestino = await crypto.subtle.importKey('raw', destino, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const secreto = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: claveDestino }, par.privateKey, 256))
  const salt = fijo?.salt || crypto.getRandomValues(new Uint8Array(16))
  const ikm = await hkdf(deB64(auth), secreto, unir(te.encode('WebPush: info\0'), destino, publica), 32)
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const cuerpo = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, unir(te.encode(texto), new Uint8Array([2]))))
  return unir(salt, new Uint8Array([0, 0, 16, 0, publica.length]), publica, cuerpo)
}

export async function generarClaves() {
  const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return {
    publica: b64(await crypto.subtle.exportKey('raw', par.publicKey)),
    privada: await crypto.subtle.exportKey('jwk', par.privateKey),
  }
}

export async function firmar(endpoint, claves, contacto) {
  const parte = (o) => b64(te.encode(JSON.stringify(o)))
  const base = parte({ typ: 'JWT', alg: 'ES256' }) + '.' + parte({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto })
  const k = await crypto.subtle.importKey('jwk', claves.privada, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const firma = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, te.encode(base))
  return `vapid t=${base}.${b64(firma)}, k=${claves.publica}`
}

// Solo los servicios de avisos de Apple, Google, Mozilla y Microsoft: el
// servidor nunca llama a otra direccion.
export const direccionValida = (u) => {
  try {
    const { protocol, hostname, port } = new URL(u)
    return protocol === 'https:' && !port && (hostname === 'fcm.googleapis.com' || /\.(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(hostname))
  } catch { return false }
}

export async function enviar(d, mensaje, claves, contacto) {
  if (!direccionValida(d.endpoint)) return { id: d.id, estado: 0, error: 'direccion no permitida' }
  try {
    const r = await fetch(d.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { TTL: '43200', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: await firmar(d.endpoint, claves, contacto) },
      body: await cifrar(JSON.stringify(mensaje), d.p256dh, d.auth),
    })
    return { id: d.id, estado: r.status, error: r.ok ? null : (await r.text().catch(() => '')).slice(0, 200) }
  } catch (e) { return { id: d.id, estado: 0, error: String(e?.message || e).slice(0, 200) } }
}
