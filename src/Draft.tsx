import { useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb } from './supabase'
import { ui } from './ui'
import { useBack } from './back'

type D = { id: number; name: string; teams: number; rounds: number; mode: 'abab' | 'abba'; clock: number; inc: number; status: 'setup' | 'live' | 'paused' | 'done'; cur: number; turn_at: string | null; start_at?: string | null; created_at: string }
type Pk = { no: number; team: number; player: string | null; at: string; from_list: boolean; skipped: boolean }
type Ck = { team: number; left_sec: number }

// abba: ABBABABABA, czyli po drugiej rundzie zwykły wężyk
// można wybierać: draft trwa albo czeka na ustawioną godzinę (zegar jeszcze stoi)
export const isOpen = (d: { status: string; start_at?: string | null }) => d.status === 'live' || (d.status === 'setup' && !!d.start_at)
export const teamOf = (d: { teams: number; mode: string }, k: number) => {
  const r = Math.floor((k - 1) / d.teams), i = (k - 1) % d.teams
  const rev = d.mode === 'abba' ? r === 1 || (r > 1 && r % 2 === 0) : r % 2 === 1
  return rev ? d.teams - i : i + 1
}
const fmt = (s: number) => {
  s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0')
}
const fmtLong = (s: number) => { const n = Math.floor(Math.max(0, s) / 86400); return (n ? `${n} d ` : '') + fmt(s - n * 86400) }
const day = (s: string) => new Date(s).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const hhmm = (s: string) => new Date(s).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const STATUS = { setup: 'Przygotowanie', live: 'Trwa', paused: 'Wstrzymany', done: 'Zakończony' }
const err = (e: { message: string } | null) => { if (e) ui.alert(e.message); return !e }

export default function Draft({ me }: { me: number }) {
  const admin = me === 0
  const [list, setList] = useState<D[]>([])
  const [sel, setSel] = useState<number | null>(null)
  const [picks, setPicks] = useState<Pk[]>([])
  const [clock, setClock] = useState<Ck[]>([])
  const [now, setNow] = useState(Date.now())
  const [txt, setTxt] = useState('')
  const [tab, setTab] = useState<'' | 'wish' | 'admin'>('')
  const selRef = useRef<number | null>(null); selRef.current = sel
  useBack(tab !== '', () => setTab(''))

  const loadList = async () => {
    const { data } = await sb.from('drafts').select('*').order('id', { ascending: false })
    const l = (data || []) as D[]; setList(l)
    if (selRef.current === null || !l.some(d => d.id === selRef.current)) setSel(l[0]?.id ?? null)
  }
  const loadOne = async (id = selRef.current) => {
    if (id === null) return
    const [{ data: p }, { data: c }] = await Promise.all([
      sb.from('draft_picks').select('*').eq('draft_id', id),
      sb.from('draft_clock').select('team,left_sec').eq('draft_id', id)])
    if (id !== selRef.current) return
    setPicks((p || []) as Pk[]); setClock((c || []) as Ck[])
  }
  useEffect(() => { loadOne() }, [sel])
  useEffect(() => {
    loadList()
    let ch: RealtimeChannel | null = null, t: number | undefined, alive = true
    const connect = () => {
      if (!alive) return
      const old = ch; ch = null; if (old) sb.removeChannel(old)
      const c: RealtimeChannel = sb.channel('draft-' + Date.now()); ch = c
      c
        .on('postgres_changes', { event: '*', schema: 'public', table: 'drafts' }, () => loadList())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_picks' }, () => { clearTimeout(t); t = window.setTimeout(() => loadOne(), 120) })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_clock' }, () => { clearTimeout(t); t = window.setTimeout(() => loadOne(), 120) })
        .subscribe(st => {
          if (!alive || ch !== c) return
          if (st === 'SUBSCRIBED') { loadList(); loadOne() } else setTimeout(() => { if (ch === c) connect() }, 3000)
        })
    }
    connect()
    const iv = setInterval(() => setNow(Date.now()), 1000)
    const vis = () => { if (!document.hidden) { loadList(); loadOne() } }
    document.addEventListener('visibilitychange', vis)
    return () => { alive = false; if (ch) sb.removeChannel(ch); clearInterval(iv); document.removeEventListener('visibilitychange', vis) }
  }, [])

  const d = list.find(x => x.id === sel) || null
  const cur = d ? teamOf(d, d.cur) : 0
  const bank = (team: number) => clock.find(c => c.team === team)?.left_sec ?? 0
  const left = d && d.clock > 0 && d.turn_at && d.status === 'live' ? bank(cur) - (now - Date.parse(d.turn_at)) / 1000 : null
  const myTurn = !!d && isOpen(d) && cur === me
  const toStart = d?.status === 'setup' && d.start_at ? (Date.parse(d.start_at) - now) / 1000 : null
  // koniec czasu albo pora startu: zgłaszamy serwerowi, on sprawdza sam (raz na kilka sekund)
  const lastTick = useRef(0)
  useEffect(() => {
    if (d && ((left !== null && left <= 0) || (toStart !== null && toStart <= 0)) && now - lastTick.current > 4000) { lastTick.current = now; sb.rpc('draft_tick', { p_id: d.id }) }
  }, [now])

  // tabela sama przewija się do bieżącej rundy (gdy runda się zmieni) i pilnuje, żeby było widać wiersz wybierającego
  const boardRef = useRef<HTMLDivElement>(null), shown = useRef('')
  const curNo = d && (isOpen(d) || d.status === 'paused') ? d.cur : 0
  const [font, setFont] = useState(false) // szerokości kolumn są pewne dopiero po wczytaniu czcionki i picków
  useEffect(() => { document.fonts.load("500 14px 'IBM Plex Sans Condensed'").catch(() => {}).then(() => setFont(true)) }, [])
  const [size, setSize] = useState(0) // zmiana rozmiaru okna z tabelą też ustawia ją na bieżącym picku
  useEffect(() => {
    const el = boardRef.current; if (!el) return
    let w = el.clientWidth, h = el.clientHeight, t: number | undefined
    const ro = new ResizeObserver(() => { if (Math.abs(el.clientWidth - w) + Math.abs(el.clientHeight - h) < 2) return; w = el.clientWidth; h = el.clientHeight; clearTimeout(t); t = window.setTimeout(() => { shown.current = ''; setSize(x => x + 1) }, 80) })
    ro.observe(el); return () => { ro.disconnect(); clearTimeout(t) }
  }, [d?.id])
  // liczba wierszy draftu i składów: z niej i z rozmiaru okna style liczą wysokość wiersza
  useEffect(() => {
    if (!d) return
    const r = document.documentElement.style, n = Math.min(30, d.rounds)
    r.setProperty('--teams', String(d.teams)); r.setProperty('--shalf', String(Math.max(5, n - 4))); r.setProperty('--sall', String(n + 6))
  }, [d?.teams, d?.rounds])
  const ready = font && (curNo < 2 || picks.length > 0)
  useEffect(() => {
    const el = boardRef.current; if (!el || !d || !curNo || !ready) return
    const round = Math.ceil(curNo / d.teams), key = d.id + ':' + round, first = !shown.current.startsWith(d.id + ':')
    let left = el.scrollLeft, top = el.scrollTop
    if (shown.current !== key) {
      const cols = el.querySelectorAll<HTMLElement>('thead [data-round]'), pos = el.querySelector('thead th.pos')?.getBoundingClientRect().width || 0
      // na szerokim ekranie zostaje widoczna też poprzednia runda
      const at = cols[Math.max(0, round - (el.clientWidth > 700 ? 2 : 1))]
      if (at) left = el.scrollLeft + at.getBoundingClientRect().left - el.getBoundingClientRect().left - el.clientLeft - pos
      shown.current = key
    }
    const row = el.querySelector<HTMLElement>('tr.curRow'), head = el.querySelector('thead')?.getBoundingClientRect().height || 0
    if (row) { // pozycje z ekranu, więc zgadzają się też przy powiększonych literach
      const b = row.getBoundingClientRect(), y = b.top - el.getBoundingClientRect().top - el.clientTop + el.scrollTop
      if (y - head < top) top = y - head
      else if (y + b.height > top + el.clientHeight) top = y + b.height - el.clientHeight
    }
    el.scrollTo({ left, top, behavior: first ? 'auto' : 'smooth' })
  }, [d?.id, curNo, ready, size])

  const [sending, setSending] = useState(false)
  const pick = async (e: React.FormEvent) => {
    e.preventDefault(); if (!d || !txt.trim() || sending) return
    setSending(true); const { error } = await sb.rpc('draft_pick', { p_id: d.id, p_player: txt.trim() }); setSending(false); if (err(error)) setTxt('')
  }
  const byNo = new Map(picks.map(p => [p.no, p]))
  const taken = new Set(picks.filter(p => p.player).map(p => p.player!.trim().toLowerCase()))
  const mySkipped = picks.filter(p => p.team === me && p.skipped)

  const cell = (k: number) => {
    const p = byNo.get(k); const isCur = curNo > 0 && k === curNo
    const mine = !admin && p?.team === me && !!p?.player // swój pick każdy poprawia sam
    const click = admin || mine ? async () => {
      const v = await ui.prompt(`Pick ${k} (#${teamOf(d!, k)}) — ${p?.player ? 'zmień' : 'wpisz'} zawodnika`, p?.player || '')
      if (!v?.trim() || v.trim() === p?.player) return // picka nie da się cofnąć, tylko zmienić gracza
      err((await sb.rpc(admin ? 'draft_admin_pick' : 'draft_fix', { p_id: d!.id, p_no: k, p_player: v })).error)
    } : undefined
    return <>
      <td className="lp">{k}</td>
      <td className={'pl' + (isCur ? ' cur' : '') + (p?.skipped ? ' skip' : '') + (admin || mine ? ' tap' : '')} title={p && !p.skipped ? hhmm(p.at) + (p.from_list ? ' · z listy' : '') : undefined} onClick={click}>
        {p?.player ? p.player : p?.skipped ? 'do dobrania' : isCur ? '⏳' : ''}</td>
      <td className="at">{p && !p.skipped ? hhmm(p.at) + (p.from_list ? '*' : '') : ''}</td>
    </>
  }

  return (
    <div className="draft">
      {list.length > 1 && <select className="dsel" value={sel ?? ''} onChange={e => setSel(+e.target.value)}>
        {list.map(x => <option key={x.id} value={x.id}>{x.name} · {new Date(x.created_at).toLocaleDateString('pl-PL')} · {STATUS[x.status]}</option>)}
      </select>}
      {!d && <p className="center muted">{admin ? 'Nie ma jeszcze draftu — załóż go niżej.' : 'Nie ma jeszcze draftu.'}</p>}
      {d && <>
        <div className={'dhead' + (myTurn ? ' mine' : '')}>
          <div><b>{d.name}</b><small>{toStart !== null ? 'Zegar rusza ' + day(d.start_at!) : STATUS[d.status]} · {d.rounds} rund · {d.mode.toUpperCase()}{d.clock ? ` · ${fmt(d.clock)} na zespół` : ''}{d.clock && d.inc ? ` · +${fmt(d.inc)} po picku` : ''}</small></div>
          {curNo > 0 && <div className="now">
            <span>Pick {d.cur}/{d.teams * d.rounds} · {myTurn ? 'TWOJA KOLEJ' : `wybiera #${cur}`}</span>
            {left !== null && <b className={left < 60 ? 'low' : ''}>⏱ {fmt(left)}</b>}
            {toStart !== null && <b>⏱ {fmtLong(toStart)}</b>}
          </div>}
        </div>
        {myTurn && !admin && <form onSubmit={pick} className="inpick">
          <input autoFocus={matchMedia('(min-width:1100px)').matches} value={txt} maxLength={60} placeholder="Wpisz zawodnika…" aria-label="Zawodnik" autoComplete="off" enterKeyHint="done" onChange={e => setTxt(e.target.value)} />
          <button disabled={!txt.trim() || sending}>Wybierz</button>
          {txt.trim() && taken.has(txt.trim().toLowerCase()) && <small>Ten zawodnik jest już wybrany.</small>}
        </form>}
        {mySkipped.map(p => <button key={p.no} className="ghost fill" onClick={async () => {
          const v = await ui.prompt(`Dobierz pominięty pick ${p.no}:`); if (v?.trim()) err((await sb.rpc('draft_fill', { p_id: d.id, p_no: p.no, p_player: v.trim() })).error)
        }}>➕ Dobierz pominięty pick {p.no}</button>)}

        <div className="board" ref={boardRef}><table>
          <thead><tr><th className="pos">DRAFTUJĄCY</th>{Array.from({ length: d.rounds }, (_, r) => <Cell key={r}><th data-round={r + 1} title={'Runda ' + (r + 1)}>Lp</th><th>Runda {r + 1}</th><th>godz.</th></Cell>)}</tr></thead>
          <tbody>{Array.from({ length: d.teams }, (_, i) => i + 1).map(t => (
            <tr key={t} className={(t === me ? 'meRow' : '') + (t === cur && isOpen(d) ? ' curRow' : '')}>
              <th className="pos">#{t}{d.clock > 0 && <small>{fmt(t === cur && left !== null ? left : bank(t))}</small>}</th>
              {Array.from({ length: d.rounds }, (_, r) => {
                const k = r * d.teams + (teamOf(d, r * d.teams + 1) === 1 ? t : d.teams - t + 1)
                return <Cell key={r}>{cell(k)}</Cell>
              })}
            </tr>))}</tbody>
        </table></div>
      </>}

      <div className="dtabs">
        {d && me > 0 && d.status !== 'done' && <button className={tab === 'wish' ? 'on' : ''} onClick={() => setTab(tab === 'wish' ? '' : 'wish')}>⭐ Moja lista</button>}
        {admin && <button className={tab === 'admin' ? 'on' : ''} onClick={() => setTab(tab === 'admin' ? '' : 'admin')}>⚙ Admin</button>}
      </div>
      {tab === 'wish' && d && <Wish d={d} taken={taken} />}
      {tab === 'admin' && <DAdmin d={d} taken={taken} onNew={id => { setSel(id); loadList() }} />}
    </div>
  )
}
const Cell = ({ children }: { children: React.ReactNode }) => <>{children}</>

function Wish({ d, taken }: { d: D; taken: Set<string> }) {
  const [t, setT] = useState(''); const [auto, setAuto] = useState(false); const [ok, setOk] = useState('')
  useEffect(() => {
    sb.rpc('draft_wish_get', { p_id: d.id }).then(({ data }) => { const w = (data as any)?.[0]; if (w) { setT((w.list || []).join('\n')); setAuto(w.auto) } })
  }, [d.id])
  const save = async () => {
    const l = t.split('\n').map(x => x.trim()).filter(Boolean)
    const { error } = await sb.rpc('draft_wish_set', { p_id: d.id, p_list: l, p_auto: auto }); if (err(error)) { setOk('Zapisano.'); setTimeout(() => setOk(''), 1500) }
  }
  const lines = t.split('\n').map(x => x.trim()).filter(Boolean)
  return <section className="wish">
    <p className="muted">Jeden zawodnik w linii, w kolejności. Inni gracze jej nie widzą, może ją zobaczyć tylko admin. Z włączonym „auto” w Twojej turze system od razu bierze pierwszego wolnego z listy — bez zużywania czasu (pick z gwiazdką).</p>
    <textarea rows={8} value={t} onChange={e => setT(e.target.value)} />
    {lines.some(x => taken.has(x.toLowerCase())) && <p className="muted small">Już wybrani: {lines.filter(x => taken.has(x.toLowerCase())).join(', ')}</p>}
    <label className="check"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} /> Auto: wybieraj za mnie z listy</label>
    <button onClick={save}>Zapisz listę</button>{ok && <span className="muted"> {ok}</span>}
  </section>
}

function DAdmin({ d, taken, onNew }: { d: D | null; taken: Set<string>; onNew: (id: number) => void }) {
  const [name, setName] = useState(''); const [rounds, setRounds] = useState(10); const [mode, setMode] = useState<'abab' | 'abba'>('abba'); const [min, setMin] = useState(480)
  const [team, setTeam] = useState(1); const [add, setAdd] = useState(10)
  const FIRST = Date.now() < Date.parse('2027-01-02T12:42') ? '2027-01-02T12:42' : ''
  const [at, setAt] = useState(FIRST), [newAt, setNewAt] = useState(FIRST)
  const future = (v: string) => { if (Date.parse(v) > Date.now()) return true; ui.alert('Ta data już minęła.'); return false }
  const [inc, setInc] = useState(20); const [inc2, setInc2] = useState<number | null>(null)
  const [wishes, setWishes] = useState<{ team: number; list: string[]; auto: boolean }[] | null>(null)
  useEffect(() => setWishes(null), [d?.id])
  const showWishes = async () => { if (wishes) return setWishes(null); const { data, error } = await sb.rpc('admin_wishes', { p_id: d!.id }); if (err(error)) setWishes(data as any) }
  const call = async (fn: string, args: object, ask?: string) => { if (ask && !await ui.confirm(ask)) return; err((await sb.rpc(fn, args)).error) }
  return <section className="dadmin">
    {d && d.status !== 'done' && <>
      <h3>{d.name}</h3>
      <div className="line wrap">
        {d.status === 'setup' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'live' }, 'Start draftu? Zegar ruszy dla #1.')}>▶ Start</button>}
        {d.status === 'live' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'paused' })}>⏸ Pauza</button>}
        {d.status === 'paused' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'live' })}>▶ Wznów</button>}
      </div>
      {d.status === 'setup' && <div className="line wrap">
        <span>{d.start_at ? 'Zegar ruszy: ' + day(d.start_at) : 'Start zegara'}</span>
        <input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} style={{ width: 250 }} />
        <button disabled={!at} onClick={() => { if (future(at)) call('draft_set_start', { p_id: d.id, p_at: new Date(at).toISOString() }) }}>Ustaw</button>
        {d.start_at && <button className="ghost danger" onClick={() => call('draft_set_start', { p_id: d.id, p_at: null })}>Usuń</button>}
      </div>}
      {d.clock > 0 && <div className="line wrap">
        <span>Bonus po picku (min)</span>
        <input type="number" min={0} step={0.5} value={inc2 ?? d.inc / 60} onChange={e => setInc2(+e.target.value)} style={{ width: 80 }} />
        <button disabled={inc2 === null} onClick={async () => { await call('draft_set_inc', { p_id: d.id, p_sec: Math.round((inc2 ?? 0) * 60) }); setInc2(null) }}>Zapisz</button>
      </div>}
      {d.clock > 0 && <div className="line wrap">
        <span>Dodaj czas zespołowi #</span>
        <input type="number" min={1} max={d.teams} value={team} onChange={e => setTeam(+e.target.value)} style={{ width: 70 }} />
        <span>min</span><input type="number" value={add} onChange={e => setAdd(+e.target.value)} style={{ width: 80 }} />
        <button onClick={() => call('draft_add_time', { p_id: d.id, p_team: team, p_min: add })}>Dodaj</button>
      </div>}
    </>}
    {d && <button className="ghost" onClick={showWishes}>{wishes ? 'Zamknij listy graczy' : 'Pokaż listy graczy'}</button>}
    {wishes && (wishes.length ? <div className="wishes">{wishes.map(w => <div key={w.team}><b>#{w.team}{w.auto && <small> auto</small>}</b><span>{w.list.length ? w.list.map((x, i) => <span key={i}>{i > 0 && ', '}{taken.has(x.toLowerCase()) ? <s>{x}</s> : x}</span>) : 'pusta'}</span></div>)}</div> : <p className="muted">Nikt jeszcze nie zapisał listy.</p>)}
    <h3>Nowy draft</h3>
    <div className="form">
      <label>Nazwa<input value={name} onChange={e => setName(e.target.value)} maxLength={60} /></label>
      <label>Rundy<input type="number" min={1} max={30} value={rounds} onChange={e => setRounds(+e.target.value)} /></label>
      <label>Kolejność<select value={mode} onChange={e => setMode(e.target.value as any)}>
        <option value="abab">ABAB: 1→N, N→1, 1→N, N→1</option>
        <option value="abba">ABBABABABA: 1→N, N→1, N→1, 1→N, N→1…</option></select></label>
      <label>Czas na zespół (minuty, 0 = bez limitu)<input type="number" min={0} value={min} onChange={e => setMin(+e.target.value)} /></label>
      <label>Dodatkowy czas po każdym picku (minuty, np. 0.5 = 30 s)<input type="number" min={0} step={0.5} value={inc} onChange={e => setInc(+e.target.value)} /></label>
      <label>Start zegara (puste = ruszasz ręcznie)<input type="datetime-local" value={newAt} onChange={e => setNewAt(e.target.value)} /></label>
      <button disabled={!name.trim()} onClick={async () => {
        if (newAt && !future(newAt)) return
        const { data, error } = await sb.rpc('draft_create', { p_name: name.trim(), p_rounds: rounds, p_mode: mode, p_min: min, p_inc: Math.round(inc * 60) })
        if (!err(error)) return
        if (newAt) await call('draft_set_start', { p_id: data, p_at: new Date(newAt).toISOString() })
        setName(''); onNew(data as number)
      }}>Załóż draft</button>
    </div>
    {d && <button className="ghost danger" onClick={() => call('draft_delete', { p_id: d.id }, `Usunąć draft „${d.name}” na zawsze?`)}>Usuń ten draft</button>}
  </section>
}
