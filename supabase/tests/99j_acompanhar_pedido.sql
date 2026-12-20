-- Acompanhar pedido na loja pelo número + telefone.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

select pg_temp.ok(phone_key('+55 (31) 97777-6543') = '3177776543', 'telefone com +55 e 9 vira DDD + 8 dígitos');
select pg_temp.ok(phone_key('31 7777-6543') = '3177776543', 'telefone sem o 9 dá a mesma chave');
select pg_temp.ok(phone_key('031977776543') = '3177776543', 'zero na frente é ignorado');

insert into public.customers (id, name, whatsapp) values ('abcd0000-0000-0000-0000-000000000001', 'Joana Prado Lima', '5531977776543');
insert into public.customers (id, name, phone) values ('abcd0000-0000-0000-0000-000000000002', 'Pedro', '77776543');
insert into public.orders (id, number, customer_id, delivery_method) values
  ('abcd1000-0000-0000-0000-000000000001', 9001, 'abcd0000-0000-0000-0000-000000000001', 'correios_sedex'),
  ('abcd1000-0000-0000-0000-000000000002', 9002, 'abcd0000-0000-0000-0000-000000000002', 'retira_local');
insert into public.order_items (order_id, name, quantity, unit_price) values
  ('abcd1000-0000-0000-0000-000000000001', 'Papai Noel', 2, 29.90);

set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.fails($$select tracking_code from orders$$, 'visitante não lê pedidos direto');
select pg_temp.fails($$select * from track_attempts$$, 'visitante não lê as tentativas');
select pg_temp.fails($$select order_tracking('abcd1000-0000-0000-0000-000000000001')$$, 'visitante não chama a função interna');
do $$ declare r jsonb; begin
  r := loja_acompanhar(9001, '(31) 97777-6543');
  perform pg_temp.ok((r->>'ok')::boolean and (r->>'etapa')::int = 1 and r->>'cliente' = 'Joana'
    and jsonb_array_length(r->'itens') = 1 and r->'rastreio' = 'null'::jsonb, 'número + telefone certos abrem o pedido (etapa recebido)');
  r := loja_acompanhar(9001, '31 99999-0000');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->'itens' is null, 'telefone errado não mostra nada');
  r := loja_acompanhar(9001, '97777-6543');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%DDD%', 'telefone sem DDD é recusado');
  r := loja_acompanhar(9999, '31977776543');
  perform pg_temp.ok(not (r->>'ok')::boolean, 'pedido que não existe dá a mesma resposta');
  r := loja_acompanhar(9002, '(21) 97777-6543');
  perform pg_temp.ok((r->>'ok')::boolean, 'cliente cadastrado sem DDD confere pelos 8 últimos dígitos');
end $$;
reset role;

-- Andamento: produção, pronto, rastreio, entregue
update public.orders set status = 'em_producao' where number = 9001;
select pg_temp.ok((loja_acompanhar(9001, '31977776543')->>'etapa')::int = 2
  and loja_acompanhar(9001, '31977776543')->'etapas'->>'producao' is not null, 'em produção aparece com a data');
update public.orders set status = 'concluido' where number = 9001;
select pg_temp.ok((loja_acompanhar(9001, '31977776543')->>'etapa')::int = 3, 'pronto');
update public.orders set tracking_code = 'AB123456789BR' where number = 9001;
select pg_temp.ok((loja_acompanhar(9001, '31977776543')->>'etapa')::int = 4
  and loja_acompanhar(9001, '31977776543')->'rastreio'->>'link' = 'https://www.melhorrastreio.com.br/rastreio/AB123456789BR',
  'com código de rastreio: saiu para entrega e link do Melhor Rastreio');
update public.orders set tracking_url = 'https://exemplo.com/r/1' where number = 9001;
select pg_temp.ok(loja_acompanhar(9001, '31977776543')->'rastreio'->>'link' = 'https://exemplo.com/r/1', 'link próprio do rastreio vale');
select pg_temp.fails($$update orders set tracking_url = 'javascript:alert(1)' where number = 9001$$, 'link de rastreio precisa ser https');
update public.orders set delivery_status = 'entregue' where number = 9001;
select pg_temp.ok((loja_acompanhar(9001, '31977776543')->>'etapa')::int = 5, 'entregue');

-- Trava depois de muitas tentativas erradas
set role anon;
do $$ declare i int; r jsonb; begin
  for i in 1..8 loop perform loja_acompanhar(9001, '3100000000' || i); end loop;
  r := loja_acompanhar(9001, '31977776543');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%Muitas tentativas%', '8 erros seguidos travam o pedido por 15 minutos');
end $$;
reset role;
delete from public.track_attempts;
