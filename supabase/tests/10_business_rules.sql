-- Testes de regras de negócio. Executar após a migração (local).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

-- ===== como ADMIN (primeiro acesso)
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select pg_temp.ok(public.claim_first_admin(), 'primeiro usuário vira admin');
select pg_temp.ok(public.is_admin(), 'admin reconhecido');

insert into categories (name) values ('Decoração');
insert into products (name, price, category_id, description)
  values ('Vaso Geométrico', 45.00, (select id from categories limit 1), 'teste');
insert into products (name, price, published) values ('Chaveiro Ação', 10, true);
select pg_temp.ok((select slug from products where name='Vaso Geométrico')='vaso-geometrico', 'slug sem acento');
select pg_temp.ok((select image_path from products where name='Chaveiro Ação') is null, 'produto salvo sem foto');
select pg_temp.fails($$insert into products (name, price) values ('vaso geométrico ', 1)$$, 'nome de produto duplicado bloqueado');
select pg_temp.fails($$insert into products (name, price) values ('X', -1)$$, 'preço negativo bloqueado');

insert into customers (name, whatsapp) values ('Cliente A', '(31) 99999-0000');
select pg_temp.fails($$insert into customers (name, whatsapp) values ('Outro', '31999990000')$$, 'WhatsApp duplicado bloqueado');

-- Pedido 100, entrada 50
insert into orders (customer_id) select id from customers where name='Cliente A';
insert into order_items (order_id, name, quantity, unit_price)
  select id, 'Peça', 2, 50 from orders where number=1;
select pg_temp.ok((select total from orders_v where number=1)=100, 'total = 100');
insert into payments (order_id, amount, kind) select id, 50, 'entrada' from orders where number=1;
select pg_temp.ok((select balance from orders_v where number=1)=50, 'saldo após entrada = 50');
select pg_temp.ok((select count(*) from cash_entries)=1 and (select sum(amount) from cash_entries)=50, 'caixa recebe 1 receita de 50');
select pg_temp.fails($$insert into payments (order_id, amount) select id, 60 from orders where number=1$$, 'pagamento acima do saldo bloqueado');

update orders set status='concluido' where number=1;
select pg_temp.ok((select status from orders where number=1)='concluido', 'concluído não vira pago');
select pg_temp.ok((select balance from orders_v where number=1)=50, 'concluído mantém saldo');

update orders set status='pago' where number=1;
select pg_temp.ok((select balance from orders_v where number=1)=0, 'marcar pago quita saldo');
select pg_temp.ok((select count(*) from payments where order_id=(select id from orders where number=1))=2, '2 pagamentos (entrada + final)');
select pg_temp.ok((select sum(amount) from cash_entries)=100, 'caixa total 100 sem duplicidade');
update orders set status='concluido' where number=1;
update orders set status='pago' where number=1;
select pg_temp.ok((select sum(amount) from cash_entries)=100, 'remarcar pago não duplica receita');
select pg_temp.ok((select count(*) from order_events where order_id=(select id from orders where number=1) and kind='status')=5, 'histórico de status registrado');

select pg_temp.fails($$set constraints all immediate; delete from order_items where order_id=(select id from orders where number=1)$$, 'não reduz total abaixo do recebido');

-- Remover pagamento: caixa acompanha e pedido sai de pago
delete from payments where kind='final';
select pg_temp.ok((select sum(amount) from cash_entries)=50, 'excluir pagamento remove receita');
select pg_temp.ok((select status from orders where number=1)='aguardando_pagamento', 'pedido volta a aguardando pagamento');
select pg_temp.ok((select count(*) from audit_log where table_name='payments' and action='DELETE')=1, 'auditoria registra exclusão');

-- mark_order_paid com forma de pagamento escolhida
select mark_order_paid((select id from orders where number=1), 'dinheiro');
select pg_temp.ok((select balance from orders_v where number=1)=0 and (select status from orders where number=1)='pago', 'mark_order_paid quita');
select pg_temp.ok((select method from payments where kind='final' and order_id=(select id from orders where number=1))='dinheiro', 'forma de pagamento registrada');
select mark_order_paid((select id from orders where number=1));
select pg_temp.ok((select sum(amount) from cash_entries)=100, 'mark_order_paid repetido não duplica');

-- Cobrança de vários pedidos do mesmo cliente
insert into orders (customer_id) select id from customers where name='Cliente A';
insert into order_items (order_id, name, quantity, unit_price) select id, 'Outra', 1, 30 from orders where number=2;
insert into orders (customer_id) select id from customers where name='Cliente A';
insert into order_items (order_id, name, quantity, unit_price) select id, 'Mais uma', 4, 10 from orders where number=3;
insert into payments (order_id, amount, kind) select id, 15, 'entrada' from orders where number=3;
select pg_temp.fails($$select pay_orders(array(select id from orders), 1000)$$, 'cobrança acima do saldo bloqueada');
select pg_temp.ok(pay_orders(array(select id from orders), 55) = 2, 'cobrança única quita 2 pedidos abertos');
select pg_temp.ok((select sum(balance) from orders_v)=0, 'saldos zerados');
select pg_temp.ok((select sum(amount) from cash_entries)=170, 'caixa = 170 (100 + 30 + 40)');

-- Orçamento -> pedido
insert into quotes (customer_id, valid_until, lead_time) select id, current_date+7, '5 dias' from customers limit 1;
insert into quote_items (quote_id, name, quantity, unit_price) select id, 'Miniatura', 3, 20 from quotes;
select convert_quote_to_order((select id from quotes));
select pg_temp.ok((select total from orders_v where quote_id is not null)=60, 'pedido criado do orçamento com total 60');
select pg_temp.fails($$select convert_quote_to_order((select id from quotes))$$, 'orçamento não converte duas vezes');

-- Precificação
insert into pricing_calcs (title, filament_g, filament_price_kg, print_hours, printer_power_w, energy_price_kwh,
  printer_price, printer_life_hours, extra_costs, margin_pct)
values ('Teste', 100, 120, 5, 200, 1.0, 6000, 6000, 2, 100);
select pg_temp.ok((select total_cost from pricing_calcs_v)=12+1+5+2 and (select suggested_price from pricing_calcs_v)=40,
  'cálculo de precificação (custo 20, preço 40)');

-- ===== como VISITANTE (anon)
reset role;
set role anon;
select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((select count(*) from products)=2, 'visitante vê produtos publicados');
select pg_temp.ok((select count(*) from customers)=0, 'visitante não vê clientes');
select pg_temp.ok((select count(*) from business_settings)=0, 'visitante não vê dados PIX/custos');
select pg_temp.fails($$insert into products (name, price) values ('hack', 1)$$, 'visitante não cria produto');
select pg_temp.fails($$select pay_orders(array[gen_random_uuid()], 1)$$, 'visitante não registra pagamento');

-- ===== usuário logado que NÃO é admin
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from orders)=0, 'não-admin não vê pedidos');
select pg_temp.fails($$insert into admins values ('22222222-2222-2222-2222-222222222222')$$, 'não-admin não se torna admin');
select pg_temp.ok(not public.claim_first_admin(), 'segundo usuário não vira admin pelo primeiro acesso');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
