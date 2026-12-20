-- Robô do WhatsApp lança o pedido no Gestor (wa_bot_order)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

insert into public.products (id, name, price, option_label, option_values, note_label)
  values ('cccccccc-0000-0000-0000-000000000001', 'Caneca robô', 59.90, 'Clube', array['Cruzeiro','Atlético-MG'], 'Nome na caneca');
insert into public.products (id, name, price) values ('cccccccc-0000-0000-0000-000000000002', 'Enfeite robô', 14.90);
insert into public.products (id, name, price, available) values ('cccccccc-0000-0000-0000-000000000003', 'Esgotado robô', 9.90, false);
insert into public.wa_conversations (id, wa_id, profile_name) values ('dddddddd-0000-0000-0000-000000000001', '5531977776666', 'Joãozinho');
insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('dddddddd-0000-0000-0000-0000000000a1', 'dddddddd-0000-0000-0000-000000000001', 'in', 'cliente', 'quero fechar');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('eeeeeeee-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-0000000000a1');

set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.fails($$select wa_bot_order(gen_random_uuid(), '{}')$$, 'sem job válido não cria pedido');

do $$ declare r jsonb; begin
  r := wa_bot_order('eeeeeeee-0000-0000-0000-000000000001', '{"nome_completo":"João da Silva","cep":"30140-000","endereco":"Rua A, 10, Centro, Belo Horizonte",
    "entrega":{"tipo":"frete","descricao":"Correios PAC, 9 dias","valor":21.9},
    "itens":[{"nome":"Caneca robô","quantidade":1,"escolha":"","observacao":"João"},{"nome":"Produto que não existe","quantidade":1,"escolha":"","observacao":""},
             {"nome":"Esgotado robô","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%clube de "Caneca robô" (opções: Cruzeiro, Atlético-MG)%'
    and r->>'error' like '%não está no catálogo%' and r->>'error' not like '%Esgotado%', 'escolha obrigatória e produto inexistente são recusados; sob encomenda não');
end $$;
reset role;
select pg_temp.ok((select count(*) = 0 from wa_bot_orders), 'pedido com erro não é gravado');

set role anon;
do $$ declare r jsonb; begin
  r := wa_bot_order('eeeeeeee-0000-0000-0000-000000000001', '{"nome_completo":"João da Silva","cep":"30140-000","endereco":"Rua A, 10, Centro, Belo Horizonte",
    "entrega":{"tipo":"frete","descricao":"Correios PAC, 9 dias","valor":21.9},
    "itens":[{"nome":"caneca ROBÔ ","quantidade":2,"escolha":"cruzeiro","observacao":"João"},{"nome":"Enfeite robô","quantidade":3,"escolha":"","observacao":""},{"nome":"Esgotado robô","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}');
  perform pg_temp.ok((r->>'ok')::boolean and (r->>'total_produtos')::numeric = 174.40 and (r->>'frete')::numeric = 21.90
    and (r->>'total_a_pagar')::numeric = 196.30 and (r->>'pedido')::int > 0, 'pedido criado com preço do banco e frete: ' || (r->>'total_a_pagar'));
end $$;
reset role;
select pg_temp.ok((select status = 'aguardando' and shipping = 21.90 and delivery_method = 'correios_sedex'
   and delivery_info like 'Correios PAC, 9 dias, R$ 21,90 · João da Silva · Rua A, 10%CEP 30140-000' and notes like '%PIX%conferir%' from orders where id in (select order_id from wa_bot_orders)),
  'pedido aguardando, entrega com endereço e aviso de PIX a conferir');
select pg_temp.ok((select count(*) = 0 from payments where order_id in (select order_id from wa_bot_orders)), 'nenhum pagamento lançado (nada vira Pago sozinho)');
select pg_temp.ok((select string_agg(name || '|' || coalesce(description,'') || '|' || quantity::int, ';' order by position) from order_items where order_id in (select order_id from wa_bot_orders))
  = 'Caneca robô|Clube: Cruzeiro · Nome na caneca: João|2;Enfeite robô||3;Esgotado robô||1', 'itens com escolha e observação na descrição; produto sob encomenda entra');
select pg_temp.ok((select c.name = 'João da Silva' and c.whatsapp = '5531977776666' and c.address like 'Rua A, 10%CEP 30140-000'
   and v.customer_id = c.id and v.stage = 'aguardando_pagamento'
   from wa_conversations v join customers c on c.id = v.customer_id where v.id = 'dddddddd-0000-0000-0000-000000000001'), 'cliente cadastrado e ligado à conversa, que vai para Aguardando pagamento');
select pg_temp.ok((select count(*) = 1 from wa_bot_orders), 'pedido marcado como vindo do robô');

-- correção antes do pagamento: mesmo pedido, itens trocados
select set_config('t.robo_num', number::text, false) from orders where id in (select order_id from wa_bot_orders);
set role anon;
do $$ declare r jsonb; n int := current_setting('t.robo_num')::int; begin
  r := wa_bot_order('eeeeeeee-0000-0000-0000-000000000001', jsonb_build_object('nome_completo','João da Silva','cep','','endereco','',
    'entrega', jsonb_build_object('tipo','retirada','descricao','','valor',0),
    'itens', jsonb_build_array(jsonb_build_object('nome','Enfeite robô','quantidade',1,'escolha','dourado','observacao','')), 'corrigir_pedido', n));
  perform pg_temp.ok((r->>'ok')::boolean and (r->>'corrigido')::boolean and (r->>'pedido')::int = n and (r->>'total_a_pagar')::numeric = 14.90, 'robô corrige o próprio pedido antes do pagamento');
end $$;
reset role;
select pg_temp.ok((select count(*) = 1 from wa_bot_orders) and (select delivery_method = 'retira_local' and shipping = 0 from orders where id in (select order_id from wa_bot_orders))
  and (select description = 'Observação: dourado' from order_items where order_id in (select order_id from wa_bot_orders)), 'correção não duplica pedido; escolha livre vira observação');

-- pedido com pagamento não pode ser mexido pelo robô
insert into payments (order_id, amount, kind, method) select order_id, 5, 'entrada', 'pix' from wa_bot_orders;
set role anon;
do $$ declare r jsonb; n int := current_setting('t.robo_num')::int; begin
  r := wa_bot_order('eeeeeeee-0000-0000-0000-000000000001', jsonb_build_object('nome_completo','João da Silva','cep','','endereco','',
    'entrega', jsonb_build_object('tipo','retirada','descricao','','valor',0),
    'itens', jsonb_build_array(jsonb_build_object('nome','Enfeite robô','quantidade',9,'escolha','','observacao','')), 'corrigir_pedido', n));
  perform pg_temp.ok(not (r->>'ok')::boolean, 'pedido com pagamento não é alterado pelo robô');
end $$;
reset role;

-- humano no comando: robô não registra
update wa_conversations set mode = 'humano' where id = 'dddddddd-0000-0000-0000-000000000001';
set role anon;
select pg_temp.ok(not (wa_bot_order('eeeeeeee-0000-0000-0000-000000000001', '{"nome_completo":"João da Silva","entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}')->>'ok')::boolean,
  'com o Brenner atendendo, o robô não registra pedido');
select pg_temp.fails($$select * from wa_bot_orders$$, 'visitante não lê a marca dos pedidos');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
