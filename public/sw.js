// Avisos de MaissyPOS en el celular. No guarda paginas ni datos: solo muestra el
// aviso que llega y abre la pantalla exacta al tocarlo.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch { /* aviso sin contenido */ }
  e.waitUntil(self.registration.showNotification(d.titulo || 'MaissyPOS', {
    body: d.cuerpo || '', icon: '/icon-192.png', tag: d.etiqueta, data: { url: d.url },
  }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const u = e.notification.data?.url
  const url = new URL(typeof u === 'string' && /^\/(?!\/)/.test(u) ? u : '/abrir', self.location.origin).href
  e.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const v = abiertas.find(c => 'navigate' in c)
    if (v) { try { await v.focus(); if (await v.navigate(url)) return } catch { /* se abre una ventana nueva */ } }
    await self.clients.openWindow(url)
  })())
})
