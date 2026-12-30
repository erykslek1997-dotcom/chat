import '@fontsource/barlow-condensed/500.css'
import '@fontsource/barlow-condensed/600.css'
import '@fontsource/barlow-condensed/700.css'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { sb } from './supabase'
import { PLAYERS, type P } from './players'

const COLORS: Record<string, string> = {
  ATL: '#e03a3e', BOS: '#008348', BRK: '#3a3d45', CHO: '#00788c', CHI: '#ce1141', CLE: '#860038', DAL: '#0064b1', DEN: '#4d90cd', DET: '#1d42ba', GSW: '#fdb927',
  HOU: '#ce1141', IND: '#fdbb30', LAC: '#c8102e', LAL: '#552583', MEM: '#5d76a9', MIA: '#98002e', MIL: '#00471b', MIN: '#236192', NOP: '#0c2340', NYK: '#f58426',
  OKC: '#007ac1', ORL: '#0077c0', PHI: '#006bb6', PHO: '#e56020', POR: '#c8102e', SAC: '#5a2d81', SAS: '#a5acaf', TOR: '#ce1141', UTA: '#00471b', WAS: '#002b5c',
}
const LIGHT = new Set(['GSW', 'IND', 'SAS', 'NYK'])
const POS = ['', 'PG', 'SG', 'SF', 'PF', 'C']
const CAP = 3
const GROUPS: [string, [number, string][]][] = [
  ['PODSTAWOWE', [[4, 'PKT'], [5, 'ZB'], [6, 'AS']]],
  ['OBRONA', [[7, 'PRZ'], [8, 'BLK']]],
  ['RZUTY', [[10, 'FG%'], [11, '3P%'], [12, 'FT%'], [13, 'TS%']]],
  ['GRA', [[14, 'MIN'], [15, 'M'], [9, 'STR']]],
]
const fmt = (v: P[number], i: number) => v == null ? '–' : i > 9 ? String(v) : (v as number).toFixed(1).replace('.', ',')

// nazwiska bez wielkości liter, znaków i roczników: "Kawhi Leonard 15-17" → "kawhi leonard"
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f.'’]/g, '').toLowerCase().replace(/ł/g, 'l').replace(/[^a-z]+/g, ' ').trim()
const NORM = PLAYERS.map(p => norm(p[0]))
const FULL = new Map(NORM.map((n, i) => [n, i]))
// samo imię albo nazwisko wystarcza, gdy pasuje tylko do jednego gracza
const ALONE = new Map<string, number>()
NORM.forEach((n, i) => { const k = n.indexOf(' '); for (const w of k < 0 ? [n] : [n.slice(0, k), n.slice(k + 1)]) ALONE.set(w, ALONE.has(w) ? -1 : i) })
export function findPlayer(text: string): number {
  const t = norm(text); if (!t) return -1
  const exact = FULL.get(t) ?? ALONE.get(t); if (exact !== undefined) return exact
  const inside = NORM.flatMap((n, i) => n.includes(' ') && ` ${t} `.includes(` ${n} `) ? [i] : [])
  return inside.length === 1 ? inside[0] : -1
}

// karta BOARD: lista graczy do wyboru; wybrani w najnowszym drafcie są skreśleni
export default function Board() {
  const [out, setOut] = useState<Set<number>>(new Set())
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [grp, setGrp] = useState(0)
  const [sort, setSort] = useState<{ i: number; d: 1 | -1 }>({ i: CAP, d: -1 })
  const [wide, setWide] = useState(() => matchMedia('(min-width:900px)').matches)

  useEffect(() => {
    const m = matchMedia('(min-width:900px)'), f = () => setWide(m.matches)
    m.addEventListener('change', f); return () => m.removeEventListener('change', f)
  }, [])
  useEffect(() => {
    const load = async () => {
      const { data: ds, error } = await sb.from('drafts').select('id').order('id', { ascending: false }).limit(1)
      if (error) return
      if (!ds?.[0]) return setOut(new Set())
      const { data, error: e2 } = await sb.from('draft_picks').select('player').eq('draft_id', ds[0].id)
      if (!e2) setOut(new Set((data || []).map(x => findPlayer(x.player || '')).filter(i => i >= 0)))
    }
    load()
    let t: number | undefined
    const later = () => { clearTimeout(t); t = window.setTimeout(load, 200) }
    const c = sb.channel('board-' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drafts' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_picks' }, later)
      .subscribe()
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { sb.removeChannel(c); clearTimeout(t); document.removeEventListener('visibilitychange', vis) }
  }, [])

  const rows = useMemo(() => {
    const s = norm(q), { i, d } = sort
    return PLAYERS.map((_, k) => k)
      .filter(k => (!pos || PLAYERS[k][1].split('/').includes(pos)) && (!s || NORM[k].includes(s)))
      .sort((a, b) => {
        if (!i) return PLAYERS[a][0].localeCompare(PLAYERS[b][0], 'pl') * d
        const x = PLAYERS[a][i] as number | null, y = PLAYERS[b][i] as number | null
        return x == null ? (y == null ? 0 : 1) : y == null ? -1 : (x - y) * d || (PLAYERS[b][4] as number) - (PLAYERS[a][4] as number)
      })
  }, [q, pos, sort])
  const cols = wide ? GROUPS.flatMap(g => g[1].map(([i, t], k) => ({ i, t, first: k === 0 }))) : GROUPS[grp][1].map(([i, t]) => ({ i, t, first: false }))
  const head = (i: number, t: string, col: number, cls = '') => (
    <button key={i} style={{ gridColumn: col }} className={cls + (sort.i === i ? ' on' : '')} onClick={() => setSort(s => s.i === i ? { i, d: s.d < 0 ? 1 : -1 } : { i, d: i ? -1 : 1 })}>
      {t}{sort.i === i && <i>{sort.d < 0 ? '↓' : '↑'}</i>}</button>)

  return (
    <div className={'plist n' + cols.length}>
      <div className="pbar">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Szukaj" aria-label="Szukaj" />
        <div className="ppos">{POS.map(p => <button key={p} className={p === pos ? 'on' : ''} onClick={() => setPos(p)}>{p || 'WSZYSCY'}</button>)}</div>
        {!wide && <div className="pgrp">{GROUPS.map((g, i) => <button key={g[0]} className={i === grp ? 'on' : ''} onClick={() => setGrp(i)}>{g[0]}</button>)}</div>}
      </div>
      <div className="pscroll">
        <div className="phead">
          {wide && GROUPS.map((g, i) => <span key={g[0]} className="gl" style={{ gridColumn: `${[4, 7, 9, 13][i]} / span ${g[1].length}` }}>{g[0]}</span>)}
          {head(0, 'ZAWODNIK', 2, 'l')}{head(CAP, 'CAP', 3, 'cap')}{cols.map((c, k) => head(c.i, c.t, k + 4, c.first ? 'g1' : ''))}
        </div>
        {rows.map(k => {
          const p = PLAYERS[k], clubs = p[2].split('/'), club = clubs[clubs.length - 1], sp = p[0].indexOf(' ')
          const first = sp < 0 ? '' : p[0].slice(0, sp), last = p[0].slice(sp + 1)
          return (
            <div key={k} className={'prow' + (out.has(k) ? ' out' : '')} style={{ '--c': COLORS[club], '--k': LIGHT.has(club) ? '#111' : '#fff' } as CSSProperties}>
              <span className="tm">{club}</span>
              <span className="pn"><small>{[first, p[1], clubs.length > 1 && clubs.join(' / ')].filter(Boolean).join(' · ')}</small><b className={last.length > 13 ? 'xl' : last.length > 9 ? 'lg' : ''}>{last}</b></span>
              <span className="cp">{fmt(p[CAP], CAP)}</span>
              {cols.map(c => <span key={c.i} className={'num' + (c.first ? ' g1' : '')}>{fmt(p[c.i], c.i)}</span>)}
            </div>)
        })}
      </div>
    </div>
  )
}
