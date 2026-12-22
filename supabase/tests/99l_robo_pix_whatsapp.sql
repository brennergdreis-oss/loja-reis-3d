-- Robô do WhatsApp manda PIX copia e cola do Mercado Pago (roda depois de 99i: usa o mp_http simulado)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;

create or replace function public.mp_http_idem(p_url text, p_token text, p_body text, p_key text, out status integer, out content text)
language plpgsql security definer set search_path = public as $$
begin
  insert into public._mp_calls values ('POST', p_url, p_key, p_body::jsonb);
  status := 201;
  content := jsonb_build_object('id', 9001 + (select count(*) from public._mp_calls where url like '%/v1/payments'),
    'status', 'pending', 'point_of_interaction', jsonb_build_object('transaction_data',
      jsonb_build_object('qr_code', '00020126PIX' || (p_body::jsonb->>'transaction_amount'))))::text;
end $$;
revoke execute on function public.mp_http_idem(text, text, text, text) from public, anon, authenticated;

insert into public.wa_conversations (id, wa_id, profile_name) values ('dddddddd-0000-0000-0000-0000000000f1', '5531944443333', 'Davi');
insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('dddddddd-0000-0000-0000-0000000000f2', 'dddddddd-0000-0000-0000-0000000000f1', 'in', 'cliente', 'quero');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('eeeeeeee-0000-0000-0000-0000000000f1', 'dddddddd-0000-0000-0000-0000000000f1', 'dddddddd-0000-0000-0000-0000000000f2');

set role anon; select set_config('request.jwt.claim.sub','', false);
reset role;
do $$ begin
  begin
    set local role anon;
    perform public.mp_create_pix(gen_random_uuid());
    raise exception 'FALHOU: visitante chamou mp_create_pix';
  exception when insufficient_privilege then raise notice 'ok - visitante não cria PIX direto';
  end;
end $$;

update public.payment_settings set mp_enabled = true;
delete from public._mp_calls;
set role anon; select set_config('request.jwt.claim.sub','', false);
create temp table r1 as select wa_bot_order_pix('eeeeeeee-0000-0000-0000-0000000000f1', '{"nome_completo":"Davi Souza Lima","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":2,"escolha":"","observacao":""}],"corrigir_pedido":0}') r;
reset role;
select pg_temp.ok((select (r->>'ok')::boolean and r->>'_pix_codigo' like '00020126PIX%' and r->>'pix_copia_e_cola' like 'enviado%'
  and not (r ? 'pagina_do_pedido') and r->>'link_pagamento' like 'https://%' from r1), 'pedido do robô ganha PIX copia e cola e link do cartão');
select (r->>'pedido')::int as n from r1 \gset
select pg_temp.ok((select body->>'payment_method_id' = 'pix' and body->>'external_reference' = o.id::text
    and (body->>'transaction_amount')::numeric = order_total(o.id) and body->'payer'->>'email' = format('pedido%s@reis3d.com.br', o.number)
    and body->'payer'->>'first_name' = 'Davi' and body->'payer'->>'last_name' = 'Souza Lima'
    and body->>'notification_url' = 'https://reis3d.com.br/api/pagamento/mercadopago'
  from _mp_calls c, orders o where c.url like '%/v1/payments' and o.number = :n), 'PIX criado no Mercado Pago com o valor e a referência do pedido');
select pg_temp.ok((select pix_code is not null and pix_amount = order_total(order_id) from site_orders s join orders o on o.id = s.order_id where o.number = :n),
  'código guardado no pedido');

-- Mesmo pedido de novo (sem mudar valor): reaproveita o código
set role anon; select set_config('request.jwt.claim.sub','', false);
reset role;
select pg_temp.ok((select mp_create_pix(o.id)->>'codigo' = s.pix_code from orders o join site_orders s on s.order_id = o.id where o.number = :n)
  and (select count(*) = 1 from _mp_calls where url like '%/v1/payments'), 'reaproveita o PIX do mesmo valor');

-- Correção: valor novo, PIX novo
set role anon; select set_config('request.jwt.claim.sub','', false);
create temp table r2 as select wa_bot_order_pix('eeeeeeee-0000-0000-0000-0000000000f1', format('{"nome_completo":"Davi Souza Lima","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":3,"escolha":"","observacao":""}],"corrigir_pedido":%s}', :n)::jsonb) r;
reset role;
select pg_temp.ok((select (r->>'corrigido')::boolean and r->>'_pix_codigo' <> (select r->>'_pix_codigo' from r1) from r2)
  and (select count(*) = 2 from _mp_calls where url like '%/v1/payments'), 'correção gera PIX novo com o valor novo');

-- Pagamento aprovado entra sozinho
insert into public._mp_pay select '9100', jsonb_build_object('id', 9100, 'status', 'approved', 'transaction_amount', order_total(o.id), 'currency_id', 'BRL',
  'payment_type_id', 'bank_transfer', 'payment_method_id', 'pix', 'external_reference', o.id::text) from orders o where o.number = :n;
set role anon; select set_config('request.jwt.claim.sub','', false);
select mp_webhook('9100');
reset role;
select pg_temp.ok((select order_paid(id) = order_total(id) from orders where number = :n), 'PIX aprovado registra o pagamento');
select pg_temp.ok(mp_create_pix(o.id) is null, 'pedido pago não gera outro PIX') from orders o where o.number = :n;

-- Mercado Pago desligado: sem PIX do Mercado Pago (o robô segue como antes)
update public.payment_settings set mp_enabled = false;
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'ok')::boolean and not (r ? '_pix_codigo'), 'sem Mercado Pago não há PIX copia e cola')
  from (select wa_bot_order_pix('eeeeeeee-0000-0000-0000-0000000000f1', '{"nome_completo":"Davi Souza","cep":"","endereco":"",
    "entrega":{"tipo":"retirada","descricao":"","valor":0},"itens":[{"nome":"Enfeite robô","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}') r) x;
reset role;
do $$ begin raise notice 'TODOS_OS_TESTES_PASSARAM'; end $$;
