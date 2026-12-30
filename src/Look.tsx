import { useState, type CSSProperties } from 'react'

// Wygląd: wielkość liter i czcionka osobno dla każdego okna, zapamiętane na tym urządzeniu
const WIN = [['chat', 'Czat'], ['draft', 'Draft'], ['roster', 'Składy'], ['board', 'BOARD']] as const
const FONTS: [string, string][] = [
  ['', 'Domyślna'], ['system-ui,sans-serif', 'Systemowa'], ["'Public Sans',sans-serif", 'Public Sans'],
  ["'IBM Plex Sans Condensed',sans-serif", 'Plex Condensed'], ["'IBM Plex Mono',monospace", 'Plex Mono'],
]
type One = { z: number; f: number } // z = wielkość w %, f = numer czcionki
const KEY = 'czat.wyglad'

export function useLook() {
  const [all, setAll] = useState<Record<string, One>>(() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {} } catch { return {} } })
  const save = (x: Record<string, One>) => { setAll(x); try { localStorage.setItem(KEY, JSON.stringify(x)) } catch { /* bez zapisu */ } }
  const get = (w: string): One => ({ z: Math.min(150, Math.max(70, +all[w]?.z || 100)), f: FONTS[all[w]?.f] ? all[w].f : 0 })
  const style: Record<string, string> = {}; let cls = ''
  for (const [w] of WIN) {
    const { z, f } = get(w)
    if (z !== 100) style[`--z-${w}`] = String(z / 100)
    if (f) { style[`--f-${w}`] = FONTS[f][0]; cls += ' f-' + w }
  }
  return { get, set: (w: string, x: Partial<One>) => save({ ...all, [w]: { ...get(w), ...x } }), reset: () => save({}), style: style as CSSProperties, cls }
}

export function Look({ l }: { l: ReturnType<typeof useLook> }) {
  return <div className="look">
    {WIN.map(([w, name]) => { const { z, f } = l.get(w); return <div key={w}>
      <b>{name}</b>
      <button className="ghost" aria-label={name + ': mniejsze litery'} disabled={z <= 70} onClick={() => l.set(w, { z: z - 10 })}>A−</button>
      <span>{z}%</span>
      <button className="ghost" aria-label={name + ': większe litery'} disabled={z >= 150} onClick={() => l.set(w, { z: z + 10 })}>A+</button>
      <select aria-label={name + ': czcionka'} value={f} onChange={e => l.set(w, { f: +e.target.value })}>{FONTS.map(([v, t], i) => <option key={i} value={i} style={{ fontFamily: v || undefined }}>{t}</option>)}</select>
    </div> })}
    <button className="ghost" onClick={l.reset}>Przywróć domyślny wygląd</button>
  </div>
}
