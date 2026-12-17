-- =====================================================================
-- Integração com o Instagram (API do Instagram com login do Instagram)
-- =====================================================================
create table public.instagram_settings (
  id smallint primary key default 1 check (id = 1),
  access_token text,
  ig_user_id text,
  username text,
  token_expires_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.instagram_settings (id) values (1);
alter table public.instagram_settings enable row level security;
create policy instagram_settings_admin on public.instagram_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create trigger instagram_settings_touch before update on public.instagram_settings
  for each row execute function public.touch_updated_at();

-- Posts sincronizados (exibidos na loja)
create table public.instagram_posts (
  id text primary key,
  caption text,
  media_type text not null,
  media_url text,
  thumbnail_url text,
  permalink text not null check (permalink ~* '^https://'),
  posted_at timestamptz,
  synced_at timestamptz not null default now()
);
alter table public.instagram_posts enable row level security;
create policy instagram_posts_public_read on public.instagram_posts for select to anon, authenticated using (true);
create policy instagram_posts_admin_write on public.instagram_posts for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Publicações feitas pelo Gestor (histórico)
create table public.instagram_publications (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.products(id) on delete set null,
  media_id text,
  permalink text,
  caption text,
  created_at timestamptz not null default now()
);
alter table public.instagram_publications enable row level security;
create policy instagram_publications_admin on public.instagram_publications for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

alter table public.store_settings add column show_instagram boolean not null default true;

revoke all on public.instagram_settings, public.instagram_posts, public.instagram_publications from anon;
grant select on public.instagram_posts to anon;
grant select, insert, update, delete on public.instagram_settings, public.instagram_posts, public.instagram_publications to authenticated;
