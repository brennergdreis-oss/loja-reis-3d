-- Testes da impressão registrada à mão (Kobra X). Executar após a migração (local).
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
insert into filaments (brand, material, color) values ('Multifila', 'PETG', 'Preto Kobra');
insert into filament_moves (filament_id, kind, grams) select id, 'ajuste', 1000 from filaments where color='Preto Kobra';
create temp table k as select id from filaments where color='Preto Kobra';
select set_stock_source('impressoras', now() - interval '1 hour');
select record_manual_print(jsonb_build_object('title', 'Vaso', 'status', 'concluida', 'lines', jsonb_build_array(jsonb_build_object('filament_id', (select id from k), 'grams', 166))));
select pg_temp.ok((select stock_g from filaments_v where id=(select id from k)) = 834, 'Kobra X: 166 g baixados');
select pg_temp.ok((select printer_name from print_jobs where source='manual') = 'Anycubic Kobra X', 'impressora padrão Kobra X');
select pg_temp.fails($$select record_manual_print('{"status":"concluida","lines":[{"grams":10}]}')$$, 'sem filamento é recusado');
select pg_temp.fails($$select record_manual_print('{"status":"x","lines":[]}')$$, 'status inválido é recusado');
delete from print_jobs where source='manual';
select pg_temp.ok((select stock_g from filaments_v where id=(select id from k)) = 1000, 'excluir a impressão devolve o filamento');
select set_stock_source('pedidos');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
