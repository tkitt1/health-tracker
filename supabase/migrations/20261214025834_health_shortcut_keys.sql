-- One revocable import key per account. The phone keeps the original.
create table public.health_shortcut_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$')
);
alter table public.health_shortcut_keys enable row level security;
revoke all on public.health_shortcut_keys from public, anon, authenticated, service_role;
grant select, insert, update(key_hash), delete on public.health_shortcut_keys to authenticated;
grant select on public.health_shortcut_keys to service_role;
create policy "Manage own shortcut key" on public.health_shortcut_keys
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
