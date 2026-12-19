-- Foto de cada opção do produto (ex.: uma foto por clube na Caneca personalizada de clubes).
-- opção -> caminho da foto no storage; a página do produto troca a foto conforme a escolha.
alter table public.products
  add column if not exists option_images jsonb not null default '{}'::jsonb;
alter table public.products drop constraint if exists products_option_images_chk;
alter table public.products add constraint products_option_images_chk check (jsonb_typeof(option_images) = 'object');
