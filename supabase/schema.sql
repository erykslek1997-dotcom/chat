-- Czat zespołów: baza (Supabase). Wklej całość w SQL Editor i uruchom.
-- PRZED uruchomieniem: na samym dole wpisz swoje hasło admina zamiast ZMIEN_MNIE.
-- Wymaga: Authentication → Sign In / Providers → "Allow anonymous sign-ins" włączone.

create extension if not exists pgcrypto with schema extensions;

-- ustawienia gry (jeden wiersz)
create table if not exists public.config (
  id int primary key default 1 check (id = 1),
  admin_hash text not null,
  anon boolean not null default false,
  link_hash text            -- link admina (tylko hash)
);
alter table public.config add column if not exists link_hash text;

-- zespoły: numer, hasło (widzi je tylko admin przez funkcję), kto jest zalogowany
create table if not exists public.teams (
  n int primary key check (n between 1 and 20),
  pass text not null unique,
  user_id uuid unique references auth.users (id) on delete set null
);

create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  via_link boolean not null default false
);
alter table public.admins add column if not exists via_link boolean not null default false;

-- właściciel: tylko generuje link admina, nic nie widzi
create table if not exists public.owners (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.owners enable row level security;

-- pokoje: members = null to pokój dla wszystkich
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
create index if not exists messages_room on public.messages (room_id, id);

-- kim jestem
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid())
$$;
create or replace function public.my_team() returns int
language sql stable security definer set search_path = public as $$
  select n from teams where user_id = auth.uid()
$$;
create or replace function public.can_see(r public.rooms) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or r.members is null or public.my_team() = any (r.members)
$$;

-- odczyt tylko przez reguły; zapis tylko przez funkcje poniżej
alter table public.config enable row level security;
alter table public.teams enable row level security;
alter table public.admins enable row level security;
alter table public.rooms enable row level security;
alter table public.messages enable row level security;

drop policy if exists rooms_read on public.rooms;
create policy rooms_read on public.rooms for select to authenticated using (public.can_see(rooms));
drop policy if exists messages_read on public.messages;
create policy messages_read on public.messages for select to authenticated
  using (exists (select 1 from public.rooms r where r.id = room_id and public.can_see(r)));

-- losowe hasło: 5 znaków bez mylących (0/O, 1/I)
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

-- logowanie hasłem: admin albo zespół. Zwraca -1 dla właściciela, 0 dla admina, numer zespołu, albo null.
-- Jeden zespół = jedno urządzenie: nowe logowanie przejmuje zespół.
create or replace function public.login(p_pass text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := auth.uid(); v int; h text; l text;
begin
  if uid is null then raise exception 'brak sesji'; end if;
  perform pg_sleep(0.3); -- spowalnia zgadywanie
  select admin_hash, link_hash into h, l from config where id = 1;
  if h is not null and crypt(p_pass, h) = h then
    update teams set user_id = null where user_id = uid;
    insert into owners (user_id) values (uid) on conflict do nothing;
    return -1;
  end if;
  if l is not null and crypt(p_pass, l) = l then
    insert into admins (user_id, via_link) values (uid, true) on conflict do nothing;
    return 0;
  end if;
  select n into v from teams where pass = upper(trim(p_pass));
  if v is null then return null; end if;
  update teams set user_id = null where user_id = uid and n <> v;
  update teams set user_id = uid where n = v;
  return v;
end $$;

create or replace function public.logout() returns void
language sql security definer set search_path = public as $$
  update teams set user_id = null where user_id = auth.uid();
  delete from admins where user_id = auth.uid();
  delete from owners where user_id = auth.uid();
$$;

-- wiadomość: podpis bierze się z serwera, nie z telefonu
create or replace function public.send(p_room uuid, p_body text, p_ann boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare t int; r rooms;
begin
  select * into r from rooms where id = p_room;
  if r.id is null or not public.can_see(r) then raise exception 'brak dostępu'; end if;
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  insert into messages (room_id, team, ann, body) values (p_room, t, p_ann and t = 0, left(trim(p_body), 500));
end $$;

-- ile jest zespołów (wszyscy mogą wiedzieć)
create or replace function public.team_count() returns int
language sql stable security definer set search_path = public as $$ select count(*)::int from teams $$;

-- ===== admin =====
create or replace function public.need_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin if not public.is_admin() then raise exception 'tylko admin'; end if; end $$;

-- właściciel = zalogowany hasłem z SQL (nie z linku)
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from owners where user_id = auth.uid())
$$;

-- nowy link admina: stary przestaje działać, osoby z poprzedniego linku tracą dostęp
create or replace function public.owner_new_link() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(12), 'hex');
begin
  if not public.is_owner() then raise exception 'tylko właściciel'; end if;
  update config set link_hash = crypt(t, gen_salt('bf')) where id = 1;
  delete from admins where via_link;
  return t;
end $$;

create or replace function public.owner_drop_link() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'tylko właściciel'; end if;
  update config set link_hash = null where id = 1;
  delete from admins where via_link;
end $$;

-- hasła: w trybie anonimowym bez numerów i w losowej kolejności
create or replace function public.admin_passwords() returns table (n int, pass text)
language plpgsql security definer set search_path = public as $$
declare a boolean;
begin
  perform public.need_admin();
  select anon into a from config where id = 1;
  if a then return query select null::int, t.pass from teams t order by random();
  else return query select t.n, t.pass from teams t order by t.n; end if;
end $$;

create or replace function public.admin_state() returns table (anon boolean, teams int, logged int)
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  return query select c.anon, (select count(*)::int from teams), (select count(*)::int from teams where user_id is not null) from config c where c.id = 1;
end $$;

create or replace function public.admin_set_anon(p_anon boolean) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update config set anon = p_anon where id = 1; end $$;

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

-- nowe hasła dla wszystkich (wszyscy są wylogowani)
create or replace function public.admin_new_passwords() returns void
language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.need_admin();
  update teams set pass = 'x' || n, user_id = null where n > 0;
  for i in select n from teams loop update teams set pass = public.new_pass() where n = i; end loop;
end $$;

create or replace function public.admin_room(p_name text, p_members int[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  perform public.need_admin();
  insert into rooms (name, members) values (trim(p_name), p_members) returning id into v;
  return v;
end $$;

create or replace function public.admin_delete_room(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  delete from rooms where id = p_room and members is not null;
end $$;

-- koniec gry: znikają wiadomości, pokoje (poza "Wszyscy"), wszyscy wylogowani, nowe hasła
create or replace function public.admin_wipe() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  delete from messages where id > 0;
  delete from rooms where members is not null;
  perform public.admin_new_passwords();
end $$;

revoke all on all functions in schema public from public, anon;
grant execute on function public.login(text), public.logout(), public.send(uuid, text, boolean), public.team_count(),
  public.is_admin(), public.my_team(), public.can_see(public.rooms), public.is_owner(), public.owner_new_link(), public.owner_drop_link(), public.admin_passwords(), public.admin_state(), public.admin_set_anon(boolean),
  public.admin_set_teams(int), public.admin_new_passwords(), public.admin_room(text, int[]), public.admin_delete_room(uuid),
  public.admin_wipe() to authenticated;
grant select on public.rooms, public.messages to authenticated;

-- na żywo: nowe wiadomości i pokoje przychodzą od razu
do $$ begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.rooms;
exception when duplicate_object then null; end $$;

-- start: pokój dla wszystkich, 8 zespołów, hasło admina
insert into public.rooms (name, members)
  select 'Wszyscy', null where not exists (select 1 from public.rooms where members is null);
insert into public.teams (n, pass) select i, public.new_pass() from generate_series(1, 8) i on conflict do nothing;

-- ▼▼▼ WPISZ SWOJE HASŁO ADMINA ZAMIAST ZMIEN_MNIE ▼▼▼
insert into public.config (id, admin_hash) values (1, extensions.crypt('ZMIEN_MNIE', extensions.gen_salt('bf')))
  on conflict (id) do update set admin_hash = excluded.admin_hash;

-- ===== aktualizacja 1 =====
-- Aktualizacja 1: jeden czat, reakcje, szybsze wysyłanie. Uruchom raz w SQL Editor (hasła i wiadomości zostają).

grant execute on function public.can_see(public.rooms) to authenticated;

create table if not exists public.reactions (
  message_id bigint not null references public.messages (id) on delete cascade,
  team int not null,          -- 0 = admin
  emoji text not null check (char_length(emoji) between 1 and 16),
  primary key (message_id, team, emoji)
);
alter table public.reactions enable row level security;
drop policy if exists reactions_read on public.reactions;
create policy reactions_read on public.reactions for select to authenticated
  using (exists (select 1 from public.messages m where m.id = message_id));
grant select on public.reactions to authenticated;

-- reakcja: kliknięcie drugi raz ją zdejmuje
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

-- wysyłanie oddaje gotową wiadomość (pokazuje się od razu)
drop function if exists public.send(uuid, text, boolean);
create function public.send(p_room uuid, p_body text, p_ann boolean default false) returns public.messages
language plpgsql security definer set search_path = public as $$
declare t int; r rooms; m messages;
begin
  select * into r from rooms where id = p_room;
  if r.id is null or not public.can_see(r) then raise exception 'brak dostępu'; end if;
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  insert into messages (room_id, team, ann, body) values (p_room, t, p_ann and t = 0, left(trim(p_body), 500)) returning * into m;
  return m;
end $$;

revoke all on function public.react(bigint, text), public.send(uuid, text, boolean) from public, anon;
grant execute on function public.react(bigint, text), public.send(uuid, text, boolean) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.reactions;
exception when duplicate_object then null; end $$;

-- ===== aktualizacja 2 =====
-- Aktualizacja 2: odpowiedzi i przypinanie. Uruchom raz w SQL Editor (po update-1).

alter table public.messages add column if not exists reply_to bigint references public.messages (id) on delete set null;
alter table public.messages add column if not exists pinned boolean not null default false;

drop function if exists public.send(uuid, text, boolean);
create or replace function public.send(p_room uuid, p_body text, p_ann boolean default false, p_reply bigint default null) returns public.messages
language plpgsql security definer set search_path = public as $$
declare t int; r rooms; m messages;
begin
  select * into r from rooms where id = p_room;
  if r.id is null or not public.can_see(r) then raise exception 'brak dostępu'; end if;
  if public.is_admin() then t := 0; else t := public.my_team(); end if;
  if t is null then raise exception 'brak dostępu'; end if;
  insert into messages (room_id, team, ann, body, reply_to)
    values (p_room, t, p_ann and t = 0, left(trim(p_body), 500),
            (select id from messages where id = p_reply and room_id = p_room))
    returning * into m;
  return m;
end $$;

-- przypięcie dla wszystkich: tylko admin
create or replace function public.admin_pin(p_msg bigint, p_pin boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  update messages set pinned = p_pin where id = p_msg;
end $$;

revoke all on function public.send(uuid, text, boolean, bigint), public.admin_pin(bigint, boolean) from public, anon;
grant execute on function public.send(uuid, text, boolean, bigint), public.admin_pin(bigint, boolean) to authenticated;

-- ===== aktualizacja 3 =====
-- Aktualizacja 3: losowanie zespołów przez graczy. Uruchom raz w SQL Editor (po update-2).

alter table public.teams add column if not exists drawn boolean not null default false;
alter table public.config add column if not exists draw_open boolean not null default false;

-- czy losowanie jest otwarte i ile numerów zostało (widzi każdy)
create or replace function public.draw_state() returns table (open boolean, left_count int)
language sql stable security definer set search_path = public as $$
  select c.draw_open, (select count(*)::int from teams where not drawn and user_id is null) from config c where c.id = 1
$$;

-- losuj: losowy wolny numer, nigdy dwa razy ten sam; zwraca numer i hasło (do ponownego logowania)
create or replace function public.draw() returns table (n int, pass text)
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); t teams;
begin
  if uid is null then raise exception 'brak sesji'; end if;
  if not (select draw_open from config where id = 1) then raise exception 'Losowanie jest zamknięte.'; end if;
  if exists (select 1 from teams where user_id = uid) then raise exception 'Masz już zespół.'; end if;
  select * into t from teams where not drawn and user_id is null order by random() limit 1 for update skip locked;
  if t.n is null then raise exception 'Wszystkie numery są już rozlosowane.'; end if;
  update teams set drawn = true, user_id = uid where teams.n = t.n;
  return query select t.n, t.pass;
end $$;

create or replace function public.admin_set_draw(p_open boolean) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update config set draw_open = p_open where id = 1; end $$;

-- nowe hasła = też nowe losowanie
create or replace function public.admin_new_passwords() returns void
language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.need_admin();
  update teams set pass = 'x' || n, user_id = null, drawn = false where n > 0;
  for i in select n from teams loop update teams set pass = public.new_pass() where n = i; end loop;
end $$;

-- przy zwykłym logowaniu hasłem numer też liczy się jako zajęty
create or replace function public.mark_drawn() returns trigger language plpgsql as $$
begin if new.user_id is not null then new.drawn := true; end if; return new; end $$;
drop trigger if exists teams_drawn on public.teams;
create trigger teams_drawn before update on public.teams for each row execute function public.mark_drawn();

drop function if exists public.admin_state();
create function public.admin_state() returns table (anon boolean, teams int, logged int, draw_open boolean, drawn int)
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  return query select c.anon, (select count(*)::int from teams), (select count(*)::int from teams where user_id is not null),
    c.draw_open, (select count(*)::int from teams t where t.drawn) from config c where c.id = 1;
end $$;

revoke all on function public.draw_state(), public.draw(), public.admin_set_draw(boolean), public.admin_new_passwords(), public.admin_state() from public, anon;
grant execute on function public.draw_state(), public.draw(), public.admin_set_draw(boolean), public.admin_new_passwords(), public.admin_state() to authenticated;

-- ===== aktualizacja 4 =====
-- Aktualizacja 4: właściciel = admin (strona /chat/admin). Uruchom raz w SQL Editor (po update-3).
create or replace function public.login(p_pass text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := auth.uid(); v int; h text; l text;
begin
  if uid is null then raise exception 'brak sesji'; end if;
  perform pg_sleep(0.3); -- spowalnia zgadywanie
  select admin_hash, link_hash into h, l from config where id = 1;
  if h is not null and crypt(p_pass, h) = h then
    update teams set user_id = null where user_id = uid;
    delete from owners where user_id = uid;
    insert into admins (user_id) values (uid) on conflict (user_id) do update set via_link = false;
    return 0;
  end if;
  if l is not null and crypt(p_pass, l) = l then
    insert into admins (user_id, via_link) values (uid, true) on conflict do nothing;
    return 0;
  end if;
  select n into v from teams where pass = upper(trim(p_pass));
  if v is null then return null; end if;
  delete from admins where user_id = uid;
  update teams set user_id = null where user_id = uid and n <> v;
  update teams set user_id = uid where n = v;
  return v;
end $$;
delete from public.owners;
