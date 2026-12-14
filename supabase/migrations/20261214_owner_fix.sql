-- オーナーが予定を確定する(2026-12-14)
-- 電話や直接の LINE で決まった清掃を、オーナーが清掃員・清掃日・開始時間を指定して確定する(返事を待たない)
--   清掃日:チェックアウト日以降、次のチェックインの日まで(次のチェックインがなければ制限なし)。shift_days = 清掃日 - チェックアウト日
--   次のチェックインの日に清掃時間が足りない時間 → 警告(p_force で確定)。確定した時間は毎時の同期で戻さない(fixed_at)
--   選ばなかった人の依頼(返事待ち・募集・代わりのお願い・調整中・OK)は終わりにし「別の手配で決まりました」(kind filled)
--   確定した人に kind fixed、オーナーに【OK・確定】(kind fixok)、清掃員の履歴(cleaning_log)に記録
--   毎時の同期:清掃日より前に次のチェックインが入ったら、チェックアウト日に戻して聞き直す(オーナーへの知らせは予約ごとに1件)

alter table public.cleaning_assignments drop constraint if exists cleaning_assignments_shift_check;
alter table public.cleaning_assignments add constraint cleaning_assignments_shift_check check (shift_days >= 0);
alter table public.cleaning_assignments
  add column if not exists fixed_at timestamptz,
  add column if not exists fixed_by text;

create or replace function public.cleaning_owner_fix(p_r bigint, p_cleaners uuid[], p_date date, p_time text, p_force boolean default false, p_who text default 'オーナー')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  now_jst timestamp := now() at time zone 'Asia/Tokyo';
  today date := now_jst::date;
  co date; pid bigint; prop text; in_t text; dur int; nxt date; n_sel int; names text; changed uuid[];
begin
  if p_time is null or p_time !~ '^([01]\d|2[0-3]):[0-5]\d$' then return jsonb_build_object('ok', false, 'code', 'badTime'); end if;
  p_cleaners := array(select distinct x from unnest(p_cleaners) x where x is not null);
  n_sel := coalesce(array_length(p_cleaners, 1), 0);
  if n_sel = 0 or n_sel > 3 then return jsonb_build_object('ok', false, 'code', 'badCleaners'); end if;
  if (select count(*) from public.cleaners where id = any(p_cleaners) and active) <> n_sel then return jsonb_build_object('ok', false, 'code', 'badCleaners'); end if;
  select r.check_out, r.property_id, p.name, coalesce(pc.in_time, '16:00'), coalesce(pc.duration_min, 120) into co, pid, prop, in_t, dur
  from public.reservations r join public.properties p on p.id = r.property_id left join public.property_cleaning pc on pc.property_id = r.property_id
  where r.id = p_r and r.status = 'confirmed' and r.check_out is not null
  for update of r;
  if not found then return jsonb_build_object('ok', false, 'code', 'gone'); end if;
  if p_date is null or p_date < co or p_date < today then return jsonb_build_object('ok', false, 'code', 'badDate', 'co', co); end if;
  nxt := public.cleaning_next_in(p_r);
  if nxt is not null and p_date > nxt then return jsonb_build_object('ok', false, 'code', 'afterNext', 'next', nxt); end if;
  if nxt = p_date and p_time::time > in_t::time - make_interval(mins => dur) and not p_force then
    return jsonb_build_object('ok', false, 'code', 'late', 'in', in_t, 'dur', dur);
  end if;
  if exists (select 1 from public.cleaning_assignments where reservation_id = p_r and status in ('work', 'done')) then
    return jsonb_build_object('ok', false, 'code', 'started');
  end if;

  -- the people not chosen no longer come
  with del as (
    delete from public.cleaning_assignments where reservation_id = p_r and not (cleaner_id = any(p_cleaners)) returning cleaner_id, status
  ) insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', cleaner_id, p_r, 'filled', public.cleaning_jd(co) || ' ' || prop || ' は別の手配で決まりました' from del where status in ('wait', 'ok', 'adjust');

  insert into public.property_cleaners(property_id, cleaner_id) select pid, x from unnest(p_cleaners) x on conflict do nothing;

  -- who gets a new date or time (a person who already had exactly this is not told again)
  changed := array(select x from unnest(p_cleaners) x where not exists (
    select 1 from public.cleaning_assignments a where a.reservation_id = p_r and a.cleaner_id = x and a.status = 'ok' and a.job_date = p_date and a.plan_time = p_time));

  insert into public.cleaning_assignments(reservation_id, cleaner_id, job_date, shift_days, status, plan_time, sent_on, auto, helper, pool, fixed_at, fixed_by, updated_at)
  select p_r, x, p_date, p_date - co, 'ok', p_time, today, false, false, false, now(), p_who, now() from unnest(p_cleaners) x
  on conflict (reservation_id, cleaner_id) do update set
    job_date = excluded.job_date, shift_days = excluded.shift_days, status = 'ok', plan_time = excluded.plan_time,
    helper = false, pool = false, close_at = null, prop_date = null, prop_time = null, help_until = null, owner_asked_at = null, reminded_on = null,
    fixed_at = now(), fixed_by = excluded.fixed_by, updated_at = now();

  select string_agg(c.name || ' さん', '・' order by c.name) into names from public.cleaners c where c.id = any(p_cleaners);
  insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
  select 'cleaner', x, p_r, 'fixed', public.cleaning_jd(p_date) || ' ' || prop || ' ' || p_time || ' からに決まりました(オーナーが確定)' from unnest(changed) x;
  insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
  values ('owner', null, p_r, 'fixok', '【OK・確定】' || public.cleaning_jd(p_date) || ' ' || p_time || '〜 ' || prop || ' は ' || names || 'に決まりました('
    || p_who || 'が確定' || case when p_date <> co then '・チェックアウト ' || public.cleaning_jd(co) else '' end || ')。');
  insert into public.cleaning_log(cleaner_id, at, who, body)
  select x, to_char(now_jst, 'FMMM/FMDD HH24:MI'), p_who, public.cleaning_jd(p_date) || ' ' || prop || ' ' || p_time || ' からで確定(オーナーが指定)' from unnest(changed) x;
  return jsonb_build_object('ok', true, 'told', coalesce(array_length(changed, 1), 0));
end $$;
revoke execute on function public.cleaning_owner_fix(bigint, uuid[], date, text, boolean, text) from public, anon;
grant execute on function public.cleaning_owner_fix(bigint, uuid[], date, text, boolean, text) to authenticated, service_role;

-- ---------- the hourly sync ----------
create or replace function public.cleaning_sync() returns jsonb
language plpgsql security definer set search_path = public as $function$
declare
  today date := (now() at time zone 'Asia/Tokyo')::date;
  s public.cleaning_settings;
  n_cancel int := 0; n_change int := 0; n_sent int := 0; n_remind int := 0; n_catchup int := 0; n_conflict int := 0;
begin
  if not public.cleaning_sync_ready() then return jsonb_build_object('waiting', true); end if; -- before the LINE release
  select * into s from public.cleaning_settings where id = 1;
  insert into public.property_cleaning(property_id) select id from public.properties on conflict do nothing;

  with del as (
    delete from public.cleaning_assignments a using public.reservations r
    where r.id = a.reservation_id and (r.status <> 'confirmed' or r.check_out is null) and a.status in ('wait','ok','cant','adjust')
    returning a.reservation_id, a.cleaner_id, a.job_date, r.property_id
  ), ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', d.cleaner_id, d.reservation_id, 'cancel', to_char(d.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の清掃依頼は、予約の取り消しにより無くなりました'
    from del d join public.properties p on p.id = d.property_id returning 1
  ) select count(*) into n_cancel from ins;

  -- the check-out date moved: "can you cover?" requests end (the main cleaner is asked again below)
  with del as (
    delete from public.cleaning_assignments a using public.reservations r
    where r.id = a.reservation_id and a.helper and a.status in ('wait','cant') and r.check_out <> a.job_date
    returning a.reservation_id, a.cleaner_id, a.job_date, r.property_id
  ) insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', d.cleaner_id, d.reservation_id, 'filled', to_char(d.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の代わりのお願いは、予約の変更により終わりました'
    from del d join public.properties p on p.id = d.property_id;

  with chg as (
    update public.cleaning_assignments a
    set job_date = r.check_out, shift_days = 0, status = 'wait', plan_time = null, prop_date = null, prop_time = null, help_until = null, owner_asked_at = null, fixed_at = null, fixed_by = null,
        close_at = case when a.pool then public.cleaning_pool_deadline(r.check_out) else a.close_at end,
        sent_on = today, reminded_on = null, updated_at = now()
    from public.reservations r
    where r.id = a.reservation_id and r.status = 'confirmed' and r.check_out is not null
      and r.check_out + a.shift_days <> a.job_date and a.status in ('wait','ok','cant','adjust')
    returning a.reservation_id, a.cleaner_id, a.job_date, r.property_id
  ), ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', c.cleaner_id, c.reservation_id, 'change', p.name || ' の清掃日が ' || to_char(c.job_date, 'FMMM/FMDD') || ' に変わりました。もう一度返事をしてください'
    from chg c join public.properties p on p.id = c.property_id returning 1
  ) select count(*) into n_change from ins;

  -- moved to a later day (next-day request or the owner's date), but a guest now checks in before that: back to the check-out day (if it has not passed)
  with bad as (
    select a.reservation_id, a.cleaner_id, a.job_date, a.status, a.plan_time, r.check_out, p.name as prop, c.name as cname, public.cleaning_next_in(a.reservation_id) as nxt
    from public.cleaning_assignments a
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    join public.cleaners c on c.id = a.cleaner_id
    join public.property_cleaning pc on pc.property_id = r.property_id
    where r.check_out >= today - 1
      and ((a.status = 'ok' and a.shift_days >= 1) or a.status = 'adjust')
      and exists (select 1 from public.reservations n where n.property_id = r.property_id and n.id <> r.id and n.status = 'confirmed'
                  and (n.check_in = r.check_out
                       or (a.status = 'ok' and n.check_in > r.check_out and n.check_in < a.job_date)
                       -- a time the owner fixed on the check-in day was accepted with a warning: keep it
                       or (a.status = 'ok' and n.check_in = a.job_date and a.fixed_at is null and a.plan_time ~ '^\d{2}:\d{2}$'
                           and a.plan_time::time > pc.in_time::time - make_interval(mins => coalesce(pc.duration_min, 120)))))
  ), back as (
    update public.cleaning_assignments a
    set job_date = b.check_out, shift_days = 0, status = case when a.status = 'adjust' then 'cant' else 'wait' end, plan_time = null, fixed_at = null, fixed_by = null,
        owner_asked_at = case when a.status = 'adjust' then coalesce(a.owner_asked_at, now()) else a.owner_asked_at end, sent_on = today, reminded_on = null, updated_at = now()
    from bad b where a.reservation_id = b.reservation_id and a.cleaner_id = b.cleaner_id and b.check_out >= today
    returning a.reservation_id, a.cleaner_id, a.status
  ), toc as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', x.cleaner_id, x.reservation_id, case when x.status = 'wait' then 'change' else 'released' end,
      b.prop || ' に新しい予約が入り、清掃日が ' || to_char(b.check_out, 'FMMM/FMDD') || ' になりました'
    from back x join bad b using (reservation_id, cleaner_id) returning 1
  ), too as (
    -- one message per reservation (two people may have been fixed together)
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'owner', case when g.n = 1 then g.c1 end, g.reservation_id, 'conflict',
      '【至急・要対応】' || g.prop || ' に ' || public.cleaning_jd(g.nxt) || ' チェックインの予約が入りました。'
      || case when g.adj then g.who || 'が希望していた翌日の清掃はできません。' || public.cleaning_jd(g.check_out) || ' の清掃の手配をお願いします(他の清掃員への確認は続けています)。'
              when g.check_out >= today then g.who || 'の清掃(' || public.cleaning_jd(g.job_date) || ')では間に合いません。清掃日を ' || public.cleaning_jd(g.check_out) || ' に戻し、' || g.who || 'にもう一度返事をお願いしました。'
              else g.who || 'の清掃(' || public.cleaning_jd(g.job_date) || ' ' || coalesce(g.plan_time, '') || ')がチェックインに間に合わないおそれがあります。すぐに確認してください。' end
    from (select b.reservation_id, b.prop, b.nxt, b.check_out, max(b.job_date) as job_date, max(b.plan_time) as plan_time, bool_or(b.status = 'adjust') as adj,
                 count(*) as n, (array_agg(b.cleaner_id))[1] as c1, string_agg(b.cname || ' さん', '・' order by b.cname) as who
          from bad b group by b.reservation_id, b.prop, b.nxt, b.check_out) g
    where not exists (select 1 from public.cleaning_messages m where m.kind = 'conflict' and m.reservation_id = g.reservation_id and m.created_at > now() - interval '20 hours')
    returning 1
  ) select count(*) into n_conflict from too;

  -- new requests: to the main cleaner, or to every member of a "pool" property
  with new as (
    insert into public.cleaning_assignments(reservation_id, cleaner_id, job_date, status, sent_on, auto, pool, close_at)
    select r.id, x.cleaner_id, r.check_out, 'wait', today, true, x.pool, case when x.pool then public.cleaning_pool_deadline(r.check_out) end
    from public.reservations r join public.property_cleaning pc on pc.property_id = r.property_id
    cross join lateral (
      select pc.main_cleaner_id as cleaner_id, false as pool where pc.req_mode = 'main' and pc.main_cleaner_id is not null
      union all
      select m.cleaner_id, true from public.property_cleaners m join public.cleaners c on c.id = m.cleaner_id and c.active
      where pc.req_mode = 'pool' and m.property_id = r.property_id
    ) x
    where r.status = 'confirmed' and r.check_out between today and today + s.horizon_days
      and not exists (select 1 from public.cleaning_assignments a where a.reservation_id = r.id)
    returning reservation_id, cleaner_id, job_date
  ), ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', n.cleaner_id, n.reservation_id, 'request', to_char(n.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の清掃依頼(自動送信)'
    from new n join public.reservations r on r.id = n.reservation_id join public.properties p on p.id = r.property_id returning 1
  ) select count(*) into n_sent from ins;

  with rem as (
    update public.cleaning_assignments a set reminded_on = today, updated_at = now()
    where a.status = 'wait' and a.reminded_on is null and a.sent_on is not null and a.sent_on <= today - 1 and a.job_date >= today
    returning a.reservation_id, a.cleaner_id, a.job_date
  ), ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', m.cleaner_id, m.reservation_id, 'remind', to_char(m.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の清掃依頼に返事をお願いします(自動の催促)'
    from rem m join public.reservations r on r.id = m.reservation_id join public.properties p on p.id = r.property_id returning 1
  ) select count(*) into n_remind from ins;

  -- catch-up: waiting requests that have never reached the cleaner's LINE
  with miss as (
    select a.reservation_id, a.cleaner_id, a.job_date, a.helper, r.property_id
    from public.cleaning_assignments a
    join public.cleaners c on c.id = a.cleaner_id and c.line_user_id is not null
    join public.reservations r on r.id = a.reservation_id
    where a.status = 'wait' and a.job_date >= today
      and not exists (select 1 from public.cleaning_messages m
                      where m.reservation_id = a.reservation_id and m.cleaner_id = a.cleaner_id
                        and m.kind in ('request', 'remind', 'change', 'help')
                        and (m.send_status = 'sent' or m.delivered_at is null))
  ), ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', x.cleaner_id, x.reservation_id, case when x.helper then 'help' else 'request' end, to_char(x.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の清掃依頼(LINE 未送信分)'
    from miss x join public.properties p on p.id = x.property_id returning 1
  ) select count(*) into n_catchup from ins;

  return jsonb_build_object('cancelled', n_cancel, 'changed', n_change, 'sent', n_sent, 'reminded', n_remind, 'line_catchup', n_catchup, 'conflict', n_conflict);
end $function$;

