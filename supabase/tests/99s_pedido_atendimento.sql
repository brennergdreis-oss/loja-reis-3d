-- Pedido fechado pelo Brenner dentro do Atendimento (usa o mp_http simulado de 99h/99l)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.falha(q text, trecho text, msg text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm ilike '%' || trecho || '%' then raise notice 'ok - %', msg; return; end if;
    raise exception 'FALHOU: % (erro: %)', msg, sqlerrm;
  end;
  raise exception 'FALHOU: % (não deu erro)', msg;
end $$;

insert into public.wa_conversations (id, wa_id, profile_name) values ('dddddddd-0000-0000-0000-0000000000a5', '5521975550000', 'dudu');
insert into public.products (id, name, price) values ('ffffffff-0000-0000-0000-0000000000a5', 'Caneca atendimento', 110.90);
insert into public.product_parts (product_id, name) values ('ffffffff-0000-0000-0000-0000000000a5', 'Corpo');
update public.payment_settings set mp_enabled = true, last_error = null;
delete from public._mp_calls;

set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.falha($$select wa_close_order('dddddddd-0000-0000-0000-0000000000a5','{}')$$, 'permission denied', 'visitante não fecha pedido');
select pg_temp.falha($$select wa_order_charge(gen_random_uuid(),'pix')$$, 'permission denied', 'visitante não gera cobrança');
reset role;
set role authenticated; select set_config('request.jwt.claim.sub','99999999-9999-9999-9999-999999999999', false);
select pg_temp.falha($$select wa_close_order('dddddddd-0000-0000-0000-0000000000a5','{}')$$, 'Acesso negado', 'usuário comum não fecha pedido');

select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select pg_temp.falha($$select wa_close_order('dddddddd-0000-0000-0000-0000000000a5','{"nome":""}')$$, 'nome do cliente', 'exige o nome');
select pg_temp.falha($$select wa_close_order('dddddddd-0000-0000-0000-0000000000a5','{"nome":"Eduardo Lima","items":[]}')$$, 'pelo menos um item', 'exige item');
select pg_temp.ok((select customer_id is null from wa_conversations where id = 'dddddddd-0000-0000-0000-0000000000a5'), 'erro não deixa cliente pela metade');

create temp table a as select wa_close_order('dddddddd-0000-0000-0000-0000000000a5', '{"nome":"Eduardo Lima","endereco":"Rua A, 10, Centro, Rio de Janeiro/RJ · CEP 20000-000",
  "items":[{"product_id":"ffffffff-0000-0000-0000-0000000000a5","name":"Caneca atendimento","description":"Clube: Flamengo · Nome: Eduardo","quantity":1,"unit_price":110.90},
           {"product_id":"ffffffff-0000-0000-0000-0000000000a5","name":"Caneca atendimento","description":"Clube: Flamengo · Nome: Magro","quantity":1,"unit_price":110.90}],
  "discount":10,"shipping":17.08,"delivery_method":"entrega","delivery_info":"Loggi","notes":"Presente"}') r;
select r->>'order_id' as oid from a \gset
select pg_temp.ok((select (r->>'total')::numeric = 228.88 from a), 'total com desconto e frete');
select pg_temp.ok((select o.status = 'aguardando' and o.notes like 'Pedido fechado no Atendimento em %Presente' and c.name = 'Eduardo Lima' and c.whatsapp = '5521975550000' and c.address like 'Rua A%'
  from orders o join customers c on c.id = o.customer_id where o.id = :'oid'), 'pedido aguardando, cliente cadastrado');
select pg_temp.ok((select customer_id is not null and stage = 'aguardando_pagamento' and mode = 'humano' from wa_conversations where id = 'dddddddd-0000-0000-0000-0000000000a5'), 'conversa ligada ao cliente');
select pg_temp.ok((select sum(quantity) = 2 from order_parts where order_id = :'oid'), 'partes de produção criadas');

create temp table l1 as select wa_order_charge(:'oid', 'link') r;
select pg_temp.ok((select (r->>'ok')::boolean and r->>'link' like 'https://%' from l1), 'gera o link');
select wa_order_charge(:'oid', 'link');
reset role;
select pg_temp.ok((select count(*) = 1 from _mp_calls where url like '%preferences'), 'mesmo valor reaproveita o link');
select pg_temp.ok((select (body->'items'->0->>'unit_price')::numeric = 228.88 from _mp_calls where url like '%preferences'), 'link cobra o total com desconto');
set role authenticated;
update orders set shipping = 0 where id = :'oid';
select wa_order_charge(:'oid', 'link');
select pg_temp.ok((select wa_order_charge(:'oid', 'pix')->>'pix' = '00020126PIX211.80'), 'PIX copia e cola do valor atual');
reset role;
select pg_temp.ok((select count(*) = 2 from _mp_calls where url like '%preferences'), 'pedido alterado gera outro link');

-- segundo pedido na mesma conversa: mesmo cliente
set role authenticated;
select wa_close_order('dddddddd-0000-0000-0000-0000000000a5', '{"nome":"Eduardo Lima","items":[{"name":"Avulso","quantity":1,"unit_price":20}]}');
select pg_temp.ok((select count(*) = 1 from customers where whatsapp = '5521975550000') and (select count(*) = 2 from wa_manual_orders where conversation_id = 'dddddddd-0000-0000-0000-0000000000a5'),
  'segundo pedido não duplica o cliente');
select pg_temp.ok((select address like 'Rua A%' from customers where whatsapp = '5521975550000'), 'sem endereço novo, mantém o cadastrado');

-- com pagamento parcial, só o PIX do saldo; quitado, nada
insert into payments (order_id, amount, kind, method) values (:'oid', 100, 'parcial', 'pix');
select pg_temp.falha(format('select wa_order_charge(%L, ''link'')', :'oid'), 'já tem um pagamento', 'link não cobra de novo o que já foi pago');
select pg_temp.ok((select wa_order_charge(:'oid', 'pix')->>'pix' = '00020126PIX111.80'), 'PIX cobra só o saldo');
insert into payments (order_id, amount, kind, method) values (:'oid', 111.80, 'final', 'pix');
select pg_temp.falha(format('select wa_order_charge(%L, ''pix'')', :'oid'), 'já está pago', 'pedido pago não gera cobrança');
reset role;
update public.payment_settings set mp_enabled = false;
do $$ begin raise notice 'TODOS_OS_TESTES_PASSARAM'; end $$;
