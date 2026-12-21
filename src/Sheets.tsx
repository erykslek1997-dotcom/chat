import { useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb } from './supabase'
import { ui } from './ui'
import Draft from './Draft'

type Sh = { id: number; name: string; pos: number; nrows: number; ncols: number }
const colName = (i: number) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26))
const fail = (e: { message: string } | null) => { if (e) ui.alert(e.message); return !e }

// zakładka Draft: na dole zakładki jak w Google Sheets — "Picki" + arkusze admina
export default function Book({ me }: { me: number }) {
  const admin = me === 0
  const [sheets, setSheets] = useState<Sh[]>([])
  const [tab, setTab] = useState<number>(() => { try { return +(localStorage.getItem('czat.sheet') || 0) } catch { return 0 } })
  const [menu, setMenu] = useState(false)
  const go = (t: number) => { setTab(t); setMenu(false); try { localStorage.setItem('czat.sheet', String(t)) } catch {} }
  const load = async () => {
    const { data } = await sb.from('sheets').select('*').order('pos')
    setSheets((data || []) as Sh[])
  }
  useEffect(() => {
    load()
    const c = sb.channel('sheets-' + Date.now()).on('postgres_changes', { event: '*', schema: 'public', table: 'sheets' }, load).subscribe()
    return () => { sb.removeChannel(c) }
  }, [])
  const cur = sheets.find(s => s.id === tab)
  useEffect(() => { if (tab && sheets.length && !cur) go(0) }, [sheets])

  const add = async () => {
    const n = await ui.prompt('Nazwa nowego arkusza:', `Arkusz ${sheets.length + 1}`); if (!n?.trim()) return
    const { data, error } = await sb.rpc('sheet_create', { p_name: n.trim() }); if (fail(error)) { await load(); go(data as number) }
  }
  const act = async (fn: string, args: object) => { if (fail((await sb.rpc(fn, args)).error)) load() }

  return (
    <div className="book">
      <div className="bookbody">{cur ? <Sheet key={cur.id} s={cur} /> : <Draft me={me} />}</div>
      {admin && menu && cur && <div className="tabmenu">
        <button onClick={async () => { const n = await ui.prompt('Nowa nazwa arkusza:', cur.name); if (n?.trim()) act('sheet_rename', { p_id: cur.id, p_name: n.trim() }) }}>✏️ Nazwa</button>
        <button onClick={() => act('sheet_move', { p_id: cur.id, p_dir: -1 })}>◀</button>
        <button onClick={() => act('sheet_move', { p_id: cur.id, p_dir: 1 })}>▶</button>
        <button className="danger" onClick={async () => { if (await ui.confirm(`Usunąć arkusz „${cur.name}” razem z zawartością?`)) { await act('sheet_delete', { p_id: cur.id }); go(0) } }}>🗑 Usuń</button>
      </div>}
      <nav className="sheettabs">
        {admin && <button className="addsheet" onClick={add} aria-label="Nowy arkusz">＋</button>}
        <button className={!cur ? 'on' : ''} onClick={() => go(0)}>Picki</button>
        {sheets.map(s => <button key={s.id} className={s.id === tab ? 'on' : ''} onClick={() => s.id === tab && admin ? setMenu(m => !m) : go(s.id)}>
          {s.name}{s.id === tab && admin && <span className="caret">▾</span>}</button>)}
      </nav>
    </div>
  )
}

function Sheet({ s }: { s: Sh }) {
  const [cells, setCells] = useState<Map<string, string>>(new Map())
  const [sel, setSel] = useState<[number, number]>([0, 0])
  const [val, setVal] = useState('')
  const [dirty, setDirty] = useState(false)
  const inRef = useRef<HTMLInputElement>(null)
  const key = (r: number, c: number) => r + ':' + c
  const load = async () => {
    const { data } = await sb.from('sheet_cells').select('r,c,v').eq('sheet_id', s.id)
    setCells(new Map(((data || []) as any[]).map(x => [key(x.r, x.c), x.v])))
  }
  useEffect(() => {
    load()
    let ch: RealtimeChannel | null = null, alive = true
    const connect = () => {
      if (!alive) return
      const old = ch; ch = null; if (old) sb.removeChannel(old)
      const c: RealtimeChannel = sb.channel('cells-' + s.id + '-' + Date.now()); ch = c
      c.on('postgres_changes', { event: '*', schema: 'public', table: 'sheet_cells', filter: `sheet_id=eq.${s.id}` }, p => {
        const n = p.new as any, o = p.old as any
        setCells(m => { const x = new Map(m); if (p.eventType === 'DELETE') x.delete(key(o.r, o.c)); else x.set(key(n.r, n.c), n.v); return x })
      }).subscribe(st => {
        if (!alive || ch !== c) return
        if (st === 'SUBSCRIBED') load(); else setTimeout(() => { if (ch === c) connect() }, 3000)
      })
    }
    connect()
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { alive = false; if (ch) sb.removeChannel(ch); document.removeEventListener('visibilitychange', vis) }
  }, [s.id])

  // pasek edycji jak w Arkuszach: wartość zaznaczonej komórki
  useEffect(() => { if (!dirty) setVal(cells.get(key(sel[0], sel[1])) || '') }, [sel, cells])
  const save = async (r = sel[0], c = sel[1], v = val) => {
    setDirty(false)
    if ((cells.get(key(r, c)) || '') === v) return
    setCells(m => { const x = new Map(m); v.trim() ? x.set(key(r, c), v) : x.delete(key(r, c)); return x })
    const { error } = await sb.rpc('sheet_set', { p_id: s.id, p_r: r, p_c: c, p_v: v })
    if (error) { ui.alert(error.message); load() }
  }
  const pick = (r: number, c: number) => { if (dirty) save(); setSel([r, c]) }

  return (
    <div className="sheet1">
      <form className="fbar" onSubmit={e => { e.preventDefault(); save(); setSel(([r, c]) => [Math.min(r + 1, s.nrows - 1), c]) }}>
        <span className="ref">{colName(sel[1])}{sel[0] + 1}</span>
        <input ref={inRef} value={val} maxLength={500} placeholder="Wpisz…" onChange={e => { setVal(e.target.value); setDirty(true) }} onBlur={() => dirty && save()} />
        <button disabled={!dirty}>✓</button>
      </form>
      <div className="grid">
        <table>
          <thead><tr><th className="corner" />{Array.from({ length: s.ncols }, (_, c) => <th key={c} className={'col' + (c === sel[1] ? ' hl' : '')}>{colName(c)}</th>)}</tr></thead>
          <tbody>{Array.from({ length: s.nrows }, (_, r) => (
            <tr key={r}><th className={'rn' + (r === sel[0] ? ' hl' : '')}>{r + 1}</th>
              {Array.from({ length: s.ncols }, (_, c) => {
                const on = r === sel[0] && c === sel[1]
                return <td key={c} className={on ? 'sel' : ''} onClick={() => pick(r, c)} onDoubleClick={() => inRef.current?.focus()}>
                  {on && dirty ? val : cells.get(key(r, c))}</td>
              })}</tr>))}</tbody>
        </table>
        <div className="grow">
          <button className="ghost" onClick={async () => fail((await sb.rpc('sheet_grow', { p_id: s.id, p_rows: 20, p_cols: 0 })).error)}>+ 20 wierszy</button>
          <button className="ghost" onClick={async () => fail((await sb.rpc('sheet_grow', { p_id: s.id, p_rows: 0, p_cols: 1 })).error)}>+ kolumna</button>
        </div>
      </div>
    </div>
  )
}
