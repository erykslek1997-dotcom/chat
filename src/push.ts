import { useEffect, useState } from 'react'
import { sb } from './supabase'
import { ui } from './ui'
import { DEMO } from './demo'

// powiadomienie na telefon, gdy przychodzi kolej na pick
const can = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const reg = () => navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').then(() => navigator.serviceWorker.ready)
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))

export function usePush(team: number, openDraft: () => void) {
  const [on, setOn] = useState(false), [busy, setBusy] = useState(false)
  useEffect(() => {
    if (DEMO || team <= 0 || !can()) return
    // po ponownym zalogowaniu baza musi wiedzieć, że to dalej ten telefon
    navigator.serviceWorker.getRegistration().then(async r => {
      const s = Notification.permission === 'granted' ? await r?.pushManager.getSubscription() : null
      if (s) { const { error } = await sb.rpc('push_on', { p_endpoint: s.endpoint }); setOn(!error) }
    }).catch(() => {})
    const f = (e: MessageEvent) => { if (e.data === 'draft') openDraft() }
    navigator.serviceWorker.addEventListener('message', f)
    return () => navigator.serviceWorker.removeEventListener('message', f)
  }, [])
  const toggle = async () => {
    if (busy) return
    if (DEMO) return ui.alert('W wersji demo ta funkcja jest wyłączona.')
    if (!can()) return ui.alert(/iPhone|iPad/.test(navigator.userAgent) ? 'Na iPhonie działa to tylko z ikony: najpierw „Zainstaluj aplikację” w menu, potem włącz to w niej (iOS 16.4 lub nowszy).' : 'Ta przeglądarka nie obsługuje powiadomień. Otwórz stronę w Chrome.')
    setBusy(true)
    try {
      if (on) {
        const s = await (await reg()).pushManager.getSubscription()
        if (s) { await sb.rpc('push_off', { p_endpoint: s.endpoint }); await s.unsubscribe() }
        setOn(false)
      } else {
        if (await Notification.requestPermission() !== 'granted') { ui.alert('Powiadomienia są zablokowane. Odblokuj je w ustawieniach telefonu albo przeglądarki.'); return }
        const r = await reg(), k = await sb.rpc('push_pub'); if (k.error || !k.data) throw new Error(k.error?.message || 'brak klucza')
        await (await r.pushManager.getSubscription())?.unsubscribe()
        const s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(k.data as string) })
        const { error } = await sb.rpc('push_on', { p_endpoint: s.endpoint }); if (error) { await s.unsubscribe(); throw new Error(error.message) }
        setOn(true); r.showNotification('Czat', { body: 'Powiadomienia włączone', icon: import.meta.env.BASE_URL + 'icons/192.png', tag: 'pick' })
      }
    } catch (e) { ui.alert('Nie udało się: ' + (e as Error).message) } finally { setBusy(false) }
  }
  return { on, busy, toggle }
}
