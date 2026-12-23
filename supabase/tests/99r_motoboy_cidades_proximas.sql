-- Motoboy a combinar em Contagem, Betim e cidades próximas (roda depois de 99f e 99m: "Frete enfeite", R$ 14,90)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.moto(cep text, n int) returns jsonb language sql as $$
  select o from jsonb_array_elements(frete_cotar_nomes(cep, jsonb_build_array(jsonb_build_object('nome', 'Frete enfeite', 'quantidade', n)))->'options') o
   where o->>'id' like 'motoboy%' $$;
select pg_temp.ok((select m->>'id' = 'motoboy_a_combinar' and m->>'faltam_para_gratis' is null and m->>'name' not like '%Belo Horizonte%'
  from pg_temp.moto('32010-000', 1) m), 'Contagem abaixo de R$ 150: motoboy a combinar');
select pg_temp.ok(pg_temp.moto('32600100', 11)->>'id' = 'motoboy_a_combinar', 'Betim a partir de R$ 150: a combinar, não grátis');
select pg_temp.ok(pg_temp.moto('31510000', 11)->>'id' = 'motoboy' and pg_temp.moto('30640000', 11)->>'id' = 'motoboy', 'Venda Nova e Barreiro a partir de R$ 150: grátis');
select pg_temp.ok(pg_temp.moto('30130010', 1)->>'id' = 'motoboy_a_combinar', 'BH abaixo de R$ 150: a combinar, como antes');
select pg_temp.ok(pg_temp.moto('35500000', 11) is null, 'cidade distante: sem motoboy');
update shipping_settings set nearby_enabled = false;
select pg_temp.ok(pg_temp.moto('32010000', 1) is null, 'desligado no Gestor: Contagem fica sem motoboy');
update shipping_settings set nearby_enabled = true;
\echo TODOS_OS_TESTES_PASSARAM
