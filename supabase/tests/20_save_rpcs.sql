\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
insert into customers (name, whatsapp) values ('Cliente B', '31911112222');

select pg_temp.fails($$select save_order(jsonb_build_object('customer_id',(select id from customers where name='Cliente B'),'items','[]'::jsonb))$$, 'pedido sem itens bloqueado');
create temp table o as select save_order(jsonb_build_object('customer_id',(select id from customers where name='Cliente B'),
  'shipping', 10, 'discount', 5,
  'items', jsonb_build_array(jsonb_build_object('name','A','quantity',2,'unit_price',25), jsonb_build_object('name','B','quantity',1,'unit_price',15)))) as id;
select pg_temp.ok((select total from orders_v where id=(select id from o))=70, 'save_order total 50+15-5+10 = 70');
insert into payments (order_id, amount, kind) select id, 40, 'entrada' from o;
select pg_temp.fails($$select save_order(jsonb_build_object('id',(select id from o),'customer_id',(select id from customers where name='Cliente B'),
  'items', jsonb_build_array(jsonb_build_object('name','A','quantity',1,'unit_price',10))))$$, 'editar pedido abaixo do recebido bloqueado');
select pg_temp.ok((select count(*) from order_items where order_id=(select id from o))=2, 'itens preservados após erro');
select save_order(jsonb_build_object('id',(select id from o),'customer_id',(select id from customers where name='Cliente B'),
  'items', jsonb_build_array(jsonb_build_object('name','C','quantity',3,'unit_price',20))));
select pg_temp.ok((select total from orders_v where id=(select id from o))=60 and (select balance from orders_v where id=(select id from o))=20, 'edição de itens recalcula saldo');
select mark_order_paid((select id from o));
select save_order(jsonb_build_object('id',(select id from o),'customer_id',(select id from customers where name='Cliente B'),
  'items', jsonb_build_array(jsonb_build_object('name','C','quantity',4,'unit_price',20))));
select pg_temp.ok((select status from orders where id=(select id from o))='aguardando_pagamento', 'pedido pago com item novo volta a aguardar pagamento');
select pg_temp.ok((select balance from customers_v where name='Cliente B')=20, 'pendência do cliente = 20');

create temp table q as select save_quote(jsonb_build_object('customer_id',(select id from customers where name='Cliente B'),
  'valid_until', current_date + 10, 'items', jsonb_build_array(jsonb_build_object('name','Q','quantity',1,'unit_price',99)))) as id;
select convert_quote_to_order((select id from q));
select pg_temp.fails($$select save_quote(jsonb_build_object('id',(select id from q),'customer_id',(select id from customers where name='Cliente B'),
  'items', jsonb_build_array(jsonb_build_object('name','Q','quantity',1,'unit_price',1))))$$, 'orçamento convertido não é editável');
select pg_temp.fails($$update cash_entries set amount = 1 where payment_id is not null$$, 'receita de pedido não é editada direto');
select pg_temp.fails($$delete from cash_entries where payment_id is not null$$, 'receita de pedido não é excluída direto');
insert into cash_entries (direction, category, amount, description) values ('saida','filamento', 120, 'PLA');
update cash_entries set amount = 130 where description = 'PLA';
delete from cash_entries where description = 'PLA';
select pg_temp.ok(true, 'lançamento manual cria/edita/exclui');
delete from payments where order_id = (select id from o) and kind = 'final';
select pg_temp.ok(not exists (select 1 from cash_entries c left join payments p on p.id = c.payment_id where c.payment_id is not null and p.id is null), 'excluir pagamento remove receita (cascata)');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
