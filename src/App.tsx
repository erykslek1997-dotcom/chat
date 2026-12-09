import { useEffect, useMemo, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb } from './supabase'

type Room = { id: string; name: string; members: number[] | null; created_at: string }
type Msg = { id: number; room_id: string; team: number; ann: boolean; body: string; created_at: string }
type Me = { team: number } | null // 0 = admin, -1 = właściciel

const who = (t: number) => (t === 0 ? 'Admin' : `Zespół ${t}`)
const hhmm = (s: string) => new Date(s).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const SEEN = 'czat.seen.v1'
const readSeen = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(SEEN) || '{}') } catch { return {} } }

export default function App() {
  const [ready, setReady] = useState(false)
  const [me, setMe] = useState<Me>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    (async () => {
      let { data } = await sb.auth.getSession()
      if (!data.session) {
        const r = await sb.auth.signInAnonymously()
        if (r.error) { setErr('Nie mogę się połączyć: ' + r.error.message); setReady(true); return }
      }
      const link = new URLSearchParams(location.hash.slice(1)).get('admin')
      if (link) {
        history.replaceState(null, '', location.pathname)
        const { data: r } = await sb.rpc('login', { p_pass: link })
        if (r === 0) { setMe({ team: 0 }); setReady(true); return }
        setErr('Ten link admina już nie działa.')
      }
      const [{ data: own }, { data: adm }, { data: t }] = await Promise.all([sb.rpc('is_owner'), sb.rpc('is_admin'), sb.rpc('my_team')])
      if (own) setMe({ team: -1 }); else if (adm) setMe({ team: 0 }); else if (typeof t === 'number') setMe({ team: t })
      setReady(true)
    })()
  }, [])

  if (!ready) return <div className="center muted">Łączenie…</div>
  if (!me) return <Login onIn={t => setMe({ team: t })} err={err} />
  if (me.team === -1) return <Owner onOut={async () => { await sb.rpc('logout'); setMe(null) }} />
  return <Chat me={me.team} onOut={async () => { await sb.rpc('logout'); setMe(null) }} onKicked={() => setMe(null)} />
}

function Login({ onIn, err }: { onIn: (t: number) => void; err: string }) {
  const [p, setP] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(err)
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); if (!p.trim() || busy) return
    setBusy(true); setMsg('')
    const { data, error } = await sb.rpc('login', { p_pass: p.trim() })
    setBusy(false)
    if (error) return setMsg(error.message)
    if (data === null) return setMsg('Złe hasło.')
    onIn(data as number)
  }
  return (
    <form className="login" onSubmit={go}>
      <h1>Czat</h1>
      <p className="muted">Wpisz hasło od admina.</p>
      <input autoFocus autoCapitalize="characters" autoComplete="off" value={p} onChange={e => setP(e.target.value)} placeholder="Hasło" />
      <button disabled={busy}>{busy ? 'Sprawdzam…' : 'Wejdź'}</button>
      {msg && <p className="err">{msg}</p>}
    </form>
  )
}

function Chat({ me, onOut, onKicked }: { me: number; onOut: () => void; onKicked: () => void }) {
  const admin = me === 0
  const [rooms, setRooms] = useState<Room[]>([])
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [roomId, setRoomId] = useState<string>('')
  const [sheet, setSheet] = useState<'' | 'rooms' | 'admin'>('')
  const [text, setText] = useState(''); const [ann, setAnn] = useState(false)
  const [seen, setSeen] = useState(readSeen)
  const endRef = useRef<HTMLDivElement>(null)

  const loadRooms = async () => {
    const { data } = await sb.from('rooms').select('*').order('created_at')
    const rs = (data || []) as Room[]
    setRooms(rs)
    setRoomId(id => (rs.some(r => r.id === id) ? id : rs[0]?.id || ''))
  }
  const loadMsgs = async () => {
    const { data } = await sb.from('messages').select('*').order('id', { ascending: false }).limit(1000)
    setMsgs(((data || []) as Msg[]).reverse())
  }

  useEffect(() => {
    loadRooms(); loadMsgs()
    const ch: RealtimeChannel = sb.channel('all')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, p => setMsgs(m => m.some(x => x.id === (p.new as Msg).id) ? m : [...m, p.new as Msg]))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, () => loadMsgs())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, () => { loadRooms(); loadMsgs() })
      .subscribe()
    // co jakiś czas: czy nadal jestem zalogowany (np. admin zmienił hasła)
    const iv = setInterval(async () => {
      const [{ data: a }, { data: t }] = await Promise.all([sb.rpc('is_admin'), sb.rpc('my_team')])
      if (admin ? !a : t !== me) onKicked()
      else { loadRooms(); loadMsgs() }
    }, 20000)
    const vis = () => { if (!document.hidden) { loadRooms(); loadMsgs() } }
    document.addEventListener('visibilitychange', vis)
    return () => { sb.removeChannel(ch); clearInterval(iv); document.removeEventListener('visibilitychange', vis) }
  }, [])

  const room = rooms.find(r => r.id === roomId)
  const inRoom = useMemo(() => msgs.filter(m => m.room_id === roomId), [msgs, roomId])
  const unread = (r: Room) => msgs.filter(m => m.room_id === r.id && m.id > (seen[r.id] || 0) && m.team !== me).length
  const totalUnread = rooms.filter(r => r.id !== roomId).reduce((s, r) => s + unread(r), 0)

  useEffect(() => {
    const last = inRoom[inRoom.length - 1]
    if (last && (seen[roomId] || 0) < last.id) {
      const n = { ...seen, [roomId]: last.id }; setSeen(n); localStorage.setItem(SEEN, JSON.stringify(n))
    }
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [inRoom.length, roomId])

  const send = async (e: React.FormEvent) => {
    e.preventDefault(); const b = text.trim(); if (!b || !roomId) return
    setText('')
    const { error } = await sb.rpc('send', { p_room: roomId, p_body: b, p_ann: admin && ann })
    if (error) { alert(error.message); setText(b) } else setAnn(false)
  }

  const membersLabel = (r: Room) => r.members === null ? 'wszyscy' : r.members.map(n => n).join(', ')

  return (
    <div className="app">
      <header>
        <button className="ghost" onClick={() => setSheet('rooms')}>
          ☰{totalUnread > 0 && <span className="dot">{totalUnread}</span>}
        </button>
        <div className="title"><b>{room?.name || '—'}</b><small>{room ? (room.members ? 'zespoły ' + membersLabel(room) : 'wszyscy') : ''}</small></div>
        <span className="me">{who(me)}</span>
      </header>

      <main>
        {inRoom.length === 0 && <p className="center muted">Jeszcze nic tu nie ma.</p>}
        {inRoom.map((m, i) => {
          const mine = m.team === me; const prev = inRoom[i - 1]
          const showName = !mine && (!prev || prev.team !== m.team || prev.ann)
          if (m.ann) return <div key={m.id} className="ann"><small>Ogłoszenie · {hhmm(m.created_at)}</small>{m.body}</div>
          return (
            <div key={m.id} className={'row ' + (mine ? 'mine' : '')}>
              {showName && <small className={'name' + (m.team === 0 ? ' adm' : '')}>{who(m.team)}</small>}
              <div className="bubble">{m.body}<time>{hhmm(m.created_at)}</time></div>
            </div>
          )
        })}
        <div ref={endRef} />
      </main>

      <form className="compose" onSubmit={send}>
        {admin && <button type="button" className={'annbtn' + (ann ? ' on' : '')} onClick={() => setAnn(a => !a)} title="Ogłoszenie">📣</button>}
        <input value={text} maxLength={500} onChange={e => setText(e.target.value)} placeholder={ann ? 'Ogłoszenie…' : 'Wiadomość…'} />
        <button disabled={!text.trim()}>➤</button>
      </form>

      {sheet === 'rooms' && (
        <Sheet onClose={() => setSheet('')} title="Pokoje">
          {rooms.map(r => (
            <button key={r.id} className={'item' + (r.id === roomId ? ' sel' : '')} onClick={() => { setRoomId(r.id); setSheet('') }}>
              <span><b>{r.name}</b><small>{r.members ? 'zespoły ' + membersLabel(r) : 'wszyscy'}</small></span>
              {unread(r) > 0 && r.id !== roomId && <span className="dot">{unread(r)}</span>}
            </button>
          ))}
          {admin && <button className="item accent" onClick={() => setSheet('admin')}>⚙ Panel admina</button>}
          <button className="item danger" onClick={() => { if (confirm('Wylogować? Będzie trzeba znowu wpisać hasło.')) onOut() }}>Wyloguj</button>
        </Sheet>
      )}
      {sheet === 'admin' && <Admin rooms={rooms} onClose={() => setSheet('')} />}
    </div>
  )
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="veil" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheethead"><b>{title}</b><button className="ghost" onClick={onClose}>✕</button></div>
        {children}
      </div>
    </div>
  )
}

function Admin({ rooms, onClose }: { rooms: Room[]; onClose: () => void }) {
  const [st, setSt] = useState<{ anon: boolean; teams: number; logged: number } | null>(null)
  const [pw, setPw] = useState<{ n: number | null; pass: string }[]>([])
  const [show, setShow] = useState(false)
  const [count, setCount] = useState(8)
  const [name, setName] = useState(''); const [pick, setPick] = useState<number[]>([])
  const load = async () => {
    const [{ data: s }, { data: p }] = await Promise.all([sb.rpc('admin_state'), sb.rpc('admin_passwords')])
    const s0 = (s as any[])?.[0]; if (s0) { setSt(s0); setCount(s0.teams) }
    setPw((p || []) as any)
  }
  useEffect(() => { load() }, [])
  const call = async (fn: string, args?: object, ask?: string) => {
    if (ask && !confirm(ask)) return
    const { error } = await sb.rpc(fn, args); if (error) alert(error.message); await load()
  }
  const teams = Array.from({ length: st?.teams || 0 }, (_, i) => i + 1)

  return (
    <Sheet title="Panel admina" onClose={onClose}>

      <section>
        <h3>Zespoły</h3>
        <p className="muted">Zalogowanych: {st?.logged ?? '…'} / {st?.teams ?? '…'}</p>
        <div className="line">
          <input type="number" min={2} max={20} value={count} onChange={e => setCount(+e.target.value)} />
          <button onClick={() => call('admin_set_teams', { p_count: count })}>Ustaw liczbę</button>
        </div>
        <label className="check"><input type="checkbox" checked={!!st?.anon} onChange={e => call('admin_set_anon', { p_anon: e.target.checked })} />
          Gram z wami (nie pokazuj mi, które hasło jest czyje)</label>
      </section>

      <section>
        <h3>Hasła</h3>
        <button onClick={() => setShow(s => !s)}>{show ? 'Ukryj' : 'Pokaż'} hasła</button>
        {show && <div className="pw">{pw.map((x, i) => <div key={i}><span>{x.n ? who(x.n) : '•'}</span><code>{x.pass}</code></div>)}</div>}
        {st?.anon && show && <p className="muted">Kolejność losowa — rozdaj hasła w ciemno.</p>}
        <button className="danger" onClick={() => call('admin_new_passwords', undefined, 'Nowe hasła dla wszystkich? Wszyscy zostaną wylogowani.')}>Nowe hasła</button>
      </section>

      <section>
        <h3>Nowy pokój</h3>
        <input value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder="Nazwa pokoju" />
        <div className="chips">{teams.map(n => (
          <button key={n} className={pick.includes(n) ? 'on' : ''} onClick={() => setPick(p => p.includes(n) ? p.filter(x => x !== n) : [...p, n].sort((a, b) => a - b))}>{n}</button>
        ))}</div>
        <button disabled={!name.trim() || pick.length === 0} onClick={async () => { await call('admin_room', { p_name: name, p_members: pick }); setName(''); setPick([]) }}>Utwórz</button>
        {rooms.filter(r => r.members).map(r => (
          <div key={r.id} className="line between"><span>{r.name} <small className="muted">({r.members!.join(', ')})</small></span>
            <button className="ghost danger" onClick={() => call('admin_delete_room', { p_room: r.id }, `Usunąć pokój „${r.name}” razem z wiadomościami?`)}>Usuń</button></div>
        ))}
      </section>

      <section>
        <h3>Koniec gry</h3>
        <p className="muted">Kasuje wszystkie wiadomości i pokoje (poza „Wszyscy”), daje nowe hasła i wylogowuje wszystkich.</p>
        <button className="danger" onClick={() => call('admin_wipe', undefined, 'Na pewno wyczyścić wszystko? Tego nie da się cofnąć.')}>Wyczyść wszystko</button>
      </section>
    </Sheet>
  )
}

function Owner({ onOut }: { onOut: () => void }) {
  const [link, setLink] = useState('')
  const newLink = async () => {
    if (!confirm('Nowy link admina? Poprzedni przestanie działać.')) return
    const { data, error } = await sb.rpc('owner_new_link'); if (error) return alert(error.message)
    const url = location.origin + location.pathname + '#admin=' + data
    setLink(url); try { await navigator.clipboard.writeText(url) } catch {}
  }
  const drop = async () => {
    if (!confirm('Wyłączyć link admina? Osoba z linkiem straci dostęp.')) return
    const { error } = await sb.rpc('owner_drop_link'); if (error) alert(error.message); else setLink('')
  }
  return (
    <div className="login">
      <h1>Link admina</h1>
      <p className="muted">Kto otworzy ten link, prowadzi grę: zespoły, hasła, pokoje, ogłoszenia. Ty nie widzisz czatu ani haseł. Nowy link unieważnia poprzedni.</p>
      <button onClick={newLink}>Wygeneruj link admina</button>
      {link && <><input readOnly value={link} onFocus={e => e.target.select()} style={{ fontSize: 14, letterSpacing: 0, textTransform: 'none', textAlign: 'left' }} /><p className="muted">Skopiowano. Wyślij go adminowi gry.</p></>}
      <button className="ghost danger" onClick={drop}>Wyłącz link</button>
      <button className="ghost" onClick={onOut}>Wyloguj</button>
    </div>
  )
}
