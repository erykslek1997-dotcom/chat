import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { sb } from './supabase'
import { PLAYERS, ROOKIES, type P } from './players'

const COLORS: Record<string, string> = {
  ATL: '#e03a3e', BOS: '#008348', BRK: '#3a3d45', CHO: '#00788c', CHI: '#ce1141', CLE: '#860038', DAL: '#0064b1', DEN: '#4d90cd', DET: '#1d42ba', GSW: '#fdb927',
  HOU: '#ce1141', IND: '#fdbb30', LAC: '#c8102e', LAL: '#552583', MEM: '#5d76a9', MIA: '#98002e', MIL: '#00471b', MIN: '#236192', NOP: '#0c2340', NYK: '#f58426',
  OKC: '#007ac1', ORL: '#0077c0', PHI: '#006bb6', PHO: '#e56020', POR: '#c8102e', SAC: '#5a2d81', SAS: '#a5acaf', TOR: '#ce1141', UTA: '#00471b', WAS: '#002b5c',
}
const LIGHT = new Set(['GSW', 'IND', 'SAS', 'NYK'])
const POS = ['', 'PG', 'SG', 'SF', 'PF', 'C']
const CAP = 3
const GAMES = 35 // tylu meczów w sezonie wymagają zasady draftu
// statystyki po rozwinięciu gracza
const STATS: [number, string][] = [
  [4, 'PKT'], [5, 'ZB'], [6, 'AS'], [7, 'PRZ'], [8, 'BLK'], [9, 'STR'],
  [10, 'FG%'], [11, '3P%'], [12, 'FT%'], [13, 'TS%'], [14, 'MIN'], [17, 'BPM'],
]
const fmt = (v: P[number]) => v == null ? '–' : (v as number).toFixed(1).replace('.', ',').replace('-', '−')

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

// oficjalne zdjęcie NBA: z sezonu 2015/16 (ostatni klub, potem wcześniejsze), dalej najnowsze, na końcu sam skrót klubu
const NBA: Record<string, number> = {
  ATL: 37, BOS: 38, NOP: 40, CHI: 41, DAL: 42, DEN: 43, GSW: 44, HOU: 45, LAC: 46, LAL: 47, MIA: 48, MIL: 49, MIN: 50, BRK: 51, NYK: 52,
  ORL: 53, IND: 54, PHI: 55, PHO: 56, POR: 57, SAC: 58, SAS: 59, OKC: 60, TOR: 61, UTA: 62, MEM: 63, WAS: 64, DET: 65, CHO: 66, CLE: 39,
}
function Face({ id, clubs }: { id: number; clubs: string[] }) {
  const [k, setK] = useState(0)
  const path = [...clubs.slice().reverse().map(c => `16106127${NBA[c]}/2015`), 'latest'][k]
  return <span className="tm">{path ? <img key={k} src={`https://cdn.nba.com/headshots/nba/${path}/260x190/${id}.png`} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} onError={() => setK(k + 1)} /> : clubs[clubs.length - 1]}</span>
}

// karta BOARD: lista graczy do wyboru; wybrani w najnowszym drafcie są skreśleni
export default function Board() {
  const [out, setOut] = useState<Set<number>>(new Set())
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [rook, setRook] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [sort, setSort] = useState<{ i: number; d: 1 | -1 }>({ i: CAP, d: -1 })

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
    const s = norm(q), { i, d } = sort, num = (v: string, e: number) => { const n = parseFloat(v.replace(',', '.')); return Number.isFinite(n) ? n : e }
    const lo = num(from, -Infinity), hi = num(to, Infinity)
    return PLAYERS.map((_, k) => k)
      .filter(k => (PLAYERS[k][15] as number) >= GAMES && (!rook || ROOKIES.has(PLAYERS[k][0])) && (!pos || PLAYERS[k][1].split('/').includes(pos)) && (!s || NORM[k].includes(s)) && (PLAYERS[k][CAP] as number) >= lo && (PLAYERS[k][CAP] as number) <= hi)
      .sort((a, b) => {
        if (!i) return PLAYERS[a][0].localeCompare(PLAYERS[b][0], 'pl') * d
        if (i === 1) return (POS.indexOf(PLAYERS[a][1].split('/')[0]) - POS.indexOf(PLAYERS[b][1].split('/')[0])) * d || (PLAYERS[b][CAP] as number) - (PLAYERS[a][CAP] as number)
        const x = PLAYERS[a][i] as number | null, y = PLAYERS[b][i] as number | null
        return x == null ? (y == null ? 0 : 1) : y == null ? -1 : (x - y) * d || (PLAYERS[b][4] as number) - (PLAYERS[a][4] as number)
      })
  }, [q, pos, rook, sort, from, to])
  const head = (i: number, t: string) => (
    <button className={sort.i === i ? 'on' : ''} onClick={() => setSort(s => s.i === i ? { i, d: s.d < 0 ? 1 : -1 } : { i, d: i > 1 ? -1 : 1 })}>
      {t}<span className="arrow">{sort.i === i && sort.d > 0 ? '▴' : '▾'}</span></button>)
  const toggle = (k: number) => setOpen(o => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n })
  const clear = () => { setQ(''); setPos(''); setRook(false); setFrom(''); setTo('') }

  return (
    <div className="plist">
      <div className="pfilters">
        <div className="frow">
          <label className="psearch">
            <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Szukaj gracza…" aria-label="Szukaj" autoComplete="off" />
          </label>
          <div className="pcap"><span className="flabel">CAP</span>
            <input value={from} onChange={e => setFrom(e.target.value)} inputMode="decimal" placeholder="od" aria-label="CAP od" /><span>–</span>
            <input value={to} onChange={e => setTo(e.target.value)} inputMode="decimal" placeholder="do" aria-label="CAP do" /></div>
          <label className="prook"><input type="checkbox" checked={rook} onChange={e => setRook(e.target.checked)} /> Tylko rookie</label>
        </div>
        <div className="frow"><span className="flabel">Pozycja</span>
          <div className="ppos">{POS.map(p => <button key={p} className={p === pos ? 'on' : ''} onClick={() => setPos(p)}>{p || 'Wszyscy'}</button>)}</div>
          <button className="pclear" onClick={clear}>Wyczyść filtry</button>
          <span className="pcount">{rows.length} graczy</span></div>
      </div>
      <div className="pshell">
        <div className="phead">{head(0, 'Zawodnik')}{head(1, 'Poz')}{head(CAP, 'CAP')}</div>
        {rows.length === 0 && <p className="pempty">Nikt nie pasuje do tych filtrów.</p>}
        {rows.map(k => {
          const p = PLAYERS[k], clubs = p[2].split('/'), club = clubs[clubs.length - 1], on = open.has(k)
          return (
            <div key={k} className={'pitem' + (out.has(k) ? ' out' : '') + (on ? ' open' : '')}>
              <button className="prow" aria-expanded={on} onClick={() => toggle(k)}>
                <span className="chev">▸</span><span className="pname"><span>{p[0]}</span>{ROOKIES.has(p[0]) && <small className="tag">rookie</small>}</span>
                <span className="pp">{p[1]}</span><span className="pc">{fmt(p[CAP])}</span>
              </button>
              {on && <div className="pmore">
                <div className="pface" style={{ '--c': COLORS[club], '--k': LIGHT.has(club) ? '#111' : '#fff' } as CSSProperties}><Face id={p[16] as number} clubs={clubs} /><span>{clubs.join('/')}<br />mecze: {p[15]}</span></div>
                <div className="pstats">{STATS.map(([i, t]) => <span key={i}><small>{t}</small>{fmt(p[i])}</span>)}</div>
              </div>}
            </div>)
        })}
      </div>
    </div>
  )
}
