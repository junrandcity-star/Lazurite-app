-- 翌日の清掃の希望(2026-12-12)
-- メイン担当がチェックアウト日に行けないとき、翌日の時間を希望できる。
--   1. 希望した清掃は「調整中」(status = 'adjust')。他の清掃員(施設のメンバー)に当日入れるか自動で聞く(helper = true の依頼)
--   2. 誰かが OK → その人に決まり、調整中と他の依頼は終わる(トリガー)
--   3. 全員が行けない/返事の期限切れ/他に清掃員がいない → オーナーに【要対応】(LINE のボタンで「翌日でOK」「自分で手配する」)
--   4. 翌日でOK → 清掃日はチェックアウトの翌日(shift_days = 1)。毎時の同期で戻さない
--   5. 翌日に決まった後で、清掃日より前のチェックインが入ったら、チェックアウト日に戻して返事をもらい直し、オーナーに【至急・要対応】

alter table public.cleaning_assignments
  add column if not exists shift_days int not null default 0,      -- 清掃日 = チェックアウト日 + shift_days(0 か 1)
  add column if not exists helper boolean not null default false,  -- 代わりのお願い(メイン担当が翌日を希望したとき)
  add column if not exists prop_date date,                         -- 希望した日(調整中)
  add column if not exists prop_time text,                         -- 希望した時間(調整中)
  add column if not exists help_until timestamptz,                 -- 代わりの返事を待つ期限
  add column if not exists owner_asked_at timestamptz;             -- オーナーに判断をお願いした時刻

alter table public.cleaning_assignments drop constraint if exists cleaning_assignments_status_check;
alter table public.cleaning_assignments add constraint cleaning_assignments_status_check
  check (status in ('wait', 'ok', 'work', 'done', 'cant', 'adjust'));
alter table public.cleaning_assignments drop constraint if exists cleaning_assignments_shift_check;
alter table public.cleaning_assignments add constraint cleaning_assignments_shift_check check (shift_days between 0 and 1);

-- 12/10(水)
create or replace function public.cleaning_jd(d date) returns text language sql immutable as $$
  select to_char(d, 'FMMM/FMDD') || '(' || substr('日月火水木金土', extract(dow from d)::int + 1, 1) || ')' $$;

-- the next check-in of the same property on or after the check-out of this reservation
create or replace function public.cleaning_next_in(p_r bigint) returns date language sql stable security definer set search_path = public as $$
  select min(n.check_in) from public.reservations r join public.reservations n
    on n.property_id = r.property_id and n.id <> r.id and n.status = 'confirmed' and n.check_in >= r.check_out
  where r.id = p_r $$;

-- the owner has to decide (nobody else can come on the check-out day)
create or replace function public.cleaning_adjust_eval(p_r bigint) returns int
language plpgsql security definer set search_path = public as $$
declare a record; n_wait int; n_help int; why text;
begin
  select x.*, r.check_out, p.name as prop, c.name as cname into a
  from public.cleaning_assignments x
  join public.reservations r on r.id = x.reservation_id
  join public.properties p on p.id = r.property_id
  join public.cleaners c on c.id = x.cleaner_id
  where x.reservation_id = p_r and x.status = 'adjust' and x.owner_asked_at is null
  for update of x;
  if not found then return 0; end if;
  select count(*) filter (where status = 'wait'), count(*) into n_wait, n_help
  from public.cleaning_assignments where reservation_id = p_r and helper;
  if n_wait > 0 and a.help_until > now() then return 0; end if; -- still waiting for the others
  why := case when n_help = 0 then '代わりに入れる清掃員がいません。'
              when n_wait = 0 then '他の清掃員も入れませんでした。'
              else '他の清掃員から期限までに返事がありませんでした。' end;
  update public.cleaning_assignments set owner_asked_at = now(), updated_at = now()
  where reservation_id = p_r and cleaner_id = a.cleaner_id;
  insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
  values ('owner', a.cleaner_id, p_r, 'decide',
    '【要対応】' || a.cname || ' さんが ' || public.cleaning_jd(a.check_out) || ' ' || a.prop || '(チェックアウト日)に行けません。翌日 '
    || public.cleaning_jd(a.prop_date) || ' ' || a.prop_time || ' からなら行けます。' || why || '翌日の清掃でよいか決めてください。');
  return 1;
end $$;

-- the main cleaner cannot come on the check-out day but can come the next day at p_t
create or replace function public.cleaning_propose(p_r bigint, p_c uuid, p_t text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Tokyo')::date;
  a record; nxt date; d date; n int := 0; names text;
begin
  if p_t !~ '^\d{2}:\d{2}$' then return jsonb_build_object('ok', false, 'code', 'badTime'); end if;
  select x.*, r.check_out, r.property_id, p.name as prop, c.name as cname into a
  from public.cleaning_assignments x
  join public.reservations r on r.id = x.reservation_id and r.status = 'confirmed'
  join public.properties p on p.id = r.property_id
  join public.cleaners c on c.id = x.cleaner_id
  where x.reservation_id = p_r and x.cleaner_id = p_c
  for update of x;
  if not found or a.status not in ('wait', 'ok') or a.helper or a.shift_days <> 0 or a.check_out < today then
    return jsonb_build_object('ok', false, 'code', 'gone');
  end if;
  nxt := public.cleaning_next_in(p_r);
  if nxt is not null and nxt <= a.check_out then return jsonb_build_object('ok', false, 'code', 'noNext'); end if;
  d := a.check_out + 1;
  update public.cleaning_assignments set status = 'adjust', plan_time = null, prop_date = d, prop_time = p_t, owner_asked_at = null,
    help_until = now() + case when a.check_out >= today + 3 then interval '24 hours' else interval '3 hours' end, updated_at = now()
  where reservation_id = p_r and cleaner_id = p_c;

  -- ask the other members of the property (they get a "can you cover?" request on LINE)
  with ins as (
    insert into public.cleaning_assignments(reservation_id, cleaner_id, job_date, status, sent_on, auto, helper)
    select p_r, m.cleaner_id, a.check_out, 'wait', today, true, true
    from public.property_cleaners m join public.cleaners c on c.id = m.cleaner_id and c.active
    where m.property_id = a.property_id and m.cleaner_id <> p_c
    on conflict (reservation_id, cleaner_id) do nothing
    returning cleaner_id
  ), msg as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', i.cleaner_id, p_r, 'help', public.cleaning_jd(a.check_out) || ' ' || a.prop || ' の代わりのお願い' from ins i
    returning cleaner_id
  ) select count(*), string_agg(c.name || ' さん', '・') into n, names from msg join public.cleaners c on c.id = msg.cleaner_id;

  if n > 0 then
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    values ('owner', p_c, p_r, 'adjust',
      '【調整中】' || a.cname || ' さんが ' || public.cleaning_jd(a.check_out) || ' ' || a.prop || '(チェックアウト日)に行けません。翌日 '
      || public.cleaning_jd(d) || ' ' || p_t || ' からなら行けます。' || names || 'に当日入れるか確認しています。誰も入れないときは、あらためて判断をお願いします。');
  else
    perform public.cleaning_adjust_eval(p_r);
  end if;
  return jsonb_build_object('ok', true, 'date', d, 'helpers', n);
end $$;

-- the owner decides: the next day is fine (p_yes) or the owner arranges somebody else
create or replace function public.cleaning_decide(p_r bigint, p_c uuid, p_yes boolean, p_who text default 'オーナー') returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select x.*, r.check_out, p.name as prop, c.name as cname into a
  from public.cleaning_assignments x
  join public.reservations r on r.id = x.reservation_id
  join public.properties p on p.id = r.property_id
  join public.cleaners c on c.id = x.cleaner_id
  where x.reservation_id = p_r and x.cleaner_id = p_c
  for update of x;
  if not found then return jsonb_build_object('ok', false, 'code', 'gone'); end if;
  if a.status <> 'adjust' then return jsonb_build_object('ok', false, 'code', 'decided', 'status', a.status, 'shift', a.shift_days); end if;
  if p_yes then
    if coalesce(public.cleaning_next_in(p_r), a.prop_date + 1) < a.prop_date then
      return jsonb_build_object('ok', false, 'code', 'conflict');
    end if;
    update public.cleaning_assignments set status = 'ok', job_date = a.prop_date, plan_time = a.prop_time, shift_days = 1,
      owner_asked_at = coalesce(owner_asked_at, now()), updated_at = now()
    where reservation_id = p_r and cleaner_id = p_c;
    -- the others do not need to come
    with del as (
      delete from public.cleaning_assignments where reservation_id = p_r and helper and status in ('wait', 'cant') returning cleaner_id, status
    ) insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
      select 'cleaner', cleaner_id, p_r, 'filled', public.cleaning_jd(a.check_out) || ' ' || a.prop || ' の代わりのお願いは終わりました' from del where status = 'wait';
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body) values
      ('cleaner', p_c, p_r, 'moved', public.cleaning_jd(a.prop_date) || ' ' || a.prop || ' ' || a.prop_time || ' からに決まりました'),
      ('owner', p_c, p_r, 'moveok', '【翌日で決定】' || p_who || 'が承認しました。' || a.cname || ' さん ' || public.cleaning_jd(a.prop_date) || ' ' || a.prop || ' '
        || a.prop_time || ' から(チェックアウト ' || public.cleaning_jd(a.check_out) || ')。');
    return jsonb_build_object('ok', true, 'result', 'moved');
  end if;
  update public.cleaning_assignments set status = 'cant', plan_time = null, owner_asked_at = coalesce(owner_asked_at, now()), updated_at = now()
  where reservation_id = p_r and cleaner_id = p_c;
  insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body) values
    ('cleaner', p_c, p_r, 'released', public.cleaning_jd(a.check_out) || ' ' || a.prop || ' は別の手配になりました'),
    ('owner', p_c, p_r, 'selfarr', '【要対応】' || p_who || 'が自分で手配することにしました。' || public.cleaning_jd(a.check_out) || ' ' || a.prop
      || ' の代わりの手配をお願いします(' || a.cname || ' さんには、今回は不要と伝えました)。');
  return jsonb_build_object('ok', true, 'result', 'self');
end $$;

-- a "can you cover?" request was answered
create or replace function public.cleaning_helper_answer() returns trigger
language plpgsql security definer set search_path = public as $$
declare prop text; co date; olds text;
begin
  if new.status = 'ok' and old.status = 'wait' then
    select p.name, r.check_out into prop, co from public.reservations r join public.properties p on p.id = r.property_id where r.id = new.reservation_id;
    -- the main cleaner (adjusting or released) and the other helpers no longer come
    with del as (
      delete from public.cleaning_assignments
      where reservation_id = new.reservation_id and cleaner_id <> new.cleaner_id
        and (status = 'adjust' or (status = 'cant' and owner_asked_at is not null) or (helper and status in ('wait', 'cant')))
      returning cleaner_id, status
    ), msg as (
      insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
      select 'cleaner', cleaner_id, new.reservation_id, 'filled', public.cleaning_jd(co) || ' ' || prop || ' は別の方に決まりました'
      from del where status in ('adjust', 'wait') returning cleaner_id
    ) select string_agg(c.name || ' さん', '・') into olds from del join public.cleaners c on c.id = del.cleaner_id where del.status in ('adjust', 'cant');
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    values ('owner', new.cleaner_id, new.reservation_id, 'helped',
      '【OK・代わり】' || (select name from public.cleaners where id = new.cleaner_id) || ' さん ' || public.cleaning_jd(new.job_date) || ' ' || prop || ' '
      || coalesce(new.plan_time, '') || ' から' || coalesce('(' || olds || 'の代わり)', '') || '。');
  elsif new.status = 'cant' and old.status = 'wait' then
    perform public.cleaning_adjust_eval(new.reservation_id);
  end if;
  return null;
end $$;
drop trigger if exists cleaning_helper_answer on public.cleaning_assignments;
create trigger cleaning_helper_answer after update of status on public.cleaning_assignments
  for each row when (new.helper and new.status is distinct from old.status) execute function public.cleaning_helper_answer();

revoke execute on function public.cleaning_helper_answer() from public, anon, authenticated;
revoke execute on function public.cleaning_adjust_eval(bigint) from public, anon, authenticated;
revoke execute on function public.cleaning_propose(bigint, uuid, text) from public, anon;
revoke execute on function public.cleaning_decide(bigint, uuid, boolean, text) from public, anon;
grant execute on function public.cleaning_propose(bigint, uuid, text) to authenticated, service_role;
grant execute on function public.cleaning_decide(bigint, uuid, boolean, text) to authenticated, service_role;
grant execute on function public.cleaning_adjust_eval(bigint) to service_role;
grant execute on function public.cleaning_jd(date), public.cleaning_next_in(bigint) to authenticated, service_role;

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

  with new as (
    insert into public.cleaning_assignments(reservation_id, cleaner_id, job_date, status, sent_on, auto)
    select r.id, pc.main_cleaner_id, r.check_out, 'wait', today, true
    from public.reservations r join public.property_cleaning pc on pc.property_id = r.property_id
    where r.status = 'confirmed' and r.check_out between today and today + s.horizon_days
      and pc.main_cleaner_id is not null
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
  n1 int := 0; n2 int := 0; n3 int := 0; n4 int := 0;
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
      where a.status = 'wait' and not a.helper and a.job_date between today and today + 1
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
  return n1 + n2 + n3 + n4;
end $function$;

-- ---------- 18:00 ----------
create or replace function public.cleaning_evening() returns integer
language plpgsql security definer set search_path = public as $function$
declare tomorrow date := (now() at time zone 'Asia/Tokyo')::date + 1; n integer; n2 integer := 0;
begin
  with ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'cleaner', a.cleaner_id, a.reservation_id, 'tomorrow', to_char(a.job_date, 'FMMM/FMDD') || ' ' || p.name || ' 明日の清掃'
    from public.cleaning_assignments a
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    where a.job_date = tomorrow and a.status = 'ok'
      and not exists (select 1 from public.cleaning_messages m where m.kind = 'tomorrow' and m.reservation_id = a.reservation_id
                      and m.cleaner_id = a.cleaner_id and m.created_at > now() - interval '20 hours')
    returning 1)
  select count(*) into n from ins;

  -- still adjusting the day before the check-out: stop waiting for the others and ask the owner (again, urgently)
  update public.cleaning_assignments a set help_until = now()
  from public.reservations r where r.id = a.reservation_id and a.status = 'adjust' and a.owner_asked_at is null and r.check_out <= tomorrow;
  perform public.cleaning_adjust_eval(a.reservation_id) from public.cleaning_assignments a join public.reservations r on r.id = a.reservation_id
  where a.status = 'adjust' and a.owner_asked_at is null and r.check_out <= tomorrow;
  with ins as (
    insert into public.cleaning_messages(audience, cleaner_id, reservation_id, kind, body)
    select 'owner', a.cleaner_id, a.reservation_id, 'decide',
      '【至急・要対応】' || c.name || ' さんが ' || public.cleaning_jd(r.check_out) || ' ' || p.name || '(チェックアウト日)に行けません。翌日 '
      || public.cleaning_jd(a.prop_date) || ' ' || a.prop_time || ' からなら行けます。チェックアウトが近いため、翌日の清掃でよいか、すぐに決めてください。'
    from public.cleaning_assignments a
    join public.reservations r on r.id = a.reservation_id
    join public.properties p on p.id = r.property_id
    join public.cleaners c on c.id = a.cleaner_id
    where a.status = 'adjust' and r.check_out <= tomorrow and a.owner_asked_at < now() - interval '30 minutes'
    returning 1)
  select count(*) into n2 from ins;
  return n + n2;
end $function$;
