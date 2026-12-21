-- Excluir pedido pelo Gestor por uma função do banco (só administrador).
-- A exclusão direta na tabela parava em "Sem permissão" no banco real; a função
-- roda com os direitos do dono das tabelas, confere se quem pede é admin e apaga
-- o pedido com tudo que é dele (itens, partes, pedido do site, avisos...).
-- Pedido com pagamento continua exigindo excluir os pagamentos antes (o fluxo de
-- caixa é estornado pelo pagamento, nunca às escondidas).
create or replace function public.excluir_pedido(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if exists (select 1 from public.payments where order_id = p_order) then
    raise exception 'Exclua os pagamentos deste pedido antes de excluí-lo.';
  end if;
  delete from public.orders where id = p_order;
  if not found then raise exception 'Pedido não encontrado.'; end if;
end $$;
revoke execute on function public.excluir_pedido(uuid) from public, anon;
grant execute on function public.excluir_pedido(uuid) to authenticated;
