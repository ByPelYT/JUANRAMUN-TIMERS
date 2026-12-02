insert into public.conference_days (day_number, label)
values
  (1, 'Día 1'),
  (2, 'Día 2'),
  (3, 'Día 3')
on conflict (day_number) do nothing;

create or replace function public.mun_apply_committee_timer_action_for_day(
  p_committee_id text,
  p_action text,
  p_delegation_id bigint,
  p_duration_seconds integer,
  p_day_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_timer public.committee_timers%rowtype;
  v_now timestamptz := clock_timestamp();
  v_base_seconds integer;
  v_intervention_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext(p_committee_id));

  select * into v_timer
  from public.mun_finalize_committee_timer(p_committee_id);

  if not found then
    raise exception 'Timer state is missing for committee %', p_committee_id;
  end if;

  if p_action <> 'start' then
    return public.mun_apply_committee_timer_action(
      p_committee_id,
      p_action,
      p_delegation_id,
      p_duration_seconds
    );
  end if;

  if v_timer.status = 'running' then
    return null;
  end if;

  if v_timer.status = 'paused'
    and v_timer.current_intervention_id is not null then
    update public.committee_interventions
    set status = 'running', resumed_at = v_now
    where id = v_timer.current_intervention_id;

    update public.committee_timers
    set status = 'running',
        deadline_at = v_now + make_interval(secs => v_timer.remaining_seconds),
        updated_at = v_now
    where committee_id = p_committee_id;
    return null;
  end if;

  if p_day_id is null or not exists (
    select 1
    from public.conference_days
    where id = p_day_id and day_number between 1 and 3
  ) then
    return jsonb_build_object(
      'status', 400,
      'error', 'Select conference day 1, 2, or 3 before starting.'
    );
  end if;

  if p_delegation_id is null or not exists (
    select 1
    from public.committee_delegations
    where id = p_delegation_id
      and committee_id = p_committee_id
      and is_active
  ) then
    return jsonb_build_object(
      'status', 400,
      'error', 'Select an active country from this committee before starting.'
    );
  end if;

  v_base_seconds := case
    when v_timer.status in ('idle', 'finished') then v_timer.duration_seconds
    else v_timer.remaining_seconds
  end;

  insert into public.committee_interventions (
    committee_id,
    delegation_id,
    day_id,
    status,
    started_at,
    resumed_at,
    ended_at
  )
  values (
    p_committee_id,
    p_delegation_id,
    p_day_id,
    case when v_base_seconds > 0 then 'running' else 'finished' end,
    v_now,
    case when v_base_seconds > 0 then v_now else null end,
    case when v_base_seconds > 0 then null else v_now end
  )
  returning id into v_intervention_id;

  update public.committee_timers
  set status = case when v_base_seconds > 0 then 'running' else 'finished' end,
      remaining_seconds = v_base_seconds,
      deadline_at = case
        when v_base_seconds > 0
          then v_now + make_interval(secs => v_base_seconds)
        else null
      end,
      current_intervention_id = case
        when v_base_seconds > 0 then v_intervention_id
        else null
      end,
      updated_at = v_now
  where committee_id = p_committee_id;

  return null;
end;
$$;

revoke all on function public.mun_apply_committee_timer_action_for_day(
  text, text, bigint, integer, bigint
) from public, anon, authenticated;
grant execute on function public.mun_apply_committee_timer_action_for_day(
  text, text, bigint, integer, bigint
) to service_role;
