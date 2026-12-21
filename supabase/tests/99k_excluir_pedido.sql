-- Excluir pedido pelo Gestor (função excluir_pedido)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

insert into public.customers (id, name, whatsapp) values ('cccccccc-0000-0000-0000-0000000000e1', 'Cliente exclusão', '5531900000777');
insert into public.orders (id, customer_id) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-0000000000e1'),
  ('eeeeeeee-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-0000000000e1');
insert into public.order_items (order_id, name, quantity, unit_price) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'Peça', 1, 14.90), ('eeeeeeee-0000-0000-0000-000000000002', 'Peça', 1, 14.90);
insert into public.site_orders (order_id, pay_method, whatsapp) values ('eeeeeeee-0000-0000-0000-000000000001', 'mercadopago', '5531900000777');
insert into public.payments (order_id, amount, method) values ('eeeeeeee-0000-0000-0000-000000000002', 5, 'pix');

-- Sem direito de apagar a tabela direto (como no banco real): a função resolve
revoke delete on public.orders from authenticated;

set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.fails($$select excluir_pedido('eeeeeeee-0000-0000-0000-000000000001')$$, 'visitante não exclui pedido');
reset role;
set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.fails($$select excluir_pedido('eeeeeeee-0000-0000-0000-000000000001')$$, 'usuário que não é admin não exclui pedido');
reset role;

set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select excluir_pedido('eeeeeeee-0000-0000-0000-000000000001');
select pg_temp.ok(not exists (select 1 from orders where id = 'eeeeeeee-0000-0000-0000-000000000001'), 'admin exclui pedido do site sem pagamento');
reset role;
select pg_temp.ok(not exists (select 1 from site_orders where order_id = 'eeeeeeee-0000-0000-0000-000000000001')
  and not exists (select 1 from order_items where order_id = 'eeeeeeee-0000-0000-0000-000000000001'), 'itens e pedido do site saem junto');
select pg_temp.ok(exists (select 1 from audit_log where table_name = 'orders' and row_id = 'eeeeeeee-0000-0000-0000-000000000001' and action = 'DELETE'), 'exclusão fica na auditoria');

set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select pg_temp.fails($$select excluir_pedido('eeeeeeee-0000-0000-0000-000000000002')$$, 'pedido com pagamento pede para excluir o pagamento antes');
select pg_temp.fails($$select excluir_pedido('eeeeeeee-0000-0000-0000-0000000000ff')$$, 'pedido inexistente avisa');
reset role;
grant delete on public.orders to authenticated;
select 'TODOS OS TESTES DE EXCLUSÃO PASSARAM' where true;
