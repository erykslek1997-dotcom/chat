import { useEffect, useState } from 'react'
import { sb } from './supabase'
import { ui } from './ui'
import { teamOf } from './Draft'
import { Sheet as Grid, SheetMenu, type Sh } from './Sheets'

type D = { id: number; name: string; teams: number; rounds: number; mode: string; status: string; rot_lock: string | null }
type Pk = { no: number; team: number; player: string | null }
type Rot = { team: number; idx: number; player: string | null; minutes: number | null }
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
      sb.from('rotations').select('team,idx,player,minutes').eq('draft_id', dd.id)])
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
        <button className={sub === 'rot' ? 'on' : ''} onClick={() => goSub('rot')}>Rotacje</button>
        <button className={sub === 'sklady' ? 'on' : ''} onClick={() => goSub('sklady')}>Składy</button>
        {sheets.map(x => <button key={x.id} className={sub === 's' + x.id ? 'on' : ''} onClick={() => sub === 's' + x.id && admin ? setMenu(v => !v) : goSub('s' + x.id)}>
          {x.name}{sub === 's' + x.id && admin && ' ▾'}</button>)}
        {admin && <button onClick={addSheet} aria-label="Nowy arkusz">＋</button>}
      </nav>
      {admin && menu && cur && <SheetMenu s={cur} onDone={load} onDeleted={() => goSub('rot')} />}
      {cur ? <Grid key={cur.id} s={cur} />
        : !d ? <p className="center muted">Nie ma jeszcze draftu — składy i rotacje pojawią się po jego założeniu.</p>
        : sub === 'sklady' ? <Squads d={d} picks={picks} me={me} />
        : <Rotation d={d} picks={picks} rots={rots} team={team} setTeam={setTeam} me={me} admin={admin} />}
    </div>
  )
}

function Squads({ d, picks, me }: { d: D; picks: Pk[]; me: number }) {
  const byNo = new Map(picks.map(p => [p.no, p]))
  return (
    <div className="grid sq">
      <table>
        <thead><tr><th className="corner">Runda</th>{Array.from({ length: d.teams }, (_, i) => <th key={i} className={'col' + (i + 1 === me ? ' hl' : '')}>#{i + 1}</th>)}</tr></thead>
        <tbody>{Array.from({ length: d.rounds }, (_, r) => (
          <tr key={r}><th className="rn">{r + 1}</th>
            {Array.from({ length: d.teams }, (_, i) => {
              const k = r * d.teams + (teamOf(d, r * d.teams + 1) === 1 ? i + 1 : d.teams - i)
              const p = byNo.get(k)
              return <td key={i} className={p && !p.player ? 'skip' : ''}>{p?.player || (p ? 'do dobrania' : '')}</td>
            })}</tr>))}</tbody>
      </table>
    </div>
  )
}

function Rotation({ d, picks, rots, team, setTeam, me, admin }: { d: D; picks: Pk[]; rots: Rot[]; team: number; setTeam: (t: number) => void; me: number; admin: boolean }) {
  const locked = !!d.rot_lock && Date.now() >= Date.parse(d.rot_lock) && !admin
  const rows = Math.max(d.rounds, 9)
  const mine = new Map(rots.filter(r => r.team === team).map(r => [r.idx, r]))
  const [edit, setEdit] = useState<Record<string, string>>({})
  useEffect(() => setEdit({}), [team, d.id])
  const val = (idx: number, f: 'p' | 'm') => {
    const k = idx + f; if (k in edit) return edit[k]
    const r = mine.get(idx); return f === 'p' ? r?.player || '' : r?.minutes != null ? String(r.minutes) : ''
  }
  const save = async (idx: number) => {
    const p = val(idx, 'p'), m = val(idx, 'm')
    const r = mine.get(idx)
    if ((r?.player || '') === p && (r?.minutes != null ? String(r.minutes) : '') === m) return
    const { error } = await sb.rpc('rot_set', { p_draft: d.id, p_team: team, p_idx: idx, p_player: p, p_min: m === '' ? null : Math.round(+m) })
    if (fail(error)) setEdit(e => { const n = { ...e }; delete n[idx + 'p']; delete n[idx + 'm']; return n })
  }
  const sum = Array.from({ length: rows }, (_, i) => +(val(i, 'm') || 0)).reduce((a, b) => a + b, 0)
  const teamPicks = picks.filter(p => p.team === team && p.player).sort((a, b) => a.no - b.no).map(p => p.player!)
  const [lockIn, setLockIn] = useState('')

  return (
    <div className="rot">
      <div className="chips">{Array.from({ length: d.teams }, (_, i) => i + 1).map(t => (
        <button key={t} className={(t === team ? 'on' : '') + (t === me ? ' me' : '')} onClick={() => setTeam(t)}>#{t}</button>))}</div>
      <p className="muted small">
        {d.rot_lock ? (Date.now() >= Date.parse(d.rot_lock) ? `🔒 Rotacje zablokowane od ${fmtDT(d.rot_lock)}.` : `Edycja do ${fmtDT(d.rot_lock)}.`) : 'Termin jeszcze nie ustalony.'}
        {' '}Każdy może zmieniać każdą rotację 😈
      </p>
      <datalist id="tp">{teamPicks.map(p => <option key={p} value={p} />)}</datalist>
      <div className="grid">
        <table className="rtab">
          <thead><tr><th className="corner" /><th>Zawodnik #{team}</th><th>Min</th></tr></thead>
          <tbody>{Array.from({ length: rows }, (_, i) => (
            <tr key={i} className={i === 5 ? 'benchstart' : ''}>
              <th className="rn">{i < 5 ? POS[i] : 'Ł' + (i - 4)}</th>
              <td><input list="tp" disabled={locked} value={val(i, 'p')} maxLength={60} placeholder={i < 5 ? 'pierwsza piątka' : 'ławka'}
                onChange={e => setEdit(x => ({ ...x, [i + 'p']: e.target.value }))} onBlur={() => save(i)} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} /></td>
              <td className="min"><input type="number" inputMode="numeric" min={0} max={48} disabled={locked} value={val(i, 'm')}
                onChange={e => setEdit(x => ({ ...x, [i + 'm']: e.target.value }))} onBlur={() => save(i)} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} /></td>
            </tr>))}</tbody>
          <tfoot><tr><th className="rn">Σ</th><td>Suma minut</td><td className={'min sum' + (sum === 240 ? ' ok' : ' bad')}>{sum}/240</td></tr></tfoot>
        </table>
      </div>
      {admin && <div className="lockset">
        <span>Termin rotacji:</span>
        <input type="datetime-local" value={lockIn} onChange={e => setLockIn(e.target.value)} />
        <button disabled={!lockIn} onClick={async () => { if (fail((await sb.rpc('rot_lock', { p_draft: d.id, p_at: new Date(lockIn).toISOString() })).error)) setLockIn('') }}>Ustaw</button>
        {d.rot_lock && <button className="ghost danger" onClick={async () => fail((await sb.rpc('rot_lock', { p_draft: d.id, p_at: null })).error)}>Usuń termin</button>}
      </div>}
    </div>
  )
}
