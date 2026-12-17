-- =====================================================================
-- Permissões explícitas da API (projetos novos do Supabase não concedem
-- acesso automático às tabelas). O RLS continua valendo por cima disto.
-- =====================================================================
grant usage on schema public to anon, authenticated;

-- Visitantes (loja pública): somente leitura do catálogo e dados públicos da loja
revoke all on all tables in schema public from anon;
grant select on public.store_settings, public.categories, public.products to anon;

-- Usuários logados: acesso controlado pelo RLS (só administradores passam)
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
revoke execute on function public.claim_first_admin() from anon;

-- Auditoria: ninguém altera pela API
revoke insert, update, delete on public.audit_log from authenticated;
