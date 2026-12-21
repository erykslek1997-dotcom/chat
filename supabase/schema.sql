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
revoke select on public.config, public.teams, public.admins, public.owners, public.team_members, public.login_fails from authenticated;
grant select on public.rooms, public.messages, public.reactions to authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.is_admin(), public.my_team(), public.is_owner(), public.can_see(public.rooms),
  public.login(text), public.logout(), public.team_count(), public.draw_state(), public.draw(),
  public.send(uuid, text, boolean, bigint, text), public.react(bigint, text), public.pin(bigint, boolean),
  public.admin_passwords(), public.admin_state(), public.admin_set_anon(boolean), public.admin_set_draw(boolean),
  public.admin_set_teams(int), public.admin_new_passwords(), public.admin_wipe(), public.admin_team_pass(int)
to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;

delete from public.owners where user_id is not null;
insert into public.rooms (name, members)
  select 'Wszyscy', null where not exists (select 1 from public.rooms where members is null);
insert into public.teams (n, pass) select i, public.new_pass() from generate_series(1, 8) i on conflict do nothing;

-- ▼▼▼ WPISZ SWOJE HASŁO ADMINA ZAMIAST ZMIEN_MNIE ▼▼▼
insert into public.config (id, admin_hash) values (1, extensions.crypt('ZMIEN_MNIE', extensions.gen_salt('bf')))
  on conflict (id) do update set admin_hash = excluded.admin_hash;
