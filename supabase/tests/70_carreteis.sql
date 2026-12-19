-- Testes de carretéis fechados x aberto. Executar após a migração (local).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
insert into filaments (brand, material, color) values ('Masterprint', 'PETG', 'Branco');
create temp table b as select id from filaments where color='Branco' and brand='Masterprint';
create temp view v as select * from filaments_v where id = (select id from b);

-- tinha 1 fechado; agora informa também 900 g de um aberto
select set_filament_count((select id from b), 1, 0);
select pg_temp.ok((select sealed from v) = 1 and (select open_g from v) = 0, '1 fechado, 0 aberto');
select set_filament_count((select id from b), 1, 900);
select pg_temp.ok((select stock_g from v) = 1900 and (select sealed from v) = 1 and (select open_g from v) = 900, '1 fechado + 900 g aberto');

-- compra de 2 carretéis entra como fechados
select register_filament_purchase((select id from b), 2000, null, null, current_date, false);
select pg_temp.ok((select sealed from v) = 3 and (select open_g from v) = 900, 'compra soma 2 fechados');

-- consumo sai do aberto; quando o aberto acaba, abre um fechado sozinho
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -850 from b;
select pg_temp.ok((select sealed from v) = 3 and (select open_g from v) = 50, 'consumo sai do aberto');
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -100 from b;
select pg_temp.ok((select sealed from v) = 2 and (select open_g from v) = 950, 'aberto acabou: abriu um fechado');

-- conferência sem mudar o peso (abriu um carretel novo com o outro ainda no fim)
select set_filament_count((select id from b), 1, 1950);
select pg_temp.ok((select sealed from v) = 1 and (select open_g from v) = 1950 and (select stock_g from v) = 2950, 'abrir carretel sem mudar o total');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
