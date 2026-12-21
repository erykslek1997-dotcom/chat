import { useEffect, useState } from 'react'
import { sb } from './supabase'
import { ui } from './ui'
import { teamOf } from './Draft'
import { Sheet as Grid, SheetMenu, type Sh } from './Sheets'

type D = { id: number; name: string; teams: number; rounds: number; mode: string; status: string; rot_lock: string | null }
type Pk = { no: number; team: number; player: string | null }
type Rot = { team: number; idx: number; player: string | null; minutes: number | null; cap: number | null }
const POS = ['PG', 'SG', 'SF', 'PF', 'C']
const fail = (e: { message: string } | null) => { if (e) ui.alert(e.message); return !e }
const fmtDT = (s: string) => new Date(s).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

// karta "Składy i rotacje": składy z picków, rotacje (każdy edytuje każdą do terminu), arkusze admina
export default function Rosters({ me }: { me: number }) {
  const admin = me === 0
  const [d, setD] = useState<D | null>(null)
  const [picks, setPicks] = useState<Pk[]>([])
  const [rots, setRots] = useState<Rot[]>([])
  const [sheets, setSheets] = useState<Sh[]>([])
  const [sub, setSub] = useState<string>(() => { try { return localStorage.getItem('czat.sub') || 'rot' } catch { return 'rot' } })
  const [team, setTeam] = useState(me > 0 ? me : 1)
  const [menu, setMenu] = useState(false)
  const goSub = (x: string) => { setSub(x); setMenu(false); try { localStorage.setItem('czat.sub', x) } catch {} }

  const load = async () => {
    const { data: ds } = await sb.from('drafts').select('id,name,teams,rounds,mode,status,rot_lock').order('id', { ascending: false }).limit(1)
    const dd = (ds?.[0] as D) || null; setD(dd)
    const { data: sh } = await sb.from('sheets').select('*').order('pos'); setSheets((sh || []) as Sh[])
    if (!dd) return
    const [{ data: p }, { data: r }] = await Promise.all([
      sb.from('draft_picks').select('no,team,player').eq('draft_id', dd.id),
      sb.from('rotations').select('team,idx,player,minutes,cap').eq('draft_id', dd.id)])
    setPicks((p || []) as Pk[]); setRots((r || []) as Rot[])
  }
  useEffect(() => {
    load()
    let t: number | undefined
    const later = () => { clearTimeout(t); t = window.setTimeout(load, 200) }
    const c = sb.channel('rost-' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drafts' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_picks' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rotations' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sheets' }, later)
      .subscribe()
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { sb.removeChannel(c); clearTimeout(t); document.removeEventListener('visibilitychange', vis) }
  }, [])

  const cur = sheets.find(x => 's' + x.id === sub)
  const addSheet = async () => {
    const nm = await ui.prompt('Nazwa nowego arkusza:', `Arkusz ${sheets.length + 1}`); if (!nm?.trim()) return
    const { data, error } = await sb.rpc('sheet_create', { p_name: nm.trim() }); if (fail(error)) { await load(); goSub('s' + data) }
  }

  return (
    <div className="rosters">
      <nav className="subtabs">
        <button className={sub === 'sklady' ? 'on' : ''} onClick={() => goSub('sklady')}>Składy</button>
        <button className={sub === 'rot' ? 'on' : ''} onClick={() => goSub('rot')}>Rotacje</button>
        {sheets.map(x => <button key={x.id} className={sub === 's' + x.id ? 'on' : ''} onClick={() => sub === 's' + x.id && admin ? setMenu(v => !v) : goSub('s' + x.id)}>
          {x.name}{sub === 's' + x.id && admin && ' ▾'}</button>)}
        {admin && <button onClick={addSheet} aria-label="Nowy arkusz">＋</button>}
      </nav>
      {admin && menu && cur && <SheetMenu s={cur} onDone={load} onDeleted={() => goSub('rot')} />}
      {cur ? <Grid key={cur.id} s={cur} />
        : !d ? <p className="center muted">Nie ma jeszcze draftu — składy i rotacje pojawią się po jego założeniu.</p>
        : sub === 'sklady' ? <Squads d={d} picks={picks} rots={rots} team={team} setTeam={setTeam} me={me} admin={admin} />
        : <Rotation d={d} picks={picks} rots={rots} team={team} setTeam={setTeam} me={me} admin={admin} />}
    </div>
  )
}

const SLOT = ['PG', 'SG', 'SF', 'PF', 'C', '6th', '7th', '8th', '9th', '10th']
const enter = (e: React.KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()
const short = (n: string) => { const w = n.replace(/\s*\*?\s*\d{2}\s*-\s*\d{1,2}\s*$/, '').trim().split(/\s+/); return w.length > 1 ? w[0][0] + '. ' + w.slice(1).join(' ') : w[0] }

function Chips({ d, team, setTeam, me }: { d: D; team: number; setTeam: (t: number) => void; me: number }) {
  return <div className="chips">{Array.from({ length: d.teams }, (_, i) => i + 1).map(t => (
    <button key={t} className={(t === team ? 'on' : '') + (t === me ? ' me' : '')} onClick={() => setTeam(t)}>#{t}</button>))}</div>
}
function LockInfo({ d }: { d: D }) {
  return <p className="muted small">
    {d.rot_lock ? (Date.now() >= Date.parse(d.rot_lock) ? `🔒 Zablokowane od ${fmtDT(d.rot_lock)}.` : `Edycja do ${fmtDT(d.rot_lock)}.`) : 'Termin jeszcze nie ustalony.'}
    {' '}Każdy może zmieniać każdy skład i rotację 😈</p>
}
// lokalna edycja pól + zapis po wyjściu z pola
function useCells(rows: Map<number, Rot>, f: (r: Rot | undefined, k: string) => string, deps: unknown[]) {
  const [edit, setEdit] = useState<Record<string, string>>({})
  useEffect(() => setEdit({}), deps)
  const val = (idx: number, k: string) => (idx + k) in edit ? edit[idx + k] : f(rows.get(idx), k)
  const set = (idx: number, k: string, v: string) => setEdit(x => ({ ...x, [idx + k]: v }))
  const clear = (idx: number, ks: string[]) => setEdit(e => { const n = { ...e }; ks.forEach(k => delete n[idx + k]); return n })
  return { val, set, clear }
}

function Squads({ d, picks, rots, team, setTeam, me, admin }: { d: D; picks: Pk[]; rots: Rot[]; team: number; setTeam: (t: number) => void; me: number; admin: boolean }) {
  const locked = !!d.rot_lock && Date.now() >= Date.parse(d.rot_lock) && !admin
  const rows = new Map(rots.filter(r => r.team === team && r.idx >= 20).map(r => [r.idx, r]))
  const c = useCells(rows, (r, k) => k === 'p' ? r?.player || '' : r?.cap != null ? String(r.cap) : '', [team, d.id])
  const teamPicks = picks.filter(p => p.team === team && p.player).sort((a, b) => a.no - b.no).map(p => p.player!)
  const save = async (i: number) => {
    const idx = 20 + i, p = c.val(idx, 'p'), m = c.val(idx, 'c').replace(',', '.'), r = rows.get(idx)
    if ((r?.player || '') === p && (r?.cap != null ? String(r.cap) : '') === m) return
    const { error } = await sb.rpc('sq_set', { p_draft: d.id, p_team: team, p_slot: i, p_player: p, p_cap: m === '' || isNaN(+m) ? null : +m })
    if (fail(error)) c.clear(idx, ['p', 'c'])
  }
  const sum = SLOT.reduce((a, _, i) => a + (+c.val(20 + i, 'c').replace(',', '.') || 0), 0)
  const empty = rows.size === 0
  const fill = async () => { for (let i = 0; i < Math.min(10, teamPicks.length); i++) await sb.rpc('sq_set', { p_draft: d.id, p_team: team, p_slot: i, p_player: teamPicks[i], p_cap: null }) }
  return (
    <div className="rot">
      <Chips d={d} team={team} setTeam={setTeam} me={me} />
      <LockInfo d={d} />
      <datalist id="tp">{teamPicks.map(p => <option key={p} value={p} />)}</datalist>
      <div className="grid">
        <table className="rtab">
          <thead><tr><th className="corner" /><th>Drużyna {team}</th><th>CAP</th></tr></thead>
          <tbody>{SLOT.map((pos, i) => (
            <tr key={i} className={i === 5 ? 'benchstart' : ''}>
              <th className="rn">{pos}</th>
              <td><input list="tp" disabled={locked} value={c.val(20 + i, 'p')} maxLength={60} placeholder={teamPicks[i] || ''}
                onChange={e => c.set(20 + i, 'p', e.target.value)} onBlur={() => save(i)} onKeyDown={enter} /></td>
              <td className="min"><input inputMode="decimal" disabled={locked} value={c.val(20 + i, 'c')}
                onChange={e => c.set(20 + i, 'c', e.target.value)} onBlur={() => save(i)} onKeyDown={enter} /></td>
            </tr>))}</tbody>
          <tfoot><tr><th className="rn">Σ</th><td>Suma CAP</td><td className="min sum">{Math.round(sum * 100) / 100}</td></tr></tfoot>
        </table>
      </div>
      {empty && teamPicks.length > 0 && !locked && <div className="lockset"><button onClick={fill}>Wstaw picki w kolejności wyboru</button></div>}
      <details className="byround"><summary>Picki wszystkich po rundach</summary><ByRound d={d} picks={picks} me={me} /></details>
    </div>
  )
}

function ByRound({ d, picks, me }: { d: D; picks: Pk[]; me: number }) {
  const byNo = new Map(picks.map(p => [p.no, p]))
  return (
    <div className="grid sq">
      <table>
        <thead><tr><th className="corner">Runda</th>{Array.from({ length: d.teams }, (_, i) => <th key={i} className={'col' + (i + 1 === me ? ' hl' : '')}>#{i + 1}</th>)}</tr></thead>
        <tbody>{Array.from({ length: d.rounds }, (_, r) => (
          <tr key={r}><th className="rn">{r + 1}</th>
            {Array.from({ length: d.teams }, (_, i) => {
              const p = picks.find(x => x.team === i + 1 && x.no > r * d.teams && x.no <= (r + 1) * d.teams) || byNo.get(-1)
              return <td key={i} className={p && !p.player ? 'skip' : ''}>{p?.player || (p ? 'do dobrania' : '')}</td>
            })}</tr>))}</tbody>
      </table>
    </div>
  )
}

// rotacja: dla każdej pozycji do 4 zawodników z minutami, pozycja = 48, razem 240
function Rotation({ d, picks, rots, team, setTeam, me, admin }: { d: D; picks: Pk[]; rots: Rot[]; team: number; setTeam: (t: number) => void; me: number; admin: boolean }) {
  const locked = !!d.rot_lock && Date.now() >= Date.parse(d.rot_lock) && !admin
  const rows = new Map(rots.filter(r => r.team === team && r.idx < 20).map(r => [r.idx, r]))
  const c = useCells(rows, (r, k) => k === 'p' ? r?.player || '' : r?.minutes != null ? String(r.minutes) : '', [team, d.id])
  const squad = rots.filter(r => r.team === team && r.idx >= 20 && r.player).sort((a, b) => a.idx - b.idx).map(r => r.player!)
  const names = squad.length ? squad : picks.filter(p => p.team === team && p.player).sort((a, b) => a.no - b.no).map(p => p.player!)
  const save = async (idx: number) => {
    const p = c.val(idx, 'p'), m = c.val(idx, 'm'), r = rows.get(idx)
    if ((r?.player || '') === p && (r?.minutes != null ? String(r.minutes) : '') === m) return
    const { error } = await sb.rpc('rot_set', { p_draft: d.id, p_team: team, p_idx: idx, p_player: p, p_min: m === '' ? null : Math.round(+m) })
    if (fail(error)) c.clear(idx, ['p', 'm'])
  }
  const posSum = (pi: number) => [0, 1, 2, 3].reduce((a, s) => a + (+c.val(pi * 4 + s, 'm') || 0), 0)
  const total = POS.reduce((a, _, pi) => a + posSum(pi), 0)
  const [lockIn, setLockIn] = useState('')
  return (
    <div className="rot">
      <Chips d={d} team={team} setTeam={setTeam} me={me} />
      <LockInfo d={d} />
      <datalist id="tr">{names.map(p => <option key={p} value={short(p)} />)}</datalist>
      <div className="rpos">{POS.map((pos, pi) => {
        const used = [0, 1, 2, 3].filter(s => c.val(pi * 4 + s, 'p') || c.val(pi * 4 + s, 'm'))
        const show = Math.min(4, Math.max(2, (used.length ? used[used.length - 1] + 2 : 2)))
        const ps = posSum(pi)
        return <div key={pos} className="rp">
          <div className="rph"><b>{pos}</b><span className={'sum' + (ps === 48 ? ' ok' : ' bad')}>{ps}/48</span></div>
          {Array.from({ length: show }, (_, s) => { const idx = pi * 4 + s; return (
            <div key={s} className="rpl">
              <input list="tr" disabled={locked} value={c.val(idx, 'p')} maxLength={60} placeholder={s === 0 ? 'starter' : 'zmiennik'}
                onChange={e => c.set(idx, 'p', e.target.value)} onBlur={() => save(idx)} onKeyDown={enter} />
              <input className="m" type="number" inputMode="numeric" min={0} max={48} disabled={locked} value={c.val(idx, 'm')} placeholder="min"
                onChange={e => c.set(idx, 'm', e.target.value)} onBlur={() => save(idx)} onKeyDown={enter} />
            </div>) })}
        </div>
      })}</div>
      <p className={'total sum' + (total === 240 ? ' ok' : ' bad')}>Razem {total}/240</p>
      {admin && <div className="lockset">
        <span>Termin składów i rotacji:</span>
        <input type="datetime-local" value={lockIn} onChange={e => setLockIn(e.target.value)} />
        <button disabled={!lockIn} onClick={async () => { if (fail((await sb.rpc('rot_lock', { p_draft: d.id, p_at: new Date(lockIn).toISOString() })).error)) setLockIn('') }}>Ustaw</button>
        {d.rot_lock && <button className="ghost danger" onClick={async () => fail((await sb.rpc('rot_lock', { p_draft: d.id, p_at: null })).error)}>Usuń termin</button>}
      </div>}
    </div>
  )
}
