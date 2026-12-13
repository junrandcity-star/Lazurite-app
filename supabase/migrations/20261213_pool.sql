-- 施設ごとの依頼のしかた(2026-12-13)
-- req_mode = 'main' : メイン担当に依頼(これまでどおり)
-- req_mode = 'pool' : 施設のメンバー全員に依頼し、先に OK した人から max_staff 人まで。2人目以降は1人目の開始時間に合わせる
--   締め切り(close_at)= 清掃日の2日前 18:00(日本時間)。それを過ぎてから入った予約は依頼から3時間後
--   定員が埋まるか、締め切りに1人以上いれば確定 → まだ返事をしていない人に「〇〇さんが入ることになりました」(kind closed)
--   締め切りに誰もいない/全員が行けない → オーナーに【要対応】(kind nopool)

alter table public.property_cleaning
  add column if not exists req_mode text not null default 'main',
  add column if not exists max_staff int not null default 1;
alter table public.property_cleaning drop constraint if exists property_cleaning_req_mode_check;
alter table public.property_cleaning add constraint property_cleaning_req_mode_check check (req_mode in ('main', 'pool'));
alter table public.property_cleaning drop constraint if exists property_cleaning_max_staff_check;
alter table public.property_cleaning add constraint property_cleaning_max_staff_check check (max_staff between 1 and 3);

alter table public.cleaning_assignments
  add column if not exists pool boolean not null default false,
  add column if not exists close_at timestamptz;

-- the deadline of a pool request for a check-out date
create or replace function public.cleaning_pool_deadline(co date) returns timestamptz language sql stable as $$
  select case when ((co - 2) + time '18:00') at time zone 'Asia/Tokyo' > now() + interval '3 hours'
              then ((co - 2) + time '18:00') at time zone 'Asia/Tokyo' else now() + interval '3 hours' end $$;

-- close a pool request when it is full, or at the deadline (p_force)
create or replace function public.cleaning_pool_close(p_r bigint, p_force boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare
  co date; prop text; maxn int; n_ok int; n_wait int; n_all int; names text; t text; d date;
begin
  select r.check_out, p.name, coalesce(pc.max_staff, 1) into co, prop, maxn
  from public.reservations r join public.properties p on p.id = r.property_id
  left join public.property_cleaning pc on pc.property_id = r.property_id where r.id = p_r;
  if not found then return 0; end if;
  select count(*) filter (where status in ('ok', 'work', 'done')), count(*) filter (where status = 'wait'), count(*),
         string_agg(c.name || ' さん', '・' order by a.updated_at) filter (where status in ('ok', 'work', 'done')),
         min(plan_time) filter (where status in ('ok', 'work', 'done')), min(job_date)
    into n_ok, n_wait, n_all, names, t, d
  from public.cleaning_assignments a join public.cleaners c on c.id = a.cleaner_id
  where a.reservation_id = p_r and a.pool;
  if n_all = 0 then return 0; end if;

  if n_ok >= maxn or (p_force and n_ok >= 1) then
    if n_wait = 0 then return 0; end if; -- already closed
    with del as (
      delete from public.cleaning_assignments where reservation_id = p_r and pool and status = 'wait' returning cleaner_id
    ) insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
      select 'cleaner', cleaner_id, p_r, 'closed',
        public.cleaning_jd(d) || ' ' || coalesce(t || '〜', '') || 'の ' || prop || ' の清掃は、' || names || 'が入ることになりました'
      from del;
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    values ('owner', null, p_r, 'poolok',
      '【OK・確定】' || public.cleaning_jd(d) || ' ' || coalesce(t || '〜 ', '') || prop || ' は ' || names || 'が入ります(' || n_ok || '名'
      || case when n_ok < maxn then '・最大' || maxn || '名のうち' else '' end || ')。');
    return 1;
  end if;

  -- nobody can come: at the deadline, or everybody answered "cannot"
  if n_ok = 0 and (p_force or n_wait = 0)
     and not exists (select 1 from public.cleaning_messages m where m.kind = 'nopool' and m.reservation_id = p_r and m.created_at > now() - interval '20 hours') then
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    values ('owner', null, p_r, 'nopool',
      '【要対応】' || public.cleaning_jd(d) || ' ' || prop || ' の清掃に、' ||
      case when n_wait = 0 then 'メンバー全員から「行けない」と返事がありました。' else 'まだ誰も OK していません(返事待ち ' || n_wait || '名)。' end
      || '手配をお願いします。');
    return 1;
  end if;
  return 0;
end $$;

create or replace function public.cleaning_pool_answer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('ok', 'cant') and old.status = 'wait' then
    perform public.cleaning_pool_close(new.reservation_id, false);
  end if;
  return null;
end $$;
drop trigger if exists cleaning_pool_answer on public.cleaning_assignments;
create trigger cleaning_pool_answer after update of status on public.cleaning_assignments
  for each row when (new.pool and new.status is distinct from old.status) execute function public.cleaning_pool_answer();

revoke execute on function public.cleaning_pool_answer() from public, anon, authenticated;
revoke execute on function public.cleaning_pool_close(bigint, boolean) from public, anon, authenticated;
grant execute on function public.cleaning_pool_close(bigint, boolean) to service_role;
grant execute on function public.cleaning_pool_deadline(date) to authenticated, service_role;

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
    set job_date = r.check_out, shift_days = 0, status = 'wait', plan_time = null, prop_date = null, prop_time = null, help_until = null, owner_asked_at = null,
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

  -- moved to the next day, but a guest now checks in before that: back to the check-out day (if it has not passed)
  with bad as (
    select a.reservation_id, a.cleaner_id, a.job_date, a.status, a.plan_time, r.check_out, p.name as prop, c.name as cname, public.cleaning_next_in(a.reservation_id) as nxt
    from public.cleaning_assignments a
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    join public.cleaners c on c.id = a.cleaner_id
    join public.property_cleaning pc on pc.property_id = r.property_id
    where r.check_out >= today - 1
      and ((a.status = 'ok' and a.shift_days = 1) or a.status = 'adjust')
      and exists (select 1 from public.reservations n where n.property_id = r.property_id and n.id <> r.id and n.status = 'confirmed'
                  and (n.check_in = r.check_out
                       or (a.status = 'ok' and n.check_in = a.job_date and a.plan_time ~ '^\d{2}:\d{2}$'
                           and a.plan_time::time > pc.in_time::time - make_interval(mins => coalesce(pc.duration_min, 120)))))
  ), back as (
    update public.cleaning_assignments a
    set job_date = b.check_out, shift_days = 0, status = case when a.status = 'adjust' then 'cant' else 'wait' end, plan_time = null,
        owner_asked_at = case when a.status = 'adjust' then coalesce(a.owner_asked_at, now()) else a.owner_asked_at end, sent_on = today, reminded_on = null, updated_at = now()
    from bad b where a.reservation_id = b.reservation_id and a.cleaner_id = b.cleaner_id and b.check_out >= today
    returning a.reservation_id, a.cleaner_id, a.status
  ), toc as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', x.cleaner_id, x.reservation_id, case when x.status = 'wait' then 'change' else 'released' end,
      b.prop || ' に新しい予約が入り、清掃日が ' || to_char(b.check_out, 'FMMM/FMDD') || ' になりました'
    from back x join bad b using (reservation_id, cleaner_id) returning 1
  ), too as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'owner', b.cleaner_id, b.reservation_id, 'conflict',
      '【至急・要対応】' || b.prop || ' に ' || public.cleaning_jd(b.nxt) || ' チェックインの予約が入りました。'
      || case when b.status = 'adjust' then b.cname || ' さんが希望していた翌日の清掃はできません。' || public.cleaning_jd(b.check_out) || ' の清掃の手配をお願いします(他の清掃員への確認は続けています)。'
              when b.check_out >= today then b.cname || ' さんの翌日の清掃(' || public.cleaning_jd(b.job_date) || ')では間に合いません。清掃日を ' || public.cleaning_jd(b.check_out) || ' に戻し、' || b.cname || ' さんにもう一度返事をお願いしました。'
              else b.cname || ' さんの清掃(' || public.cleaning_jd(b.job_date) || ' ' || coalesce(b.plan_time, '') || ')がチェックインに間に合わないおそれがあります。すぐに確認してください。' end
    from bad b
    where not exists (select 1 from public.cleaning_messages m where m.kind = 'conflict' and m.reservation_id = b.reservation_id and m.created_at > now() - interval '20 hours')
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

-- ---------- every 10 minutes ----------
create or replace function public.cleaning_watch() returns integer
language plpgsql security definer set search_path = public as $function$
declare
  now_jst timestamp := now() at time zone 'Asia/Tokyo';
  today date := now_jst::date;
  n1 int := 0; n2 int := 0; n3 int := 0; n4 int := 0; n5 int := 0;
begin
  if extract(hour from now_jst) between 8 and 20 then
    with ins as (
      insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
      select 'owner', a.cleaner_id, a.reservation_id, 'norep',
        '【返事なし】' || c.name || ' さん ' || to_char(a.job_date, 'FMMM/FMDD') || ' ' || p.name || ' の依頼に、まだ返事がありません(清掃日が' ||
        case when a.job_date = today then '今日' else '明日' end || 'です)。'
      from public.cleaning_assignments a
      join public.cleaners c on c.id = a.cleaner_id
      join public.reservations r on r.id = a.reservation_id
      join public.properties p on p.id = r.property_id
      where a.status = 'wait' and not a.helper and not a.pool and a.job_date between today and today + 1
        and not exists (select 1 from public.cleaning_messages m where m.kind = 'norep' and m.reservation_id = a.reservation_id
                        and m.cleaner_id = a.cleaner_id and m.created_at > now() - interval '2 days')
      returning 1)
    select count(*) into n1 from ins;
  end if;

  with ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'owner', a.cleaner_id, a.reservation_id, 'nostart',
      '【未開始】' || c.name || ' さん ' || to_char(a.job_date, 'FMMM/FMDD') || ' ' || p.name || ':予定の ' || a.plan_time || ' を30分過ぎても「清掃を始める」が押されていません。'
    from public.cleaning_assignments a
    join public.cleaners c on c.id = a.cleaner_id
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    where a.status = 'ok' and a.job_date = today and a.plan_time ~ '^\d{2}:\d{2}$'
      and now_jst >= today + a.plan_time::time + interval '30 minutes'
      and not exists (select 1 from public.cleaning_messages m where m.kind = 'nostart' and m.reservation_id = a.reservation_id
                      and m.cleaner_id = a.cleaner_id and m.created_at > now() - interval '20 hours')
    returning 1)
  select count(*) into n2 from ins;

  with ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'owner', a.cleaner_id, a.reservation_id, 'nodone',
      '【未完了】' || c.name || ' さん ' || to_char(a.job_date, 'FMMM/FMDD') || ' ' || p.name || ':' || a.start_time || ' の開始から3時間たっても「清掃が終わった」が押されていません。'
    from public.cleaning_assignments a
    join public.cleaners c on c.id = a.cleaner_id
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    where a.status = 'work' and a.start_time ~ '^\d{2}:\d{2}$' and a.job_date >= today - 1
      and now_jst >= a.job_date + a.start_time::time + interval '3 hours'
      and not exists (select 1 from public.cleaning_messages m where m.kind = 'nodone' and m.reservation_id = a.reservation_id
                      and m.cleaner_id = a.cleaner_id and m.created_at > now() - interval '20 hours')
    returning 1)
  select count(*) into n3 from ins;

  -- "can you cover?": the time to answer is over
  select coalesce(sum(public.cleaning_adjust_eval(a.reservation_id)), 0) into n4
  from public.cleaning_assignments a where a.status = 'adjust' and a.owner_asked_at is null and a.help_until <= now();
  -- pool requests at the deadline: confirm the ones who said OK, or ask the owner
  select coalesce(sum(public.cleaning_pool_close(x.reservation_id, true)), 0) into n5
  from (select distinct a.reservation_id from public.cleaning_assignments a
        where a.pool and a.status = 'wait' and a.close_at <= now() and a.job_date >= today) x;
  return n1 + n2 + n3 + n4 + n5;
end $function$;

