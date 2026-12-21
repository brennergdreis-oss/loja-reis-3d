-- Corrige "Sem permissão" ao excluir, criar ou editar pedido pelo Gestor.
-- A 0011 revogou EXECUTE de public nestas funções e não deu para authenticated.
-- No banco real (sem privilégio padrão de EXECUTE) só o dono podia chamá-las, e os
-- gatilhos deferidos de order_items/product_parts (security invoker) falhavam no
-- commit de qualquer mudança feita pelo Gestor. Continuam security invoker: a RLS
-- de administrador segue valendo.
grant execute on function public.sync_order_parts(uuid), public.order_parts_desired(uuid) to authenticated;
