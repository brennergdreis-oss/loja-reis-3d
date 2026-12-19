-- Testes do comprovante do pedido (impressão automática). Executar após a migração (local).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);

insert into customers (name, address) values ('Cliente Cupom', 'Rua A, 10 - BH - CEP 30110-000');
create temp table co as select save_order(jsonb_build_object('customer_id', (select id from customers where name='Cliente Cupom'),
  'shipping', 12, 'items', jsonb_build_array(jsonb_build_object('name','Caneca','description','Clube: Cruzeiro','quantity',2,'unit_price',40)))) as id;
grant select on co to authenticated;
-- pedido "antigo" (criado 2 min atrás) para passar da espera de 45 s
reset role;
update orders set created_at = now() - interval '2 minutes' where id = (select id from co);
set role authenticated;

select pg_temp.ok(not exists (select 1 from receipts_pending()), 'desligado: nada para imprimir');
update receipt_settings set auto_from = now() - interval '1 hour', scope = 'robo' where id = 1;
select pg_temp.ok(not exists (select 1 from receipts_pending() where order_id = (select id from co)),
  'só vendas do robô: pedido lançado à mão não imprime');
update receipt_settings set scope = 'todos' where id = 1;
select pg_temp.ok(exists (select 1 from receipts_pending() where order_id = (select id from co) and not reprint), 'todas as vendas: pedido entra na fila');

select pg_temp.ok(receipt_claim((select id from co), true), 'primeiro computador pega o pedido');
select pg_temp.ok(not receipt_claim((select id from co), true), 'segundo computador não imprime de novo');
select pg_temp.ok(not exists (select 1 from receipts_pending()), 'impresso sai da fila');

insert into payments (order_id, amount, kind, method) select id, 92, 'final', 'pix' from co;
select pg_temp.ok(not exists (select 1 from receipts_pending()), 'registrar o PIX não reimprime');

update order_items set description = 'Clube: Atlético-MG' where order_id = (select id from co);
select pg_temp.ok(exists (select 1 from receipts_pending() where order_id = (select id from co) and reprint), 'item alterado: reimprime');
select pg_temp.ok(receipt_claim((select id from co), true), 'reimpressão marcada');
select pg_temp.ok((select copies from order_receipts where order_id = (select id from co)) = 2, 'conta as cópias');

update receipt_settings set reprint_on_change = false where id = 1;
update customers set address = 'Rua B, 20' where name = 'Cliente Cupom';
select pg_temp.ok(not exists (select 1 from receipts_pending()), 'sem reimpressão quando o pedido muda');
select pg_temp.ok(receipt_claim((select id from co), false), 'botão Imprimir sempre imprime');

reset role;
select pg_temp.ok(not has_table_privilege('anon', 'public.receipt_settings', 'select') and not has_function_privilege('anon', 'public.receipts_pending()', 'execute'), 'visitante não acessa');
update receipt_settings set auto_from = null, scope = 'robo', reprint_on_change = true where id = 1;
-- pedido do robô (tabela da migração 0020; aqui criada só se faltar, dentro de transação desfeita)
begin;
do $$ begin if to_regclass('public.wa_bot_orders') is null then
  create table public.wa_bot_orders (order_id uuid primary key references public.orders(id)); end if; end $$;
delete from order_receipts;
update receipt_settings set auto_from = now() - interval '1 hour', scope = 'robo' where id = 1;
insert into wa_bot_orders (order_id) select id from co;
select pg_temp.ok(exists (select 1 from receipts_pending() where order_id = (select id from co)), 'venda do robô imprime sozinha');
rollback;
