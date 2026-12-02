create or replace function public.mun_add_or_reactivate_committee_delegation(
  p_committee_id text,
  p_country text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_country text := btrim(p_country);
  v_delegation public.committee_delegations%rowtype;
  v_status text;
begin
  if v_country is null or char_length(v_country) not between 1 and 100 then
    raise exception 'Country must contain 1–100 characters after trimming.';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_committee_id));

  select *
  into v_delegation
  from public.committee_delegations
  where committee_id = p_committee_id
    and lower(btrim(country)) = lower(v_country)
  order by is_active desc, id
  limit 1
  for update;

  if found then
    if v_delegation.is_active then
      return jsonb_build_object('status', 'duplicate');
    end if;

    update public.committee_delegations
    set is_active = true,
        archived_at = null,
        updated_at = now()
    where id = v_delegation.id
    returning * into v_delegation;
    v_status := 'reactivated';
  else
    insert into public.committee_delegations (committee_id, country)
    values (p_committee_id, v_country)
    returning * into v_delegation;
    v_status := 'created';
  end if;

  return jsonb_build_object(
    'status', v_status,
    'delegation', jsonb_build_object(
      'id', v_delegation.id,
      'country', v_delegation.country,
      'notes', v_delegation.notes
    )
  );
end;
$$;

revoke all on function public.mun_add_or_reactivate_committee_delegation(text, text)
  from public, anon, authenticated;
grant execute on function public.mun_add_or_reactivate_committee_delegation(text, text)
  to service_role;
