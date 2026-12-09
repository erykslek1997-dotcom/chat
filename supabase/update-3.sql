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
