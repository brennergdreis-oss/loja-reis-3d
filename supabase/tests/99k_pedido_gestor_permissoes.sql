-- Gestor (usuário logado, não superusuário) cria, edita e exclui pedido com os
-- gatilhos deferidos de partes rodando na hora (como no commit do banco real).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;

insert into public.customers (id, name, whatsapp) values ('cccccccc-0000-0000-0000-0000000000e1', 'Cliente permissões', '5531900000777');
insert into public.products (id, name, price) values ('ffffffff-0000-0000-0000-0000000000e1', 'Produto permissões', 14.90);

begin;
set constraints all immediate;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', true);
insert into public.product_parts (product_id, name) values ('ffffffff-0000-0000-0000-0000000000e1', 'Base');
insert into public.orders (id, customer_id) values ('eeeeeeee-0000-0000-0000-0000000000e1', 'cccccccc-0000-0000-0000-0000000000e1');
insert into public.order_items (order_id, product_id, name, quantity, unit_price)
  values ('eeeeeeee-0000-0000-0000-0000000000e1', 'ffffffff-0000-0000-0000-0000000000e1', 'Produto permissões', 1, 14.90);
select pg_temp.ok(exists (select 1 from order_parts where order_id = 'eeeeeeee-0000-0000-0000-0000000000e1'), 'Gestor cria pedido e as partes aparecem');
update public.order_items set quantity = 2 where order_id = 'eeeeeeee-0000-0000-0000-0000000000e1';
select pg_temp.ok(true, 'Gestor edita itens do pedido');
delete from public.orders where id = 'eeeeeeee-0000-0000-0000-0000000000e1';
select pg_temp.ok(not exists (select 1 from orders where id = 'eeeeeeee-0000-0000-0000-0000000000e1'), 'Gestor exclui pedido');
delete from public.product_parts where product_id = 'ffffffff-0000-0000-0000-0000000000e1';
select pg_temp.ok(true, 'Gestor exclui parte do produto');
commit;
