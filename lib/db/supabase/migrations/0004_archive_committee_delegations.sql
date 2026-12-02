alter table public.committee_delegations
  add column if not exists is_active boolean not null default true,
  add column if not exists archived_at timestamptz;

create index if not exists committee_delegations_active_committee_idx
  on public.committee_delegations (committee_id, country)
  where is_active;

create or replace function public.mun_archive_committee_delegation(
  p_committee_id text,
  p_delegation_id bigint
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.committee_delegations
  set is_active = false,
      archived_at = now(),
      updated_at = now()
  where committee_id = p_committee_id
    and id = p_delegation_id
    and is_active;

  if not found then
    return false;
  end if;

  delete from public.committee_delegation_order
  where committee_id = p_committee_id
    and delegation_id = p_delegation_id;

  return true;
end;
$$;

revoke all on function public.mun_archive_committee_delegation(text, bigint)
  from public, anon, authenticated;
grant execute on function public.mun_archive_committee_delegation(text, bigint)
  to service_role;
