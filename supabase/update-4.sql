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
