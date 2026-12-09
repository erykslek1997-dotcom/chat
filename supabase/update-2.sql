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
