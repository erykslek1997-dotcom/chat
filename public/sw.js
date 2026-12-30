// Tylko powiadomienia. Strony nie zapamiętuje, więc zawsze ładuje się najnowsza wersja.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('push', e => e.waitUntil(self.registration.showNotification('Czat', { body: 'Zajrzyj do apki', icon: '/chat/icons/192.png', tag: 'pick', renotify: true })))
self.addEventListener('notificationclick', e => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    const c = l.find(x => !x.url.includes('/demo/'))
    if (!c) return self.clients.openWindow('/chat/?draft')
    c.postMessage('draft'); return c.focus()
  }))
})
