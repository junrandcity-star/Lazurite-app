-- 本番のリリース(12/8)までは、自動の依頼・催促を作らない
-- cleaning_dispatch.url(line-send の URL)が空のあいだ = LINE 配信前。オーナーがアプリを開いても依頼は作られない
-- (試験環境は url が入っているので、これまでどおり動く)
create or replace function public.cleaning_sync_ready() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select url is not null from public.cleaning_dispatch where id = 1), false)
$$;
revoke all on function public.cleaning_sync_ready() from public, anon, authenticated;
-- cleaning_sync() の先頭で:if not public.cleaning_sync_ready() then return jsonb_build_object('waiting', true); end if;
-- トリガー用の関数は直接呼べないようにする
revoke execute on function public.cleaning_fix_rate() from public, anon, authenticated;
do $$
declare def text := pg_get_functiondef('public.cleaning_sync()'::regprocedure);
begin
  if position('cleaning_sync_ready' in def) = 0 then
    def := replace(def, E'begin\n  select * into s from public.cleaning_settings where id = 1;',
      E'begin\n  if not public.cleaning_sync_ready() then return jsonb_build_object(''waiting'', true); end if; -- before the LINE release\n  select * into s from public.cleaning_settings where id = 1;');
    execute def;
  end if;
end $$;
