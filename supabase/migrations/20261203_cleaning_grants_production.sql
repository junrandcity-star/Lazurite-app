-- 本番プロジェクト(Lazurite Project)だけに必要:新しい表に自動で権限が付かないため、明示的に付ける
-- (試験プロジェクトは自動で付くので不要。適用済み 2026-12-03)
grant select, insert, update, delete on public.cleaners, public.property_cleaning, public.property_cleaners,
  public.cleaning_assignments, public.guide_areas, public.cleaning_expenses, public.pay_confirms, public.cleaning_log,
  public.cleaning_messages, public.cleaning_settings, public.cleaning_reports, public.owner_line to authenticated;
grant select, insert, update, delete on public.cleaners, public.property_cleaning, public.property_cleaners,
  public.cleaning_assignments, public.guide_areas, public.cleaning_expenses, public.pay_confirms, public.cleaning_log,
  public.cleaning_messages, public.cleaning_settings, public.cleaning_reports, public.owner_line,
  public.cleaning_dispatch, public.line_richmenus to service_role;
grant select on public.reservations, public.properties to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
