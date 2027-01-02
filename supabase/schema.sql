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
-- (reguła treści/zdjęcia jest niżej, przy edycji i usuwaniu)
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
  t := public.chat_id();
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
  t := public.chat_id();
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
    if not exists (select 1 from teams where n = i) then
      insert into teams (n, pass) values (i, public.new_pass()); perform public.reset_identity(i);
    end if;
  end loop;
end $$;

-- nowe hasła: wszyscy wylogowani, losowanie od nowa
create or replace function public.admin_new_passwords() returns void
language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.need_admin();
  delete from team_members where team > 0;
  update teams set pass = 'x' || n, drawn = false, nick = null where n > 0;
  for i in select n from teams order by random() loop update teams set pass = public.new_pass() where n = i; perform public.reset_identity(i); end loop;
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
  t := public.chat_id();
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

-- koniec gry: znikają wiadomości, reakcje, drafty, składy i treść arkuszy, nowe hasła, wszyscy wylogowani
create or replace function public.admin_wipe() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  delete from messages where id > 0;
  delete from rooms where members is not null;
  delete from drafts where id > 0; -- razem z pickami, zegarami, listami życzeń i składami
  delete from sheet_cells where r >= 0;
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
  using (bucket_id = 'photos' and (public.is_admin() or (storage.foldername(name))[1] = auth.uid()::text));
drop policy if exists photos_list on storage.objects;
create policy photos_list on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_admin());



-- ===== draft =====
-- kolejność: ABAB = 1→N, N→1, 1→N…; ABBA = ABBABABABA: 1→N, N→1, N→1, 1→N, N→1… (od rundy 2 zwykły wężyk)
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
alter table public.drafts add column if not exists inc int not null default 0; -- bonus sekund po każdym picku
alter table public.drafts add column if not exists start_at timestamptz; -- automatyczny start; zegar liczy się od tej chwili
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
  select case when (case d.mode when 'abba' then (k - 1) / d.teams = 1 or ((k - 1) / d.teams > 1 and (k - 1) / d.teams % 2 = 0) else ((k - 1) / d.teams) % 2 = 1 end)
    then d.teams - ((k - 1) % d.teams) else ((k - 1) % d.teams) + 1 end
$$;

-- można wybierać: draft trwa albo czeka na ustawioną godzinę startu (wtedy bez zegara, ale bonus po picku już się należy)
create or replace function public.draft_open(d public.drafts) returns boolean
language sql immutable as $$ select d.status = 'live' or (d.status = 'setup' and d.start_at is not null) $$;
-- bonus czasu po picku (ustawia admin)
create or replace function public.draft_bonus(p_id bigint, p_team int) returns void
language sql security definer set search_path = public as $$
  update draft_clock c set left_sec = c.left_sec + d.inc from drafts d
    where d.id = p_id and c.draft_id = p_id and c.team = p_team and d.clock > 0 and d.inc > 0
$$;

create or replace function public.draft_say(p text) returns void
language sql security definer set search_path = public as $$
  insert into messages (room_id, team, body, sys) select id, 0, left(p, 500), true from rooms where members is null limit 1
$$;

create or replace function public.draft_taken(p_id bigint, p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from draft_picks where draft_id = p_id and lower(trim(player)) = lower(trim(p)))
$$;

-- nazwiska graczy: skrót („LeBron”) zapisuje się pełnym nazwiskiem, żeby nikt nie wziął tego samego gracza dwa razy
create table if not exists public.draft_pool (player text primary key);
alter table public.draft_pool enable row level security;
revoke all on public.draft_pool from anon, authenticated;
insert into public.draft_pool (player) select unnest(array[
  'Kobe Bryant', 'Joe Johnson', 'LeBron James', 'Carmelo Anthony', 'Dwight Howard', 'Chris Bosh', 'Chris Paul', 'Kevin Durant', 'Derrick Rose', 'Dwyane Wade', 'Brook Lopez',
  'DeAndre Jordan', 'Kevin Love', 'LaMarcus Aldridge', 'Marc Gasol', 'Blake Griffin', 'Paul Millsap', 'Paul George', 'Russell Westbrook', 'Enes Kanter', 'Greg Monroe',
  'Jimmy Butler', 'Kawhi Leonard', 'Kyrie Irving', 'Wesley Matthews', 'Tobias Harris', 'DeMarcus Cousins', 'John Wall', 'James Harden', 'Roy Hibbert', 'David Lee',
  'Eric Gordon', 'Klay Thompson', 'Chandler Parsons', 'Gordon Hayward', 'Goran Dragic', 'Khris Middleton', 'Draymond Green', 'Tristan Thompson', 'Danilo Gallinari',
  'Reggie Jackson', 'Andrew Bogut', 'Al Jefferson', 'Brandon Knight', 'Tony Parker', 'Nicolas Batum', 'Nene Hilario', 'Tyson Chandler', 'Ricky Rubio', 'Robin Lopez',
  'Rudy Gay', 'Ty Lawson', 'Serge Ibaka', 'Al Horford', 'Amir Johnson', 'Derrick Favors', 'Kemba Walker', 'Kyle Lowry', 'Andre Iguodala', 'Stephen Curry', 'Kenneth Faried',
  'Marcin Gortat', 'Nikola Vucevic', 'Thaddeus Young', 'Jrue Holiday', 'Monta Ellis', 'Luol Deng', 'DeMar DeRozan', 'Danny Green', 'Tiago Splitter', 'Jeff Green',
  'Anderson Varejao', 'Mike Conley', 'Zach Randolph', 'Rajon Rondo', 'Omer Asik', 'Iman Shumpert', 'Lance Stephenson', 'Kevin Garnett', 'Ryan Anderson', 'Taj Gibson',
  'Brandon Jennings', 'Dirk Nowitzki', 'Channing Frye', 'Corey Brewer', 'Trevor Ariza', 'Al-Farouq Aminu', 'Arron Afflalo', 'George Hill', 'Jeff Teague', 'Markieff Morris',
  'O.J. Mayo', 'Ersan Ilyasova', 'Avery Bradley', 'Kosta Koufos', 'Boris Diaw', 'Jose Calderon', 'Pau Gasol', 'Anthony Davis', 'J.J. Redick', 'Kevin Martin', 'Cory Joseph',
  'Ed Davis', 'Lou Williams', 'Marvin Williams', 'Rodney Stuckey', 'Isaiah Thomas', 'Jae Crowder', 'Aron Baynes', 'Carl Landry', 'Patrick Beverley', 'Jason Thompson',
  'Patrick Patterson', 'Marco Belinelli', 'Spencer Hawes', 'Gerald Henderson', 'Andrew Wiggins', 'Bradley Beal', 'Courtney Lee', 'Jamal Crawford', 'Karl-Anthony Towns',
  'Kyle Korver', 'J.J. Hickson', 'Josh McRoberts', 'Mirza Teletovic', 'Nikola Mirotic', 'P.J. Tucker', 'Shaun Livingston', 'Deron Williams', 'Josh Smith', 'Jabari Parker',
  'Nick Young', 'Tim Duncan', 'Tony Allen', 'Victor Oladipo', 'Zaza Pachulia', 'D''Angelo Russell', 'Dion Waiters', 'Chase Budinger', 'Darren Collison', 'J.R. Smith',
  'Jonas Jerebko', 'Marcus Morris', 'Timofey Mozgov', 'Trevor Booker', 'Jonas Valanciunas', 'Otto Porter', 'Jahlil Okafor', 'Kris Humphries', 'Kyle Singler',
  'Alexis Ajinca', 'C.J. Miles', 'Jared Dudley', 'J.J. Barea', 'Jameer Nelson', 'Jason Smith', 'Mario Chalmers', 'Aaron Gordon', 'Cody Zeller', 'Damian Lillard',
  'Devin Harris', 'Kristaps Porzingis', 'Vince Carter', 'Derrick Williams', 'Ian Mahinmi', 'Jordan Hill', 'Lavoy Allen', 'Nemanja Bjelica', 'Raymond Felton',
  'Thabo Sefolosha', 'Harrison Barnes', 'Alex Len', 'Kyle O''Quinn', 'Marreese Speights', 'Nick Collison', 'Mario Hezonja', 'Patty Mills', 'Terrence Ross', 'Matt Barnes',
  'Nerlens Noel', 'Will Barton', 'Bojan Bogdanovic', 'Evan Turner', 'Marcus Smart', 'Paul Pierce', 'Willie Cauley-Stein', 'Andre Drummond', 'Anthony Morrow', 'Mike Scott',
  'Ben McLemore', 'K.J. McDaniels', 'Austin Rivers', 'Emmanuel Mudiay', 'Julius Randle', 'Meyers Leonard', 'Randy Foye', 'Anthony Tolliver', 'Brandon Bass', 'D.J. Augustin',
  'Jeremy Lamb', 'Jerryd Bayless', 'Norris Cole', 'Brian Roberts', 'Dante Cunningham', 'John Henson', 'Kentavious Caldwell-Pope', 'Kirk Hinrich', 'Luis Scola',
  'Maurice Harkless', 'Mike Miller', 'Nik Stauskas', 'Udonis Haslem', 'Bismack Biyombo', 'Darrell Arthur', 'Kevin Seraphin', 'Manu Ginobili', 'Omri Casspi', 'Sonny Weems',
  'Stanley Johnson', 'Trey Burke', 'Frank Kaminsky', 'Jared Sullinger', 'Noah Vonleh', 'Tyler Zeller', 'C.J. McCollum', 'Elfrid Payton', 'James Johnson', 'Justise Winslow',
  'Leandro Barbosa', 'Terrence Jones', 'Andrew Nicholson', 'Doug McDermott', 'Michael Carter-Williams', 'Myles Turner', 'Shelvin Mack', 'Donatas Motiejunas',
  'Evan Fournier', 'Steven Adams', 'Aaron Brooks', 'Beno Udrih', 'Kelly Olynyk', 'Ramon Sessions', 'Steve Blake', 'Trey Lyles', 'Devin Booker', 'Gary Neal', 'Jeremy Lin',
  'Miles Plumlee', 'Mo Williams', 'Shabazz Muhammad', 'Zach LaVine', 'Cameron Payne', 'Festus Ezeli', 'Giannis Antetokounmpo', 'Joe Ingles', 'Kent Bazemore', 'T.J. Warren',
  'Adreian Payne', 'Kelly Oubre', 'Dennis Schroder', 'Terry Rozier', 'Joffrey Lauvergne', 'Rashad Vaughn', 'Ryan Kelly', 'Tyler Ennis', 'Gary Harris', 'Jerian Grant',
  'Lance Thomas', 'Sergey Karasev', 'Andre Miller', 'Charlie Villanueva', 'David West', 'Gorgui Dieng', 'James Jones', 'Jason Terry', 'Kendrick Perkins', 'Rasual Butler',
  'Richard Jefferson', 'Ronnie Price', 'Shane Larkin', 'Tayshaun Prince', 'Tony Snell', 'Wayne Ellington', 'Andrea Bargnani', 'Bobby Portis', 'Justin Anderson',
  'Mason Plumlee', 'Solomon Hill', 'Alonzo Gee', 'Brandon Rush', 'Nikola Jokic', 'Reggie Bullock', 'Rodney Hood', 'Shabazz Napier', 'Tim Hardaway', 'Tyus Jones',
  'Andre Roberson', 'Archie Goodwin', 'Boban Marjanovic', 'Clint Capela', 'Larry Nance', 'Marcus Thornton', 'P.J. Hairston', 'Rudy Gobert', 'Toney Douglas', 'Cole Aldrich',
  'Garrett Temple', 'Glenn Robinson', 'Kyle Anderson', 'Luke Babbitt', 'Matthew Dellavedova', 'R.J. Hunter', 'Richaun Holmes', 'Wesley Johnson', 'Chris Johnson',
  'E''Twaun Moore', 'Hassan Whiteside', 'James Anderson', 'Joe Young', 'John Jenkins', 'Jon Leuer', 'Montrezl Harrell', 'Quincy Acy', 'Robert Covington', 'Thomas Robinson',
  'Allen Crabbe', 'Amar''e Stoudemire', 'Dewayne Dedmon', 'Donald Sloan', 'Gerald Green', 'Hollis Thompson', 'Ian Clark', 'Isaiah Canaan', 'Ish Smith', 'Jared Cunningham',
  'Jeff Withey', 'Justin Holiday', 'Luc Mbah a Moute', 'Metta World Peace', 'Mike Muscala', 'Pablo Prigioni', 'Raul Neto', 'Ray McCallum', 'Sasha Vujacic', 'Seth Curry',
  'Troy Daniels', 'Tyler Hansbrough', 'Willie Reed', 'Dwight Powell', 'JaKarr Sampson', 'James Michael McAdoo', 'JaMychal Green', 'Jerami Grant', 'Johnny O''Bryant',
  'Jordan Clarkson', 'Langston Galloway', 'Markel Brown', 'Tarik Black', 'Tim Frazier', 'Tyler Johnson', 'Norman Powell', 'Darrun Hilliard', 'Ryan Hollins',
  'Jonathon Simmons', 'Josh Richardson', 'Lamar Patterson', 'T.J. McConnell', 'Marcelo Huertas'
]) on conflict do nothing;

create or replace function public.draft_norm(p text) returns text
language sql immutable as $$
  select trim(regexp_replace(translate(regexp_replace(lower(p), '[.''’]', '', 'g'), 'ąáàâäãćčçęéèêëğíìîïłńñóòôöõśšşúùûüýźżž', 'aaaaaaccceeeeegiiiilnnooooosssuuuuyzzz'), '[^a-z]+', ' ', 'g'))
$$;
-- wpisany tekst → gracz z puli: pełne nazwisko albo samo imię/nazwisko, gdy pasuje tylko do jednego
create or replace function public.draft_find(p text) returns text
language sql stable security definer set search_path = public as $$
  with t as (select public.draft_norm(p) x), g as (select player, public.draft_norm(player) n from draft_pool),
    a as (select player from g, t where n = x),
    b as (select player from g, t where position(' ' in n) > 0 and x in (split_part(n, ' ', 1), substr(n, position(' ' in n) + 1))),
    c as (select player from g, t where position(' ' in n) > 0 and position(' ' || n || ' ' in ' ' || x || ' ') > 0)
  select coalesce((select min(player) from a having count(*) = 1), (select min(player) from b having count(*) = 1), (select min(player) from c having count(*) = 1))
$$;
-- jedyna blokada: gracz już wybrany; resztę zasad pilnują sami gracze
create or replace function public.draft_no(p_id bigint, p_team int, p_no int, p text) returns text
language sql stable security definer set search_path = public as $$
  select case when public.draft_taken(p_id, coalesce(public.draft_find(p), p)) then 'Ten zawodnik jest już wybrany.' end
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
      select coalesce(public.draft_find(x), x) into pl from unnest(w.list) with ordinality u(x, o) where public.draft_no(p_id, t, d.cur, x) is null order by o limit 1;
    end if;
    if pl is not null then
      insert into draft_picks (draft_id, no, team, player, from_list) values (p_id, d.cur, t, pl, true);
      perform public.draft_bonus(p_id, t);
      lg := lg || '#' || t || ': ' || pl || ' ⭐ · ';
      continue;
    end if;
    select left_sec into lf from draft_clock where draft_id = p_id and team = t;
    if d.clock > 0 and coalesce(lf, 0) <= 0 then
      insert into draft_picks (draft_id, no, team, skipped) values (p_id, d.cur, t, true);
      lg := lg || '#' || t || ': brak czasu, pominięty · ';
      continue;
    end if;
    update drafts set cur = d.cur, turn_at = case when d.status = 'live' then now() end where id = p_id;
    if lg <> '' then perform public.draft_say(lg || 'Pick ' || d.cur || ' — teraz wybiera #' || t); end if; -- zapis listy, z której nikt nie wszedł: bez wpisu na czacie
    return;
  end loop;
end $$;

-- pick zespołu w jego turze
create or replace function public.draft_pick(p_id bigint, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int := public.my_team(); pl text := trim(coalesce(p_player, '')); why text;
begin
  if t is null then raise exception 'brak dostępu'; end if;
  select * into d from drafts where id = p_id for update;
  if not public.draft_open(d) then raise exception 'Draft nie trwa.'; end if;
  if public.draft_team(d, d.cur) <> t then raise exception 'To nie Twoja kolej.'; end if;
  if char_length(pl) not between 1 and 60 then raise exception 'Wpisz zawodnika.'; end if;
  why := public.draft_no(p_id, t, d.cur, pl); if why is not null then raise exception '%', why; end if;
  pl := coalesce(public.draft_find(pl), pl);
  if d.clock > 0 and now() - d.turn_at >= make_interval(secs => (select left_sec from draft_clock where draft_id = p_id and team = t)) then
    raise exception 'Czas minął.';
  end if;
  perform public.draft_spend(p_id);
  insert into draft_picks (draft_id, no, team, player) values (p_id, d.cur, t, pl);
  perform public.draft_bonus(p_id, t);
  perform public.draft_advance(p_id, '#' || t || ': ' || pl || ' · ');
end $$;

-- koniec czasu: może wywołać każdy zalogowany, działa tylko gdy czas naprawdę minął
create or replace function public.draft_tick(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  perform public.draft_tick_core(p_id);
end $$;
create or replace function public.draft_tick_core(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; t int; lf int;
begin
  select * into d from drafts where id = p_id for update;
  if d.status = 'setup' and d.start_at <= now() then
    update drafts set status = 'live' where id = p_id;
    perform public.draft_advance(p_id, 'Start draftu „' || d.name || '”! ');
    update drafts set turn_at = d.start_at where id = p_id and status = 'live';
    return;
  end if;
  if d.status <> 'live' or d.clock = 0 or d.turn_at is null then return; end if;
  t := public.draft_team(d, d.cur);
  select left_sec into lf from draft_clock where draft_id = p_id and team = t;
  if now() - d.turn_at < make_interval(secs => lf) then return; end if;
  update draft_clock set left_sec = 0 where draft_id = p_id and team = t;
  update drafts set turn_at = null where id = p_id;
  insert into draft_picks (draft_id, no, team, skipped) values (p_id, d.cur, t, true);
  perform public.draft_advance(p_id, '#' || t || ': czas minął, tura pominięta · ');
end $$;

-- serwer sam pilnuje zegara co minutę (pg_cron), nawet gdy nikt nie ma otwartej strony
create or replace function public.draft_tick_all() returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select id from drafts where (status = 'live' and clock > 0 and turn_at is not null) or (status = 'setup' and start_at <= now()) loop
    perform public.draft_tick_core(r.id);
  end loop;
end $$;
revoke all on function public.draft_tick_core(bigint), public.draft_tick_all(), public.draft_bonus(bigint, int) from public, anon, authenticated;

-- dobranie pominiętego picka później
create or replace function public.draft_fill(p_id bigint, p_no int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.my_team(); pl text := trim(coalesce(p_player, '')); why text;
begin
  if t is null then raise exception 'brak dostępu'; end if;
  perform 1 from drafts where id = p_id for update;
  if not exists (select 1 from draft_picks where draft_id = p_id and no = p_no and team = t and skipped) then raise exception 'Nie ma takiego pominiętego picka.'; end if;
  if char_length(pl) not between 1 and 60 then raise exception 'Wpisz zawodnika.'; end if;
  why := public.draft_no(p_id, t, p_no, pl); if why is not null then raise exception '%', why; end if;
  pl := coalesce(public.draft_find(pl), pl);
  update draft_picks set player = pl, skipped = false, at = now() where draft_id = p_id and no = p_no;
  perform public.draft_bonus(p_id, t);
  perform public.draft_say('#' || t || ' dobrał pick ' || p_no || ': ' || pl);
end $$;

-- pomyłka: gracz sam zmienia zawodnika w swoim picku; czas i kolejka bez zmian, na czacie zostaje ślad
create or replace function public.draft_fix(p_id bigint, p_no int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.my_team(); pl text := trim(coalesce(p_player, '')); was text; why text;
begin
  if t is null then raise exception 'brak dostępu'; end if;
  perform 1 from drafts where id = p_id for update;
  select player into was from draft_picks where draft_id = p_id and no = p_no and team = t and player is not null;
  if was is null then raise exception 'To nie Twój pick.'; end if;
  if char_length(pl) not between 1 and 60 then raise exception 'Wpisz zawodnika.'; end if;
  pl := coalesce(public.draft_find(pl), pl);
  if lower(pl) = lower(was) then return; end if;
  why := public.draft_no(p_id, t, p_no, pl); if why is not null then raise exception '%', why; end if;
  update draft_picks set player = pl, from_list = false where draft_id = p_id and no = p_no;
  perform public.draft_say('#' || t || ' zmienił pick ' || p_no || ': ' || was || ' → ' || pl);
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
  if p_auto and public.draft_open(d) and public.draft_team(d, d.cur) = t then
    perform public.draft_spend(p_id); perform public.draft_advance(p_id, '');
  end if;
end $$;

-- podgląd list dla admina (gdy komuś coś nie działa); w trybie „Gram z wami” zablokowany
create or replace function public.admin_wishes(p_id bigint) returns table (team int, list text[], auto boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.need_admin();
  if (select c.anon from config c where c.id = 1) then raise exception 'Wyłącz „Gram z wami”, żeby zobaczyć listy graczy.'; end if;
  return query select w.team, w.list, w.auto from draft_wish w where w.draft_id = p_id order by w.team;
end $$;

-- ===== draft: admin =====
drop function if exists public.draft_create(text, int, text, int);
create or replace function public.draft_create(p_name text, p_rounds int, p_mode text, p_min int, p_inc int default 0) returns bigint
language plpgsql security definer set search_path = public as $$
declare n int; i bigint;
begin
  perform public.need_admin();
  select count(*) into n from teams;
  insert into drafts (name, teams, rounds, mode, clock, inc) values (trim(p_name), n, p_rounds, p_mode, greatest(0, p_min) * 60, least(86400, greatest(0, p_inc))) returning id into i;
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
  pl := coalesce(public.draft_find(pl), pl); -- admina zasady nie blokują
  if pl is not null and exists (select 1 from draft_picks where draft_id = p_id and no <> p_no and lower(trim(player)) = lower(pl)) then raise exception 'Ten zawodnik jest już wybrany.'; end if;
  t := public.draft_team(d, p_no);
  if p_no = d.cur and public.draft_open(d) then
    if pl is null then raise exception 'Wpisz zawodnika.'; end if;
    perform public.draft_spend(p_id);
    insert into draft_picks (draft_id, no, team, player) values (p_id, p_no, t, pl);
    perform public.draft_bonus(p_id, t);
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

create or replace function public.draft_set_start(p_id bigint, p_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update drafts set start_at = p_at where id = p_id and status = 'setup'; end $$;
create or replace function public.draft_set_inc(p_id bigint, p_sec int) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update drafts set inc = least(86400, greatest(0, p_sec)) where id = p_id; end $$;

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

-- ===== tożsamość w czacie =====
-- w czacie zespół występuje pod losową nazwą i tajnym numerem (alias); prawdziwy numer (draft) zna tylko serwer
alter table public.teams add column if not exists alias int unique;
alter table public.teams add column if not exists nick text unique;
alter table public.teams add column if not exists avatar text;
create table if not exists public.name_words (kind text not null, w text not null, primary key (kind, w));
alter table public.name_words enable row level security;
insert into public.name_words (kind, w) values
('dish','Hummus'),
('dish','Falafel'),
('dish','Pierogi'),
('dish','Kimchi'),
('dish','Ramen'),
('dish','Sushi'),
('dish','Tacos'),
('dish','Burrito'),
('dish','Gyros'),
('dish','Kebab'),
('dish','Paella'),
('dish','Risotto'),
('dish','Lasagne'),
('dish','Gnocchi'),
('dish','Curry'),
('dish','Tikka'),
('dish','Samosa'),
('dish','Naan'),
('dish','Baklava'),
('dish','Churros'),
('dish','Nachos'),
('dish','Quesadilla'),
('dish','Enchilada'),
('dish','Moussaka'),
('dish','Tzatziki'),
('dish','Szakszuka'),
('dish','Kuskus'),
('dish','Tadżin'),
('dish','Bigos'),
('dish','Żurek'),
('dish','Gołąbek'),
('dish','Pyza'),
('dish','Kopytko'),
('dish','Oscypek'),
('dish','Barszcz'),
('dish','Chaczapuri'),
('dish','Chinkali'),
('dish','Pielmieni'),
('dish','Blin'),
('dish','Gulasz'),
('dish','Langosz'),
('dish','Strudel'),
('dish','Precel'),
('dish','Kiełbasa'),
('dish','Croissant'),
('dish','Ratatouille'),
('dish','Fondue'),
('dish','Raclette'),
('dish','Naleśnik'),
('dish','Tiramisu'),
('dish','Pizza'),
('dish','Calzone'),
('dish','Focaccia'),
('dish','Bruschetta'),
('dish','Carbonara'),
('dish','Pesto'),
('dish','Gazpacho'),
('dish','Tortilla'),
('dish','Ceviche'),
('dish','Empanada'),
('dish','Arepa'),
('dish','Feijoada'),
('dish','Poutine'),
('dish','Pho'),
('dish','Wonton'),
('dish','Bao'),
('dish','Gyoza'),
('dish','Tempura'),
('dish','Onigiri'),
('dish','Bibimbap'),
('dish','Bulgogi'),
('dish','Satay'),
('dish','Rendang'),
('dish','Laksa'),
('dish','Kofta'),
('dish','Kibbeh'),
('dish','Dolma'),
('dish','Pilaw'),
('dish','Chili'),
('dish','Jambalaya'),
('dish','Gumbo'),
('dish','Hotdog'),
('dish','Burger'),
('dish','Bajgiel'),
('dish','Haggis'),
('dish','Kumpir'),
('dish','Lahmacun'),
('dish','Pide'),
('dish','Burek'),
('dish','Halloumi'),
('dish','Dal'),
('dish','Biryani'),
('dish','Dosa'),
('dish','Pakora'),
('dish','Chutney'),
('dish','Wasabi'),
('dish','Mochi'),
('dish','Tofu'),
('dish','Miso'),
('dish','Kebsa'),
('dish','Mansaf'),
('dish','Szaszłyk'),
('dish','Czebureki'),
('dish','Mamałyga'),
('dish','Sarma'),
('dish','Ćevapi'),
('dish','Pljeskavica'),
('dish','Souvlaki'),
('dish','Spanakopita'),
('animal','Rosomak'),
('animal','Aksolotl'),
('animal','Pancernik'),
('animal','Mrówkojad'),
('animal','Okapi'),
('animal','Kapibara'),
('animal','Tapir'),
('animal','Leniwiec'),
('animal','Dziobak'),
('animal','Kolczatka'),
('animal','Wombat'),
('animal','Kazuar'),
('animal','Marabut'),
('animal','Pelikan'),
('animal','Tukan'),
('animal','Lemur'),
('animal','Wyrak'),
('animal','Nosacz'),
('animal','Mandryl'),
('animal','Koczkodan'),
('animal','Gibon'),
('animal','Fossa'),
('animal','Surykatka'),
('animal','Jeżozwierz'),
('animal','Pangolin'),
('animal','Diugoń'),
('animal','Morświn'),
('animal','Narwal'),
('animal','Mors'),
('animal','Ośmiornica'),
('animal','Kałamarnica'),
('animal','Strzykwa'),
('animal','Jeżowiec'),
('animal','Rozgwiazda'),
('animal','Meduza'),
('animal','Żarłacz'),
('animal','Płaszczka'),
('animal','Węgorz'),
('animal','Mątwa'),
('animal','Homar'),
('animal','Krab'),
('animal','Skorpion'),
('animal','Tarantula'),
('animal','Modliszka'),
('animal','Patyczak'),
('animal','Żuk'),
('animal','Ślimak'),
('animal','Pijawka'),
('animal','Salamandra'),
('animal','Traszka'),
('animal','Kameleon'),
('animal','Legwan'),
('animal','Waran'),
('animal','Gekon'),
('animal','Żółw'),
('animal','Kajman'),
('animal','Gawial'),
('animal','Pyton'),
('animal','Anakonda'),
('animal','Kobra'),
('animal','Żmija'),
('animal','Struś'),
('animal','Emu'),
('animal','Kiwi'),
('animal','Dodo'),
('animal','Puchacz'),
('animal','Sęp'),
('animal','Kondor'),
('animal','Dzięcioł'),
('animal','Kormoran'),
('animal','Kukabura'),
('animal','Flaming'),
('animal','Alpaka'),
('animal','Lama'),
('animal','Wielbłąd'),
('animal','Jak'),
('animal','Bizon'),
('animal','Żubr'),
('animal','Łoś'),
('animal','Renifer'),
('animal','Gnu'),
('animal','Antylopa'),
('animal','Żyrafa'),
('animal','Hipopotam'),
('animal','Nosorożec'),
('animal','Guziec'),
('animal','Borsuk'),
('animal','Jenot'),
('animal','Szop'),
('animal','Ocelot'),
('animal','Serwal'),
('animal','Karakal'),
('animal','Manul'),
('animal','Ryś'),
('animal','Hiena'),
('animal','Szakal'),
('animal','Kojot'),
('animal','Fenek'),
('animal','Tchórz'),
('animal','Łasica'),
('animal','Gronostaj'),
('animal','Wydra'),
('animal','Bóbr'),
('animal','Świstak'),
('animal','Chomik'),
('animal','Suseł'),
('animal','Ryjówka'),
('animal','Kret'),
('animal','Nietoperz'),
('animal','Kangur'),
('animal','Koala'),
('first','Aaron'),
('first','Adam'),
('first','Adem'),
('first','Adonal'),
('first','Adrian'),
('first','Alan'),
('first','Albert'),
('first','Alec'),
('first','Aleksej'),
('first','Alex'),
('first','Alexey'),
('first','Alexis'),
('first','Allan'),
('first','Allen'),
('first','Alonzo'),
('first','Alperen'),
('first','Alton'),
('first','Alvan'),
('first','Alvin'),
('first','Amen'),
('first','Amir'),
('first','Anderson'),
('first','Andray'),
('first','Andre'),
('first','Andrea'),
('first','Andrei'),
('first','Andrew'),
('first','Andris'),
('first','Andy'),
('first','Anfernee'),
('first','Antawn'),
('first','Anthony'),
('first','Antoine'),
('first','Antonio'),
('first','Archie'),
('first','Armen'),
('first','Armond'),
('first','Arnie'),
('first','Aron'),
('first','Arron'),
('first','Art'),
('first','Artis'),
('first','Arvydas'),
('first','Ausar'),
('first','Austin'),
('first','Avery'),
('first','Ayo'),
('first','Bailey'),
('first','Bam'),
('first','Baron'),
('first','Barry'),
('first','Ben'),
('first','Bennedict'),
('first','Beno'),
('first','Benoit'),
('first','Bernard'),
('first','Bilal'),
('first','Bill'),
('first','Billy'),
('first','Bimbo'),
('first','Bismack'),
('first','Bison'),
('first','Blake'),
('first','Blue'),
('first','Bob'),
('first','Bobby'),
('first','Bogdan'),
('first','Bojan'),
('first','Bol'),
('first','Bones'),
('first','Bonzi'),
('first','Boris'),
('first','Brad'),
('first','Bradley'),
('first','Brandan'),
('first','Brandin'),
('first','Brandon'),
('first','Brendan'),
('first','Brent'),
('first','Brevin'),
('first','Brian'),
('first','Brice'),
('first','Brook'),
('first','Bruce'),
('first','Bryant'),
('first','Bryce'),
('first','Bryn'),
('first','Bryon'),
('first','Bub'),
('first','Buck'),
('first','Buddy'),
('first','Butch'),
('first','Byron'),
('first','Cade'),
('first','Calbert'),
('first','Caldwell'),
('first','Caleb'),
('first','Calvin'),
('first','Cam'),
('first','Cameron'),
('first','Campy'),
('first','Caris'),
('first','Carl'),
('first','Carlos'),
('first','Carmelo'),
('first','Caron'),
('first','Casey'),
('first','Cason'),
('first','Cedi'),
('first','Cedric'),
('first','Chandler'),
('first','Channing'),
('first','Charles'),
('first','Charlie'),
('first','Chase'),
('first','Chauncey'),
('first','Cherokee'),
('first','Chet'),
('first','Chimezie'),
('first','Chris'),
('first','Christian'),
('first','Chuck'),
('first','Chucky'),
('first','Chuma'),
('first','Clarence'),
('first','Clark'),
('first','Cliff'),
('first','Clifford'),
('first','Clint'),
('first','Clyde'),
('first','Coby'),
('first','Cody'),
('first','Cole'),
('first','Collin'),
('first','Connie'),
('first','Corey'),
('first','Corie'),
('first','Corky'),
('first','Corliss'),
('first','Cory'),
('first','Courtney'),
('first','Craig'),
('first','Cristiano'),
('first','Curtis'),
('first','Cuttino'),
('first','Daequan'),
('first','Dahntay'),
('first','Dalano'),
('first','Dale'),
('first','Dalton'),
('first','Damian'),
('first','Damien'),
('first','Damion'),
('first','Damon'),
('first','Damyean'),
('first','Dan'),
('first','Dana'),
('first','Daniel'),
('first','Danilo'),
('first','Danny'),
('first','Dante'),
('first','Danuel'),
('first','Dario'),
('first','Darius'),
('first','Darko'),
('first','Darnell'),
('first','Darrell'),
('first','Darren'),
('first','Darrick'),
('first','Darryl'),
('first','Dave'),
('first','David'),
('first','Davion'),
('first','Dean'),
('first','Deandre'),
('first','Dee'),
('first','Dejounte'),
('first','Dell'),
('first','Delon'),
('first','Delonte'),
('first','Deni'),
('first','Dennis'),
('first','Denzel'),
('first','Derek'),
('first','Deron'),
('first','Derrick'),
('first','Desmond'),
('first','Detlef'),
('first','Devean'),
('first','Devin'),
('first','Dewayne'),
('first','Dick'),
('first','Dickey'),
('first','Dikembe'),
('first','Dillon'),
('first','Dino'),
('first','Dion'),
('first','Dirk'),
('first','Doc'),
('first','Dolph'),
('first','Domantas'),
('first','Dominic'),
('first','Dominique'),
('first','Don'),
('first','Donald'),
('first','Donatas'),
('first','Donnell'),
('first','Donovan'),
('first','Donte'),
('first','Donyell'),
('first','Dorell'),
('first','Dorian'),
('first','Doug'),
('first','Dragan'),
('first','Draymond'),
('first','Drew'),
('first','Duane'),
('first','Dudley'),
('first','Duncan'),
('first','Dwayne'),
('first','Dwight'),
('first','Dwyane'),
('first','Dyson'),
('first','Earl'),
('first','Eddie'),
('first','Eddy'),
('first','Eduardo'),
('first','Ekpe'),
('first','Elden'),
('first','Eldridge'),
('first','Elfrid'),
('first','Elgin'),
('first','Elie'),
('first','Elliot'),
('first','Elmore'),
('first','Elston'),
('first','Elton'),
('first','Elvin'),
('first','Emanual'),
('first','Emeka'),
('first','Emmanuel'),
('first','Enes'),
('first','Ennis'),
('first','Eric'),
('first','Erick'),
('first','Ersan'),
('first','Ervin'),
('first','Etan'),
('first','Evan'),
('first','Fabricio'),
('first','Facundo'),
('first','Fat'),
('first','Felipe'),
('first','Felton'),
('first','Foots'),
('first','Francisco'),
('first','Frank'),
('first','Franz'),
('first','Fred'),
('first','Freeman'),
('first','Furkan'),
('first','Gabe'),
('first','Gail'),
('first','Gar'),
('first','Garrett'),
('first','Garrison'),
('first','Gary'),
('first','Gene'),
('first','Geoff'),
('first','George'),
('first','Georges'),
('first','Gerald'),
('first','Gheorghe'),
('first','Giannis'),
('first','Gilbert'),
('first','Glen'),
('first','Glenn'),
('first','Goga'),
('first','Goran'),
('first','Gordan'),
('first','Gordon'),
('first','Gorgui'),
('first','Gradey'),
('first','Grant'),
('first','Grayson'),
('first','Greg'),
('first','Greivis'),
('first','Guerschon'),
('first','Gui'),
('first','Gus'),
('first','Gustavo'),
('first','Hakeem'),
('first','Hakim'),
('first','Hal'),
('first','Hamidou'),
('first','Hanno'),
('first','Happy'),
('first','Harold'),
('first','Harrison'),
('first','Harry'),
('first','Harvey'),
('first','Hassan'),
('first','Haywood'),
('first','Haywoode'),
('first','Hedo'),
('first','Henry'),
('first','Herb'),
('first','Herbert'),
('first','Herm'),
('first','Hersey'),
('first','Hollis'),
('first','Horace'),
('first','Hot'),
('first','Howard'),
('first','Hubert'),
('first','Ian'),
('first','Iman'),
('first','Ime'),
('first','Immanuel'),
('first','Ira'),
('first','Isaac'),
('first','Isaiah'),
('first','Ish'),
('first','Isiah'),
('first','Ivan'),
('first','Ivica'),
('first','Jabari'),
('first','Jack'),
('first','Jacque'),
('first','Jaden'),
('first','Jae'),
('first','Jahidi'),
('first','Jaime'),
('first','Jake'),
('first','Jakob'),
('first','Jalen'),
('first','Jamaal'),
('first','Jamal'),
('first','Jamario'),
('first','Jameer'),
('first','James'),
('first','Jamie'),
('first','Jan'),
('first','Jannero'),
('first','Jarace'),
('first','Jared'),
('first','Jarell'),
('first','Jaren'),
('first','Jarred'),
('first','Jarrett'),
('first','Jarron'),
('first','Jarvis'),
('first','Jason'),
('first','Javaris'),
('first','Javonte'),
('first','Jaxson'),
('first','Jay'),
('first','Jaylen'),
('first','Jaylin'),
('first','Jaylon'),
('first','Jayson'),
('first','Jeff'),
('first','Jerami'),
('first','Jeremy'),
('first','Jerian'),
('first','Jericho'),
('first','Jermaine'),
('first','Jerome'),
('first','Jerry'),
('first','Jerryd'),
('first','Jevon'),
('first','Jim'),
('first','Jimmer'),
('first','Jimmy'),
('first','Joakim'),
('first','Jock'),
('first','Jodie'),
('first','Joe'),
('first','Joel'),
('first','Joey'),
('first','Joffrey'),
('first','Johan'),
('first','John'),
('first','Johnny'),
('first','Jon'),
('first','Jonas'),
('first','Jonathan'),
('first','Jonathon'),
('first','Jonny'),
('first','Jordan'),
('first','Jose'),
('first','Josh'),
('first','Jrue'),
('first','Juan'),
('first','Juancho'),
('first','Jud'),
('first','Julian'),
('first','Julius'),
('first','Jumaine'),
('first','Junior'),
('first','Justin'),
('first','Justise'),
('first','Jusuf'),
('first','Juwan'),
('first','Kareem'),
('first','Karl'),
('first','Kawhi'),
('first','Keegan'),
('first','Keita'),
('first','Keith'),
('first','Keldon'),
('first','Kelenna'),
('first','Kelly'),
('first','Kelvin'),
('first','Kemba'),
('first','Kendall'),
('first','Kendrick'),
('first','Kenneth'),
('first','Kenny'),
('first','Kenrich'),
('first','Kent'),
('first','Kentavious'),
('first','Kenyon'),
('first','Keon'),
('first','Kermit'),
('first','Kerry'),
('first','Kevin'),
('first','Kevon'),
('first','Keyon'),
('first','Keyonte'),
('first','Khalid'),
('first','Khem'),
('first','Khris'),
('first','Kiki'),
('first','Killian'),
('first','Kirk'),
('first','Klay'),
('first','Kobe'),
('first','Kosta'),
('first','Kris'),
('first','Kristaps'),
('first','Kurt'),
('first','Kwame'),
('first','Kyle'),
('first','Kyrie'),
('first','Kyshawn'),
('first','Lamar'),
('first','Lamond'),
('first','Lance'),
('first','Landry'),
('first','Langston'),
('first','Larry'),
('first','Latrell'),
('first','Lauri'),
('first','Lavoy'),
('first','Lawrence'),
('first','Leandro'),
('first','Lee'),
('first','Lenny'),
('first','Leon'),
('first','Lester'),
('first','Linas'),
('first','Lindsey'),
('first','Lionel'),
('first','Lloyd'),
('first','Lonnie'),
('first','Lonzo'),
('first','Lorenzen'),
('first','Lou'),
('first','Loy'),
('first','Luc'),
('first','Lucious'),
('first','Lucius'),
('first','Luguentz'),
('first','Luis'),
('first','Luka'),
('first','Luke'),
('first','Luol'),
('first','Luther'),
('first','Magic'),
('first','Mahmoud'),
('first','Malaki'),
('first','Malcolm'),
('first','Malik'),
('first','Manu'),
('first','Manute'),
('first','Marc'),
('first','Marcin'),
('first','Marco'),
('first','Marcus'),
('first','Mario'),
('first','Mark'),
('first','Markieff'),
('first','Marko'),
('first','Marques'),
('first','Marquese'),
('first','Marquis'),
('first','Marreese'),
('first','Martell'),
('first','Marvin'),
('first','Mason'),
('first','Matas'),
('first','Matisse'),
('first','Matt'),
('first','Matthew'),
('first','Maurice'),
('first','Max'),
('first','Maxi'),
('first','Mehmet'),
('first','Melvin'),
('first','Meyers'),
('first','Michael'),
('first','Micheal'),
('first','Mickey'),
('first','Mikal'),
('first','Mike'),
('first','Mikki'),
('first','Miles'),
('first','Milt'),
('first','Mirza'),
('first','Mitch'),
('first','Mitchell'),
('first','Monta'),
('first','Monte'),
('first','Montrezl'),
('first','Monty'),
('first','Moochie'),
('first','Mookie'),
('first','Moritz'),
('first','Morlon'),
('first','Morris'),
('first','Moses'),
('first','Mouhamed'),
('first','Moussa'),
('first','Muggsy'),
('first','Mychal'),
('first','Myles'),
('first','Naji'),
('first','Nate'),
('first','Naz'),
('first','Nazr'),
('first','Neal'),
('first','Neemias'),
('first','Neil'),
('first','Nemanja'),
('first','Nenad'),
('first','Nerlens'),
('first','Nic'),
('first','Nick'),
('first','Nickeil'),
('first','Nicolas'),
('first','Nik'),
('first','Nikola'),
('first','Noah'),
('first','Norm'),
('first','Norman'),
('first','Norris'),
('first','Obi'),
('first','Ochai'),
('first','Olden'),
('first','Oliver'),
('first','Omri'),
('first','Onyeka'),
('first','Orlando'),
('first','Oscar'),
('first','Oshae'),
('first','Oso'),
('first','Othella'),
('first','Otis'),
('first','Otto'),
('first','Pablo'),
('first','Paolo'),
('first','Pascal'),
('first','Pat'),
('first','Patrick'),
('first','Patty'),
('first','Pau'),
('first','Paul'),
('first','Payton'),
('first','Peja'),
('first','Pelle'),
('first','Pero'),
('first','Pervis'),
('first','Pete'),
('first','Peyton'),
('first','Phil'),
('first','Pooh'),
('first','Popeye'),
('first','Precious'),
('first','Predrag'),
('first','Purvis'),
('first','Quentin'),
('first','Quincy'),
('first','Quinn'),
('first','Quinton'),
('first','Raef'),
('first','Rafer'),
('first','Raja'),
('first','Rajon'),
('first','Ralph'),
('first','Ramon'),
('first','Randy'),
('first','Rashad'),
('first','Rashard'),
('first','Rasheed'),
('first','Rasho'),
('first','Rasual'),
('first','Raul'),
('first','Ray'),
('first','Raymond'),
('first','Red'),
('first','Reed'),
('first','Reggie'),
('first','Renaldo'),
('first','Rex'),
('first','Rich'),
('first','Richard'),
('first','Richaun'),
('first','Richie'),
('first','Rick'),
('first','Rickey'),
('first','Ricky'),
('first','Rik'),
('first','Robert'),
('first','Robin'),
('first','Rod'),
('first','Rodions'),
('first','Rodney'),
('first','Roger'),
('first','Rolando'),
('first','Ron'),
('first','Ronald'),
('first','Rondae'),
('first','Ronnie'),
('first','Ronny'),
('first','Rony'),
('first','Roy'),
('first','Royal'),
('first','Royce'),
('first','Ruben'),
('first','Rudy'),
('first','Rui'),
('first','Russell'),
('first','Ryan'),
('first','Saddiq'),
('first','Salim'),
('first','Sam'),
('first','Samaki'),
('first','Samuel'),
('first','Sandro'),
('first','Santi'),
('first','Sasha'),
('first','Scoot'),
('first','Scot'),
('first','Scott'),
('first','Scottie'),
('first','Sean'),
('first','Sebastian'),
('first','Sedale'),
('first','Sekou'),
('first','Semi'),
('first','Serge'),
('first','Sergio'),
('first','Seth'),
('first','Shabazz'),
('first','Shaedon'),
('first','Shai'),
('first','Shake'),
('first','Shammond'),
('first','Shandon'),
('first','Shane'),
('first','Shannon'),
('first','Shaquille'),
('first','Shareef'),
('first','Shaun'),
('first','Shawn'),
('first','Shelden'),
('first','Shelvin'),
('first','Sherman'),
('first','Sidney'),
('first','Simone'),
('first','Sleepy'),
('first','Slick'),
('first','Smush'),
('first','Solomon'),
('first','Sonny'),
('first','Speedy'),
('first','Spencer'),
('first','Spud'),
('first','Stacey'),
('first','Stanislav'),
('first','Stanley'),
('first','Stephen'),
('first','Stephon'),
('first','Sterling'),
('first','Steve'),
('first','Steven'),
('first','Stromile'),
('first','Svi'),
('first','Swen'),
('first','Taj'),
('first','Talen'),
('first','Tari'),
('first','Tariq'),
('first','Taurean'),
('first','Tayshaun'),
('first','Terance'),
('first','Terence'),
('first','Terrance'),
('first','Terrell'),
('first','Terrence'),
('first','Terry'),
('first','Thabo'),
('first','Thaddeus'),
('first','Theo'),
('first','Thomas'),
('first','Thon'),
('first','Tiago'),
('first','Tim'),
('first','Timofey'),
('first','Tiny'),
('first','Tobias'),
('first','Todd'),
('first','Tom'),
('first','Toney'),
('first','Toni'),
('first','Tony'),
('first','Torrey'),
('first','Toumani'),
('first','Tracy'),
('first','Trae'),
('first','Travis'),
('first','Trayce'),
('first','Tre'),
('first','Tree'),
('first','Trendon'),
('first','Trent'),
('first','Trenton'),
('first','Trevor'),
('first','Trey'),
('first','Tristan'),
('first','Troy'),
('first','Truck'),
('first','Tyler'),
('first','Tyreke'),
('first','Tyrese'),
('first','Tyrone'),
('first','Tyronn'),
('first','Tyrus'),
('first','Tyson'),
('first','Tyus'),
('first','Udonis'),
('first','Vern'),
('first','Vernon'),
('first','Victor'),
('first','Vin'),
('first','Vince'),
('first','Vincent'),
('first','Vinny'),
('first','Vitaly'),
('first','Vlade'),
('first','Vladimir'),
('first','Vonteego'),
('first','Voshon'),
('first','Walker'),
('first','Wally'),
('first','Walt'),
('first','Walter'),
('first','Wayman'),
('first','Wayne'),
('first','Wendell'),
('first','Wes'),
('first','Wesley'),
('first','Will'),
('first','Willie'),
('first','Willis'),
('first','Willy'),
('first','Wilson'),
('first','Wilt'),
('first','Winston'),
('first','World'),
('first','Xavier'),
('first','Yao'),
('first','Yogi'),
('first','Yves'),
('first','Zaccharie'),
('first','Zach'),
('first','Zaza'),
('first','Zelmo'),
('first','Ziaire'),
('first','Zydrunas')
on conflict do nothing;

-- oficjalne nazwy na ten draft: losowane, każda najwyżej raz
insert into public.name_words (kind, w) values
('official','Shaq''shuka'),('official','DeAndrut'),('official','LeShwarma'),('official','Makaronen'),
('official','DeRogal'),('official','Czomberlain'),('official','Trae-misu'),('official','McGravy'),
('official','BigMacHale'),('official','Kobeef'),('official','Ayranas'),('official','Karmel-Pope'),
('official','Cutlet'),('official','Barszczley'),('official','Schabonis'),('official','Gnocchić')
on conflict do nothing;

create or replace function public.new_nick() returns text
language plpgsql volatile security definer set search_path = public as $$
declare a text; b text; s text; i int := 0;
begin
  select w into s from name_words where kind = 'official' and not exists (select 1 from teams where nick = w) order by random() limit 1;
  if s is not null then return s; end if;
  loop
    select w into a from name_words where kind = case when random() < 0.5 then 'dish' else 'first' end order by random() limit 1;
    select w into b from name_words where kind = 'animal' order by random() limit 1;
    if random() < 0.3 and a not like 'Le%' then a := 'Le' || a; end if;
    s := a || ' ' || b; i := i + 1;
    exit when not exists (select 1 from teams where nick = s) or i > 50;
  end loop;
  return s;
end $$;
create or replace function public.new_alias() returns int
language plpgsql volatile security definer set search_path = public as $$
declare v int;
begin
  loop v := 1000 + floor(random() * 9000)::int; exit when not exists (select 1 from teams where alias = v); end loop;
  return v;
end $$;
create or replace function public.reset_identity(p_n int) returns void
language plpgsql security definer set search_path = public as $$
begin update teams set alias = public.new_alias(), nick = public.new_nick(), avatar = null where n = p_n; end $$;

-- kim jestem w czacie: 0 = admin, inaczej alias zespołu
create or replace function public.chat_id() returns int
language sql stable security definer set search_path = public as $$
  select case when public.is_admin() then 0 else (select t.alias from teams t where t.n = public.my_team()) end
$$;
-- kolejność listy nie może zdradzać numeru zespołu
create or replace function public.team_names() returns table (alias int, nick text, avatar text)
language sql stable security definer set search_path = public as $$
  select t.alias, t.nick, t.avatar from teams t where public.in_game() order by t.alias
$$;
create or replace function public.my_nick() returns table (alias int, nick text, avatar text)
language sql stable security definer set search_path = public as $$
  select t.alias, t.nick, t.avatar from teams t where t.n = public.my_team()
$$;
-- admin widzi, która nazwa jest czyja (w trybie "Gram z wami" bez numerów)
create or replace function public.admin_names() returns table (n int, alias int, nick text)
language plpgsql security definer set search_path = public as $$
begin
  perform public.need_admin();
  if (select anon from config where id = 1) then return query select null::int, t.alias, t.nick from teams t order by random();
  else return query select t.n, t.alias, t.nick from teams t order by t.n; end if;
end $$;
create or replace function public.set_avatar(p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.my_team();
begin
  if t is null then raise exception 'brak dostępu'; end if;
  if p_path is not null and p_path not like auth.uid()::text || '/%' then raise exception 'złe zdjęcie'; end if;
  update teams set avatar = p_path where n = t;
end $$;

-- ===== edycja i usuwanie wiadomości =====
alter table public.messages add column if not exists edited_at timestamptz;
alter table public.messages add column if not exists deleted boolean not null default false;
alter table public.messages drop constraint if exists messages_body_or_image;
alter table public.messages add constraint messages_body_or_image
  check (char_length(body) <= 500 and (deleted or char_length(body) > 0 or image is not null));

-- edycja: tylko własne, do 15 minut
create or replace function public.edit_msg(p_id bigint, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare t int := public.chat_id(); m messages; b text := left(trim(coalesce(p_body, '')), 500);
begin
  if t is null then raise exception 'brak dostępu'; end if;
  select * into m from messages where id = p_id;
  if m.id is null or m.team <> t or m.deleted or m.sys then raise exception 'Nie możesz edytować tej wiadomości.'; end if;
  if now() - m.created_at > interval '15 minutes' then raise exception 'Edytować można tylko przez 15 minut.'; end if;
  if b = '' and m.image is null then raise exception 'Wiadomość nie może być pusta.'; end if;
  update messages set body = b, edited_at = now() where id = p_id;
end $$;

-- usunięcie: tylko własne; zostaje "wiadomość usunięta"; zwraca zdjęcie do skasowania
create or replace function public.delete_msg(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
declare t int := public.chat_id(); m messages;
begin
  if t is null then raise exception 'brak dostępu'; end if;
  select * into m from messages where id = p_id;
  if m.id is null or m.team <> t or m.deleted or m.sys then raise exception 'Nie możesz usunąć tej wiadomości.'; end if;
  update messages set body = '', image = null, deleted = true, pinned = false, pinned_by = null, edited_at = null where id = p_id;
  delete from reactions where message_id = p_id;
  return m.image;
end $$;

-- ===== arkusze (zakładki jak w Google Sheets) =====
-- admin tworzy, każdy zalogowany wpisuje co chce; nie zapisujemy, kto wpisał
create table if not exists public.sheets (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 40),
  pos int not null default 0,
  nrows int not null default 50 check (nrows between 1 and 1000),
  ncols int not null default 12 check (ncols between 1 and 52),
  created_at timestamptz not null default now()
);
create table if not exists public.sheet_cells (
  sheet_id bigint not null references public.sheets (id) on delete cascade,
  r int not null,
  c int not null,
  v text not null check (char_length(v) between 1 and 500),
  primary key (sheet_id, r, c)
);
alter table public.sheet_cells add column if not exists at timestamptz not null default now(); -- do licznika nowych zmian
alter table public.sheets enable row level security;
alter table public.sheet_cells enable row level security;
drop policy if exists sheets_read on public.sheets;
create policy sheets_read on public.sheets for select to authenticated using (public.in_game());
drop policy if exists sheet_cells_read on public.sheet_cells;
create policy sheet_cells_read on public.sheet_cells for select to authenticated using (public.in_game());

create or replace function public.sheet_create(p_name text) returns bigint
language plpgsql security definer set search_path = public as $$
declare i bigint;
begin
  perform public.need_admin();
  insert into sheets (name, pos) values (left(trim(p_name), 40), coalesce((select max(pos) + 1 from sheets), 0)) returning id into i;
  return i;
end $$;
create or replace function public.sheet_rename(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update sheets set name = left(trim(p_name), 40) where id = p_id; end $$;
create or replace function public.sheet_delete(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); delete from sheets where id = p_id; end $$;
create or replace function public.sheet_move(p_id bigint, p_dir int) returns void
language plpgsql security definer set search_path = public as $$
declare a sheets; b sheets;
begin
  perform public.need_admin();
  select * into a from sheets where id = p_id;
  if p_dir < 0 then select * into b from sheets where pos < a.pos order by pos desc limit 1;
  else select * into b from sheets where pos > a.pos order by pos limit 1; end if;
  if b.id is null then return; end if;
  update sheets set pos = b.pos where id = a.id; update sheets set pos = a.pos where id = b.id;
end $$;
-- więcej wierszy/kolumn: każdy
create or replace function public.sheet_grow(p_id bigint, p_rows int, p_cols int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  update sheets set nrows = least(1000, nrows + greatest(0, p_rows)), ncols = least(52, ncols + greatest(0, p_cols)) where id = p_id;
end $$;
-- wpis do komórki: każdy zalogowany; pusta wartość czyści komórkę
create or replace function public.sheet_set(p_id bigint, p_r int, p_c int, p_v text) returns void
language plpgsql security definer set search_path = public as $$
declare s sheets; v text := left(coalesce(p_v, ''), 500);
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  select * into s from sheets where id = p_id;
  if s.id is null or p_r < 0 or p_c < 0 or p_r >= s.nrows or p_c >= s.ncols then raise exception 'zła komórka'; end if;
  if trim(v) = '' then delete from sheet_cells where sheet_id = p_id and r = p_r and c = p_c;
  else insert into sheet_cells (sheet_id, r, c, v, at) values (p_id, p_r, p_c, v, now())
         on conflict (sheet_id, r, c) do update set v = excluded.v, at = now(); end if;
end $$;

do $$ begin alter publication supabase_realtime add table public.sheets; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.sheet_cells; exception when duplicate_object then null; end $$;

-- ===== rotacje: każdy może edytować każdą (do terminu ustawionego przez admina) =====
alter table public.drafts add column if not exists rot_lock timestamptz;
create table if not exists public.rotations (
  draft_id bigint not null references public.drafts (id) on delete cascade,
  team int not null,
  idx int not null check (idx between 0 and 19), -- 0-4 pierwsza piątka (PG SG SF PF C), dalej ławka
  player text check (char_length(player) <= 60),
  minutes int check (minutes between 0 and 48),
  at timestamptz not null default now(),
  primary key (draft_id, team, idx)
);
alter table public.rotations enable row level security;
drop policy if exists rotations_read on public.rotations;
create policy rotations_read on public.rotations for select to authenticated using (public.in_game());

create or replace function public.rot_set(p_draft bigint, p_team int, p_idx int, p_player text, p_min int) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; pl text := nullif(left(trim(coalesce(p_player, '')), 60), '');
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  select * into d from drafts where id = p_draft;
  if d.id is null or p_team < 1 or p_team > d.teams or p_idx < 0 or p_idx > 19 then raise exception 'zła rotacja'; end if;
  if d.rot_lock is not null and now() >= d.rot_lock and not public.is_admin() then raise exception 'Rotacje są już zablokowane.'; end if;
  if pl is null and p_min is null then delete from rotations where draft_id = p_draft and team = p_team and idx = p_idx;
  else insert into rotations (draft_id, team, idx, player, minutes, at) values (p_draft, p_team, p_idx, pl, least(48, greatest(0, p_min)), now())
         on conflict (draft_id, team, idx) do update set player = excluded.player, minutes = excluded.minutes, at = now(); end if;
end $$;

create or replace function public.rot_lock(p_draft bigint, p_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin perform public.need_admin(); update drafts set rot_lock = p_at where id = p_draft; end $$;

-- składy: idx 20..49 = PG,SG,SF,PF,C,6th.. (zawodnik + CAP)
alter table public.rotations add column if not exists cap numeric(6,2);
alter table public.rotations drop constraint if exists rotations_idx_check;
alter table public.rotations add constraint rotations_idx_check check (idx between 0 and 49);
create or replace function public.sq_set(p_draft bigint, p_team int, p_slot int, p_player text, p_cap numeric) returns void
language plpgsql security definer set search_path = public as $$
declare d drafts; pl text := nullif(left(trim(coalesce(p_player, '')), 60), '');
begin
  if not public.in_game() then raise exception 'brak dostępu'; end if;
  select * into d from drafts where id = p_draft;
  if d.id is null or p_team < 1 or p_team > d.teams or p_slot < 0 or p_slot > 29 then raise exception 'zły skład'; end if;
  if d.rot_lock is not null and now() >= d.rot_lock and not public.is_admin() then raise exception 'Składy są już zablokowane.'; end if;
  if pl is null and p_cap is null then delete from rotations where draft_id = p_draft and team = p_team and idx = 20 + p_slot;
  else insert into rotations (draft_id, team, idx, player, cap, at) values (p_draft, p_team, 20 + p_slot, pl, least(999, greatest(0, p_cap)), now())
         on conflict (draft_id, team, idx) do update set player = excluded.player, cap = excluded.cap, at = now(); end if;
end $$;

do $$ begin alter publication supabase_realtime add table public.rotations; exception when duplicate_object then null; end $$;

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

-- ===== powiadomienie na telefon: „Twój pick” =====
-- wysyła sama baza (pg_cron co minutę), bez treści: telefon pokazuje stały tekst, więc nic nie zdradza zespołu
create table if not exists public.push_key (id int primary key default 1 check (id = 1), d bytea not null, pub text not null); -- klucz nadawcy, robi się sam
create table if not exists public.push_subs (
  endpoint text primary key check (endpoint ~ '^https://([a-z0-9-]+\.)*(googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)/' and char_length(endpoint) < 1500),
  user_id uuid not null references auth.users (id) on delete cascade,
  sent text[] not null default '{}', -- o których turach już powiadomiono
  code int, note text                -- odpowiedź przy ostatniej wysyłce (do sprawdzania)
);
alter table public.push_key enable row level security;
alter table public.push_subs enable row level security;

create or replace function public.push_num(b bytea) returns numeric language plpgsql immutable as $$
declare n numeric := 0; begin for i in 0..length(b) - 1 loop n := n * 256 + get_byte(b, i); end loop; return n; end $$;
create or replace function public.push_bytes(n numeric) returns bytea language plpgsql immutable as $$
declare b bytea := decode(repeat('00', 32), 'hex'); begin for i in reverse 31..0 loop b := set_byte(b, i, (n % 256)::int); n := div(n, 256); end loop; return b; end $$;
create or replace function public.push_b64(b bytea) returns text language sql immutable as $$ select translate(encode(b, 'base64'), E'+/=\n', '-_') $$;
-- odwrotność modulo m
create or replace function public.push_inv(a numeric, m numeric) returns numeric language plpgsql immutable as $$
declare r0 numeric := m; r1 numeric := ((a % m) + m) % m; t0 numeric := 0; t1 numeric := 1; q numeric; x numeric;
begin
  while r1 <> 0 loop q := div(r0, r1); x := r0 - q * r1; r0 := r1; r1 := x; x := t0 - q * t1; t0 := t1; t1 := x; end loop;
  return ((t0 % m) + m) % m;
end $$;
-- k razy punkt bazowy krzywej P-256
create or replace function public.push_mul(k numeric) returns numeric[] language plpgsql immutable set search_path = public as $$
declare p numeric := 115792089210356248762697446949407573530086143415290314195533631308867097853951;
  gx numeric := 48439561293906451759052585252797914202762949526041747995844080717082404635286;
  gy numeric := 36134250956749795798585127919587881956611106672985015071877198253568414405109;
  x numeric; y numeric; l numeric; z numeric; r numeric[];
begin
  while k > 0 loop
    if k % 2 = 1 then
      if x is null then x := gx; y := gy;
      else
        l := (gy - y) * push_inv(gx - x, p) % p; z := (((l * l - x - gx) % p) + p) % p;
        y := (((l * (x - z) - y) % p) + p) % p; x := z;
      end if;
    end if;
    l := (3 * gx * gx - 3) * push_inv(2 * gy, p) % p; z := (((l * l - 2 * gx) % p) + p) % p;
    gy := (((l * (gx - z) - gy) % p) + p) % p; gx := z;
    k := div(k, 2);
  end loop;
  return array[x, y];
end $$;
-- podpis nadawcy (VAPID, ES256) dla danego serwera powiadomień
create or replace function public.push_jwt(p_aud text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare n numeric := 115792089210356248762697446949407573529996955224135760342422259061068512044369; k numeric; r numeric; s numeric; m text;
begin
  m := push_b64(convert_to('{"typ":"JWT","alg":"ES256"}', 'utf8')) || '.' || push_b64(convert_to(
    json_build_object('aud', p_aud, 'exp', floor(extract(epoch from now()))::bigint + 43200, 'sub', 'https://erykslek1997-dotcom.github.io/chat/')::text, 'utf8'));
  k := push_num(gen_random_bytes(32)) % (n - 1) + 1;
  r := (push_mul(k))[1] % n;
  s := push_inv(k, n) * ((push_num(sha256(convert_to(m, 'utf8'))) + r * (select push_num(d) from push_key)) % n) % n;
  return m || '.' || push_b64(push_bytes(r) || push_bytes(s));
end $$;
do $$
declare d numeric; q numeric[];
begin
  if not exists (select 1 from public.push_key) then
    d := public.push_num(extensions.gen_random_bytes(32)) % (115792089210356248762697446949407573529996955224135760342422259061068512044369 - 1) + 1;
    q := public.push_mul(d);
    insert into public.push_key (d, pub) values (public.push_bytes(d), public.push_b64('\x04'::bytea || public.push_bytes(q[1]) || public.push_bytes(q[2])));
  end if;
end $$;

create or replace function public.push_pub() returns text
language sql stable security definer set search_path = public as $$ select pub from push_key where public.my_team() is not null $$;
create or replace function public.push_on(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.my_team() is null then raise exception 'brak dostępu'; end if;
  insert into push_subs (endpoint, user_id) values (p_endpoint, auth.uid()) on conflict (endpoint) do update set user_id = excluded.user_id;
end $$;
create or replace function public.push_off(p_endpoint text) returns void
language sql security definer set search_path = public as $$ delete from push_subs where endpoint = p_endpoint and user_id = auth.uid() $$;

-- raz na turę do każdego urządzenia zespołu, który teraz wybiera; ponownie po starcie zegara, wznowieniu i cofnięciu
create or replace function public.push_send() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare s record; st int; h text; tok jsonb := '{}';
begin
  for s in select p.endpoint, d.id || ':' || d.cur || ':' || coalesce(d.turn_at::text, '') as turn
      from push_subs p join team_members m on m.user_id = p.user_id join drafts d on public.draft_open(d) and public.draft_team(d, d.cur) = m.team
      where not (d.id || ':' || d.cur || ':' || coalesce(d.turn_at::text, '')) = any (p.sent) loop
    begin
      h := substring(s.endpoint from '^https://[^/]+');
      if not tok ? h then tok := tok || jsonb_build_object(h, public.push_jwt(h)); end if;
      select status into st from http(('POST', s.endpoint, array[http_header('TTL', '43200'), http_header('Urgency', 'high'),
        http_header('Authorization', 'vapid t=' || (tok ->> h) || ', k=' || (select pub from push_key))], 'application/octet-stream', '')::http_request);
      if st in (404, 410) then delete from push_subs where endpoint = s.endpoint; -- telefon wyłączył powiadomienia
      else update push_subs set code = st, note = null, sent = case when st < 500 and st <> 429 then sent || s.turn else sent end where endpoint = s.endpoint; end if;
    exception when others then update push_subs set code = null, note = left(sqlerrm, 200) where endpoint = s.endpoint; -- spróbuje za minutę
    end;
  end loop;
end $$;

-- uprawnienia: nikt nie pisze do tabel bezpośrednio; uruchamiać można tylko funkcje z listy
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated;
revoke select on public.config, public.name_words, public.teams, public.admins, public.owners, public.team_members, public.login_fails, public.draft_wish, public.push_key, public.push_subs from authenticated;
grant select on public.rooms, public.messages, public.reactions, public.drafts, public.draft_picks, public.draft_clock, public.sheets, public.sheet_cells, public.rotations to authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.is_admin(), public.my_team(), public.is_owner(), public.can_see(public.rooms),
  public.login(text), public.logout(), public.team_count(), public.draw_state(), public.draw(),
  public.send(uuid, text, boolean, bigint, text), public.react(bigint, text), public.pin(bigint, boolean),
  public.admin_passwords(), public.admin_state(), public.admin_set_anon(boolean), public.admin_set_draw(boolean),
  public.admin_set_teams(int), public.admin_new_passwords(), public.admin_wipe(), public.admin_team_pass(int),
  public.in_game(), public.draft_pick(bigint, text), public.draft_tick(bigint), public.draft_fill(bigint, int, text), public.draft_fix(bigint, int, text),
  public.draft_wish_get(bigint), public.draft_wish_set(bigint, text[], boolean), public.admin_wishes(bigint),
  public.draft_create(text, int, text, int, int), public.draft_set_inc(bigint, int), public.draft_set_start(bigint, timestamptz), public.draft_status(bigint, text), public.draft_admin_pick(bigint, int, text),
  public.draft_undo(bigint), public.draft_add_time(bigint, int, int), public.draft_delete(bigint),
  public.chat_id(), public.team_names(), public.my_nick(), public.admin_names(), public.set_avatar(text),
  public.edit_msg(bigint, text), public.delete_msg(bigint),
  public.push_pub(), public.push_on(text), public.push_off(text),
  public.sheet_create(text), public.sheet_rename(bigint, text), public.sheet_delete(bigint), public.sheet_move(bigint, int),
  public.sheet_grow(bigint, int, int), public.sheet_set(bigint, int, int, text),
  public.rot_set(bigint, int, int, text, int), public.rot_lock(bigint, timestamptz), public.sq_set(bigint, int, int, text, numeric)
to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;

delete from public.owners where user_id is not null;
insert into public.rooms (name, members)
  select 'Wszyscy', null where not exists (select 1 from public.rooms where members is null);
insert into public.teams (n, pass) select i, public.new_pass() from generate_series(1, 8) i on conflict do nothing;

-- ▼▼▼ WPISZ SWOJE HASŁO ADMINA ZAMIAST ZMIEN_MNIE ▼▼▼
insert into public.config (id, admin_hash) values (1, extensions.crypt('ZMIEN_MNIE', extensions.gen_salt('bf')))
  on conflict (id) do update set admin_hash = excluded.admin_hash;

-- ===== przejście na nazwy (raz): zespoły bez nazwy dostają nazwę, stare wiadomości przechodzą na alias =====
do $$
declare r record;
begin
  if exists (select 1 from public.teams where alias is null) then
    for r in select n from public.teams where alias is null loop perform public.reset_identity(r.n); end loop;
    update public.messages m set team = t.alias from public.teams t where m.team = t.n and m.team between 1 and 20 and not m.sys;
    update public.messages m set pinned_by = t.alias from public.teams t where m.pinned_by = t.n and m.pinned_by between 1 and 20;
    update public.reactions x set team = t.alias from public.teams t where x.team = t.n and x.team between 1 and 20;
  end if;
end $$;

-- raz: obecne zespoły dostają oficjalne nazwy
do $$
declare i int;
begin
  if exists (select 1 from public.teams t where not exists (select 1 from public.name_words w where w.kind = 'official' and w.w = t.nick))
     and exists (select 1 from public.name_words w where w.kind = 'official' and not exists (select 1 from public.teams t where t.nick = w.w)) then
    update public.teams set nick = null where n > 0;
    for i in select n from public.teams order by random() loop update public.teams set nick = public.new_nick() where n = i; end loop;
  end if;
end $$;

-- ===== zegar draftu po stronie serwera: co minutę =====
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('draft-tick', '* * * * *', 'select public.draft_tick_all()');
exception when others then raise notice 'pg_cron niedostępny: %', sqlerrm;
end $$;
do $$
begin
  create extension if not exists http with schema extensions;
  perform cron.schedule('draft-push', '* * * * *', 'select public.push_send()');
exception when others then raise notice 'powiadomienia niedostępne: %', sqlerrm;
end $$;
