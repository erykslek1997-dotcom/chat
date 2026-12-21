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
  const names = [
    { alias: MY_ALIAS, nick: 'LeTaco Mrówkojad', avatar: null },
    { alias: 1737, nick: 'Kawhi Świstak', avatar: null },
    { alias: 4800, nick: 'LeHummus Rosomak', avatar: null },
    { alias: 5395, nick: 'Pierogi Aksolotl', avatar: null },
    { alias: 7227, nick: 'LeAntawn Kiwi', avatar: null },
  ]
  let mid = 20
  const msgs: any[] = [
    { id: 1, room_id: 'r', team: 4800, ann: false, body: 'Kto bierze Jokicia w pierwszej?', created_at: T(60) },
    { id: 2, room_id: 'r', team: 4800, ann: false, body: 'Bo ja chyba tak 😈', created_at: T(59) },
    { id: 3, room_id: 'r', team: 1737, ann: false, body: 'Nie ma szans', created_at: T(58), edited_at: T(57) },
    { id: 4, room_id: 'r', team: 5395, ann: false, body: '', deleted: true, created_at: T(50) },
    { id: 5, room_id: 'r', team: 0, ann: true, body: 'To jest wersja DEMO — nic tu się nie zapisuje na serio. Rozejrzyj się!', created_at: T(45), pinned: true, pinned_by: 0 },
    { id: 6, room_id: 'r', team: 0, ann: false, sys: true, body: 'Pick 13 · Jason Kidd 01-03 — teraz wybiera #2', created_at: T(12) },
    { id: 7, room_id: 'r', team: 7227, ann: false, body: 'no i poszedł', created_at: T(9), reply_to: 1 },
    { id: 8, room_id: 'r', team: 7227, ann: false, body: 'skill issue', created_at: T(8) },
    { id: 9, room_id: 'r', team: 1737, ann: false, body: '#3 śpi? 🗿', created_at: T(2) },
  ]
  const reacs: any[] = [{ message_id: 3, team: 4800, emoji: '😂' }, { message_id: 3, team: 7227, emoji: '😂' }, { message_id: 8, team: 1737, emoji: '💯' }]
  const TEAMS = 6, ROUNDS = 9
  const teamOf = (k: number) => { const r = Math.floor((k - 1) / TEAMS), i = (k - 1) % TEAMS; return r % 2 ? TEAMS - i : i + 1 }
  const pool = ['Tracy McGrady 01-03', "Shaquille O'Neal 99-01", 'Magic Johnson 86-88', 'Vince Carter 00-02', 'Deron Williams 07-09', 'Kawhi Leonard 15-17',
    'Karl Malone 97-99', 'Gilbert Arenas 05-07', 'Ron Artest 03-05', 'Hakeem Olajuwon 93-95', 'Manu Ginobili 05-07', 'Giannis Antetokounmpo 22-24', 'Jason Kidd 01-03']
  const picks: any[] = pool.map((p, i) => ({ draft_id: 1, no: i + 1, team: teamOf(i + 1), player: p, skipped: false, from_list: i === 10, at: T(60 - i * 4) }))
  const draft: any = { id: 1, name: 'Demo', teams: TEAMS, rounds: ROUNDS, mode: 'abab', clock: 3600, inc: 30, status: 'live', cur: 14, turn_at: new Date().toISOString(), created_at: T(70), rot_lock: null }
  const clock = Array.from({ length: TEAMS }, (_, i) => ({ team: i + 1, left_sec: [1800, 2410, 2600, 3100, 900, 2700][i] }))
  const rots: any[] = [
    ...[['Magic Johnson 86-88', 3.1], ['Manu Ginobili 05-07', 1.6], ['Ron Artest 03-05', 1.2], ['Karl Malone 97-99', 2.8], ['Hakeem Olajuwon 93-95', 3.4]]
      .map(([p, c], i) => ({ draft_id: 1, team: ME, idx: 20 + i, player: p, minutes: null, cap: c, at: T(30) })),
    ...[['M. Johnson', 36], ['M. Ginobili', 12], ['M. Ginobili', 22], ['M. Johnson', 12], ['M. Johnson', 0]].slice(0, 2)
      .map(([p, m], i) => ({ draft_id: 1, team: ME, idx: i, player: p, minutes: m, cap: null, at: T(30) })),
  ]
  const sheets = [{ id: 7, name: 'Notatki', pos: 0, nrows: 30, ncols: 8 }]
  const cells: any[] = [{ sheet_id: 7, r: 0, c: 0, v: 'Arkusz admina — każdy może tu pisać' }]
  let wish: string[] = ['Larry Bird 84-86', 'Kevin Garnett 03-05']

  const refresh = () => setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 50)
  const advance = () => { draft.cur++; draft.turn_at = new Date().toISOString(); if (draft.cur > TEAMS * ROUNDS) draft.status = 'done' }
  // reszta drużyn "wybiera" sama, żeby demo żyło
  setInterval(() => {
    if (draft.status !== 'live' || teamOf(draft.cur) === ME) return
    const p = ['Steve Nash 05-07', 'Paul Pierce 01-03', 'Chris Paul 07-09', 'Dirk Nowitzki 05-07', 'Allen Iverson 00-02', 'Ray Allen 00-02', 'Tim Duncan 01-03', 'Dwyane Wade 08-10', 'Pau Gasol 08-10', 'Kevin Love 11-13', 'Rasheed Wallace 03-05', 'Andrei Kirilenko 03-05']
      .find(x => !picks.some(y => y.player === x)) || 'Ktoś ' + draft.cur
    picks.push({ draft_id: 1, no: draft.cur, team: teamOf(draft.cur), player: p, skipped: false, from_list: false, at: new Date().toISOString() })
    msgs.push({ id: ++mid, room_id: 'r', team: 0, ann: false, sys: true, body: `Pick ${draft.cur} · ${p}`, created_at: new Date().toISOString() })
    advance(); refresh()
  }, 15000)

  const rpc = (name: string, a: any): any => {
    switch (name) {
      case 'is_admin': return false
      case 'my_team': return ME
      case 'chat_id': return MY_ALIAS
      case 'team_names': return names
      case 'draw_state': return [{ open: false, drawn: true }]
      case 'send': { const m = { id: ++mid, room_id: 'r', team: MY_ALIAS, ann: false, body: a.p_body || '', reply_to: a.p_reply, image: a.p_image, created_at: new Date().toISOString() }; msgs.push(m); return m }
      case 'react': { const i = reacs.findIndex(r => r.message_id === a.p_msg && r.team === MY_ALIAS && r.emoji === a.p_emoji); if (i >= 0) reacs.splice(i, 1); else reacs.push({ message_id: a.p_msg, team: MY_ALIAS, emoji: a.p_emoji }); return null }
      case 'edit_msg': { const m = msgs.find(x => x.id === a.p_id); if (m) { m.body = a.p_body; m.edited_at = new Date().toISOString() } return null }
      case 'delete_msg': { const m = msgs.find(x => x.id === a.p_id); if (m) { m.deleted = true; m.body = '' } return null }
      case 'draft_pick': {
        if (teamOf(draft.cur) !== ME) throw new Error('To nie Twoja kolej.')
        picks.push({ draft_id: 1, no: draft.cur, team: ME, player: a.p_player, skipped: false, from_list: false, at: new Date().toISOString() })
        msgs.push({ id: ++mid, room_id: 'r', team: 0, ann: false, sys: true, body: `Pick ${draft.cur} · ${a.p_player}`, created_at: new Date().toISOString() })
        advance(); refresh(); return null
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
