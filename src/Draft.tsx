import { useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb } from './supabase'
import { ui } from './ui'

type D = { id: number; name: string; teams: number; rounds: number; mode: 'abab' | 'abba'; clock: number; inc: number; status: 'setup' | 'live' | 'paused' | 'done'; cur: number; turn_at: string | null; created_at: string }
type Pk = { no: number; team: number; player: string | null; at: string; from_list: boolean; skipped: boolean }
type Ck = { team: number; left_sec: number }

export const teamOf = (d: { teams: number; mode: string }, k: number) => {
  const r = Math.floor((k - 1) / d.teams), i = (k - 1) % d.teams
  const rev = d.mode === 'abba' ? r % 4 === 1 || r % 4 === 2 : r % 2 === 1
  return rev ? d.teams - i : i + 1
}
const fmt = (s: number) => {
  s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0')
}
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
  const [full, setFull] = useState(false)
  const [tab, setTab] = useState<'' | 'wish' | 'admin'>('')
  const selRef = useRef<number | null>(null); selRef.current = sel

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
  const myTurn = !!d && d.status === 'live' && cur === me
  // koniec czasu: zgłaszamy serwerowi, on sprawdza sam (raz na kilka sekund)
  const lastTick = useRef(0)
  useEffect(() => {
    if (d && left !== null && left <= 0 && now - lastTick.current > 4000) { lastTick.current = now; sb.rpc('draft_tick', { p_id: d.id }) }
  }, [now])

  const pick = async (e: React.FormEvent) => {
    e.preventDefault(); if (!d || !txt.trim()) return
    const { error } = await sb.rpc('draft_pick', { p_id: d.id, p_player: txt.trim() }); if (err(error)) setTxt('')
  }
  const byNo = new Map(picks.map(p => [p.no, p]))
  const taken = new Set(picks.filter(p => p.player).map(p => p.player!.trim().toLowerCase()))
  const mySkipped = picks.filter(p => p.team === me && p.skipped)

  const cell = (k: number) => {
    const p = byNo.get(k); const isCur = d!.status !== 'done' && k === d!.cur
    const click = admin ? async () => {
      const v = await ui.prompt(`Pick ${k} (#${teamOf(d!, k)}) — wpisz zawodnika` + (p?.player ? ' (puste = wyczyść)' : ''), p?.player || '')
      if (v === null) return
      err((await sb.rpc('draft_admin_pick', { p_id: d!.id, p_no: k, p_player: v })).error)
    } : undefined
    return <>
      <td className="lp">{k}</td>
      <td className={'pl' + (isCur ? ' cur' : '') + (p?.skipped ? ' skip' : '') + (admin ? ' tap' : '')} onClick={click}>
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
        <div className="dtop"><b>{d.name}</b><small>{STATUS[d.status]} · runda {Math.min(d.rounds, Math.ceil(d.cur / d.teams))}/{d.rounds} · {d.mode.toUpperCase()}</small></div>
        {d.status !== 'done' && d.status !== 'setup' ? <div className={'hero' + (myTurn ? ' mine' : '') + (left !== null && left < 60 ? ' low' : '')}>
          <small>{myTurn ? 'TWOJA KOLEJ' : d.status === 'paused' ? 'WSTRZYMANY' : 'TERAZ WYBIERA'}</small>
          <h1>#{cur}{left !== null && <> · {fmt(Math.max(0, left))}</>}</h1>
          {left !== null && <div className="hbar"><i style={{ width: Math.max(0, Math.min(100, left / Math.max(1, d.clock) * 100)) + '%' }} /></div>}
        </div> : <div className="hero idle"><small>{STATUS[d.status].toUpperCase()}</small><h1>{d.status === 'done' ? '🏁' : '⏳'}</h1></div>}
        {me > 0 && d.status !== 'done' && (() => {
          let wait = 0; for (let k = d.cur; k <= d.teams * d.rounds; k++, wait++) if (teamOf(d, k) === me && !byNo.get(k)?.player) break
          return <div className="tiles">
            <div><small>Twój pick</small><b>{wait === 0 ? 'teraz!' : d.cur + wait > d.teams * d.rounds ? '—' : `za ${wait}`}</b></div>
            {d.clock > 0 && <div><small>Twój zegar</small><b>{fmt(cur === me && left !== null ? Math.max(0, left) : bank(me))}</b></div>}
            <div><small>Pick</small><b>{Math.min(d.cur, d.teams * d.rounds)}/{d.teams * d.rounds}</b></div>
          </div>
        })()}
        {myTurn && <form className="dpick" onSubmit={pick}>
          <input autoFocus value={txt} maxLength={60} onChange={e => setTxt(e.target.value)} placeholder="Wpisz zawodnika…" />
          <button disabled={!txt.trim()}>Wybieram</button>
          {txt.trim() && taken.has(txt.trim().toLowerCase()) && <p className="err">Ten zawodnik jest już wybrany.</p>}
        </form>}
        {mySkipped.map(p => <button key={p.no} className="ghost fill" onClick={async () => {
          const v = await ui.prompt(`Dobierz pominięty pick ${p.no}:`); if (v?.trim()) err((await sb.rpc('draft_fill', { p_id: d.id, p_no: p.no, p_player: v.trim() })).error)
        }}>➕ Dobierz pominięty pick {p.no}</button>)}

        <h3 className="dh">Ostatnie picki</h3>
        <div className="recent">{picks.filter(p => p.player || p.skipped).sort((x, y) => y.no - x.no).slice(0, full ? 0 : 6).map((p, i) => (
          <div key={p.no} className={'rp2' + (i === 0 ? ' new' : '') + (p.team === me ? ' minep' : '')}>
            <span className="no">{p.no}</span>
            <p className={p.player ? '' : 'skip'}>{p.player || 'pominięty · do dobrania'}{p.from_list && <span className="star"> ★</span>}
              <small>#{p.team} · {p.player ? hhmm(p.at) : 'czas minął'}</small></p>
          </div>))}
          {!picks.some(p => p.player || p.skipped) && <p className="muted small">Jeszcze nikt nie wybrał.</p>}
        </div>
        <button className="bigbtn" onClick={() => setFull(f => !f)}>{full ? 'Ukryj tablicę' : 'Pełna tablica po rundach'}</button>
        {full && <>
        <div className="board"><table>
            <thead><tr><th className="pos">DRAFTUJĄCY</th>{Array.from({ length: d.rounds }, (_, r) => <Cell key={r}><th title={'Runda ' + (r + 1)}>Lp</th><th title={'Runda ' + (r + 1)}>Pick</th><th>godz.</th></Cell>)}</tr></thead>
            <tbody>{Array.from({ length: d.teams }, (_, i) => i + 1).map(t => (
              <tr key={t} className={(t === me ? 'meRow' : '') + (t === cur && d.status === 'live' ? ' curRow' : '')}>
                <th className="pos">#{t}{d.clock > 0 && <small>{fmt(t === cur && left !== null ? left : bank(t))}</small>}</th>
                {Array.from({ length: d.rounds }, (_, r) => {
                  const k = r * d.teams + (teamOf(d, r * d.teams + 1) === 1 ? t : d.teams - t + 1)
                  return <Cell key={r}>{cell(k)}</Cell>
                })}
              </tr>))}</tbody>
          </table></div>
        </>}
        <p className="muted small">* pick z listy życzeń. Kolejność {d.mode === 'abba' ? 'ABBA: 1→N, N→1, N→1, 1→N' : 'ABAB: 1→N, N→1, 1→N…'}.</p>
      </>}

      <div className="dtabs">
        {d && me > 0 && d.status !== 'done' && <button className={tab === 'wish' ? 'on' : ''} onClick={() => setTab(tab === 'wish' ? '' : 'wish')}>⭐ Moja lista</button>}
        {admin && <button className={tab === 'admin' ? 'on' : ''} onClick={() => setTab(tab === 'admin' ? '' : 'admin')}>⚙ Draft — admin</button>}
      </div>
      {tab === 'wish' && d && <Wish d={d} taken={taken} />}
      {tab === 'admin' && <DAdmin d={d} onNew={id => { setSel(id); loadList() }} />}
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
    <p className="muted">Jeden zawodnik w linii, w kolejności. Widzisz ją tylko Ty. Z włączonym „auto” w Twojej turze system od razu bierze pierwszego wolnego z listy — bez zużywania czasu (pick z gwiazdką).</p>
    <textarea rows={8} value={t} onChange={e => setT(e.target.value)} placeholder={'Larry Bird\nMagic Johnson\n…'} />
    {lines.some(x => taken.has(x.toLowerCase())) && <p className="muted small">Już wybrani: {lines.filter(x => taken.has(x.toLowerCase())).join(', ')}</p>}
    <label className="check"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} /> Auto: wybieraj za mnie z listy</label>
    <button onClick={save}>Zapisz listę</button>{ok && <span className="muted"> {ok}</span>}
  </section>
}

function DAdmin({ d, onNew }: { d: D | null; onNew: (id: number) => void }) {
  const [name, setName] = useState(''); const [rounds, setRounds] = useState(9); const [mode, setMode] = useState<'abab' | 'abba'>('abab'); const [min, setMin] = useState(60)
  const [team, setTeam] = useState(1); const [add, setAdd] = useState(10)
  const [inc, setInc] = useState(1); const [inc2, setInc2] = useState<number | null>(null)
  const call = async (fn: string, args: object, ask?: string) => { if (ask && !await ui.confirm(ask)) return; err((await sb.rpc(fn, args)).error) }
  return <section className="dadmin">
    {d && d.status !== 'done' && <>
      <h3>{d.name}</h3>
      <div className="line wrap">
        {d.status === 'setup' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'live' }, 'Start draftu? Zegar ruszy dla #1.')}>▶ Start</button>}
        {d.status === 'live' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'paused' })}>⏸ Pauza</button>}
        {d.status === 'paused' && <button onClick={() => call('draft_status', { p_id: d.id, p_status: 'live' })}>▶ Wznów</button>}
        <button className="ghost danger" onClick={() => call('draft_undo', { p_id: d.id }, 'Cofnąć ostatni pick?')}>↶ Cofnij pick</button>
      </div>
      <p className="muted small">Stuknij komórkę w tabeli, żeby wpisać pick za zespół albo poprawić wcześniejszy.</p>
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
    <h3>Nowy draft</h3>
    <div className="form">
      <label>Nazwa<input value={name} onChange={e => setName(e.target.value)} placeholder="np. Grudzień" maxLength={60} /></label>
      <label>Rundy<input type="number" min={1} max={30} value={rounds} onChange={e => setRounds(+e.target.value)} /></label>
      <label>Kolejność<select value={mode} onChange={e => setMode(e.target.value as any)}>
        <option value="abab">ABAB: 1→N, N→1, 1→N, N→1</option>
        <option value="abba">ABBA: 1→N, N→1, N→1, 1→N</option></select></label>
      <label>Czas na zespół (minuty, 0 = bez limitu)<input type="number" min={0} value={min} onChange={e => setMin(+e.target.value)} /></label>
      <label>Dodatkowy czas po każdym picku (minuty, np. 0.5 = 30 s)<input type="number" min={0} step={0.5} value={inc} onChange={e => setInc(+e.target.value)} /></label>
      <p className="muted small">Liczba zespołów = obecna liczba zespołów w czacie. Zegar szachowy: czas leci tylko w turze zespołu. Po każdym picku zespół dostaje bonus. Gdy czas się skończy, zespół traci miejsce w kolejce, ale pick może dobrać później.</p>
      <button disabled={!name.trim()} onClick={async () => {
        const { data, error } = await sb.rpc('draft_create', { p_name: name.trim(), p_rounds: rounds, p_mode: mode, p_min: min, p_inc: Math.round(inc * 60) })
        if (err(error)) { setName(''); onNew(data as number) }
      }}>Załóż draft</button>
    </div>
    {d && <button className="ghost danger" onClick={() => call('draft_delete', { p_id: d.id }, `Usunąć draft „${d.name}” na zawsze?`)}>Usuń ten draft</button>}
  </section>
}
