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
