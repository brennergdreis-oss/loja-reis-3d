-- Testes da produção por partes. Executar após a migração (local).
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

insert into products (name, price) values ('Noel Partes', 50), ('Copo Partes', 30);
insert into product_parts (product_id, position, name)
  select id, n, x from products, unnest(array['Branca','Vermelha','Preta','Pele']) with ordinality as t(x, n) where name = 'Noel Partes';
insert into customers (name) values ('Ana Partes');
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Ana Partes'), 'items', jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where name='Noel Partes'), 'name', 'Papai Noel', 'quantity', 1, 'unit_price', 50),
  jsonb_build_object('product_id', (select id from products where name='Copo Partes'), 'name', 'Copo', 'quantity', 3, 'unit_price', 30),
  jsonb_build_object('name', 'Chaveiro personalizado', 'quantity', 2, 'unit_price', 10))));
create temp table o as select id from orders where customer_id = (select id from customers where name='Ana Partes');
grant select on o to authenticated;
select pg_temp.ok((select count(*) from order_parts where order_id=(select id from o)) = 6, 'pedido ganha 4 partes do Noel + copo inteiro + chaveiro');
select pg_temp.ok((select string_agg(name, ',' order by position) from order_parts where order_id=(select id from o) and item_name='Papai Noel') = 'Branca,Vermelha,Preta,Pele', 'partes na ordem do produto');
select pg_temp.ok((select quantity from order_parts where order_id=(select id from o) and item_name='Copo') = 3, 'copo com 3 unidades');

-- base do copo: cria parte e coloca imprimindo à mão (pedido vai para produção)
insert into product_parts (product_id, position, name) select id, 1, 'Base' from products where name='Copo Partes';
insert into product_parts (product_id, position, name) select id, 2, 'Copo' from products where name='Copo Partes';
select pg_temp.ok((select string_agg(name, ',' order by position) from order_parts where order_id=(select id from o) and item_name='Copo') = 'Base,Copo', 'nova parte do produto entra no pedido em aberto (peça inteira sai)');
update order_parts set status='imprimindo', printer_name='A1-Mini' where order_id=(select id from o) and name='Branca';
select pg_temp.ok((select status from orders where id=(select id from o)) = 'em_producao', 'parte imprimindo leva o pedido para Em produção');
select pg_temp.ok((select started_at is not null from order_parts where order_id=(select id from o) and name='Branca'), 'guarda início');

-- editar o pedido não perde o andamento
select save_order(jsonb_build_object('id', (select id from o), 'customer_id', (select id from customers where name='Ana Partes'), 'items', jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where name='Noel Partes'), 'name', 'Papai Noel', 'quantity', 1, 'unit_price', 50),
  jsonb_build_object('product_id', (select id from products where name='Copo Partes'), 'name', 'Copo', 'quantity', 3, 'unit_price', 30))));
select pg_temp.ok((select status from order_parts where order_id=(select id from o) and name='Branca') = 'imprimindo', 'edição mantém o andamento');
select pg_temp.ok(not exists (select 1 from order_parts where order_id=(select id from o) and item_name='Chaveiro personalizado'), 'item removido sai da produção');

-- impressão da Bambu ligada à base (3 unidades na mesma mesa)
select set_stock_source('impressoras', now() - interval '1 day');
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:p1','printer_name','A1-Mini','title','COPO DO CRUZEIRO _plate_4','status','imprimindo','started_at', now() - interval '1 hour','planned_g',0,'used_g',0,'lines','[]'::jsonb)));
update order_parts set print_job_id='bambu:p1', job_qty=2 where order_id=(select id from o) and name='Base';
select pg_temp.ok((select status||'/'||printer_name from order_parts where order_id=(select id from o) and name='Base') = 'imprimindo/A1-Mini', 'ligar impressão: imprimindo na impressora dela');
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:p1','printer_name','A1-Mini','title','COPO DO CRUZEIRO _plate_4','status','concluida','started_at', now() - interval '1 hour','ended_at', now(),'planned_g',30,'used_g',30,'lines','[]'::jsonb)));
select pg_temp.ok((select status||'/'||done_qty::int||'/'||(print_job_id is null) from order_parts where order_id=(select id from o) and name='Base') = 'pendente/2/true', 'terminou: 2 de 3 bases prontas, falta 1');
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:p2','printer_name','P2S','title','Base','status','imprimindo','started_at', now(),'planned_g',10,'used_g',0,'lines','[]'::jsonb)));
update order_parts set print_job_id='bambu:p2' where order_id=(select id from o) and name='Base';
select pg_temp.ok((select job_qty from order_parts where order_id=(select id from o) and name='Base') = 1, 'sem informar: a impressão leva o que falta');
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:p2','printer_name','P2S','title','Base','status','falhou','started_at', now(),'ended_at', now(),'planned_g',10,'used_g',2,'lines','[]'::jsonb)));
select pg_temp.ok((select status||'/'||done_qty::int from order_parts where order_id=(select id from o) and name='Base') = 'pendente/2', 'falhou: volta para aguardando, mantém as 2 prontas');
select pg_temp.ok((select notes like '%falhou%' from order_parts where order_id=(select id from o) and name='Base'), 'anota a falha');
select pg_temp.fails($$update order_parts set print_job_id='bambu:p2' where name='Base'$$, 'não liga impressão que falhou');

-- marcar pronta à mão e desfazer
update order_parts set status='pronta' where order_id=(select id from o) and name='Base';
select pg_temp.ok((select done_qty from order_parts where order_id=(select id from o) and name='Base') = 3, 'pronta à mão: todas as unidades');
update order_parts set status='pendente' where order_id=(select id from o) and name='Base';
select pg_temp.ok((select done_qty from order_parts where order_id=(select id from o) and name='Base') = 0, 'desfazer zera');
update order_parts set done_qty=3 where order_id=(select id from o) and name='Base';
select pg_temp.ok((select status from order_parts where order_id=(select id from o) and name='Base') = 'pronta', 'todas as unidades = pronta');
select pg_temp.ok((select ready||'/'||parts||'/'||printing from order_parts_progress where order_id=(select id from o)) = '1/6/1', 'resumo do pedido');

-- parte avulsa e exclusão de parte do produto
insert into order_parts (order_id, auto, item_key, item_name, name) values ((select id from o), false, 'avulsa', 'Papai Noel', 'Saco de presentes');
select pg_temp.ok((select count(*) from order_parts where order_id=(select id from o)) = 7, 'parte avulsa');
select save_order(jsonb_build_object('id', (select id from o), 'customer_id', (select id from customers where name='Ana Partes'), 'items', jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where name='Noel Partes'), 'name', 'Papai Noel', 'quantity', 1, 'unit_price', 50),
  jsonb_build_object('product_id', (select id from products where name='Copo Partes'), 'name', 'Copo', 'quantity', 3, 'unit_price', 30))));
select pg_temp.ok((select count(*) from order_parts where order_id=(select id from o)) = 7, 'avulsa continua depois de editar');
delete from product_parts where name='Pele';
select pg_temp.ok(not exists (select 1 from order_parts where order_id=(select id from o) and name='Pele'), 'parte não começada sai do pedido');
delete from product_parts where name='Branca';
select pg_temp.ok((select not auto from order_parts where order_id=(select id from o) and name='Branca'), 'parte já começada fica como avulsa');
select pg_temp.ok((select count(*) from order_parts where order_id=(select id from o) and item_name='Papai Noel' and part_id is null and auto) = 0, 'não cria peça inteira enquanto o produto tem partes');

-- pedido excluído leva as partes
reset role;
set role anon;
select pg_temp.fails('select count(*) from order_parts', 'visitante não vê partes');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
delete from orders where id=(select id from o);
select pg_temp.ok(not exists (select 1 from order_parts where order_id=(select id from o)), 'excluir pedido apaga as partes');
reset role;
\echo TODOS os testes de partes passaram
