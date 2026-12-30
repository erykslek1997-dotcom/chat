import { useEffect, useRef, useState } from 'react'
import { useBack } from './back'

// okienka w stylu czatu zamiast alert/confirm/prompt przeglądarki
type Dlg = { kind: 'alert' | 'confirm' | 'prompt'; text: string; value?: string; done: (v: any) => void }
let push: (d: Dlg) => void = d => d.done(d.kind === 'confirm' ? false : null)
const RISKY = /usun|wyczy|wylog|cofn|nowe has|wyłącz|na pewno/i

export const ui = {
  alert: (text: string) => new Promise<void>(r => push({ kind: 'alert', text, done: () => r() })),
  confirm: (text: string) => new Promise<boolean>(r => push({ kind: 'confirm', text, done: r })),
  prompt: (text: string, value = '') => new Promise<string | null>(r => push({ kind: 'prompt', text, value, done: r })),
}

export function Dialogs() {
  const [q, setQ] = useState<Dlg[]>([])
  const [v, setV] = useState('')
  const inRef = useRef<HTMLInputElement>(null)
  useEffect(() => { push = d => setQ(x => [...x, d]); return () => { push = d => d.done(null) } }, [])
  const d = q[0]
  useBack(!!d, () => d && close(d.kind === 'confirm' ? false : null))
  useEffect(() => { if (d) { setV(d.value ?? ''); setTimeout(() => inRef.current?.select(), 30) } }, [d])
  const close = (res: any) => { q[0]?.done(res); setQ(x => x.slice(1)) }
  if (!d) return null
  const cancel = () => close(d.kind === 'confirm' ? false : null)
  const ok = () => close(d.kind === 'confirm' ? true : d.kind === 'prompt' ? v : undefined)
  return (
    <div className="veil dlgveil" onClick={cancel}>
      <form className="dlg" onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); ok() }}>
        <p>{d.text}</p>
        {d.kind === 'prompt' && <input ref={inRef} value={v} onChange={e => setV(e.target.value)} maxLength={500} />}
        <div className="dlgbtns">
          {d.kind !== 'alert' && <button type="button" className="ghost" onClick={cancel}>Anuluj</button>}
          <button autoFocus={d.kind !== 'prompt'} className={d.kind === 'confirm' && RISKY.test(d.text) ? 'danger' : ''}>OK</button>
        </div>
      </form>
    </div>
  )
}
