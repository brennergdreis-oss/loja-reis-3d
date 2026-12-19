-- Testes do estoque de filamentos. Executar após a migração (local).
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
select pg_temp.ok(public.is_admin(), 'admin reconhecido');

insert into filaments (brand, material, color) values ('3D Lab', 'PLA', 'Vermelho'), ('Multifila', 'PLA Silk', 'Dourado');
select pg_temp.fails($$insert into filaments (brand, material, color) values ('3d lab', 'pla', 'vermelho ')$$, 'filamento duplicado bloqueado');
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 0 and (select low from filaments_v where color='Vermelho'), 'novo filamento começa zerado e pede compra');

-- Compra de 2 carretéis com despesa no caixa
select register_filament_purchase((select id from filaments where color='Vermelho'), 2000, 179.80);
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 2000, 'compra soma 2 kg');
select pg_temp.ok((select spools from filaments_v where color='Vermelho') = 2, '2 carretéis');
select pg_temp.ok((select count(*) from cash_entries where category='filamento' and direction='saida' and amount=179.80) = 1, 'despesa lançada no caixa');
select pg_temp.ok((select description from cash_entries where category='filamento') = 'Filamento 3D Lab PLA Vermelho (2 kg)', 'descrição da despesa');
select register_filament_purchase((select id from filaments where color='Dourado'), 1000, 99, null, current_date, false);
select pg_temp.ok((select count(*) from cash_entries where category='filamento') = 1, 'compra sem lançar no caixa');
select pg_temp.fails($$select register_filament_purchase((select id from filaments where color='Dourado'), 0)$$, 'compra sem quantidade bloqueada');
select pg_temp.fails($$insert into filament_moves (filament_id, kind, grams) select id, 'consumo', 10 from filaments where color='Dourado'$$, 'consumo positivo bloqueado');

-- Ficha do produto: 30 g vermelho + 5 g dourado por unidade
insert into products (name, price) values ('Papai Noel Filamento', 20);
insert into product_filaments (product_id, filament_id, grams)
  select p.id, f.id, case f.color when 'Vermelho' then 30 else 5 end from products p, filaments f where p.name='Papai Noel Filamento';

insert into customers (name) values ('Cliente Filamento');
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Cliente Filamento'),
  'items', jsonb_build_array(
    jsonb_build_object('product_id', (select id from products where name='Papai Noel Filamento'), 'name', 'Papai Noel', 'quantity', 3, 'unit_price', 20),
    jsonb_build_object('name', 'Peça avulsa', 'quantity', 1, 'unit_price', 10))));
create temp table o as select id from orders where customer_id = (select id from customers where name='Cliente Filamento');
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 2000, 'pedido aguardando não baixa estoque');

update orders set status = 'em_producao' where id = (select id from o);
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 1910, 'produção baixa 3 x 30 g');
select pg_temp.ok((select stock_g from filaments_v where color='Dourado') = 985, 'produção baixa 3 x 5 g');
select pg_temp.ok((select used_30d_g from filaments_v where color='Vermelho') = 90, 'consumo dos últimos 30 dias');

update orders set status = 'concluido' where id = (select id from o);
update orders set status = 'aguardando' where id = (select id from o);
update orders set status = 'em_producao' where id = (select id from o);
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 1910, 'mudar status de novo não baixa em dobro');

-- Ajuste manual de uma linha automática (ex.: falhou uma impressão)
update filament_moves set grams = -120 where order_id = (select id from o) and filament_id = (select id from filaments where color='Vermelho');
select pg_temp.ok(not (select auto from filament_moves where grams = -120), 'linha editada vira manual');
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 1880, 'ajuste manual muda o estoque');
select pg_temp.ok(consume_order_filaments((select id from o)) = 2, 'recalcular gera 2 linhas');
select pg_temp.ok((select stock_g from filaments_v where color='Vermelho') = 1910, 'recalcular volta para a ficha sem duplicar');
select pg_temp.ok((select stock_g from filaments_v where color='Dourado') = 985, 'recalcular mantém o dourado');

-- Alerta de compra
update filaments set min_g = 1950 where color='Vermelho';
select pg_temp.ok((select low from filaments_v where color='Vermelho'), 'abaixo do mínimo pede compra');
update filaments set active = false where color='Vermelho';
select pg_temp.ok(not (select low from filaments_v where color='Vermelho'), 'filamento arquivado não pede compra');

-- Excluir a compra remove a despesa do caixa
delete from filament_moves where kind='compra' and filament_id=(select id from filaments where color='Vermelho');
select pg_temp.ok((select count(*) from cash_entries where category='filamento') = 0, 'excluir compra remove despesa');

-- Excluir o pedido devolve o filamento
delete from orders where id = (select id from o);
select pg_temp.ok((select stock_g from filaments_v where color='Dourado') = 1000, 'excluir pedido devolve filamento');

-- não-admin não vê nada
reset role;
set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from filaments_v) = 0 and (select count(*) from filament_moves) = 0, 'não-admin não vê estoque');
select pg_temp.fails($$select register_filament_purchase(gen_random_uuid(), 1000)$$, 'não-admin não registra compra');
reset role;
set role anon;
select pg_temp.fails($$select count(*) from filaments$$, 'visitante não acessa filamentos');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
