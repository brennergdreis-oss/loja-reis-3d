-- E-mail da loja (aparece no Gestor e no perfil comercial do WhatsApp)
alter table public.store_settings add column if not exists email text;
update public.store_settings set email = 'contato@reis3d.com.br' where id = 1 and email is null;
