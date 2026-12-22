-- Fotos enviadas pelo Gestor na conversa do WhatsApp (Brenner, 22/12).
-- Ficam num bucket PRIVADO: só o administrador vê, por link temporário.
-- A função /api/whatsapp/send lê a foto com o login do administrador e a entrega à Meta.
alter table public.wa_messages add column if not exists media_path text;

insert into storage.buckets (id, name, public) values ('atendimento', 'atendimento', false)
  on conflict (id) do nothing;
create policy atendimento_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'atendimento' and public.is_admin());
create policy atendimento_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'atendimento' and public.is_admin());
create policy atendimento_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'atendimento' and public.is_admin());
