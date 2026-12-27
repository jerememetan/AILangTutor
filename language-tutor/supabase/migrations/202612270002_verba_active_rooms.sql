-- Temporary, server-only room state for request-scoped Vercel functions.
-- This is not a lesson history table. Each account has at most one active room.
create table if not exists public.verba_active_rooms (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb,
  state_expires_at timestamptz,
  lease_token uuid,
  lease_until timestamptz
);
alter table public.verba_active_rooms enable row level security;
revoke all on public.verba_active_rooms from public, anon, authenticated;
grant select, insert, update, delete on public.verba_active_rooms to service_role;
create index if not exists verba_active_rooms_expiry on public.verba_active_rooms (state_expires_at);

create or replace function public.verba_acquire_room(p_owner uuid, p_lease uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare result jsonb;
begin
  -- Expired/abandoned rooms are discarded; never delete an active lease.
  delete from public.verba_active_rooms
  where (state_expires_at is null or state_expires_at <= now())
    and (lease_until is null or lease_until <= now());

  insert into public.verba_active_rooms as room (owner_id, lease_token, lease_until)
  values (p_owner, p_lease, now() + interval '150 seconds')
  on conflict (owner_id) do update set
    lease_token = excluded.lease_token,
    lease_until = excluded.lease_until,
    state = case when room.state_expires_at > now() then room.state else null end
  where room.lease_until is null or room.lease_until <= now()
  returning state into result;
  if not found then return jsonb_build_object('acquired', false); end if;
  return jsonb_build_object('acquired', true, 'state', result);
end $$;

create or replace function public.verba_read_room(p_owner uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select state from public.verba_active_rooms where owner_id = p_owner and state_expires_at > now();
$$;

create or replace function public.verba_finish_room(p_owner uuid, p_lease uuid, p_state jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_state is null then
    delete from public.verba_active_rooms where owner_id = p_owner and lease_token = p_lease and lease_until > now();
  else
    update public.verba_active_rooms set state = p_state, state_expires_at = now() + interval '30 minutes', lease_token = null, lease_until = null
    where owner_id = p_owner and lease_token = p_lease and lease_until > now();
  end if;
  return found;
end $$;

create or replace function public.verba_release_room(p_owner uuid, p_lease uuid)
returns void language sql security invoker set search_path = '' as $$
  update public.verba_active_rooms set lease_token = null, lease_until = null
  where owner_id = p_owner and lease_token = p_lease;
$$;

revoke all on function public.verba_acquire_room(uuid, uuid) from public, anon, authenticated;
revoke all on function public.verba_read_room(uuid) from public, anon, authenticated;
revoke all on function public.verba_finish_room(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.verba_release_room(uuid, uuid) from public, anon, authenticated;
grant execute on function public.verba_acquire_room(uuid, uuid) to service_role;
grant execute on function public.verba_read_room(uuid) to service_role;
grant execute on function public.verba_finish_room(uuid, uuid, jsonb) to service_role;
grant execute on function public.verba_release_room(uuid, uuid) to service_role;
