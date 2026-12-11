-- 本番:お客様の声(試験の review_praise + cleaning_voices_issues をまとめたもの。本番で適用済み 2026-12-11)
-- 本番は既定の権限が絞られているため、service_role にビューの select を明示的に付与する
grant select on public.cleaning_voices to service_role;
