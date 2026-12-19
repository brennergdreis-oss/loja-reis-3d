-- Testes do programa do PC da Kobra X. Executar após a migração (local).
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
insert into filaments (brand, material, color) values ('3D Lab', 'PLA', 'Azul K'), ('3D Lab', 'PLA', 'Branco K');
insert into filament_moves (filament_id, kind, grams) select id, 'ajuste', 1000 from filaments where color like '% K';
select set_stock_source('impressoras', now() - interval '1 day');
create temp table chave as select new_slicer_key() as k;
grant select on chave to anon;
select pg_temp.ok(length((select k from chave)) = 64, 'chave de 64 caracteres');
reset role;

-- programa do PC (sem login)
set role anon;
select pg_temp.fails($$select submit_slicer_jobs('errada', '[]')$$, 'chave errada recusada');
select pg_temp.ok(submit_slicer_jobs((select k from chave), jsonb_build_array(
  jsonb_build_object('file', '1219-0025-Vaso_plate(05)_PLA.gcode.3mf', 'title', 'Vaso', 'started_at', now() - interval '9 hours', 'ended_at', now() - interval '1 hour',
    'planned_g', 169.31, 'cost_seconds', 29068, 'lines', jsonb_build_array(
      jsonb_build_object('slot', 1, 'material', 'PLA', 'color_hex', '007fff', 'grams', 22.71),
      jsonb_build_object('slot', 15, 'material', 'PLA', 'color_hex', 'FFFFFF', 'grams', 146.60))),
  jsonb_build_object('file', '1219-0030-Vaso_plate(05)_PLA.gcode.3mf', 'title', 'Vaso', 'started_at', now() - interval '9 hours' + interval '5 minutes',
    'planned_g', 169.31, 'lines', jsonb_build_array(jsonb_build_object('slot', 1, 'material', 'PLA', 'color_hex', '007FFF', 'grams', 169.31))))) = 2, 'programa envia 2 envios');
select pg_temp.ok(submit_slicer_jobs((select k from chave), '[{"file":"1219-0025-Vaso_plate(05)_PLA.gcode.3mf","title":"Vaso"}]') = 0, 'reenvio do mesmo arquivo é ignorado');
select pg_temp.fails($$select count(*) from print_jobs$$, 'programa não lê as impressões');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select pg_temp.ok((select possible_duplicate from print_jobs where file_name like '1219-0030%'), 'segundo envio igual marcado como possível repetição');
select pg_temp.ok((select stock_g from filaments_v where color='Azul K') = 1000, 'a confirmar não baixa');
-- ligar as cores e confirmar
select set_print_line_filament((select id from print_job_lines where job_id like 'fatiador:1219-0025%' and slot=1), (select id from filaments where color='Azul K'));
select set_print_line_filament((select id from print_job_lines where job_id like 'fatiador:1219-0025%' and slot=15), (select id from filaments where color='Branco K'));
select pg_temp.ok((select stock_g from filaments_v where color='Azul K') = 1000, 'ligar cor de envio a confirmar ainda não baixa');
select confirm_slicer_job('fatiador:1219-0025-Vaso_plate(05)_PLA.gcode.3mf', 'falhou', 50);
select pg_temp.ok((select stock_g from filaments_v where color='Azul K') = 988.64 and (select stock_g from filaments_v where color='Branco K') = 926.70, 'falha em 50%: baixa metade de cada cor');
select confirm_slicer_job('fatiador:1219-0030-Vaso_plate(05)_PLA.gcode.3mf', 'nao_impressa');
select pg_temp.ok(not exists (select 1 from print_jobs where file_name like '1219-0030%'), 'não impressa é apagada');
select pg_temp.fails($$select confirm_slicer_job('fatiador:1219-0025-Vaso_plate(05)_PLA.gcode.3mf', 'concluida')$$, 'não confirma duas vezes');
select set_stock_source('pedidos');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
