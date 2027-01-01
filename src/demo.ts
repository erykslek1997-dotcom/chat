// Tryb demo (/chat/demo/): bez logowania i bez bazy — wszystkie zapytania obsługiwane lokalnie w przeglądarce.
// zdjęcia wgrane w demo: tylko w tej karcie przeglądarki
export const demoPhotos = new Map<string, string>()
export const DEMO = location.pathname.replace(/\/+$/, '').endsWith('/demo')

if (DEMO) {
  // demo nie dotyka danych prawdziwego czatu w tej przeglądarce
  const P = Storage.prototype, gi = P.getItem, si = P.setItem, ri = P.removeItem
  P.getItem = function (k) { return gi.call(this, 'demo:' + k) }
  P.setItem = function (k, v) { si.call(this, 'demo:' + k, v) }
  P.removeItem = function (k) { ri.call(this, 'demo:' + k) }
  const ME = 3, MY_ALIAS = 3333
  const now = Date.now(), T = (min: number) => new Date(now - min * 60e3).toISOString()
  const names = ['LeShwarma', 'Kobeef', 'Trae-misu', 'Barszczley', 'Gnocchić', "Shaq'shuka", 'DeAndrut', 'Makaronen', 'DeRogal', 'Czomberlain', 'McGravy', 'BigMacHale', 'Ayranas', 'Karmel-Pope', 'Cutlet', 'Schabonis']
    .map((nick, i) => ({ alias: i ? [1737, 4800, 5395, 7227][i - 1] || 8000 + i : MY_ALIAS, nick, avatar: null as string | null }))
  let mid = 20
  const msgs: any[] = [
    { id: 1, room_id: 'r', team: 4800, ann: false, body: 'Kto bierze Jokicia w pierwszej?', created_at: T(60) },
    { id: 2, room_id: 'r', team: 4800, ann: false, body: 'Bo ja chyba tak 😈', created_at: T(59) },
    { id: 3, room_id: 'r', team: 1737, ann: false, body: 'Nie ma szans', created_at: T(58), edited_at: T(57) },
    { id: 4, room_id: 'r', team: 5395, ann: false, body: '', deleted: true, created_at: T(50) },
    { id: 5, room_id: 'r', team: 0, ann: true, body: 'To jest wersja DEMO — nic tu się nie zapisuje na serio. Rozejrzyj się!', created_at: T(45), pinned: true, pinned_by: 0 },
    { id: 6, room_id: 'r', team: 0, ann: false, sys: true, body: '', created_at: T(12) },
    { id: 7, room_id: 'r', team: 7227, ann: false, body: 'no i poszedł', created_at: T(9), reply_to: 1 },
    { id: 8, room_id: 'r', team: 7227, ann: false, body: 'skill issue', created_at: T(8) },
    { id: 9, room_id: 'r', team: 1737, ann: false, body: '#3 śpi? 🗿', created_at: T(2) },
  ]
  const reacs: any[] = [{ message_id: 3, team: 4800, emoji: '😂' }, { message_id: 3, team: 7227, emoji: '😂' }, { message_id: 8, team: 1737, emoji: '💯' }]
  // draft jak prawdziwy (16 drużyn, 10 rund, ABBABABABA), ale gracze losowani na ślepo i za każdym razem inaczej — żadnych podpowiedzi
  const TEAMS = 16, ROUNDS = 10, START = 44
  const teamOf = (k: number) => { const r = Math.floor((k - 1) / TEAMS), i = (k - 1) % TEAMS; return r === 1 || (r > 1 && r % 2 === 0) ? TEAMS - i : i + 1 }
  let pool: { name: string; cap: number | null }[] = []
  const free = () => pool.filter(p => !picks.some(x => x.player === p.name))
  const picks: any[] = [], rots: any[] = []
  const draft: any = { id: 1, name: 'Demo', teams: TEAMS, rounds: ROUNDS, mode: 'abba', clock: 28800, inc: 1200, status: 'live', cur: START, turn_at: new Date().toISOString(), created_at: T(200), rot_lock: null }
  const clock = Array.from({ length: TEAMS }, (_, i) => ({ team: i + 1, left_sec: 9000 + (i * 3733) % 19000 }))
  const shuffle = <X,>(a: X[]) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
  let wish: string[] = []
  let check = (_: string) => ''
  const ready = Promise.all([import('./players'), import('./Board')]).then(([{ PLAYERS }, { findPlayer }]) => {
    // to samo co draft_no w bazie
    check = t => {
      const name = PLAYERS[findPlayer(t)]?.[0] ?? t
      if (picks.some(p => p.player?.toLowerCase() === name.toLowerCase())) throw new Error('Ten zawodnik jest już wybrany.')
      return name
    }
    pool = shuffle(PLAYERS.filter(p => (p[15] as number) >= 35).map(p => ({ name: p[0], cap: p[3] as number | null })))
    for (let k = 1; k < START; k++) picks.push({ draft_id: 1, no: k, team: teamOf(k), player: pool[k - 1].name, skipped: false, from_list: k % 11 === 0, at: T((START - k) * 4) })
    // składy i rotacje też bez sensu: pozycje i minuty z losowania
    for (let t = 1; t <= TEAMS; t++) {
      const mine = shuffle(picks.filter(p => p.team === t)), slots = shuffle([0, 1, 2, 3, 4])
      mine.forEach((p, i) => rots.push({ draft_id: 1, team: t, idx: 20 + slots[i], player: p.player, minutes: null, cap: pool.find(x => x.name === p.player)?.cap ?? 0.5, at: T(30) }))
      if (mine[1]) { const m = Math.floor(Math.random() * 49), sh = (n: string) => n[0] + '. ' + n.split(' ').slice(1).join(' ')
        rots.push({ draft_id: 1, team: t, idx: slots[0] * 4, player: sh(mine[0].player), minutes: m, cap: null, at: T(30) }, { draft_id: 1, team: t, idx: slots[0] * 4 + 1, player: sh(mine[1].player), minutes: 48 - m, cap: null, at: T(30) }) }
    }
    wish = free().slice(0, 3).map(p => p.name)
    const sys = msgs.find(m => m.sys); if (sys) sys.body = say(START - 1)
  })
  const say = (k: number) => `Pick ${k} · ${picks.find(p => p.no === k)?.player}` + (k < TEAMS * ROUNDS ? ` — teraz wybiera #${teamOf(k + 1)}` : '')
  const sheets = [{ id: 7, name: 'Notatki', pos: 0, nrows: 30, ncols: 8 }]
  const cells: any[] = [{ sheet_id: 7, r: 0, c: 0, v: 'Arkusz admina — każdy może tu pisać' }]

  const refresh = () => setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 50)
  const advance = () => { draft.cur++; draft.turn_at = new Date().toISOString(); if (draft.cur > TEAMS * ROUNDS) draft.status = 'done' }
  // reszta drużyn "wybiera" sama, żeby demo żyło
  setInterval(() => {
    if (draft.status !== 'live' || teamOf(draft.cur) === ME || !pool.length) return
    const f = free(), k = draft.cur
    picks.push({ draft_id: 1, no: k, team: teamOf(k), player: f.length ? f[Math.floor(Math.random() * f.length)].name : 'Ktoś ' + k, skipped: false, from_list: false, at: new Date().toISOString() })
    msgs.push({ id: ++mid, room_id: 'r', team: 0, ann: false, sys: true, body: say(k), created_at: new Date().toISOString() })
    advance(); refresh()
  }, 6000)

  let replied = false
  const rpc = (name: string, a: any): any => {
    switch (name) {
      case 'is_admin': return false
      case 'my_team': return ME
      case 'chat_id': return MY_ALIAS
      case 'team_names': return names
      case 'draw_state': return [{ open: false, drawn: true }]
      case 'send': { const m = { id: ++mid, room_id: 'r', team: MY_ALIAS, ann: false, body: a.p_body || '', reply_to: a.p_reply, image: a.p_image, created_at: new Date().toISOString() }; msgs.push(m)
        // ktoś odpisuje na pierwszą wiadomość, żeby było widać pasek odpowiedzi
        if (!replied) { replied = true; setTimeout(() => { msgs.push({ id: ++mid, room_id: 'r', team: names.find(x => x.alias !== MY_ALIAS)!.alias, ann: false, body: 'Dobre 😂', reply_to: m.id, created_at: new Date().toISOString() } as any); refresh() }, 5000) }
        return m }
      case 'react': { const i = reacs.findIndex(r => r.message_id === a.p_msg && r.team === MY_ALIAS && r.emoji === a.p_emoji); if (i >= 0) reacs.splice(i, 1); else reacs.push({ message_id: a.p_msg, team: MY_ALIAS, emoji: a.p_emoji }); return null }
      case 'edit_msg': { const m = msgs.find(x => x.id === a.p_id); if (m) { m.body = a.p_body; m.edited_at = new Date().toISOString() } return null }
      case 'delete_msg': { const m = msgs.find(x => x.id === a.p_id); if (m) { m.deleted = true; m.body = '' } return null }
      case 'draft_pick': {
        if (teamOf(draft.cur) !== ME) throw new Error('To nie Twoja kolej.')
        picks.push({ draft_id: 1, no: draft.cur, team: ME, player: check(a.p_player), skipped: false, from_list: false, at: new Date().toISOString() })
        msgs.push({ id: ++mid, room_id: 'r', team: 0, ann: false, sys: true, body: say(draft.cur), created_at: new Date().toISOString() })
        advance(); refresh(); return null
      }
      case 'draft_fix': {
        const x = picks.find(p => p.no === a.p_no && p.team === ME); if (!x) throw new Error('To nie Twój pick.')
        const was = x.player; x.player = check(a.p_player)
        msgs.push({ id: ++mid, room_id: 'r', team: 0, ann: false, sys: true, body: `#${ME} zmienił pick ${a.p_no}: ${was} → ${x.player}`, created_at: new Date().toISOString() }); refresh(); return null
      }
      case 'draft_wish_get': return [{ list: wish, auto: false }]
      case 'draft_wish_set': wish = a.p_list || wish; return null
      case 'rot_set': case 'sq_set': {
        const idx = name === 'sq_set' ? 20 + a.p_slot : a.p_idx
        const i = rots.findIndex(r => r.team === a.p_team && r.idx === idx); if (i >= 0) rots.splice(i, 1)
        if (a.p_player || a.p_min != null || a.p_cap != null) rots.push({ draft_id: 1, team: a.p_team, idx, player: a.p_player || null, minutes: a.p_min ?? null, cap: a.p_cap ?? null, at: new Date().toISOString() })
        refresh(); return null
      }
      case 'sheet_set': { const i = cells.findIndex(c => c.sheet_id === a.p_sheet && c.r === a.p_r && c.c === a.p_c); if (i >= 0) cells.splice(i, 1); if (a.p_v) cells.push({ sheet_id: a.p_sheet, r: a.p_r, c: a.p_c, v: a.p_v, at: new Date().toISOString() }); return null }
      case 'set_avatar': { const n = names.find(x => x.alias === MY_ALIAS); if (n) (n as any).avatar = a.p_path; return null }
      case 'logout': case 'draft_tick': case 'pin': return null
      default: throw new Error('W wersji demo ta funkcja jest wyłączona.')
    }
  }
  const table = (t: string): any[] => ({
    rooms: [{ id: 'r' }], messages: msgs.slice().reverse(), reactions: reacs, drafts: [draft], draft_picks: picks,
    draft_clock: clock.map(c => c.team === teamOf(draft.cur) ? { ...c } : c), rotations: rots, sheets, sheet_cells: cells,
  } as Record<string, any[]>)[t] || []

  const real = window.fetch.bind(window)
  const json = (x: unknown, st = 200, h: Record<string, string> = {}) => new Response(x === undefined ? 'null' : JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json', ...h } })
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (!url.hostname.endsWith('supabase.co')) return real(input, init)
    await ready
    const path = url.pathname
    if (path.startsWith('/auth/v1/')) {
      const user = { id: 'demo', aud: 'authenticated', role: 'authenticated', is_anonymous: true }
      return json(path.includes('/user') ? user : { access_token: 'demo.eyJzdWIiOiJkZW1vIn0.demo', refresh_token: 'demo', expires_in: 360000, expires_at: Math.floor(Date.now() / 1000) + 360000, token_type: 'bearer', user })
    }
    if (path.startsWith('/storage/')) {
      const key = decodeURIComponent(path.split('/object/photos/')[1] || '')
      const b = init?.body
      if (key && (init?.method || 'GET') !== 'DELETE' && b) {
        const blob = b instanceof Blob ? b : b instanceof FormData ? (Array.from((b as any).values() as Iterable<unknown>).find(v => v instanceof Blob) as Blob | undefined) || null : null
        if (blob) demoPhotos.set(key, URL.createObjectURL(blob))
      }
      return json({ Key: 'photos/' + key, Id: 'demo' })
    }
    const r = path.split('/rpc/')[1]
    if (r) {
      let body: any = {}; try { body = init?.body ? JSON.parse(String(init.body)) : {} } catch { /* */ }
      try { return json(rpc(r, body)) } catch (e) { return json({ message: (e as Error).message }, 400) }
    }
    const t = path.split('/rest/v1/')[1]
    let rows = table(t)
    const eqTeam = url.searchParams.get('team'); if (eqTeam?.startsWith('eq.')) rows = rows.filter(x => String(x.team) === eqTeam.slice(3))
    const sid = url.searchParams.get('sheet_id'); if (sid?.startsWith('eq.')) rows = rows.filter(x => String(x.sheet_id) === sid.slice(3))
    const head = (init?.method || 'GET') === 'HEAD'
    return new Response(head ? null : JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json', 'content-range': `0-${rows.length}/${head ? 0 : rows.length}` } })
  }
  // realtime nie jest potrzebne — zamiast tego odświeżamy co kilka sekund
  // połączenie "na żywo" do bazy zastępujemy atrapą, która nigdzie się nie łączy
  const RealWS = window.WebSocket
  class FakeWS extends EventTarget {
    readyState = 3; onopen = null; onclose = null; onerror = null; onmessage = null; url = ''; protocol = ''; binaryType = 'blob'
    send() { /* nic */ } close() { /* nic */ }
  }
  window.WebSocket = function (u: string | URL, p?: string | string[]) {
    return String(u).includes('supabase.co') ? new FakeWS() : new RealWS(u, p)
  } as unknown as typeof WebSocket
  setInterval(refresh, 5000)
}
