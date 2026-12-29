-- Pixel da Meta (Gestor > Configurações). O ID é público por natureza: aparece no código de
-- qualquer site que usa o pixel. Vazio = pixel desligado.
alter table public.store_settings
  add column if not exists meta_pixel_id text check (meta_pixel_id ~ '^\d{10,20}$');
