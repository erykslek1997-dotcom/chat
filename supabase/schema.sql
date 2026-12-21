-- Czat zespołów: cała baza w jednym pliku. Można uruchamiać wiele razy (dane zostają).
-- 1) Authentication → Sign In / Providers → włącz "Allow anonymous sign-ins".
-- 2) Na samym dole wpisz swoje hasło admina zamiast ZMIEN_MNIE. 3) SQL Editor → nowe zapytanie → wklej całość → Run.

create extension if not exists pgcrypto with schema extensions;

-- ===== tabele =====
create table if not exists public.config (
  id int primary key default 1 check (id = 1),
  admin_hash text not null,
  anon boolean not null default false
);
alter table public.config add column if not exists link_hash text;
alter table public.config add column if not exists draw_open boolean not null default false;

create table if not exists public.teams (
  n int primary key check (n between 1 and 20),
  pass text not null unique,
  user_id uuid unique references auth.users (id) on delete set null
);
alter table public.teams add column if not exists drawn boolean not null default false;

create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins add column if not exists via_link boolean not null default false;

-- urządzenia zespołów: jeden zespół może być zalogowany na kilku telefonach naraz
create table if not exists public.team_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  team int not null references public.teams (n) on delete cascade
);
create index if not exists team_members_team on public.team_members (team);

create table if not exists public.owners (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  members int[],
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.rooms (id) on delete cascade,
  team int not null,            -- 0 = admin
  ann boolean not null default false,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
alter table public.messages add column if not exists reply_to bigint references public.messages (id) on delete set null;
alter table public.messages add column if not exists pinned boolean not null default false;
alter table public.messages add column if not exists image text;
alter table public.messages add column if not exists pinned_by int;
-- tekst może być pusty, jeśli jest zdjęcie
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages drop constraint if exists messages_body_or_image;
alter table public.messages add constraint messages_body_or_image
  check (char_length(body) <= 500 and (char_length(body) > 0 or image is not null));
create index if not exists messages_room on public.messages (room_id, id);

create table if not exists public.reactions (
  message_id bigint not null references public.messages (id) on delete cascade,
  team int not null,
  emoji text not null check (char_length(emoji) between 1 and 16),
  primary key (message_id, team, emoji)
);

-- ===== stare wersje funkcji (inne parametry / typy) =====
drop function if exists public.send(uuid, text, boolean);
drop function if exists public.send(uuid, text, boolean, bigint);
drop function if exists public.send(uuid, text, boolean, bigint, text);
drop function if exists public.admin_state();
drop function if exists public.owner_new_link();
drop function if exists public.owner_drop_link();
drop function if exists public.admin_room(text, int[]);
drop function if exists public.admin_delete_room(uuid);
drop function if exists public.admin_pin(bigint, boolean);

-- ===== kim jestem =====
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid())
$$;
create or replace function public.my_team() returns int
language sql stable security definer set search_path = public as $$
  select team from team_members where user_id = auth.uid()
$$;
create or replace function public.is_owner() returns boolean
language sql stable as $$ select false $$;
-- widzi tylko admin albo ktoś zalogowany hasłem zespołu (sama sesja anonimowa nic nie widzi)
create or replace function public.can_see(r public.rooms) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or (public.my_team() is not null and (r.members is null or public.my_team() = any (r.members)))
$$;

-- ===== odczyt: tylko przez reguły; zapis tylko przez funkcje =====
alter table public.config enable row level security;
alter table public.teams enable row level security;
alter table public.admins enable row level security;
alter table public.owners enable row level security;
alter table public.team_members enable row level security;
alter table public.rooms enable row level security;
alter table public.messages enable row level security;
alter table public.reactions enable row level security;

drop policy if exists rooms_read on public.rooms;
create policy rooms_read on public.rooms for select to authenticated using (public.can_see(rooms));
drop policy if exists messages_read on public.messages;
create policy messages_read on public.messages for select to authenticated
  using (exists (select 1 from public.rooms r where r.id = room_id and public.can_see(r)));
drop policy if exists reactions_read on public.reactions;
create policy reactions_read on public.reactions for select to authenticated
  using (exists (select 1 from public.messages m where m.id = message_id));

-- ===== hasła i logowanie =====
create or replace function public.new_pass() returns text
language plpgsql volatile set search_path = public, extensions as $$
declare a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; s text; b bytea;
begin
  loop
    b := gen_random_bytes(5); s := '';
    for i in 0..4 loop s := s || substr(a, (get_byte(b, i) % 32) + 1, 1); end loop;
    exit when not exists (select 1 from teams where pass = s);
  end loop;
  return s;
end $$;

-- zwraca 0 dla admina, numer zespołu albo null (złe hasło)
-- zwraca 0 dla admina, numer zespołu albo null (złe hasło)
create or replace function public.login(p_pass text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := auth.uid(); v int; h text;
begin
  if uid is null then raise exception 'brak sesji'; end if;
  perform pg_sleep(0.3); -- spowalnia zgadywanie
  select admin_hash into h from config where id = 1;
  if h is not null and crypt(p_pass, h) = h then
    delete from team_members where user_id = uid;
    insert into admins (user_id) values (uid) on conflict (user_id) do nothing;
    return 0;
  end if;
  select n into v from teams where pass = upper(trim(p_pass));
  if v is null then return null; end if;
  delete from admins where user_id = uid;
  insert into team_members (user_id, team) values (uid, v) on conflict (user_id) do update set team = excluded.team;
  update teams set drawn = true where n = v and not drawn;
  return v;
end $$;

create or replace function public.logout() returns void
language sql security definer set search_path = public as $$
  delete from team_members where user_id = auth.uid();
  delete from admins where user_id = auth.uid();
$$;

-- zajęty numer nie wraca do losowania
-- (stary wyzwalacz: numer zajęty, gdy ktoś się zaloguje — teraz robi to login/draw)
drop trigger if exists teams_drawn on public.teams;
insert into public.team_members (user_id, team) select user_id, n from public.teams where user_id is not null on conflict do nothing;
update public.teams set user_id = null where user_id is not null;

create or replace function public.team_count() returns int
language sql stable security definer set search_path = public as $$ select count(*)::int from teams $$;

-- ===== losowanie =====
create or replace function public.draw_state() returns table (open boolean, left_count int)
language sql stable security definer set search_path = public as $$
  select c.draw_open, (select count(*)::int from teams where not drawn) from config c where c.id = 1
$$;

create or replace function public.draw() returns table (n int, pass text)
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); t teams;
begin
  if uid is null then raise exception 'brak sesji'; end if;
  if not (select draw_open from config where id = 1) then raise exception 'Losowanie jest zamknięte.'; end if;
  if exists (select 1 from team_members where user_id = uid) then raise exception 'Masz już zespół.'; end if;
  select * into t from teams where not drawn order by random() limit 1 for update skip locked;
  if t.n is null then raise exception 'Wszystkie numery są już rozlosowane.'; end if;
  update teams set drawn = true where teams.n = t.n;
  insert into team_members (user_id, team) values (uid, t.n);
  return query select t.n, t.pass;
end $$;

-- ===== wiadomości i reakcje =====
create function public.send(p_room uuid, p_body text, p_ann boolean default false, p_reply bigint default null, p_image text default null) returns public.messages
language plpgsql security definer set search_path = public as $$
declare t int; r rooms; m messages;
begin
  select * into r from rooms where id = p_room;
  if r.id is null or not public.can_see(r) then raise exception 'brak dostępu'; end if;
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  -- zdjęcie tylko z własnego folderu
  if p_image is not null and p_image not like auth.uid()::text || '/%' then raise exception 'złe zdjęcie'; end if;
  -- ogłoszenie admina od razu przypięte dla wszystkich
  insert into messages (room_id, team, ann, body, reply_to, image, pinned, pinned_by)
    values (p_room, t, p_ann and t = 0, left(trim(coalesce(p_body, '')), 500),
            (select id from messages where id = p_reply and room_id = p_room), p_image,
            p_ann and t = 0, case when p_ann and t = 0 then 0 end)
    returning * into m;
  return m;
end $$;

create or replace function public.react(p_msg bigint, p_emoji text) returns void
language plpgsql security definer set search_path = public as $$
declare t int; r rooms;
begin
  select ro.* into r from messages m join rooms ro on ro.id = m.room_id where m.id = p_msg;
  if r.id is null or not public.can_see(r) then raise exception 'brak dostępu'; end if;
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  delete from reactions where message_id = p_msg and team = t and emoji = p_emoji;
  if not found then insert into reactions values (p_msg, t, p_emoji); end if;
end $$;

-- ===== admin =====
create or replace function public.need_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin if not public.is_admin() then raise exception 'tylko admin'; end if; end $$;

create or replace function public.admin_passwords() returns table (n int, pass text)
language plpgsql security definer set search_path = public as $$
declare a boolean;
begin
  perform public.need_admin();
  select anon into a from config where id = 1;
  if a then return query select null::int, t.pass from teams t order by random();
  else return query select t.n, t.pass from teams t order by t.n; end if;
end $$;

create function public.admin_state() returns table (anon boolean, teams int, logged int, draw_open boolean, drawn int)
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  return query select c.anon, (select count(*)::int from teams), (select count(distinct team)::int from team_members),
    c.draw_open, (select count(*)::int from teams t where t.drawn) from config c where c.id = 1;
end $$;

create or replace function public.admin_set_anon(p_anon boolean) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update config set anon = p_anon where id = 1; end $$;

create or replace function public.admin_set_draw(p_open boolean) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update config set draw_open = p_open where id = 1; end $$;

create or replace function public.admin_set_teams(p_count int) returns void
language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.need_admin();
  if p_count < 2 or p_count > 20 then raise exception 'od 2 do 20 zespołów'; end if;
  delete from teams where n > p_count;
  for i in 1..p_count loop
    insert into teams (n, pass) values (i, public.new_pass()) on conflict (n) do nothing;
  end loop;
end $$;

-- nowe hasła: wszyscy wylogowani, losowanie od nowa
create or replace function public.admin_new_passwords() returns void
language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.need_admin();
  delete from team_members where team > 0;
  update teams set pass = 'x' || n, drawn = false where n > 0;
  for i in select n from teams loop update teams set pass = public.new_pass() where n = i; end loop;
end $$;

-- nowe hasło jednego zespołu: jego urządzenia zostają wylogowane (niedostępne w trybie "Gram z wami")
create or replace function public.admin_team_pass(p_team int) returns text
language plpgsql security definer set search_path = public as $$
declare np text;
begin
  perform public.need_admin();
  if (select anon from config where id = 1) then raise exception 'Wyłącz „Gram z wami”, żeby zmienić hasło jednego zespołu.'; end if;
  if not exists (select 1 from teams where n = p_team) then raise exception 'nie ma takiego zespołu'; end if;
  delete from team_members where team = p_team;
  np := public.new_pass();
  update teams set pass = np where n = p_team;
  return np;
end $$;

-- przypinanie dla wszystkich: każdy; odpiąć może ten, kto przypiął, albo admin
create or replace function public.pin(p_msg bigint, p_pin boolean) returns void
language plpgsql security definer set search_path = public as $$
declare t int; m messages;
begin
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  select * into m from messages where id = p_msg;
  if m.id is null then raise exception 'nie ma takiej wiadomości'; end if;
  if p_pin then
    update messages set pinned = true, pinned_by = t where id = p_msg;
  else
    if t <> 0 and m.pinned_by is distinct from t then raise exception 'Odpiąć może tylko ten, kto przypiął, albo admin.'; end if;
    update messages set pinned = false, pinned_by = null where id = p_msg;
  end if;
end $$;

-- koniec gry: znikają wiadomości i reakcje, nowe hasła, wszyscy wylogowani
create or replace function public.admin_wipe() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  delete from messages where id > 0;
  delete from rooms where members is not null;
  perform public.admin_new_passwords();
end $$;

-- ===== uprawnienia =====
revoke all on all functions in schema public from public, anon;
grant execute on function
  public.is_admin(), public.my_team(), public.is_owner(), public.can_see(public.rooms),
  public.login(text), public.logout(), public.team_count(), public.draw_state(), public.draw(),
  public.send(uuid, text, boolean, bigint, text), public.react(bigint, text),
  public.admin_passwords(), public.admin_state(), public.admin_set_anon(boolean), public.admin_set_draw(boolean),
  public.admin_set_teams(int), public.admin_new_passwords(), public.pin(bigint, boolean), public.admin_wipe()
to authenticated;
grant select on public.rooms, public.messages, public.reactions to authenticated;

-- na żywo
do $$ begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.rooms; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.reactions; exception when duplicate_object then null; end $$;

-- ===== zdjęcia (Storage) =====
-- publiczny odczyt po losowej nazwie; wysyłać może zalogowany zespół/admin do swojego folderu; kasować tylko admin
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('photos', 'photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
  on conflict (id) do update set public = true, file_size_limit = 5242880;
drop policy if exists photos_upload on storage.objects;
create policy photos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text
              and (public.is_admin() or public.my_team() is not null));
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_admin());
drop policy if exists photos_list on storage.objects;
create policy photos_list on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_admin());


-- ===== draft =====
-- kolejność: ABAB = 1→N, N→1, 1→N…; ABBA = 1→N, N→1, N→1, 1→N (co 4 rundy)
create table if not exists public.drafts (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 60),
  teams int not null check (teams between 2 and 20),
  rounds int not null check (rounds between 1 and 30),
  mode text not null default 'abab' check (mode in ('abab', 'abba')),
  clock int not null default 0 check (clock between 0 and 1209600), -- pula sekund na zespół; 0 = bez limitu
  status text not null default 'setup' check (status in ('setup', 'live', 'paused', 'done')),
  cur int not null default 1,
  turn_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.draft_clock (
  draft_id bigint not null references public.drafts (id) on delete cascade,
  team int not null,
  left_sec int not null,
  primary key (draft_id, team)
);
create table if not exists public.draft_picks (
  draft_id bigint not null references public.drafts (id) on delete cascade,
  no int not null,
  team int not null,
  player text check (char_length(player) between 1 and 60),
  at timestamptz not null default now(),
  from_list boolean not null default false,
  skipped boolean not null default false,
  primary key (draft_id, no)
);
create table if not exists public.draft_wish (
  draft_id bigint not null references public.drafts (id) on delete cascade,
  team int not null,
  list text[] not null default '{}',
  auto boolean not null default false,
  primary key (draft_id, team)
);
alter table public.messages add column if not exists sys boolean not null default false;

alter table public.drafts enable row level security;
alter table public.draft_clock enable row level security;
alter table public.draft_picks enable row level security;
alter table public.draft_wish enable row level security;
create or replace function public.in_game() returns boolean
language sql stable security definer set search_path = public as $$ select public.is_admin() or public.my_team() is not null $$;
drop policy if exists drafts_read on public.drafts;
create policy drafts_read on public.drafts for select to authenticated using (public.in_game());
drop policy if exists draft_clock_read on public.draft_clock;
create policy draft_clock_read on public.draft_clock for select to authenticated using (public.in_game());
drop policy if exists draft_picks_read on public.draft_picks;
create policy draft_picks_read on public.draft_picks for select to authenticated using (public.in_game());

-- który zespół ma pick nr k
create or replace function public.draft_team(d public.drafts, k int) returns int
language sql immutable as $$
  select case when (case d.mode when 'abba' then ((k - 1) / d.teams) % 4 in (1, 2) else ((k - 1) / d.teams) % 2 = 1 end)
    then d.teams - ((k - 1) % d.teams) else ((k - 1) % d.teams) + 1 end
$$;

create or replace function public.draft_say(p text) returns void
language sql security definer set search_path = public as $$
  insert into messages (room_id, team, body, sys) select id, 0, left(p, 500), true from rooms where members is null limit 1
$$;

create or replace function public.draft_taken(p_id bigint, p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from draft_picks where draft_id = p_id and lower(trim(player)) = lower(trim(p)))
$$;

-- zużyty czas bieżącej tury schodzi z puli zespołu
create or replace function public.draft_spend(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts;
begin
  select * into d from drafts where id = p_id;
  if d.clock > 0 and d.turn_at is not null then
    update draft_clock set left_sec = greatest(0, left_sec - floor(extract(epoch from now() - d.turn_at))::int)
      where draft_id = p_id and team = public.draft_team(d, d.cur);
  end if;
  update drafts set turn_at = null where id = p_id;
end $$;

-- przejście do następnej tury: picki z listy (auto) od razu, pusty zegar = tura pominięta
create or replace function public.draft_advance(p_id bigint, p_log text) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int; w draft_wish; pl text; total int; lg text := coalesce(p_log, ''); lf int;
begin
  select * into d from drafts where id = p_id for update;
  total := d.teams * d.rounds;
  loop
    while d.cur <= total and exists (select 1 from draft_picks where draft_id = p_id and no = d.cur) loop d.cur := d.cur + 1; end loop;
    if d.cur > total then
      update drafts set cur = d.cur, status = 'done', turn_at = null where id = p_id;
      perform public.draft_say(lg || 'Draft zakończony.');
      return;
    end if;
    t := public.draft_team(d, d.cur);
    select * into w from draft_wish where draft_id = p_id and team = t;
    pl := null;
    if w.auto then
      select x into pl from unnest(w.list) with ordinality u(x, o) where not public.draft_taken(p_id, x) order by o limit 1;
    end if;
    if pl is not null then
      insert into draft_picks (draft_id, no, team, player, from_list) values (p_id, d.cur, t, pl, true);
      lg := lg || '#' || t || ': ' || pl || ' ⭐ · ';
      continue;
    end if;
    select left_sec into lf from draft_clock where draft_id = p_id and team = t;
    if d.clock > 0 and coalesce(lf, 0) <= 0 then
      insert into draft_picks (draft_id, no, team, skipped) values (p_id, d.cur, t, true);
      lg := lg || '#' || t || ': brak czasu, pominięty · ';
      continue;
    end if;
    update drafts set cur = d.cur, turn_at = now() where id = p_id;
    perform public.draft_say(lg || 'Pick ' || d.cur || ' — teraz wybiera #' || t);
    return;
  end loop;
end $$;

-- pick zespołu w jego turze
create or replace function public.draft_pick(p_id bigint, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int := public.my_team(); pl text := trim(coalesce(p_player, ''));
begin
  if t is null then raise exception 'brak dostępu'; end if;
  select * into d from drafts where id = p_id for update;
  if d.status <> 'live' then raise exception 'Draft nie trwa.'; end if;
  if public.draft_team(d, d.cur) <> t then raise exception 'To nie Twoja kolej.'; end if;
  if char_length(pl) not between 1 and 60 then raise exception 'Wpisz zawodnika.'; end if;
  if public.draft_taken(p_id, pl) then raise exception 'Ten zawodnik jest już wybrany.'; end if;
  if d.clock > 0 and now() - d.turn_at >= make_interval(secs => (select left_sec from draft_clock where draft_id = p_id and team = t)) then
    raise exception 'Czas minął.';
  end if;
  perform public.draft_spend(p_id);
  insert into draft_picks (draft_id, no, team, player) values (p_id, d.cur, t, pl);
  perform public.draft_advance(p_id, '#' || t || ': ' || pl || ' · ');
end $$;

-- koniec czasu: może wywołać każdy zalogowany, działa tylko gdy czas naprawdę minął
create or replace function public.draft_tick(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int; lf int;
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  select * into d from drafts where id = p_id for update;
  if d.status <> 'live' or d.clock = 0 or d.turn_at is null then return; end if;
  t := public.draft_team(d, d.cur);
  select left_sec into lf from draft_clock where draft_id = p_id and team = t;
  if now() - d.turn_at < make_interval(secs => lf) then return; end if;
  update draft_clock set left_sec = 0 where draft_id = p_id and team = t;
  update drafts set turn_at = null where id = p_id;
  insert into draft_picks (draft_id, no, team, skipped) values (p_id, d.cur, t, true);
  perform public.draft_advance(p_id, '#' || t || ': czas minął, tura pominięta · ');
end $$;

-- dobranie pominiętego picka później
create or replace function public.draft_fill(p_id bigint, p_no int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.my_team(); pl text := trim(coalesce(p_player, ''));
begin
  if t is null then raise exception 'brak dostępu'; end if;
  perform 1 from drafts where id = p_id for update;
  if not exists (select 1 from draft_picks where draft_id = p_id and no = p_no and team = t and skipped) then raise exception 'Nie ma takiego pominiętego picka.'; end if;
  if char_length(pl) not between 1 and 60 then raise exception 'Wpisz zawodnika.'; end if;
  if public.draft_taken(p_id, pl) then raise exception 'Ten zawodnik jest już wybrany.'; end if;
  update draft_picks set player = pl, skipped = false, at = now() where draft_id = p_id and no = p_no;
  perform public.draft_say('#' || t || ' dobrał pick ' || p_no || ': ' || pl);
end $$;

-- lista życzeń: widzi i zmienia tylko własny zespół
create or replace function public.draft_wish_get(p_id bigint) returns table (list text[], auto boolean)
language sql stable security definer set search_path = public as $$
  select w.list, w.auto from draft_wish w where w.draft_id = p_id and w.team = public.my_team()
$$;
create or replace function public.draft_wish_set(p_id bigint, p_list text[], p_auto boolean) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.my_team(); d drafts; l text[];
begin
  if t is null then raise exception 'brak dostępu'; end if;
  select coalesce(array_agg(left(trim(x), 60) order by o), '{}') into l
    from unnest(coalesce(p_list, '{}')) with ordinality u(x, o) where trim(x) <> '' and o <= 100;
  insert into draft_wish (draft_id, team, list, auto) values (p_id, t, l, p_auto)
    on conflict (draft_id, team) do update set list = excluded.list, auto = excluded.auto;
  select * into d from drafts where id = p_id for update;
  if p_auto and d.status = 'live' and public.draft_team(d, d.cur) = t then
    perform public.draft_spend(p_id); perform public.draft_advance(p_id, '');
  end if;
end $$;

-- ===== draft: admin =====
create or replace function public.draft_create(p_name text, p_rounds int, p_mode text, p_min int) returns bigint
language plpgsql security definer set search_path = public as $$
declare n int; i bigint;
begin
  perform public.need_admin();
  select count(*) into n from teams;
  insert into drafts (name, teams, rounds, mode, clock) values (trim(p_name), n, p_rounds, p_mode, greatest(0, p_min) * 60) returning id into i;
  insert into draft_clock (draft_id, team, left_sec) select i, g, greatest(0, p_min) * 60 from generate_series(1, n) g;
  return i;
end $$;

create or replace function public.draft_status(p_id bigint, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts;
begin
  perform public.need_admin();
  select * into d from drafts where id = p_id for update;
  if p_status = 'live' and d.status = 'setup' then
    update drafts set status = 'live' where id = p_id; perform public.draft_advance(p_id, 'Start draftu „' || d.name || '”! ');
  elsif p_status = 'live' and d.status = 'paused' then
    update drafts set status = 'live', turn_at = now() where id = p_id; perform public.draft_say('Draft wznowiony — wybiera #' || public.draft_team(d, d.cur));
  elsif p_status = 'paused' and d.status = 'live' then
    perform public.draft_spend(p_id); update drafts set status = 'paused' where id = p_id; perform public.draft_say('Draft wstrzymany.');
  else raise exception 'Nie można.'; end if;
end $$;

-- admin wpisuje pick: bieżący (za zespół) albo poprawia/uzupełnia wcześniejszy
create or replace function public.draft_admin_pick(p_id bigint, p_no int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int; pl text := nullif(trim(coalesce(p_player, '')), '');
begin
  perform public.need_admin();
  select * into d from drafts where id = p_id for update;
  if p_no < 1 or p_no > d.teams * d.rounds then raise exception 'zły numer picka'; end if;
  if pl is not null and char_length(pl) > 60 then raise exception 'za długie'; end if;
  if pl is not null and exists (select 1 from draft_picks where draft_id = p_id and no <> p_no and lower(trim(player)) = lower(pl)) then raise exception 'Ten zawodnik jest już wybrany.'; end if;
  t := public.draft_team(d, p_no);
  if p_no = d.cur and d.status = 'live' then
    if pl is null then raise exception 'Wpisz zawodnika.'; end if;
    perform public.draft_spend(p_id);
    insert into draft_picks (draft_id, no, team, player) values (p_id, p_no, t, pl);
    perform public.draft_advance(p_id, '#' || t || ': ' || pl || ' (wpisał admin) · ');
  elsif p_no < d.cur or d.status in ('setup', 'done') then
    insert into draft_picks (draft_id, no, team, player, skipped) values (p_id, p_no, t, pl, pl is null)
      on conflict (draft_id, no) do update set player = excluded.player, skipped = excluded.skipped, from_list = false;
  else raise exception 'Ten pick jeszcze nie nadszedł.'; end if;
end $$;

-- cofnij ostatni pick
create or replace function public.draft_undo(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; k int;
begin
  perform public.need_admin();
  select * into d from drafts where id = p_id for update;
  select max(no) into k from draft_picks where draft_id = p_id;
  if k is null then raise exception 'Nie ma czego cofać.'; end if;
  delete from draft_picks where draft_id = p_id and no = k;
  update drafts set cur = k, status = case when status = 'done' then 'paused' else status end,
    turn_at = case when status = 'live' then now() end where id = p_id;
  perform public.draft_say('Admin cofnął pick ' || k || ' — wybiera #' || public.draft_team(d, k));
end $$;

create or replace function public.draft_add_time(p_id bigint, p_team int, p_min int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  update draft_clock set left_sec = greatest(0, left_sec + p_min * 60) where draft_id = p_id and team = p_team;
end $$;

create or replace function public.draft_delete(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); delete from drafts where id = p_id; end $$;

do $$ begin alter publication supabase_realtime add table public.drafts; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.draft_picks; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.draft_clock; exception when duplicate_object then null; end $$;

-- ===== start =====
-- ===== zabezpieczenia =====
-- nieudane logowania: limit na sesję i na adres IP
create table if not exists public.login_fails (
  key text not null,
  at timestamptz not null default now()
);
create index if not exists login_fails_key on public.login_fails (key, at);
alter table public.login_fails enable row level security;

create or replace function public.client_ip() returns text
language sql stable as $$
  select nullif(trim(split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1)), '')
$$;

create or replace function public.login(p_pass text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := auth.uid(); v int; h text; ip text := public.client_ip();
begin
  if uid is null then raise exception 'brak sesji'; end if;
  delete from login_fails where at < now() - interval '1 hour';
  if (select count(*) from login_fails where key = 'u:' || uid and at > now() - interval '10 minutes') >= 5
     or (ip is not null and (select count(*) from login_fails where key = 'ip:' || ip and at > now() - interval '10 minutes') >= 15) then
    raise exception 'Za dużo nieudanych prób. Spróbuj za kilka minut.';
  end if;
  perform pg_sleep(0.3);
  select admin_hash into h from config where id = 1;
  if h is not null and crypt(p_pass, h) = h then
    delete from team_members where user_id = uid;
    insert into admins (user_id) values (uid) on conflict (user_id) do nothing;
    return 0;
  end if;
  select n into v from teams where pass = upper(trim(p_pass));
  if v is null then
    insert into login_fails (key) values ('u:' || uid);
    if ip is not null then insert into login_fails (key) values ('ip:' || ip); end if;
    return null;
  end if;
  delete from admins where user_id = uid;
  insert into team_members (user_id, team) values (uid, v) on conflict (user_id) do update set team = excluded.team;
  update teams set drawn = true where n = v and not drawn;
  return v;
end $$;

-- limit wiadomości: najwyżej 8 na 10 sekund od jednego zespołu (admin bez limitu)
create or replace function public.send_limit() returns trigger language plpgsql as $$
begin
  if new.team <> 0 and (select count(*) from public.messages where team = new.team and created_at > now() - interval '10 seconds') >= 8 then
    raise exception 'Za szybko — poczekaj chwilę.';
  end if;
  return new;
end $$;
drop trigger if exists messages_limit on public.messages;
create trigger messages_limit before insert on public.messages for each row execute function public.send_limit();

-- uprawnienia: nikt nie pisze do tabel bezpośrednio; uruchamiać można tylko funkcje z listy
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated;
revoke select on public.config, public.teams, public.admins, public.owners, public.team_members, public.login_fails, public.draft_wish from authenticated;
grant select on public.rooms, public.messages, public.reactions, public.drafts, public.draft_picks, public.draft_clock to authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.is_admin(), public.my_team(), public.is_owner(), public.can_see(public.rooms),
  public.login(text), public.logout(), public.team_count(), public.draw_state(), public.draw(),
  public.send(uuid, text, boolean, bigint, text), public.react(bigint, text), public.pin(bigint, boolean),
  public.admin_passwords(), public.admin_state(), public.admin_set_anon(boolean), public.admin_set_draw(boolean),
  public.admin_set_teams(int), public.admin_new_passwords(), public.admin_wipe(), public.admin_team_pass(int),
  public.in_game(), public.draft_pick(bigint, text), public.draft_tick(bigint), public.draft_fill(bigint, int, text),
  public.draft_wish_get(bigint), public.draft_wish_set(bigint, text[], boolean),
  public.draft_create(text, int, text, int), public.draft_status(bigint, text), public.draft_admin_pick(bigint, int, text),
  public.draft_undo(bigint), public.draft_add_time(bigint, int, int), public.draft_delete(bigint)
to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;

delete from public.owners where user_id is not null;
insert into public.rooms (name, members)
  select 'Wszyscy', null where not exists (select 1 from public.rooms where members is null);
insert into public.teams (n, pass) select i, public.new_pass() from generate_series(1, 8) i on conflict do nothing;

-- ▼▼▼ WPISZ SWOJE HASŁO ADMINA ZAMIAST ZMIEN_MNIE ▼▼▼
insert into public.config (id, admin_hash) values (1, extensions.crypt('ZMIEN_MNIE', extensions.gen_salt('bf')))
  on conflict (id) do update set admin_hash = excluded.admin_hash;
