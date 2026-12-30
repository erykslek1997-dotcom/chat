import { useState } from 'react'

// Strona jako aplikacja: Android i komputer mają własne okienko instalacji, iPhone dodaje ją z menu „Udostępnij”
type Ask = Event & { prompt: () => Promise<void> }
let ask: Ask | null = null
addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e as Ask })
addEventListener('appinstalled', () => { ask = null })
const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const isApp = matchMedia('(display-mode: standalone)').matches || !!(navigator as { standalone?: boolean }).standalone
const HIDE = 'czat.apka'

// klik „Zainstaluj”: okienko przeglądarki, a gdy go nie ma — instrukcja
export async function install(key: () => string, help: () => void) {
  if (ask) { const a = ask; ask = null; await a.prompt(); return }
  // iPhone zapisuje w ikonie bieżący adres, a apka ma osobną pamięć: adres z hasłem loguje ją od razu
  if (iOS && key()) {
    const put = () => history.replaceState(history.state, '', location.pathname + (key() ? '#t=' + key() : ''))
    put(); addEventListener('popstate', put) // zostaje po „cofnij”, znika po wylogowaniu
  }
  help()
}
export function InstallHelp({ pass }: { pass: string }) {
  return <div className="inst">
    {iOS ? <ol><li>Stuknij <b>Udostępnij</b> (kwadrat ze strzałką) na pasku przeglądarki.</li><li>Wybierz <b>Do ekranu początkowego</b>.</li><li>Stuknij <b>Dodaj</b>.</li></ol>
      : <ol><li>Otwórz menu przeglądarki (<b>⋮</b>).</li><li>Wybierz <b>Zainstaluj aplikację</b> albo <b>Dodaj do ekranu głównego</b>.</li></ol>}
    {pass && <p className="muted">Gdyby aplikacja zapytała o hasło, wpisz: <b className="mypass">{pass}</b></p>}
  </div>
}
// jednorazowy pasek na telefonie
export function InstallBar({ onInstall }: { onInstall: () => void }) {
  const [on, setOn] = useState(() => { try { return !isApp && matchMedia('(max-width:1099px)').matches && !localStorage.getItem(HIDE) } catch { return false } })
  if (!on) return null
  const off = () => { setOn(false); try { localStorage.setItem(HIDE, '1') } catch { /* bez zapisu */ } }
  return <div className="instbar"><span>Czat jako aplikacja na telefonie</span><button onClick={() => { off(); onInstall() }}>Zainstaluj</button><button className="ghost" aria-label="Zamknij" onClick={off}>✕</button></div>
}
