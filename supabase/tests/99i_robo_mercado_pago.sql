-- Robô do WhatsApp manda o link do Mercado Pago (roda depois de 99g e 99h: usa o mp_http simulado)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;

insert into public.wa_conversations (id, wa_id, profile_name) values ('dddddddd-0000-0000-0000-000000000009', '5531966665555', 'Clara');
insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('dddddddd-0000-0000-0000-0000000000b9', 'dddddddd-0000-0000-0000-000000000009', 'in', 'cliente', 'quero');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('eeeeeeee-0000-0000-0000-000000000009', 'dddddddd-0000-0000-0000-000000000009', 'dddddddd-0000-0000-0000-0000000000b9');

-- Mercado Pago desligado: igual a antes
update public.payment_settings set mp_enabled = false;
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'ok')::boolean and not (r ? 'link_pagamento'), 'sem Mercado Pago o robô segue com o PIX')
  from (select wa_bot_order_pay('eeeeeeee-0000-0000-0000-000000000009', '{"nome_completo":"Clara Dias","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}') r) x;
reset role;

update public.payment_settings set mp_enabled = true;
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'ok')::boolean and r->>'link_pagamento' like 'https://%' and r->>'pagina_do_pedido' like 'https://reis3d.com.br/pedido/%',
  'com Mercado Pago o robô recebe o link e a página do pedido')
  from (select wa_bot_order_pay('eeeeeeee-0000-0000-0000-000000000009', '{"nome_completo":"Clara Dias","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":2,"escolha":"","observacao":""}],"corrigir_pedido":0}') r) x;
reset role;
select number as n from orders o join site_orders s on s.order_id = o.id where s.whatsapp = '5531966665555' \gset
select pg_temp.ok((select o.notes like '%Mercado Pago enviado pelo robô%' and s.mp_link is not null from orders o join site_orders s on s.order_id = o.id where o.number = :n),
  'pedido do robô marcado como Mercado Pago, com link');

-- Correção antes de pagar: link novo com o valor novo
delete from public._mp_calls;
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'ok')::boolean and (r->>'corrigido')::boolean and r->>'link_pagamento' like 'https://%', 'correção gera link novo')
  from (select wa_bot_order_pay('eeeeeeee-0000-0000-0000-000000000009', format('{"nome_completo":"Clara Dias","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":3,"escolha":"","observacao":""}],"corrigir_pedido":%s}', :n)::jsonb) r) x;
reset role;
select pg_temp.ok((select body->'items'->0->'quantity' = '3'::jsonb from _mp_calls where url like '%preferences' limit 1), 'link novo com a quantidade corrigida');

-- Aprovação pelo Mercado Pago registra o pagamento do pedido do robô
insert into public._mp_pay select '5551', jsonb_build_object('id', 5551, 'status', 'approved', 'transaction_amount', 44.70, 'currency_id', 'BRL',
  'payment_type_id', 'bank_transfer', 'payment_method_id', 'pix', 'external_reference', o.id::text) from orders o where o.number = :n;
set role anon; select set_config('request.jwt.claim.sub','', false);
select mp_webhook('5551');
reset role;
select pg_temp.ok((select order_paid(id) = 44.70 from orders where number = :n), 'pagamento do pedido do robô entra sozinho');
do $$ begin raise notice 'TODOS_OS_TESTES_PASSARAM'; end $$;
