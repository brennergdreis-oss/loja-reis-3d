-- Testes do lucro real por pedido e do relatório semanal. Executar após a migração (local).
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

-- R$ 100/kg padrão; hora = 150 W x R$ 1/kWh + R$ 5.000 / 5.000 h = R$ 1,15
update business_settings set filament_price_kg = 100, printer_power_w = 150, energy_price_kwh = 1, printer_price = 5000,
  printer_life_hours = 5000, sales_tax_pct = 0 where id = 1;
select pg_temp.ok(printer_hour_cost() = 1.15, 'custo da hora de impressora');
insert into filaments (brand, material, color) values ('Lucro', 'PLA', 'Vermelho');
create temp table verm as select id from filaments where brand='Lucro';
grant select on verm to authenticated;
select register_filament_purchase((select id from verm), 1000, 80, null, current_date, false, null);
select pg_temp.ok(filament_cost_per_g((select id from verm)) = 0.08, 'preço do grama pela compra');
select pg_temp.ok(filament_cost_per_g(null) = 0.1, 'sem compra: preço padrão de Configurações');

insert into products (name, price) values ('Noel Lucro', 50), ('Copo Lucro', 30);
insert into product_parts (product_id, position, name, filament_id)
  select id, 1, 'Vermelha', (select id from verm) from products where name='Noel Lucro';
insert into product_parts (product_id, position, name) select id, 2, 'Branca' from products where name='Noel Lucro';
insert into pricing_calcs (title, product_id, filament_g, filament_price_kg) select 'Noel', id, 60, 100 from products where name='Noel Lucro';
insert into customers (name) values ('Cliente Lucro'), ('Cliente Lucro 2');
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Cliente Lucro'), 'items', jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where name='Noel Lucro'), 'name', 'Papai Noel', 'quantity', 2, 'unit_price', 50))));
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Cliente Lucro 2'), 'items', jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where name='Noel Lucro'), 'name', 'Papai Noel', 'quantity', 1, 'unit_price', 50),
  jsonb_build_object('product_id', (select id from products where name='Copo Lucro'), 'name', 'Copo', 'quantity', 1, 'unit_price', 30))));
create temp table oa as select id from orders where customer_id=(select id from customers where name='Cliente Lucro');
create temp table ob as select id from orders where customer_id=(select id from customers where name='Cliente Lucro 2');
grant select on oa, ob to authenticated;

select pg_temp.ok((select estimated_cost from order_profit_v where order_id=(select id from oa)) = 12, 'custo estimado pela Precificação (2 x R$ 6)');
select pg_temp.ok((select estimated_profit from order_profit_v where order_id=(select id from oa)) = 88, 'lucro estimado');
select pg_temp.ok((select real_profit is null and prints = 0 from order_profit_v where order_id=(select id from oa)), 'sem impressão ligada: sem lucro real');
select pg_temp.ok((select items_without_cost from order_profit_v where order_id=(select id from ob)) = 1, 'copo sem precificação é apontado');

-- parte vermelha impressa (2 un.) na P2S: 2 h, 40 g
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L1','printer_name','P2S','title','Noel vermelho','status','imprimindo',
  'started_at', now() - interval '3 hours','planned_g',40,'used_g',0,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','AA0000','grams',40)))));
update order_parts set print_job_id='bambu:L1', job_qty=2 where order_id=(select id from oa) and name='Vermelha';
select pg_temp.ok((select count(*) from order_print_jobs where print_job_id='bambu:L1') = 1, 'ligar parte registra a impressão do pedido');
select set_print_line_filament((select id from print_job_lines where job_id='bambu:L1'), (select id from verm));
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L1','printer_name','P2S','title','Noel vermelho','status','concluida',
  'started_at', now() - interval '3 hours','ended_at', now() - interval '1 hour','planned_g',40,'used_g',40,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','AA0000','grams',40)))));
select pg_temp.ok((select status from order_parts where order_id=(select id from oa) and name='Vermelha') = 'pronta', 'parte ficou pronta');
select pg_temp.ok((select count(*) from order_print_jobs where print_job_id='bambu:L1') = 1, 'registro continua depois que a impressão termina');
select pg_temp.ok((select filament_cost||'/'||hours||'/'||machine_cost||'/'||cost from print_job_costs where id='bambu:L1') = '3.20/2.00/2.30/5.50', 'custo da impressão: 40 g x 0,08 + 2 h x 1,15');

-- parte branca: falhou com 10 de 20 g (cor sem filamento ligado = preço padrão)
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L2','printer_name','A1 Mini','title','Noel branco','status','imprimindo',
  'started_at', now() - interval '90 minutes','planned_g',20,'used_g',0,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','FAFAFA','grams',20)))));
update order_parts set print_job_id='bambu:L2' where order_id=(select id from oa) and name='Branca';
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L2','printer_name','A1 Mini','title','Noel branco','status','falhou',
  'started_at', now() - interval '90 minutes','ended_at', now() - interval '60 minutes','planned_g',20,'used_g',10,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','FAFAFA','grams',20)))));
select pg_temp.ok((select status from order_parts where order_id=(select id from oa) and name='Branca') = 'pendente', 'falha: parte volta para aguardando');
select pg_temp.ok((select grams||'/'||filament_cost||'/'||cost from print_job_costs where id='bambu:L2') = '10.00/1.00/1.58', 'falha conta o que gastou (10 g) e 30 min');
select pg_temp.ok((select real_cost||'/'||failed_cost||'/'||failed_prints||'/'||real_profit from order_profit_v where order_id=(select id from oa)) = '7.08/1.58/1/92.92', 'lucro real inclui a falha');

-- mesa com 2 pedidos: 2 un. do pedido A + 1 un. do pedido B (custo dividido pelas unidades)
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L3','printer_name','P2S','title','Brancas','status','imprimindo',
  'started_at', now() - interval '50 minutes','planned_g',30,'used_g',0,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','FAFAFA','grams',30)))));
update order_parts set print_job_id='bambu:L3', job_qty=2 where order_id=(select id from oa) and name='Branca';
update order_parts set print_job_id='bambu:L3', job_qty=1 where order_id=(select id from ob) and name='Branca';
-- ligação desfeita antes de terminar não conta
update order_parts set print_job_id=null, status='pendente' where order_id=(select id from ob) and name='Vermelha';
update order_parts set print_job_id='bambu:L3' where order_id=(select id from ob) and name='Vermelha';
update order_parts set print_job_id=null where order_id=(select id from ob) and name='Vermelha';
select pg_temp.ok(not exists (select 1 from order_print_jobs opj join order_parts op on op.id = opj.order_part_id where op.order_id=(select id from ob) and op.name='Vermelha'), 'ligação desfeita antes de terminar sai do custo');
select ingest_print_jobs(jsonb_build_array(jsonb_build_object('id','bambu:L3','printer_name','P2S','title','Brancas','status','concluida',
  'started_at', now() - interval '50 minutes','ended_at', now() - interval '20 minutes','planned_g',30,'used_g',30,'lines', jsonb_build_array(jsonb_build_object('slot',0,'material','PLA','color_hex','FAFAFA','grams',30)))));
select pg_temp.ok((select string_agg(grams::text, ',' order by grams) from order_print_costs where print_job_id='bambu:L3') = '10.00,20.00', 'mesa dividida 2/3 e 1/3');
select pg_temp.ok((select sum(cost) from order_print_costs where print_job_id='bambu:L3') = (select cost from print_job_costs where id='bambu:L3'), 'divisão soma o custo inteiro');

-- impressão terminada ligada à mão ao pedido B (ex.: teste que deu errado)
select record_manual_print(jsonb_build_object('printer_name','Anycubic Kobra X','title','Copo teste','status','falhou','lines',
  jsonb_build_array(jsonb_build_object('filament_id',(select id from verm),'grams',15))));
insert into order_print_jobs (order_id, print_job_id) select (select id from ob), id from print_jobs where title='Copo teste';
select pg_temp.ok((select prints||'/'||failed_prints||'/'||real_cost from order_profit_v where order_id=(select id from ob)) = '2/1/'||((select cost from order_print_costs where order_id=(select id from ob) and print_job_id='bambu:L3') + 1.20), 'impressão ligada à mão entra no custo (15 g x 0,08)');

-- imposto e tarifa entram no lucro
update business_settings set sales_tax_pct = 6 where id = 1;
select pg_temp.ok((select tax = 6 and real_profit = 100 - 6 - real_cost from order_profit_v where order_id=(select id from oa)), 'imposto de 6% sai do lucro');

-- relatório semanal
select pg_temp.ok((weekly_report()->'sales'->>'orders')::int >= 2, 'relatório: pedidos da semana');
select pg_temp.ok(exists (select 1 from jsonb_array_elements(weekly_report()->'top_products') x where x->>'name' = 'Noel Lucro' and (x->>'qty')::numeric = 3), 'relatório: Noel vendeu 3');
create temp table rep as select weekly_report(((now() - interval '1 hour') at time zone 'America/Sao_Paulo')::date) as r;
grant select on rep to authenticated;
select pg_temp.ok(((select r from rep)->'filament'->>'failed')::int >= 1, 'relatório: falhas da semana');
select pg_temp.ok(exists (select 1 from jsonb_array_elements((select r from rep)->'filament'->'by_filament') x where x->>'name' = 'Lucro PLA Vermelho' and (x->>'grams')::numeric >= 55), 'relatório: gramas por filamento');
select pg_temp.ok(((select r from rep)->'receivables'->>'total')::numeric >= 180, 'relatório: contas a receber');
select pg_temp.ok((weekly_report('2020-01-01')->'sales'->>'orders')::int = 0 and weekly_report('2020-01-01')->>'start' = '2019-12-30', 'semana antiga vazia, começa na segunda');

-- excluir o pedido apaga o registro
delete from orders where id=(select id from oa);
select pg_temp.ok(not exists (select 1 from order_print_jobs where order_id=(select id from oa)), 'excluir pedido apaga as ligações');

reset role;
set role anon;
select pg_temp.fails('select count(*) from order_print_jobs', 'visitante não vê custos');
select pg_temp.fails('select weekly_report()', 'visitante não vê o relatório');
reset role;
update business_settings set sales_tax_pct = 0 where id = 1;
\echo TODOS os testes de lucro real passaram
