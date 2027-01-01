import { demoPhotos, DEMO } from './demo'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb } from './supabase'
import { ui, Dialogs } from './ui'
import { teamOf, isOpen } from './Draft'
import Rosters from './Rosters'
import Draft from './Draft'
import { useLayout, Splitters, Arrange } from './Layout'
import { useLook, Look } from './Look'
import { useBack } from './back'
import { usePush } from './push'
import { install, isApp, InstallBar, InstallHelp } from './Install'
const Board = lazy(() => import('./Board'))

type Msg = { id: number; room_id: string; team: number; ann: boolean; body: string; created_at: string; reply_to?: number | null; pinned?: boolean; pinned_by?: number | null; image?: string | null; sys?: boolean; deleted?: boolean; edited_at?: string | null }
type Me = { team: number } | null // 0 = admin

const photoUrl = (path: string) => demoPhotos.get(path) || sb.storage.from('photos').getPublicUrl(path).data.publicUrl
// zmniejsza zdjęcie do max 1600 px, JPEG (szybciej i mniej miejsca)
async function shrink(f: File): Promise<Blob> {
  if (f.type === 'image/gif') return f
  const img = await createImageBitmap(f).catch(() => null)
  if (!img) return f
  const k = Math.min(1, 1600 / Math.max(img.width, img.height))
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
  return await new Promise(r => c.toBlob(b => r(b || f), 'image/jpeg', 0.8))
}
const icon = (dot: boolean) => 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M10 8h44a8 8 0 0 1 8 8v26a8 8 0 0 1-8 8H26l-12 10v-10h-4a8 8 0 0 1-8-8V16a8 8 0 0 1 8-8z" fill="#3b6cf6"/>` +
  (dot ? `<circle cx="50" cy="14" r="13" fill="#ef5b5b" stroke="#0f1115" stroke-width="3"/>` : '') + `</svg>`)
const setIcon = (dot: boolean) => {
  let l = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l) }
  l.href = icon(dot)
}
setIcon(false)
// Kim jestem według serwera. ok=false: brak odpowiedzi (zasięg, uśpiony telefon) — wtedy NIE wylogowujemy.
async function whoAmI(): Promise<{ ok: boolean; team: number | null }> {
  await sb.auth.getSession() // odświeża token, jeśli wygasł w tle
  const [a, t] = await Promise.all([sb.rpc('is_admin'), sb.rpc('my_team')])
  if (a.error || t.error) return { ok: false, team: null }
  return { ok: true, team: a.data ? 0 : typeof t.data === 'number' ? t.data : null }
}
// hasło zespołu zapamiętane na tym urządzeniu: gdy sesja się zgubi, logujemy po cichu jeszcze raz
const KEY = 'czat.key'
const getKey = () => { try { return localStorage.getItem(KEY) || '' } catch { return '' } }
const setKey = (k: string) => { try { k ? localStorage.setItem(KEY, k) : localStorage.removeItem(KEY) } catch {} }
async function relogin(): Promise<number | null> {
  const k = getKey(); if (!k) return null
  const { data, error } = await sb.rpc('login', { p_pass: k })
  if (error) return null
  if (typeof data !== 'number' || data === 0) { setKey(''); return null }
  return data
}
export const teamLink = (pass: string) => location.origin + import.meta.env.BASE_URL + '#t=' + pass
// przeglądarka wbudowana w Messengera/Instagrama/Facebooka gubi logowanie
const inApp = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|MicroMessenger|Line\//i.test(navigator.userAgent)
function InAppBar() {
  const [hide, setHide] = useState(false)
  if (!inApp || hide) return null
  return <div className="inapp"><span>Otwierasz czat w przeglądarce Messengera — tu może Cię wylogowywać. Wybierz <b>⋯ → Otwórz w Safari/Chrome</b>, zaloguje Cię od razu.</span><button className="ghost" onClick={() => setHide(true)}>✕</button></div>
}
// nazwy w czacie: alias → losowa nazwa i zdjęcie (bez numeru zespołu z draftu)
let NAMES = new Map<number, { nick: string; avatar: string | null }>()
const who = (t: number) => (t === 0 ? 'Admin' : NAMES.size === 0 ? `Zespół ${t}` : NAMES.get(t)?.nick || 'Ktoś')
const COLORS = ['#e66b5b', '#e8a23b', '#57b46b', '#3fa7d6', '#7d6be0', '#d35fb7', '#4fb3a5', '#c9884a']
function Av({ t, s = 28, zoom }: { t: number; s?: number; zoom?: (src: string) => void }) {
  const st = { width: s, height: s, fontSize: Math.round(s * 0.4) }
  if (t === 0) return <span className="av adm" style={st}>A</span>
  const n = NAMES.get(t)
  if (n?.avatar) return <img className="av" src={photoUrl(n.avatar)} style={zoom ? { ...st, cursor: 'zoom-in' } : st} alt="" onClick={zoom && (ev => { ev.stopPropagation(); zoom(photoUrl(n.avatar!)) })} />
  const ini = (n?.nick || '?').replace(/^Le(?=\p{Lu})/u, '').split(' ').map(w => w[0]).join('').slice(0, 2)
  return <span className="av" style={{ ...st, background: COLORS[t % 8] }}>{ini}</span>
}
// zdjęcie profilowe: kwadrat 512 px
async function square(f: File): Promise<Blob> {
  const img = await createImageBitmap(f); const z = Math.min(img.width, img.height)
  const c = document.createElement('canvas'); c.width = c.height = 512
  c.getContext('2d')!.drawImage(img, (img.width - z) / 2, (img.height - z) / 2, z, z, 0, 0, 512, 512)
  return await new Promise(r => c.toBlob(b => r(b!), 'image/jpeg', 0.85))
}
const hhmm = (s: string) => new Date(s).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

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
      const h = new URLSearchParams(location.hash.slice(1)); let bad = ''
      // bez zasięgu ponawiamy, żeby nie zgubić linku
      const enter = async (pass: string) => {
        for (;;) {
          const { data, error } = await sb.rpc('login', { p_pass: pass })
          if (!error || error.code) { bad = error?.message || ''; return data }
          setErr('Brak połączenia, ponawiam…'); await new Promise(r => setTimeout(r, 3000))
        }
      }
      const tk = h.get('t')
      if (tk) {
        if (!inApp) history.replaceState(null, '', location.pathname) // w Messengerze link zostaje, żeby „Otwórz w Safari” też logowało
        const r = await enter(tk)
        if (typeof r === 'number' && r > 0) { setKey(tk.toUpperCase()); navigator.storage?.persist?.().catch(() => {}); setMe({ team: r }); setReady(true); return }
        bad ||= 'Ten link już nie działa. Poproś admina o nowy.'
      }
      const link = h.get('admin')
      if (link) {
        history.replaceState(null, '', location.pathname)
        const r = await enter(link)
        if (r === 0) { setMe({ team: 0 }); setReady(true); return }
        bad ||= 'Ten link admina już nie działa.'
      }
      // bez odpowiedzi serwera nie pokazujemy ekranu hasła — ponawiamy
      for (let i = 0; ; i++) {
        const w = await whoAmI()
        if (w.ok) {
          if (w.team !== null) setMe({ team: w.team })
          else { const r = await relogin(); if (r !== null) setMe({ team: r }) }
          break
        }
        setErr('Brak połączenia, ponawiam…')
        await new Promise(r => setTimeout(r, Math.min(1000 * 2 ** i, 8000)))
      }
      setErr(bad)
      setReady(true)
    })()
  }, [])

  return <><Dialogs /><Main ready={ready} me={me} setMe={setMe} err={err} /></>
}

function Main({ ready, me, setMe, err }: { ready: boolean; me: Me; setMe: (m: Me) => void; err: string }) {
  if (!ready) return <div className="center muted">{err || 'Łączenie…'}</div>
  const adminPage = /\/admin\/?$/.test(location.pathname)
  if (!me) return <><InAppBar /><Login onIn={t => setMe({ team: t })} err={err} admin={adminPage} /></>
  return <Chat me={me.team} onOut={async () => { setKey(''); await sb.rpc('logout'); setMe(null) }} onKicked={() => setMe(null)} />
}

function Login({ onIn, err, admin }: { onIn: (t: number) => void; err: string; admin: boolean }) {
  const [p, setP] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(err)
  const [draw, setDraw] = useState<{ open: boolean; left_count: number } | null>(null)
  const [got, setGot] = useState<{ n: number; pass: string } | null>(null)
  useEffect(() => { if (!admin) sb.rpc('draw_state').then(({ data }) => setDraw((data as any)?.[0] || null)) }, [])
  const doDraw = async () => {
    if (busy) return; setBusy(true); setMsg('')
    const { data, error } = await sb.rpc('draw'); setBusy(false)
    if (error) return setMsg(error.message)
    setGot((data as any)[0])
  }
  if (got) return (
    <div className="login">
      <h1>Zespół {got.n}</h1>
      <p className="muted">Twoje hasło — zapisz je, przyda się, jeśli się wylogujesz albo zmienisz telefon:</p>
      <code className="bigpass">{got.pass}</code>
      <p className="muted">Albo zapisz swój link — otwiera czat od razu, bez hasła:</p>
      <CopyLink pass={got.pass} />
      <button onClick={() => { setKey(got.pass); onIn(got.n) }}>Wchodzę</button>
    </div>
  )
  const go = async (pass: string) => {
    pass = pass.trim(); if (!pass || busy) return
    setBusy(true); setMsg('')
    const { data, error } = await sb.rpc('login', { p_pass: pass })
    setBusy(false)
    if (error) return setMsg(error.code ? error.message : 'Brak połączenia. Spróbuj jeszcze raz.')
    if (data === null || (admin && data !== 0)) return setMsg('Złe hasło.')
    if (data !== 0) setKey(pass.toUpperCase())
    onIn(data as number)
  }
  // wklejony cały link też działa; pełne hasło (5 znaków) loguje bez klikania
  const typed = (v: string) => { const m = /[#&]t=([a-z0-9]{5})/i.exec(v); setP(m ? m[1].toUpperCase() : v) }
  useEffect(() => {
    const c = p.replace(/[\s-]/g, ''); if (admin || !/^[a-z0-9]{5}$/i.test(c)) return
    const t = setTimeout(() => go(c), 500); return () => clearTimeout(t)
  }, [p])
  return (
    <form className="login" onSubmit={e => { e.preventDefault(); go(p) }}>
      <h1>{admin ? 'Admin' : 'Czat'}</h1>
      <p className="muted">{admin ? 'Wpisz hasło admina.' : 'Wpisz hasło od admina.'}</p>
      <input autoFocus autoCapitalize={admin ? 'off' : 'characters'} type={admin ? 'password' : 'text'} className={admin ? 'plain' : ''} autoComplete="off" value={p} onChange={e => typed(e.target.value)} placeholder="Hasło" spellCheck={false} enterKeyHint="go" />
      <button disabled={busy}>{busy ? 'Sprawdzam…' : 'Wejdź'}</button>
      {msg && <p className="err">{msg}</p>}
      {draw?.open && <>
        <p className="muted or">albo</p>
        <button type="button" className="draw" disabled={busy || draw.left_count === 0} onClick={doDraw}>🎲 Wylosuj zespół</button>
        <p className="muted small">{draw.left_count > 0 ? `Zostało numerów: ${draw.left_count}` : 'Wszystkie numery rozlosowane.'}</p>
      </>}
    </form>
  )
}

function CopyLink({ pass }: { pass: string }) {
  const [ok, setOk] = useState(false)
  const url = teamLink(pass)
  const copy = async () => { try { await navigator.clipboard.writeText(url); setOk(true); setTimeout(() => setOk(false), 1500) } catch { await ui.prompt('Skopiuj link:', url) } }
  return <button type="button" className="ghost link" onClick={copy}>{ok ? '✓ Skopiowano' : '🔗 Kopiuj link'}</button>
}

// własne emotki: w tekście i reakcjach zapisane jako :nazwa:
const CUSTOM: Record<string, string> = { ziom: import.meta.env.BASE_URL + 'emoji/ziom.svg', dusi: import.meta.env.BASE_URL + 'emoji/choke.svg', kumpel: import.meta.env.BASE_URL + 'emoji/kumpel.png', konstytucja: import.meta.env.BASE_URL + 'emoji/konstytucja.svg', flaszka: import.meta.env.BASE_URL + 'emoji/flaszka.svg', witek: import.meta.env.BASE_URL + 'emoji/e6.webp', wuja: import.meta.env.BASE_URL + 'emoji/e7.webp', kciuk: import.meta.env.BASE_URL + 'emoji/e8.webp', igor: import.meta.env.BASE_URL + 'emoji/e11.webp', prabut: import.meta.env.BASE_URL + 'emoji/e10.webp', bini: import.meta.env.BASE_URL + 'emoji/e12.webp', rookas: import.meta.env.BASE_URL + 'emoji/e13.webp', chylu: import.meta.env.BASE_URL + 'emoji/e15.webp', spoceniec: import.meta.env.BASE_URL + 'emoji/e16.webp', duzy: import.meta.env.BASE_URL + 'emoji/e17.webp', dyktator: import.meta.env.BASE_URL + 'emoji/e19.webp', sosa: import.meta.env.BASE_URL + 'emoji/e20.webp', cztery: import.meta.env.BASE_URL + 'emoji/e21.webp', eyetest: import.meta.env.BASE_URL + 'emoji/e22.webp', jasnychuj: import.meta.env.BASE_URL + 'emoji/e24.webp' }
const CRE = /:([a-z0-9_ąćęńóśźż]+):/gi
const isPhoto = (src: string) => !src.endsWith('.svg') // emotka ze zdjęcia: stuknięcie powiększa
type Zoom = (src: string) => void
const zoomProps = (src: string, zoom?: Zoom) => zoom && isPhoto(src) ? { style: { cursor: 'zoom-in' }, onClick: (ev: React.MouseEvent) => { ev.stopPropagation(); zoom(src) } } : {}
function E({ e, zoom }: { e: string; zoom?: Zoom }) {
  const m = /^:([a-z0-9_]+):$/.exec(e)
  return m && CUSTOM[m[1]] ? <img className="cemo" src={CUSTOM[m[1]]} alt={e} draggable={false} {...zoomProps(CUSTOM[m[1]], zoom)} /> : <>{e}</>
}
function Txt({ t, zoom }: { t: string; zoom?: Zoom }) {
  const out: React.ReactNode[] = []; let last = 0
  t.replace(CRE, (all, raw, i) => {
    const name = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') // „duży” = duzy
    if (!CUSTOM[name]) return all
    out.push(t.slice(last, i), <img key={i} className={'cemo' + (zoom && isPhoto(CUSTOM[name]) ? ' mag' : '')} src={CUSTOM[name]} alt={all} {...zoomProps(CUSTOM[name], zoom)} />); last = i + all.length; return all
  })
  out.push(t.slice(last)); return <>{out}</>
}
const EMOJI = ['🍆','😈','🥶','🤓','🥸','🤯','🫪','😩','😬','😎','😱','🗿','😼','🤝','🥵','🤬','🫨','✅','☠️','🤡','😜','🧐','🥀','🚬','😂','🤣','😅','😊','😍','😘','🤔','🙄','😏','😭','😡','🥳','🤫','🤐','😴','💀','👻','👀','🙈','🙏','👍','👎','👏','💪','✌️','🤞','🖕','❤️','💔','🔥','💯','❌','⚠️','🎉','🏆','🎲','🕵️','🗡️','💣','🍀','⏳']
// panel emotek: na górze własne ze zdjęć (rysunkowe .svg zostają tylko dla starych wiadomości), pod nimi zwykłe
const MAGIC = Object.keys(CUSTOM).filter(n => isPhoto(CUSTOM[n])).map(n => `:${n}:`)
const Emojis = ({ on, cls = '' }: { on: (e: string) => void; cls?: string }) => (
  <div className={'emoji' + cls}>{[MAGIC, EMOJI].map((l, i) => [<small key={i}>{i ? 'ZWYKŁE' : 'MAGICZNA'}</small>, l.map(e => <button key={e} type="button" onClick={() => on(e)}><E e={e} /></button>)])}</div>
)
const QUICK0 = ['👍','😂','❤️','😮','😡','👀']
const QKEY = 'czat.quick.v1'
const readQuick = (): string[] => { try { const q = JSON.parse(localStorage.getItem(QKEY) || ''); return Array.isArray(q) && q.length === 6 ? q : QUICK0 } catch { return QUICK0 } }
type Reac = { message_id: number; team: number; emoji: string }
type Out = { key: string; body: string; ann: boolean; reply: number | null; file?: Blob; preview?: string; failed?: boolean }

function Chat({ me: team, onOut, onKicked }: { me: number; onOut: () => void; onKicked: () => void }) {
  const [id, setId] = useState<number | null>(team === 0 ? 0 : null)
  const [nv, setNv] = useState(0)
  const loadNames = async () => {
    const [n, c] = await Promise.all([sb.rpc('team_names'), sb.rpc('chat_id')])
    if (!n.error && n.data) { NAMES = new Map((n.data as any[]).map(x => [x.alias, { nick: x.nick, avatar: x.avatar }])); setNv(v => v + 1) }
    if (!c.error && typeof c.data === 'number') setId(c.data)
    else if (c.error && /chat_id/.test(c.error.message)) setId(team) // stara baza bez nazw
    else if (c.error) setTimeout(loadNames, 3000)
    else setId(team) // brak nazwy po stronie serwera: pokaż czat po staremu
  }
  useEffect(() => {
    loadNames(); const iv = setInterval(loadNames, 60000)
    const vis = () => { if (!document.hidden) loadNames() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', vis) }
  }, [])
  if (id === null) return <div className="center muted">Łączenie…</div>
  return <ChatInner me={id} team={team} nv={nv} reloadNames={loadNames} onOut={onOut} onKicked={onKicked} />
}

function ChatInner({ me, team, nv, reloadNames, onOut, onKicked }: { me: number; team: number; nv: number; reloadNames: () => void; onOut: () => void; onKicked: () => void }) {
  const admin = me === 0
  const [roomId, setRoomId] = useState('')
  const [live, setLive] = useState(true)
  // karty u góry: 'chat' | 'picks' | 's<id arkusza>'
  const [page, setPage] = useState<string>(() => { const d = location.search === '?draft'; if (d) history.replaceState(history.state, '', location.pathname); if (matchMedia('(min-width: 1100px)').matches) return 'dash'; if (d) return 'picks'; try { const p = localStorage.getItem('czat.page') || 'chat'; return p === 'draft' ? 'picks' : p.startsWith('s') ? 'roster' : p } catch { return 'chat' } })
  const go = (p: string) => { setArrange(false); setPage(p); try { localStorage.setItem('czat.page', p) } catch {} }
  const wide = () => matchMedia('(min-width: 1100px)').matches
  const [side, setSide] = useState<'board' | 'roster'>(() => { try { return localStorage.getItem('czat.side') === 'roster' ? 'roster' : 'board' } catch { return 'board' } }) // prawa kolumna dashboardu na laptopie
  const goSide = (k: 'board' | 'roster') => { setSide(k); try { localStorage.setItem('czat.side', k) } catch {} }
  const look = useLook()
  const layout = useLayout(), [arrange, setArrange] = useState(false)
  const dash = page === 'dash', showChat = page === 'chat' || dash
  useEffect(() => { const f = () => { if (page === 'dash' && !wide()) setPage('chat') }; f(); addEventListener('resize', f); return () => removeEventListener('resize', f) }, [page])
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [reacs, setReacs] = useState<Reac[]>([])
  const [out, setOut] = useState<Out[]>([])
  const [sheet, setSheet] = useState<'' | 'menu' | 'admin' | 'pins' | 'quick' | 'profile' | 'look' | 'install'>('')
  const [editing, setEditing] = useState<Msg | null>(null)
  const [typing, setTyping] = useState<Record<number, number>>({})
  const chRef = useRef<RealtimeChannel | null>(null)
  const lastTyped = useRef(0)
  const [QUICK, setQuick] = useState(readQuick)
  const [slot, setSlot] = useState(0)
  const [more, setMore] = useState<number | null>(null)
  const [whoMsg, setWhoMsg] = useState<number | null>(null)
  const setQ = (i: number, e: string) => setQuick(q => { const n = [...q]; n[i] = e; try { localStorage.setItem(QKEY, JSON.stringify(n)) } catch {} ; return n })
  const [text, setText] = useState(''); const [ann, setAnn] = useState(false)
  const [emo, setEmo] = useState(false); const [pick, setPick] = useState<number | null>(null)
  const inRef = useRef<HTMLInputElement>(null)
  // na dole: trzyma się najnowszych; przewinięty wyżej: zostaje tam, także po zmianie karty
  const mainRef = useRef<HTMLElement>(null), atEnd = useRef(true), lastTop = useRef(0)
  const stick = () => { const el = mainRef.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight }
  const [reply, setReply] = useState<Msg | null>(null)
  const MYPINS = 'czat.pins.' + me
  const [myPins, setMyPins] = useState<number[]>(() => { try { return JSON.parse(localStorage.getItem(MYPINS) || '[]') } catch { return [] } })
  const toggleMyPin = (id: number) => setMyPins(p => { const n = p.includes(id) ? p.filter(x => x !== id) : [...p, id]; localStorage.setItem(MYPINS, JSON.stringify(n)); return n })
  const [flash, setFlash] = useState<number | null>(null)
  const jump = (id: number) => {
    setSheet(''); const el = document.getElementById('m' + id)
    if (!el) return ui.alert('Tej wiadomości już nie ma.')
    el.scrollIntoView({ block: 'center', behavior: 'smooth' }); setFlash(id); setTimeout(() => setFlash(null), 1400)
  }
  const short = (t: string) => !t ? '📷 Zdjęcie' : t.length > 70 ? t.slice(0, 70) + '…' : t

  const add = (list: Msg[]) => setMsgs(m => {
    const byId = new Map(m.map(x => [x.id, x])); list.forEach(x => byId.set(x.id, x))
    return [...byId.values()].sort((x, y) => x.id - y.id)
  })
  const [older, setOlder] = useState(true)
  const loadOlder = async () => {
    const first = msgs[0]; if (!first) return
    const el = document.querySelector('main'); const h = el?.scrollHeight || 0, top = el?.scrollTop || 0
    const { data } = await sb.from('messages').select('*').lt('id', first.id).order('id', { ascending: false }).limit(200)
    const l = (data || []) as Msg[]; if (l.length < 200) setOlder(false)
    atEnd.current = false; add(l)
    requestAnimationFrame(() => { if (el) el.scrollTop = top + el.scrollHeight - h })
  }
  const loadAll = async (reset = false) => {
    const { data: r } = await sb.from('rooms').select('id').is('members', null).limit(1)
    if (r?.[0]) setRoomId(r[0].id)
    const { data } = await sb.from('messages').select('*').order('id', { ascending: false }).limit(500)
    const list = ((data || []) as Msg[]).reverse()
    if (reset) { setMsgs(list); setOlder(list.length >= 500) } else add(list) // dociągnięcie nie gubi wczytanych starszych
    loadReacs()
  }
  const loadReacs = async () => {
    // serwer oddaje najwyżej 1000 wierszy: bierzemy te z najnowszych wiadomości
    const { data } = await sb.from('reactions').select('*').order('message_id', { ascending: false }).limit(1000); if (data) setReacs(data as Reac[])
  }

  useEffect(() => {
    loadAll()
    let t: number | undefined, wiped: number | undefined
    let ch: RealtimeChannel | null = null
    let retry: number | undefined
    let alive = true
    // połączenie na żywo; gdy telefon je zerwie (uśpienie, zmiana sieci), zakładamy nowe i dociągamy zaległe
    const connect = () => {
      if (!alive) return
      const old = ch; ch = null; if (old) sb.removeChannel(old)
      const c: RealtimeChannel = sb.channel('all-' + Date.now()); ch = c
      c
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, p => add([p.new as Msg]))
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, p => add([p.new as Msg]))
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, () => { clearTimeout(wiped); wiped = window.setTimeout(() => loadAll(true), 300) })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'reactions' }, () => { clearTimeout(t); t = window.setTimeout(loadReacs, 150) })
      c.subscribe(st => {
          if (!alive || ch !== c) return
          if (st === 'SUBSCRIBED') { setLive(true); loadAll() }
          else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') {
            setLive(false); clearTimeout(retry); retry = window.setTimeout(connect, 3000)
          }
        })
    }
    connect()
    // "pisze…": wspólny kanał dla wszystkich (sama nazwa w czacie, bez numeru zespołu)
    const ty = sb.channel('czat-typing')
      .on('broadcast', { event: 'typing' }, p => { const i = (p.payload as any)?.id; if (typeof i === 'number' && i !== me) setTyping(x => ({ ...x, [i]: Date.now() + 4000 })) })
      .subscribe()
    chRef.current = ty
    let misses = 0
    const check = async () => {
      // wyloguj tylko, gdy serwer DWA RAZY z rzędu odpowie, że nie jesteś już tym zespołem
      // i nie da się zalogować zapamiętanym hasłem
      const w = await whoAmI()
      if (!w.ok) return
      if (w.team === team) { misses = 0; return }
      if (w.team === null && team !== 0 && (await relogin()) === team) { misses = 0; connect(); return }
      if (++misses >= 2) onKicked()
    }
    const iv = setInterval(check, 30000)
    const vis = () => {
      if (document.hidden) return
      check()
      if (ch?.state !== 'joined') connect()
      loadAll() // zaległe od razu, bez czekania na połączenie
    }
    document.addEventListener('visibilitychange', vis)
    window.addEventListener('online', vis)
    return () => { alive = false; sb.removeChannel(ty); if (ch) sb.removeChannel(ch); clearInterval(iv); clearTimeout(retry); document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', vis) }
  }, [])

  useLayoutEffect(stick, [msgs, reacs, out])
  useLayoutEffect(() => {
    const el = mainRef.current; if (!el) return
    if (atEnd.current) stick(); else el.scrollTop = lastTop.current
    const ro = new ResizeObserver(stick); ro.observe(el); return () => ro.disconnect() // klawiatura, układ
  }, [showChat])

  // nowe wiadomości, gdy karta jest w tle: tytuł miga, ikonka z kropką
  const [away, setAway] = useState(0)
  const lastSeen = useRef(0)
  useEffect(() => {
    const last = msgs[msgs.length - 1]
    if (!last) return
    const bg = document.hidden || !document.hasFocus()
    if (!bg) { lastSeen.current = last.id; return }
    if (!lastSeen.current) { lastSeen.current = last.id; return }
    setAway(msgs.filter(m => m.id > lastSeen.current && m.team !== me).length)
  }, [msgs])
  useEffect(() => {
    const back = () => { if (!document.hidden && document.hasFocus()) { setAway(0); const l = msgs[msgs.length - 1]; if (l) lastSeen.current = l.id } }
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back)
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [msgs])
  useEffect(() => {
    setIcon(away > 0)
    if (!away) { document.title = 'Czat'; return }
    let on = true
    const label = `(${away}) ${away === 1 ? 'Nowa wiadomość' : 'Nowe wiadomości'}`
    document.title = label
    const iv = setInterval(() => { on = !on; document.title = on ? label : 'Czat' }, 1200)
    return () => clearInterval(iv)
  }, [away])

  const send = async (body: string, isAnn: boolean, rep: number | null, key = String(Date.now() + Math.random()), file?: Blob, preview?: string) => {
    setOut(o => [...o.filter(x => x.key !== key), { key, body, ann: isAnn, reply: rep, file, preview }])
    atEnd.current = true
    let image: string | null = null
    if (file) {
      const { data: u } = await sb.auth.getUser()
      const ext = file.type === 'image/gif' ? 'gif' : 'jpg'
      image = `${u.user?.id}/${crypto.randomUUID()}.${ext}`
      const up = await sb.storage.from('photos').upload(image, file, { contentType: file.type || 'image/jpeg' })
      if (up.error) return setOut(o => o.map(x => x.key === key ? { ...x, failed: true } : x))
    }
    const { data, error } = await sb.rpc('send', { p_room: roomId, p_body: body, p_ann: isAnn, p_reply: rep, p_image: image })
    if (error) return setOut(o => o.map(x => x.key === key ? { ...x, failed: true } : x))
    if (data) add([data as Msg])
    setOut(o => o.filter(x => x.key !== key))
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); const b = text.trim()
    if (editing) {
      if (!b && !editing.image) return
      const m = editing; setEditing(null); setText(''); setEmo(false)
      add([{ ...m, body: b, edited_at: new Date().toISOString() }])
      const { error } = await sb.rpc('edit_msg', { p_id: m.id, p_body: b }); if (error) { ui.alert(error.message); add([m]) }
      return
    }
    if (!b || !roomId) return
    setText(''); setEmo(false); send(b, admin && ann, reply?.id ?? null); setAnn(false); setReply(null)
  }
  const react = async (id: number, emoji: string) => {
    setPick(null)
    // od razu na ekranie, serwer potwierdzi
    setReacs(r => r.some(x => x.message_id === id && x.team === me && x.emoji === emoji)
      ? r.filter(x => !(x.message_id === id && x.team === me && x.emoji === emoji))
      : [...r, { message_id: id, team: me, emoji }])
    const { error } = await sb.rpc('react', { p_msg: id, p_emoji: emoji }); if (error) loadReacs()
  }
  const reacBy = useMemo(() => { const m = new Map<number, Reac[]>(); reacs.forEach(r => { const l = m.get(r.message_id); l ? l.push(r) : m.set(r.message_id, [r]) }); return m }, [reacs])
  const reacFor = (id: number) => {
    const g = new Map<string, number[]>()
    reacBy.get(id)?.forEach(r => g.set(r.emoji, [...(g.get(r.emoji) || []), r.team]))
    return [...g.entries()]
  }
  const byId = new Map(msgs.map(m => [m.id, m]))
  const pinnedAll = msgs.filter(m => m.pinned)
  const quote = (id?: number | null) => {
    if (!id) return null; const q = byId.get(id)
    return <div className="quote" onClick={ev => { ev.stopPropagation(); jump(id) }}><b>{q ? who(q.team) : ''}</b>{q && !q.deleted ? <Txt t={short(q.body)} /> : 'wiadomość usunięta'}</div>
  }
  const actions = (m: Msg) => (
    <div className="quick" onClick={ev => ev.stopPropagation()}>
      {QUICK.map((e, i) => <button key={i} onClick={() => react(m.id, e)}><E e={e} /></button>)}
      <button title="Inna reakcja" onClick={() => { setMore(m.id); setPick(null) }}>➕</button>
      {!m.sys && <><span className="sep" />
      <button title="Odpowiedz" onClick={() => { setReply(m); setPick(null); inRef.current?.focus() }}>↩︎</button>
      <button title={myPins.includes(m.id) ? 'Odepnij u mnie' : 'Przypnij dla mnie'} className={myPins.includes(m.id) ? 'on' : ''} onClick={() => { toggleMyPin(m.id); setPick(null) }}>🔖</button>
      {canEdit(m) && <button title="Edytuj" onClick={() => { setReply(null); setEditing(m); setText(m.body); setPick(null); inRef.current?.focus() }}>✏️</button>}
      {m.team === me && !m.sys && <button title="Usuń" onClick={() => del(m)}>🗑</button>}
      {(!m.pinned || admin || m.pinned_by === me) && <button title={m.pinned ? 'Odepnij dla wszystkich' : 'Przypnij dla wszystkich'} className={m.pinned ? 'on' : ''} onClick={async () => { setPick(null); const { error } = await sb.rpc('pin', { p_msg: m.id, p_pin: !m.pinned }); if (error) ui.alert(error.message) }}>📌</button>}</>}
    </div>
  )
  const [view, setView] = useState('')
  const zoom = (src: string) => setView('@' + src) // profilowe: mały kwadrat, powiększamy
  const fileRef = useRef<HTMLInputElement>(null)
  const pickPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f || !roomId) return
    const blob = await shrink(f)
    if (blob.size > 5 * 1024 * 1024) return ui.alert('Za duże zdjęcie (max 5 MB).')
    const b = text.trim(); setText(''); setEmo(false)
    send(b, admin && ann, reply?.id ?? null, undefined, blob, URL.createObjectURL(blob)); setAnn(false); setReply(null)
  }
  const pic = (src: string) => <img className="photo" src={src} alt="" loading="lazy" onClick={ev => { ev.stopPropagation(); setView(src) }} />
  const insertEmoji = (e: string) => { setText(t => (t + e).slice(0, 500)); inRef.current?.focus() }
  const typed = (v: string) => {
    setText(v)
    if (v && Date.now() - lastTyped.current > 2500) { lastTyped.current = Date.now(); chRef.current?.send({ type: 'broadcast', event: 'typing', payload: { id: me } }) }
  }
  useEffect(() => { // "pisze…" znika po 4 s; nowa wiadomość od kogoś kasuje jego "pisze…"
    const iv = setInterval(() => setTyping(x => { const n = Object.fromEntries(Object.entries(x).filter(([, t]) => t > Date.now())); return Object.keys(n).length === Object.keys(x).length ? x : n }), 1000)
    return () => clearInterval(iv)
  }, [])
  useEffect(() => { const l = msgs[msgs.length - 1]; if (l && typing[l.team]) setTyping(x => { const n = { ...x }; delete n[l.team]; return n }) }, [msgs.length])
  const typers = Object.keys(typing).map(Number)
  // draft w tle: czy teraz moja kolej (także gdy jestem w zakładce Czat)
  const [myTurn, setMyTurn] = useState(false)
  useEffect(() => {
    if (team <= 0) return
    const check = async () => {
      const { data } = await sb.from('drafts').select('*').in('status', ['live', 'setup'])
      setMyTurn(((data || []) as any[]).some(d => isOpen(d) && teamOf(d, d.cur) === team))
    }
    check()
    const c = sb.channel('turn-' + Date.now()).on('postgres_changes', { event: '*', schema: 'public', table: 'drafts' }, check).subscribe()
    const iv = setInterval(check, 30000)
    const vis = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', vis)
    return () => { sb.removeChannel(c); clearInterval(iv); document.removeEventListener('visibilitychange', vis) }
  }, [])
  useEffect(() => {
    if (!myTurn) return
    try { navigator.vibrate?.([200, 100, 200]) } catch {}
    try { // krótki dźwięk
      const a = new AudioContext(); const o = a.createOscillator(); const g = a.createGain()
      o.frequency.value = 880; o.connect(g); g.connect(a.destination); g.gain.setValueAtTime(0.15, a.currentTime)
      g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.6); o.start(); o.stop(a.currentTime + 0.6)
    } catch {}
    let on = true; document.title = '🏀 Twoja kolej!'
    const iv = setInterval(() => { on = !on; document.title = on ? '🏀 Twoja kolej!' : 'Czat' }, 1000)
    return () => { clearInterval(iv); document.title = 'Czat' }
  }, [myTurn])
  // ===== karty z licznikami nieprzeczytanych (zapamiętane w telefonie) =====
  const SEEN = 'czat.seen.' + me + '.'
  const getSeen = (k: string) => { try { return localStorage.getItem(SEEN + k) } catch { return null } }
  const putSeen = (k: string, v: string) => { try { localStorage.setItem(SEEN + k, v) } catch {} }
  const nowIso = () => new Date().toISOString()
  const [badge, setBadge] = useState<Record<string, number>>({})
  const [seenChat, setSeenChat] = useState<number>(() => +(getSeen('chat') || 0))
  const lastOther = (() => { for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i].sys) return msgs[i].id; return 0 })()
  useEffect(() => { // pierwsze uruchomienie: nie liczymy całej historii
    if (!getSeen('chat') && lastOther) { putSeen('chat', String(lastOther)); setSeenChat(lastOther) }
  }, [lastOther])
  useEffect(() => {
    if (showChat && !document.hidden && lastOther > seenChat) { putSeen('chat', String(lastOther)); setSeenChat(lastOther) }
  }, [page, lastOther, away])
  const chatN = showChat ? 0 : msgs.filter(m => !m.sys && !m.deleted && m.team !== me && m.id > seenChat).length
  const cnt = async (q: any) => { const r = await q; return r.error ? 0 : r.count || 0 }
  const recount = async () => {
    for (const k of ['picks', 'roster']) if (!getSeen(k)) putSeen(k, nowIso())
    const [pk, ro, ce] = await Promise.all([
      cnt(sb.from('draft_picks').select('no', { count: 'exact', head: true }).not('player', 'is', null).gt('at', getSeen('picks')!)),
      cnt(sb.from('rotations').select('idx', { count: 'exact', head: true }).gt('at', getSeen('roster')!)),
      cnt(sb.from('sheet_cells').select('r', { count: 'exact', head: true }).gt('at', getSeen('roster')!))])
    setBadge({ picks: pk, roster: ro + ce })
  }
  const pageRef = useRef(page); pageRef.current = page
  useEffect(() => {
    let t: number | undefined
    const later = () => { clearTimeout(t); t = window.setTimeout(() => { if (pageRef.current === 'dash') { putSeen('picks', nowIso()); putSeen('roster', nowIso()) } else if (pageRef.current !== 'chat') putSeen(pageRef.current, nowIso()); recountRef.current() }, 600) }
    const c = sb.channel('badges-' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_picks' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rotations' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sheet_cells' }, later)
      .subscribe()
    const vis = () => { if (!document.hidden) recountRef.current() }
    document.addEventListener('visibilitychange', vis)
    const iv = setInterval(() => recountRef.current(), 60000)
    return () => { sb.removeChannel(c); clearTimeout(t); clearInterval(iv); document.removeEventListener('visibilitychange', vis) }
  }, [])
  const recountRef = useRef(recount); recountRef.current = recount
  useEffect(() => { if (dash) { putSeen('picks', nowIso()); putSeen('roster', nowIso()) } else if (page !== 'chat') putSeen(page, nowIso()); recount() }, [page])
  const n = (k: string) => (page === k ? 0 : badge[k] || 0)
  const Badge = ({ v }: { v: number }) => v > 0 ? <b className="badge">{v > 99 ? '99+' : v}</b> : null
  useEffect(() => { if (pick !== null) requestAnimationFrame(() => document.getElementById('m' + pick)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })) }, [pick])
  const canEdit = (m: Msg) => m.team === me && !m.deleted && !m.sys && Date.now() - Date.parse(m.created_at) < 15 * 60e3
  const del = async (m: Msg) => {
    setPick(null); if (!await ui.confirm('Usunąć wiadomość? Zostanie „wiadomość usunięta”.')) return
    add([{ ...m, body: '', image: null, deleted: true, pinned: false }])
    const { data, error } = await sb.rpc('delete_msg', { p_id: m.id }); if (error) { ui.alert(error.message); add([m]); return }
    if (data) sb.storage.from('photos').remove([data as string])
  }
  // gesty jak w Messengerze: przytrzymaj = reakcje, przesuń w prawo = odpowiedz
  const gest = useRef<{ x: number; y: number; moved: boolean; timer?: number } | null>(null)
  const [swipe, setSwipe] = useState<{ id: number; dx: number } | null>(null)
  const swipeRef = useRef(swipe); swipeRef.current = swipe
  const emoZoom = (src: string) => { if (!gest.current?.moved) zoom(src) } // przytrzymanie dalej otwiera menu
  const press = (m: Msg) => m.deleted ? {} : ({
    onClick: (ev: React.MouseEvent) => { ev.stopPropagation(); if (gest.current?.moved) return; setPick(pick === m.id ? null : m.id) },
    onContextMenu: (ev: React.MouseEvent) => { ev.preventDefault(); setPick(m.id) },
    onTouchStart: (ev: React.TouchEvent) => {
      const t = ev.touches[0]; const g = { x: t.clientX, y: t.clientY, moved: false, timer: 0 }; gest.current = g
      g.timer = window.setTimeout(() => { if (!g.moved) { g.moved = true; navigator.vibrate?.(12); setPick(m.id) } }, 420)
    },
    onTouchMove: (ev: React.TouchEvent) => {
      const g = gest.current; if (!g) return; const t = ev.touches[0]; const dx = t.clientX - g.x, dy = t.clientY - g.y
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { clearTimeout(g.timer); g.moved = true; if (swipeRef.current) setSwipe(null); return }
      if (dx > 8) { clearTimeout(g.timer); g.moved = true; setSwipe({ id: m.id, dx: Math.min(dx, 80) }) }
    },
    onTouchEnd: () => {
      const g = gest.current; if (g) clearTimeout(g.timer)
      if (swipeRef.current && swipeRef.current.dx >= 60) { navigator.vibrate?.(8); setEditing(null); setReply(m); inRef.current?.focus() }
      setSwipe(null); setTimeout(() => { if (gest.current === g) gest.current = null }, 60)
    },
  })
  const push = usePush(team, () => { setSheet(''); go(wide() ? 'dash' : 'picks') })
  // ktoś odpowiedział na moją wiadomość: pasek u góry, aż ją zobaczę
  const [seenR, setSeenR] = useState<{ from: number; ids: number[] }>(() => { try { return JSON.parse(getSeen('reply') || '') } catch { return { from: 0, ids: [] } } })
  const saveR = (v: typeof seenR) => { putSeen('reply', JSON.stringify(v)); setSeenR(v) }
  const sawR = (id: number) => { if (!seenR.ids.includes(id)) saveR({ ...seenR, ids: [...seenR.ids, id].slice(-200) }) }
  useEffect(() => { if (!seenR.from && lastOther) saveR({ from: lastOther, ids: [] }) }, [lastOther]) // pierwsze uruchomienie: bez starych
  const replies = seenR.from ? msgs.filter(m => m.id > seenR.from && m.reply_to && !m.sys && !m.deleted && m.team !== me && byId.get(m.reply_to)?.team === me && !seenR.ids.includes(m.id)) : []
  const rep = replies[0]
  useEffect(() => {
    const el = rep && showChat && document.getElementById('m' + rep.id); if (!el) return
    const io = new IntersectionObserver(l => { if (l.some(x => x.isIntersecting) && !document.hidden) sawR(rep.id) }, { threshold: .6 })
    io.observe(el); return () => io.disconnect()
  }, [rep?.id, showChat, away])
  const openR = () => { const { id } = rep; sawR(id); if (!showChat) go('chat'); setTimeout(() => jump(id), 80) }
  const home = wide() ? 'dash' : 'chat'
  useBack(page !== home, () => go(home))
  useBack(arrange, () => setArrange(false)); useBack(emo, () => setEmo(false)); useBack(pick !== null, () => setPick(null))
  useBack(sheet !== '', () => setSheet('')); useBack(whoMsg !== null, () => setWhoMsg(null)); useBack(more !== null, () => setMore(null)); useBack(view !== '', () => setView(''))
  const doInstall = () => { setSheet(''); install(getKey, () => setSheet('install')) }
  const profFile = useRef<HTMLInputElement>(null)
  const setPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    const b = await square(f).catch(() => null); if (!b) return ui.alert('Nie mogę odczytać zdjęcia.')
    const { data: u } = await sb.auth.getUser()
    const path = `${u.user?.id}/avatar-${crypto.randomUUID()}.jpg`
    const up = await sb.storage.from('photos').upload(path, b, { contentType: 'image/jpeg' }); if (up.error) return ui.alert(up.error.message)
    const old = NAMES.get(me)?.avatar
    const { error } = await sb.rpc('set_avatar', { p_path: path }); if (error) return ui.alert(error.message)
    if (old && old.startsWith(u.user?.id + '/')) sb.storage.from('photos').remove([old]) // stare zdjęcie z tego telefonu
    reloadNames()
  }

  // lista rysuje się tylko, gdy coś się w niej zmieni, a nie przy każdej literze
  const rows = useMemo(() => msgs.map((m, i) => {
      const mine = m.team === me; const prev = msgs[i - 1]; const next = msgs[i + 1]
      const brk = (a?: Msg, b?: Msg) => !a || !b || a.team !== b.team || !!a.ann || !!a.sys || !!b.ann || !!b.sys || Date.parse(b.created_at) - Date.parse(a.created_at) > 5 * 60e3
      const first = brk(prev, m), last = brk(m, next)
      const showName = !mine && first
      const rs = reacFor(m.id)
      const reactBar = rs.length > 0 && <div className="reacs">{rs.map(([e, ts]) => (
        <button key={e} className={ts.includes(me) ? 'on' : ''} title={ts.map(who).join(', ')} onClick={ev => { ev.stopPropagation(); setWhoMsg(m.id) }}><E e={e} />{ts.length > 1 && <small>{ts.length}</small>}</button>
      ))}</div>
      const picker = pick === m.id && actions(m)
      const marks = <>{m.pinned && <span className="pin">📌</span>}{myPins.includes(m.id) && <span className="pin">🔖</span>}</>
      if (m.sys) return <div key={m.id} id={'m' + m.id} className="sysrow"><div className="sys" onClick={ev => { ev.stopPropagation(); setPick(pick === m.id ? null : m.id) }}>🏀 {m.body}<time>{hhmm(m.created_at)}</time></div>{picker}{reactBar}</div>
      if (m.ann) return <div key={m.id} id={'m' + m.id} className={'ann' + (flash === m.id ? ' flash' : '')} onClick={ev => { ev.stopPropagation(); setPick(pick === m.id ? null : m.id) }}><small>Ogłoszenie · {hhmm(m.created_at)} {marks}</small>{quote(m.reply_to)}{m.image && pic(photoUrl(m.image))}<Txt t={m.body} zoom={emoZoom} />{picker}{reactBar}</div>
      return (
        <div key={m.id} id={'m' + m.id} className={'row ' + (mine ? 'mine' : '') + (first ? ' first' : '') + (last ? ' last' : '') + (flash === m.id ? ' flash' : '')}>
          {showName && <small className={'name' + (m.team === 0 ? ' adm' : '')}>{who(m.team)}</small>}
          <div className="mline">
            {!mine && <span className="avslot">{last && <Av t={m.team} zoom={zoom} />}</span>}
            {swipe?.id === m.id && <span className="swipehint" style={{ opacity: swipe.dx / 60 }}>↩︎</span>}
            <div className={'bubble' + (m.deleted ? ' del' : '')} style={swipe?.id === m.id ? { transform: `translateX(${swipe.dx}px)` } : undefined} {...press(m)}>
              {m.deleted ? <i>wiadomość usunięta</i> : <>{quote(m.reply_to)}{m.image && pic(photoUrl(m.image))}<Txt t={m.body} zoom={emoZoom} /></>}
              <time>{marks}{m.edited_at && !m.deleted ? 'edytowano · ' : ''}{hhmm(m.created_at)}</time></div>
          </div>
          {picker}{reactBar}
        </div>
      )
    }), [msgs, reacBy, pick, myPins, flash, swipe, nv, QUICK])

  return (
    <div className={'app' + (dash ? ' dash side-' + side + layout.cls : '') + look.cls} style={{ ...(dash ? layout.style : {}), ...look.style }}>
      <InAppBar />
      {!inApp && !DEMO && <InstallBar onInstall={doInstall} />}
      <header>
        <button className="mebtn" onClick={() => setSheet(admin ? 'menu' : 'profile')}>{!live && <span className="off" title="łączenie…" />}<Av t={me} s={26} /><span className="nm">{who(me)}</span></button>
        <button className="ghost" onClick={() => setSheet('pins')} aria-label="Przypięte">📌{myPins.length + pinnedAll.length > 0 && <span className="dot">{myPins.length + pinnedAll.length}</span>}</button>
        <button className="ghost" onClick={() => setSheet('menu')} aria-label="Menu">☰</button>
      </header>
      <nav className="cards">
        <button className={'pconly' + (dash ? ' on' : '')} onClick={() => go('dash')}>DASHBOARD</button>
        <button className={page === 'chat' ? 'on' : ''} onClick={() => go('chat')}>CHAT<Badge v={chatN} /></button>
        <button className={(page === 'picks' ? 'on' : '') + (myTurn ? ' turn' : '')} onClick={() => go('picks')}>DRAFT<Badge v={n('picks')} /></button>
        <button className={page === 'roster' ? 'on' : ''} onClick={() => go('roster')}>SKŁADY<Badge v={n('roster')} /></button>
        <button className={page === 'board' ? 'on' : ''} onClick={() => go('board')}>BOARD</button>
      </nav>
      {rep && <div className="repbar"><button onClick={openR}><small>{who(rep.team)} odpowiada Ci{replies.length > 1 ? ` (+${replies.length - 1})` : ''}</small><Txt t={short(rep.body)} /></button><button className="ghost" aria-label="Zamknij" onClick={() => saveR({ from: replies[replies.length - 1].id, ids: [] })}>✕</button></div>}
      {dash && (arrange ? <Arrange l={layout} onDone={() => setArrange(false)} /> : <Splitters l={layout} />)}
      {(page === 'picks' || dash) && <div className="dcol"><Draft me={team} /></div>}
      {dash && <nav className="side">{([['board', 'BOARD'], ['roster', 'SKŁADY']] as const).map(([k, t]) => <button key={k} className={side === k ? 'on' : ''} onClick={() => goSide(k)}>{t}</button>)}</nav>}
      {(page === 'board' || dash) && <div className="bcol"><Suspense fallback={null}><Board /></Suspense></div>}
      {(page === 'roster' || dash) && <div className="rcol"><Rosters me={team} /></div>}
      {showChat && <div className="chatcol">
      {pinnedAll.length > 0 && <button className="pinbar" onClick={() => jump(pinnedAll[pinnedAll.length - 1].id)}>
        <span>📌</span><span><small>Przypięte{pinnedAll.length > 1 ? ` (${pinnedAll.length})` : ''}</small><Txt t={short(pinnedAll[pinnedAll.length - 1].body)} /></span></button>}

      <><main ref={mainRef} onLoadCapture={stick} onScroll={e => { const el = e.currentTarget; lastTop.current = el.scrollTop; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }} onClick={() => setPick(null)}>
        {older && msgs.length >= 200 && <button className="ghost older" onClick={loadOlder}>↑ Wcześniejsze wiadomości</button>}
        {msgs.length === 0 && out.length === 0 && <p className="center muted">Jeszcze nic tu nie ma.</p>}
        {rows}
        {out.map(o => (
          <div key={o.key} className="row mine pending">
            <div className="bubble">{quote(o.reply)}{o.preview && <img className="photo" src={o.preview} alt="" />}<Txt t={o.body} /><time>{o.failed ? '!' : '…'}</time></div>
            {o.failed && <button className="ghost retry" onClick={() => send(o.body, o.ann, o.reply, o.key, o.file, o.preview)}>Nie wysłano — ponów</button>}
          </div>
        ))}
      </main>

      {typers.length > 0 && <div className="typing"><span className="dots"><i /><i /><i /></span>{typers.map(who).join(', ')} {typers.length > 1 ? 'piszą' : 'pisze'}…</div>}
      {editing && <div className="replying"><div><small>Edytujesz wiadomość</small><Txt t={short(editing.body)} /></div><button className="ghost" onClick={() => { setEditing(null); setText('') }}>✕</button></div>}
      {reply && <div className="replying"><div><small>Odpowiedź do: {who(reply.team)}</small><Txt t={short(reply.body)} /></div><button className="ghost" onClick={() => setReply(null)}>✕</button></div>}
      {emo && <Emojis on={insertEmoji} />}
      <form className="compose" onSubmit={submit}>
        {admin && <button type="button" className={'annbtn' + (ann ? ' on' : '')} onClick={() => setAnn(a => !a)} title="Ogłoszenie">📣</button>}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickPhoto} />
        <button type="button" className="annbtn" onClick={() => fileRef.current?.click()} aria-label="Zdjęcie">📷</button>
        <button type="button" className={'annbtn' + (emo ? ' on2' : '')} onClick={() => setEmo(v => !v)} aria-label="Emotki">🙂</button>
        <input ref={inRef} value={text} maxLength={500} onChange={e => typed(e.target.value)} placeholder={editing ? 'Popraw wiadomość…' : ann ? 'Ogłoszenie…' : 'Wiadomość…'} />
        <button disabled={!text.trim() && !editing?.image}>{editing ? '✓' : '➤'}</button>
      </form></></div>}

      {sheet === 'menu' && (
        <Sheet onClose={() => setSheet('')} title="Menu">
          {!admin && <button className="item" onClick={() => setSheet('profile')}><span><b>Mój profil</b><small>{who(me)}</small></span></button>}
          {dash && <button className="item" onClick={() => { setSheet(''); setArrange(true) }}><span><b>Ułóż dashboard</b><small>Zamień okna miejscami</small></span></button>}
          <button className="item" onClick={() => setSheet('look')}><span><b>Wygląd</b><small>Wielkość liter i czcionka</small></span></button>
          <button className="item" onClick={() => setSheet('quick')}><span><b>Szybkie reakcje</b><small>{QUICK.map((e, i) => <E key={i} e={e} />)}</small></span></button>
          {team > 0 && <button className="item" disabled={push.busy} onClick={push.toggle}><span><b>Powiadomienie o moim picku</b><small>{push.on ? 'Włączone' : 'Wyłączone'}</small></span></button>}
          {!isApp && !DEMO && <button className="item" onClick={doInstall}><span><b>Zainstaluj aplikację</b><small>Ikona na ekranie, bez paska przeglądarki</small></span></button>}
          {admin && <button className="item accent" onClick={() => setSheet('admin')}>⚙ Panel admina</button>}
          <button className="item danger" onClick={async () => { if (await ui.confirm('Wylogować? Będzie trzeba znowu wpisać hasło.')) onOut() }}>Wyloguj</button>
        </Sheet>
      )}
      {sheet === 'profile' && (
        <Sheet onClose={() => setSheet('')} title="Mój profil">
          <div className="profile">
            <Av t={me} s={96} zoom={zoom} />
            <b>{who(me)}</b>
            <p className="muted">Nazwę wylosował system — tak widzą Cię inni. Numer zespołu z draftu zna tylko serwer{team > 0 ? ` (Twój: #${team})` : ''}.</p>
            <input ref={profFile} type="file" accept="image/*" hidden onChange={setPhoto} />
            <button onClick={() => profFile.current?.click()}>📷 {NAMES.get(me)?.avatar ? 'Zmień zdjęcie' : 'Dodaj zdjęcie'}</button>
            {NAMES.get(me)?.avatar && <button className="ghost danger" onClick={async () => { const { error } = await sb.rpc('set_avatar', { p_path: null }); if (error) ui.alert(error.message); else reloadNames() }}>Usuń zdjęcie</button>}
            {team > 0 && getKey() && <div className="mylogin"><p className="muted">Logowanie na innym urządzeniu. Hasło:</p><b className="mypass">{getKey()}</b><CopyLink pass={getKey()} /></div>}
          </div>
        </Sheet>
      )}
      {view && <div className="viewer" onClick={() => setView('')}><img className={view[0] === '@' ? 'big' : ''} src={view.replace(/^@/, '')} alt="" /></div>}
      {whoMsg !== null && (
        <Sheet onClose={() => setWhoMsg(null)} title="Reakcje">
          {reacFor(whoMsg).length === 0 && <p className="muted">Brak reakcji.</p>}
          {reacFor(whoMsg).map(([e, ts]) => (
            <div key={e} className="whorow">
              <span className="big"><E e={e} zoom={zoom} /></span>
              <span className="teams">{ts.slice().sort((a, b) => a - b).map(t => <span key={t} className={t === me ? 'me2' : ''}>{who(t)}</span>)}</span>
              <button className={ts.includes(me) ? 'ghost danger' : 'ghost'} onClick={() => react(whoMsg, e)}>{ts.includes(me) ? 'Zdejmij' : 'Też'}</button>
            </div>
          ))}
        </Sheet>
      )}
      {more !== null && (
        <Sheet onClose={() => setMore(null)} title="Reakcja">
          <Emojis cls=" sheetgrid" on={e => { react(more, e); setMore(null) }} />
        </Sheet>
      )}
      {sheet === 'quick' && (
        <Sheet onClose={() => setSheet('')} title="Szybkie reakcje">
          <p className="muted">Stuknij miejsce, potem emotkę, którą chcesz tam mieć.</p>
          <div className="slots">{QUICK.map((e, i) => <button key={i} className={i === slot ? 'on' : ''} onClick={() => setSlot(i)}><E e={e} /></button>)}</div>
          <Emojis cls=" sheetgrid" on={e => { setQ(slot, e); setSlot(s => (s + 1) % 6) }} />
          <button className="ghost" onClick={() => { setQuick(QUICK0); try { localStorage.removeItem(QKEY) } catch {} }}>Przywróć domyślne</button>
        </Sheet>
      )}
      {sheet === 'pins' && (
        <Sheet onClose={() => setSheet('')} title="Przypięte">
          <h3 className="sub">📌 Dla wszystkich</h3>
          {pinnedAll.length === 0 && <p className="muted">Nic nie jest przypięte. Stuknij w wiadomość i wybierz 📌.</p>}
          {pinnedAll.map(m => (
            <div key={m.id} className="line between">
              <button className="item grow" onClick={() => jump(m.id)}><span><small>{who(m.team)} · {hhmm(m.created_at)}{m.pinned_by != null ? ` · przypiął: ${who(m.pinned_by)}` : ''}</small><Txt t={short(m.body)} /></span></button>
              {(admin || m.pinned_by === me) && <button className="ghost danger" onClick={async () => { const { error } = await sb.rpc('pin', { p_msg: m.id, p_pin: false }); if (error) ui.alert(error.message) }}>✕</button>}
            </div>))}
          <h3 className="sub">🔖 Moje (widzę tylko ja)</h3>
          {myPins.length === 0 && <p className="muted">Stuknij w wiadomość i wybierz 🔖, żeby ją tu zapisać.</p>}
          {myPins.map(id => { const m = byId.get(id); return (
            <div key={id} className="line between">
              <button className="item grow" onClick={() => jump(id)}><span><small>{m ? who(m.team) + ' · ' + hhmm(m.created_at) : ''}</small>{m ? <Txt t={short(m.body)} /> : 'wiadomość usunięta'}</span></button>
              <button className="ghost danger" onClick={() => toggleMyPin(id)}>✕</button>
            </div>) })}
        </Sheet>
      )}
      {sheet === 'install' && <Sheet onClose={() => setSheet('')} title="Zainstaluj aplikację"><InstallHelp pass={getKey()} /></Sheet>}
      {sheet === 'look' && <Sheet onClose={() => setSheet('')} title="Wygląd" clear><Look l={look} /></Sheet>}
      {sheet === 'admin' && <Admin onClose={() => setSheet('')} />}
    </div>
  )
}

function Sheet({ title, onClose, children, clear }: { title: string; onClose: () => void; children: React.ReactNode; clear?: boolean }) {
  return (
    <div className={'veil' + (clear ? ' clear' : '')} onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheethead"><b>{title}</b><button className="ghost" onClick={onClose}>✕</button></div>
        {children}
      </div>
    </div>
  )
}

function Admin({ onClose }: { onClose: () => void }) {
  const [st, setSt] = useState<{ anon: boolean; teams: number; logged: number; draw_open: boolean; drawn: number } | null>(null)
  const [pw, setPw] = useState<{ n: number | null; pass: string }[]>([])
  const [show, setShow] = useState(false)
  const [count, setCount] = useState(8)
  const [names, setNames] = useState<{ n: number | null; alias: number; nick: string }[]>([])
  const load = async () => {
    const [{ data: s }, { data: p }, { data: nm }] = await Promise.all([sb.rpc('admin_state'), sb.rpc('admin_passwords'), sb.rpc('admin_names')])
    setNames((nm || []) as any)
    const s0 = (s as any[])?.[0]; if (s0) { setSt(s0); setCount(s0.teams) }
    setPw((p || []) as any)
  }
  useEffect(() => { load() }, [])
  const label = (n: number) => `#${n} ${names.find(x => x.n === n)?.nick || ''}` // numer z draftu i nazwa z czatu
  const call = async (fn: string, args?: object, ask?: string) => {
    if (ask && !await ui.confirm(ask)) return
    const { error } = await sb.rpc(fn, args); if (error) ui.alert(error.message); await load()
  }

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

      {names.length > 0 && <section>
        <h3>Nazwy w czacie</h3>
        <p className="muted">{st?.anon ? 'Tryb „Gram z wami”: bez numerów zespołów.' : 'Kto jest kim — widzisz tylko Ty.'} Nowe nazwy losują się przy „Nowe hasła”.</p>
        <div className="pw">{names.map(x => <div key={x.alias}><span>{x.n ? '#' + x.n : '•'}</span><span className="nk"><Av t={x.alias} s={22} /> {x.nick}</span></div>)}</div>
      </section>}

      <section>
        <h3>Losowanie</h3>
        <p className="muted">Gracze sami losują numer na stronie logowania. Każdy numer tylko raz, nikt nie wie, kto co ma. Rozlosowane: {st?.drawn ?? '…'} / {st?.teams ?? '…'}</p>
        <label className="check"><input type="checkbox" checked={!!st?.draw_open} onChange={e => call('admin_set_draw', { p_open: e.target.checked })} />
          Losowanie otwarte</label>
        <p className="muted">Zamknij je, gdy wszyscy już mają numer. „Nowe hasła” zaczyna losowanie od nowa.</p>
      </section>

      <section>
        <h3>Hasła</h3>
        <button onClick={() => setShow(s => !s)}>{show ? 'Ukryj' : 'Pokaż'} hasła</button>
        {show && <div className="pw">{pw.map((x, i) => <div key={i}><span>{x.n ? label(x.n) : '•'}</span><code>{x.pass}</code><CopyLink pass={x.pass} />
          {x.n && !st?.anon && <button className="ghost danger" title="Nowe hasło tego zespołu" onClick={() => call('admin_team_pass', { p_team: x.n }, `Nowe hasło dla ${label(x.n!)}? Jego urządzenia zostaną wylogowane, stary link przestanie działać.`)}>↻</button>}</div>)}</div>}
        {show && <p className="muted">🔗 kopiuje link, który loguje od razu — wyślij go zespołowi zamiast hasła.</p>}
        {st?.anon && show && <p className="muted">Kolejność losowa — rozdaj hasła w ciemno.</p>}
        <button className="danger" onClick={() => call('admin_new_passwords', undefined, 'Nowe hasła dla wszystkich? Wszyscy zostaną wylogowani.')}>Nowe hasła</button>
      </section>

      <section>
        <h3>Koniec gry</h3>
        <p className="muted">Kasuje wiadomości, zdjęcia, reakcje, drafty, składy i treść arkuszy, daje nowe hasła i wylogowuje wszystkich.</p>
        <button className="danger" onClick={async () => {
          if (!await ui.confirm('Na pewno wyczyścić wszystko? Tego nie da się cofnąć.')) return
          const { data } = await sb.from('messages').select('image').not('image', 'is', null)
          const paths = (data || []).map((x: any) => x.image as string)
          for (let i = 0; i < paths.length; i += 100) await sb.storage.from('photos').remove(paths.slice(i, i + 100))
          call('admin_wipe')
        }}>Wyczyść wszystko</button>
      </section>
    </Sheet>
  )
}
