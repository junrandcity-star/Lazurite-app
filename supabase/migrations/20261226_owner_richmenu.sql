-- オーナー用の LINE メニュー(2026-12-26)
-- オーナーの LINE 連携が変わったら、その LINE にオーナー用メニュー(オーナーが清掃員も兼ねるときは「清掃員の画面」付き)を付け直す。
-- 外れた LINE は、清掃員ならその人の言語のメニュー、それ以外は既定のメニューに戻す(line-setup {action:'link_line'})
create or replace function public.owner_line_link_richmenu()
returns trigger language plpgsql security definer set search_path = public as $$
declare d public.cleaning_dispatch; u text;
begin
  select * into d from public.cleaning_dispatch where id = 1;
  if d.setup_url is null then return null; end if;
  foreach u in array array_remove(array[new.line_user_id, case when old.line_user_id is distinct from new.line_user_id then old.line_user_id end], null) loop
    perform net.http_post(url := d.setup_url, body := jsonb_build_object('action', 'link_line', 'line_user_id', u),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-key', d.key), timeout_milliseconds := 30000);
  end loop;
  return null;
end $$;
revoke execute on function public.owner_line_link_richmenu() from public, anon, authenticated;

drop trigger if exists owner_line_link_richmenu on public.owner_line;
create trigger owner_line_link_richmenu after update of line_user_id on public.owner_line
  for each row when (new.line_user_id is distinct from old.line_user_id)
  execute function public.owner_line_link_richmenu();
