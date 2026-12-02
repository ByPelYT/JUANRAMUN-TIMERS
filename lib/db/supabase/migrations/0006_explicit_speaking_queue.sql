drop trigger if exists mun_add_committee_delegation_order_trigger
  on public.committee_delegations;

delete from public.committee_delegation_order;

create or replace function public.mun_save_committee_speaking_order(
  p_committee_id text,
  p_delegation_ids bigint[]
)
returns bigint[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids bigint[] := coalesce(p_delegation_ids, '{}');
begin
  if cardinality(v_ids) <> (
    select count(distinct delegation_id)
    from unnest(v_ids) as proposed(delegation_id)
  ) or exists (
    select 1
    from unnest(v_ids) as proposed(delegation_id)
    left join public.committee_delegations d
      on d.id = proposed.delegation_id
      and d.committee_id = p_committee_id
      and d.is_active
    where d.id is null
  ) then
    raise exception 'Speaking queue contains an invalid country.';
  end if;

  delete from public.committee_delegation_order
  where committee_id = p_committee_id;

  insert into public.committee_delegation_order (
    committee_id,
    delegation_id,
    position,
    updated_at
  )
  select p_committee_id, proposed.delegation_id, proposed.ordinality - 1, now()
  from unnest(v_ids) with ordinality as proposed(delegation_id, ordinality);

  return v_ids;
end;
$$;

revoke all on function public.mun_save_committee_speaking_order(text, bigint[])
  from public, anon, authenticated;
grant execute on function public.mun_save_committee_speaking_order(text, bigint[])
  to service_role;
