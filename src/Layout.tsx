import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as PE } from 'react'

// Własny układ dashboardu, zapamiętany w tej przeglądarce.
// Duży ekran: miejsca [lewa, środek góra, środek dół, prawa]; laptop: [lewa, środek, prawa], gdzie „side” to BOARD i składy na przełączniku.
type Kind = 'big' | 'lap'
type Lay = { order: string[]; L: number; R: number; B: number } // 0 = szerokość albo wysokość domyślna
const DEF: Record<Kind, Lay> = {
  big: { order: ['chat', 'draft', 'roster', 'board'], L: 0, R: 0, B: 0 },
  lap: { order: ['chat', 'draft', 'side'], L: 0, R: 0, B: 0 },
}
const NAME: Record<string, string> = { chat: 'CZAT', draft: 'DRAFT', roster: 'SKŁADY', board: 'BOARD', side: 'BOARD / SKŁADY' }
const BIG = '(min-width:1700px) and (min-height:860px)'
const KEY = 'czat.uklad'
const read = (k: Kind): Lay => {
  try {
    const x = JSON.parse(localStorage.getItem(KEY + '.' + k) || 'null'), d = DEF[k], n = (v: unknown) => typeof v === 'number' && v > 0 && v < 5000 ? v : 0
    if (x && Array.isArray(x.order) && [...x.order].sort().join() === [...d.order].sort().join()) return { order: x.order, L: n(x.L), R: n(x.R), B: n(x.B) }
  } catch { /* zły zapis = układ domyślny */ }
  return DEF[k]
}

export function useLayout() {
  const [kind, setKind] = useState<Kind>(() => matchMedia(BIG).matches ? 'big' : 'lap')
  const [lays, setLays] = useState(() => ({ big: read('big'), lap: read('lap') }))
  useEffect(() => { const m = matchMedia(BIG), f = () => setKind(m.matches ? 'big' : 'lap'); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  const lay = lays[kind]
  const set = (l: Lay, save = true) => { setLays(x => ({ ...x, [kind]: l })); if (save) try { localStorage.setItem(KEY + '.' + kind, JSON.stringify(l)) } catch { /* bez zapisu */ } }
  const reset = () => { try { localStorage.removeItem(KEY + '.' + kind) } catch { /* */ } setLays(x => ({ ...x, [kind]: DEF[kind] })) }
  // zamiana dwóch miejsc; lewa z prawą zamieniają się razem z szerokością
  const swap = (a: string, b: string) => {
    const o = lay.order.slice(), i = o.indexOf(a), j = o.indexOf(b), z = o.length - 1; if (i < 0 || j < 0 || i === j) return
    o[i] = b; o[j] = a
    const w = wide(), ends = Math.min(i, j) === 0 && Math.max(i, j) === z
    set({ ...lay, order: o, ...(ends ? { L: lay.R || w.R, R: lay.L || w.L } : {}) })
  }
  const cell = (i: number) => kind === 'big' ? [[1, '2/4'], [2, '2/3'], [2, '3/4'], [3, '2/4']][i] : [i + 1, '2/4']
  const style: Record<string, string> = {}
  lay.order.forEach((p, i) => { const [c, r] = cell(i); style[`--${p}-c`] = String(c); style[`--${p}-r`] = String(r) })
  if (lay.L) style['--L'] = `min(${lay.L}px,45vw)`
  if (lay.R) style['--R'] = `min(${lay.R}px,45vw)`
  const bottom = kind === 'big' ? lay.order[2] : ''
  // składy na dole same dobierają wysokość; inne okna dostają 40%
  style['--B'] = lay.B ? `min(${lay.B}px,70vh)` : bottom === 'roster' ? 'fit-content(46vh)' : '40vh'
  return { kind, lay, set, swap, reset, style: style as CSSProperties, cls: bottom === 'roster' && !lay.B ? ' fitb' : '' }
}
// szerokości, które kolumny mają teraz naprawdę (domyślne zależą od ekranu)
const wide = () => {
  const c = getComputedStyle(document.querySelector('.app.dash')!).gridTemplateColumns.split(' ').map(parseFloat)
  return { L: Math.round(c[0]) || 360, R: Math.round(c[2]) || 400 }
}

// niewidoczne uchwyty na krawędziach: przeciągnięcie zmienia rozmiar, dwuklik wraca do domyślnego
export function Splitters({ l }: { l: ReturnType<typeof useLayout> }) {
  const drag = (k: 'L' | 'R' | 'B') => (e: PE<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault(); const el = e.currentTarget, app = el.parentElement!.getBoundingClientRect(), w = wide()
    el.setPointerCapture(e.pointerId); el.classList.add('on')
    const start = l.lay; let last = start, moved = false; const x0 = e.clientX, y0 = e.clientY
    const L = start.L || w.L, R = start.R || w.R
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 3) return
      moved = true
      const lim = (v: number, a: number, b: number) => Math.round(Math.max(a, Math.min(b, v)))
      last = k === 'L' ? { ...start, L: lim(ev.clientX - app.left, 280, app.width - R - 380) }
        : k === 'R' ? { ...start, R: lim(app.right - ev.clientX, 280, app.width - L - 380) }
        : { ...start, B: lim(app.bottom - ev.clientY, 120, app.height - 52 - 220) }
      l.set(last, false)
    }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.classList.remove('on'); if (moved) l.set(last) }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  const def = (k: 'L' | 'R' | 'B') => () => l.set({ ...l.lay, [k]: 0 })
  return <>
    <div className="split sl" onPointerDown={drag('L')} onDoubleClick={def('L')} />
    <div className="split sr" onPointerDown={drag('R')} onDoubleClick={def('R')} />
    {l.kind === 'big' && <div className="split sb" onPointerDown={drag('B')} onDoubleClick={def('B')} />}
  </>
}

// tryb układania: okna przeciąga się na siebie i zamieniają się miejscami
export function Arrange({ l, onDone }: { l: ReturnType<typeof useLayout>; onDone: () => void }) {
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [off, setOff] = useState([0, 0])
  const st = useRef<{ p: string; x: number; y: number } | null>(null)
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone() }; addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])
  const at = (x: number, y: number) => (document.elementsFromPoint(x, y).find(e => e instanceof HTMLElement && e.dataset.win && e.dataset.win !== st.current?.p) as HTMLElement | undefined)?.dataset.win || ''
  const end = (drop: boolean, e: PE) => { if (drop && st.current) { const t = at(e.clientX, e.clientY); if (t) l.swap(st.current.p, t) } st.current = null; setFrom(''); setTo(''); setOff([0, 0]) }
  return <>
    <div className="arrbar"><span>Przeciągnij okno na inne, żeby zamienić je miejscami</span><button className="ghost" onClick={l.reset}>Domyślny układ</button><button onClick={onDone}>Gotowe</button></div>
    {l.lay.order.map(p => <div key={p} data-win={p} className={'win' + (from === p ? ' from' : '') + (to === p ? ' to' : '')}
      style={{ gridColumn: `var(--${p}-c)`, gridRow: `var(--${p}-r)`, transform: from === p ? `translate(${off[0]}px,${off[1]}px)` : undefined }}
      onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); st.current = { p, x: e.clientX, y: e.clientY }; setFrom(p) }}
      onPointerMove={e => { if (!st.current) return; setOff([e.clientX - st.current.x, e.clientY - st.current.y]); setTo(at(e.clientX, e.clientY)) }}
      onPointerUp={e => end(true, e)} onPointerCancel={e => end(false, e)}>{NAME[p]}</div>)}
  </>
}
