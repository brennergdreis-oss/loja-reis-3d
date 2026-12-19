-- Testes das impressões das impressoras. Executar após a migração (local).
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

insert into filaments (brand, material, color) values ('3D Lab', 'PLA', 'Amarelo'), ('3D Lab', 'PLA', 'Branco');
insert into filament_moves (filament_id, kind, grams, notes) select id, 'ajuste', 1000, 'inicial' from filaments where color in ('Amarelo','Branco');
create temp table amarelo as select id from filaments where color='Amarelo';
create temp table branco as select id from filaments where color='Branco';

-- impressão antiga (antes de ligar) só vira histórico
select set_stock_source('impressoras', '2026-12-19T00:00:00Z');
select ingest_print_jobs($$[
 {"id":"bambu:1","printer_name":"P2S","title":"Antiga","status":"concluida","started_at":"2026-12-18T10:00:00Z","ended_at":"2026-12-18T12:00:00Z","planned_g":50,"used_g":50,
  "lines":[{"slot":0,"material":"PLA","color_hex":"f4d976","grams":50}]}]$$);
select pg_temp.ok((select ignored from print_jobs where id='bambu:1'), 'impressão de antes de ligar fica só no histórico');
select pg_temp.ok((select color_hex from print_job_lines where job_id='bambu:1') = 'F4D976', 'cor em maiúsculas');

-- impressão nova concluída, cor ainda sem filamento ligado
select pg_temp.ok((ingest_print_jobs($$[
 {"id":"bambu:2","printer_name":"P2S","title":"Papai Noel","status":"concluida","started_at":"2026-12-19T10:00:00Z","ended_at":"2026-12-19T12:00:00Z","planned_g":80,"used_g":80,
  "lines":[{"slot":0,"material":"PLA","color_hex":"F4D976","grams":50},{"slot":1,"material":"PLA","color_hex":"FFFFFF","grams":30}]}]$$)->>'pending')::int = 2, '2 cores pendentes');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 1000, 'sem ligação não baixa');

-- ligar a cor amarela: aplica nesta impressão e lembra (mas a antiga continua ignorada)
select pg_temp.ok(set_print_line_filament((select id from print_job_lines where job_id='bambu:2' and slot=0), (select id from amarelo)) = 2, 'liga a cor e aplica nas linhas iguais');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 950, 'amarelo baixa 50 g (antiga não conta)');
select set_print_line_filament((select id from print_job_lines where job_id='bambu:2' and slot=1), (select id from branco));

-- próxima impressão com a mesma cor já baixa sozinha; falha baixa proporcional
select ingest_print_jobs($$[
 {"id":"bambu:3","printer_name":"A1 Mini","title":"Falhou","status":"falhou","started_at":"2026-12-19T13:00:00Z","ended_at":"2026-12-19T13:30:00Z","planned_g":40,"used_g":10,
  "lines":[{"slot":0,"material":"PLA","color_hex":"F4D976","grams":40}]},
 {"id":"bambu:4","printer_name":"P2S","title":"Imprimindo","status":"imprimindo","started_at":"2026-12-19T14:00:00Z","planned_g":20,"used_g":0,
  "lines":[{"slot":0,"material":"PLA","color_hex":"FFFFFF","grams":20}]}]$$);
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 940, 'falha baixa só o que imprimiu (10 g)');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from branco)) = 970, 'impressão em andamento ainda não baixa');
select ingest_print_jobs($$[
 {"id":"bambu:4","printer_name":"P2S","title":"Imprimindo","status":"concluida","started_at":"2026-12-19T14:00:00Z","ended_at":"2026-12-19T15:00:00Z","planned_g":20,"used_g":20,
  "lines":[{"slot":0,"material":"PLA","color_hex":"FFFFFF","grams":20}]}]$$);
select pg_temp.ok((select stock_g from filaments_v where id=(select id from branco)) = 950, 'ao terminar, baixa');
select ingest_print_jobs($$[{"id":"bambu:4","status":"concluida","planned_g":999,"used_g":999,"lines":[{"slot":0,"material":"PLA","color_hex":"FFFFFF","grams":999}]}]$$);
select pg_temp.ok((select stock_g from filaments_v where id=(select id from branco)) = 950, 'impressão terminada não muda de novo');

-- consumo de impressão não se edita pela tela de filamentos
select pg_temp.fails($$delete from filament_moves where print_line_id is not null$$, 'consumo de impressão protegido');

-- com impressoras ligadas, pedido não baixa
insert into products (name, price) values ('Peça Impressora', 10);
insert into product_filaments select id, (select id from amarelo), 15 from products where name='Peça Impressora';
insert into customers (name) values ('Cliente Impressora');
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Cliente Impressora'),
  'items', jsonb_build_array(jsonb_build_object('product_id', (select id from products where name='Peça Impressora'), 'name', 'Peça', 'quantity', 2, 'unit_price', 10))));
update orders set status='em_producao' where customer_id=(select id from customers where name='Cliente Impressora');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 940, 'pedido não baixa com impressoras ligadas');

-- voltar para pedidos desfaz as baixas das impressões
select set_stock_source('pedidos');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 1000, 'desligar impressoras devolve as baixas delas');
select set_stock_source('impressoras');
select pg_temp.ok((select stock_g from filaments_v where id=(select id from amarelo)) = 940, 'religar reaplica');

reset role;
set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from print_jobs) = 0 and (select count(*) from printer_settings) = 0, 'não-admin não vê impressões nem token');
select pg_temp.fails($$select ingest_print_jobs('[]')$$, 'não-admin não envia impressões');
reset role;
set role anon;
select pg_temp.fails($$select bambu_token from printer_settings$$, 'visitante não lê o token da Bambu');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
