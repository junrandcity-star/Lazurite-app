-- 2026-12-07 レビューの取り込み(Beds24 経由)と、清掃へのほめ言葉の清掃員への共有
-- 本番・試験とも reviews / link_reviews / beds24_state の reviews_* 列を作成済み。
-- review_praise / is_cleaning_praise / refresh_review_praise / reviews.tr は試験環境のみ(2026-12-07 時点)。
create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  channel text not null, review_id text not null,
  property_id bigint references public.properties(id),
  reservation_ref text, reservation_id bigint references public.reservations(id) on delete set null,
  submitted_at timestamptz, overall numeric, scale int, scores jsonb, tags jsonb,
  headline text, positive text, negative text, private_feedback text, language text, reviewer_country text, has_reply boolean,
  fetched_at timestamptz default now(), tr jsonb,
  unique (channel, review_id)
);
-- (RLS: authenticated は読み取りのみ、書き込みは service_role。詳細は Supabase のマイグレーション履歴を参照)

create table if not exists public.review_praise (
  review_id bigint not null references public.reviews(id) on delete cascade,
  cleaner_id uuid not null references public.cleaners(id) on delete cascade,
  job_reservation_id bigint, job_date date, created_at timestamptz default now(),
  notified_at timestamptz, silent boolean default false,
  primary key (review_id, cleaner_id)
);
-- is_cleaning_praise(v): Airbnb 総合5・清潔さ5・清掃関係の「よかった点」タグ / Booking.com 清潔さ9以上・総合8以上
-- refresh_review_praise(): お客様のチェックイン以前14日以内で一番近い清掃(done/work/ok)の担当者にひも付け。
--   投稿から7日より古いものは silent(LINE で知らせずアプリにだけ出す)
