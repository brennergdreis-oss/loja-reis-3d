-- Motoboy em BH no robô: grátis a partir de R$ 150, abaixo disso "a combinar" (roda depois de 99f e 99l)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
update public.shipping_settings set enabled = true, me_token = 'tok-123', origin_cep = '30110000', local_free_min = 150;

set role anon; select set_config('request.jwt.claim.sub','', false);
create temp table q1 as select frete_cotar_nomes('30130-010', '[{"nome":"Frete enfeite","quantidade":1}]') r;
create temp table q2 as select frete_cotar_nomes('30130010', '[{"nome":"Frete enfeite","quantidade":11}]') r;
create temp table q3 as select frete_cotar_nomes('01310100', '[{"nome":"Frete enfeite","quantidade":1}]') r;
reset role;
select pg_temp.ok((select (r->>'ok')::boolean and r->'options'->0->>'id' = 'motoboy_a_combinar'
  and (r->'options'->0->>'a_combinar')::boolean and (r->'options'->0->>'faltam_para_gratis')::numeric = 135.10 from q1),
  'BH abaixo de R$ 150: motoboy a combinar, com quanto falta para o grátis');
select pg_temp.ok((select r->'options'->0->>'id' = 'motoboy' and (r->'options'->0->>'price')::numeric = 0
  and not exists (select 1 from jsonb_array_elements(r->'options') o where o->>'id' = 'motoboy_a_combinar') from q2),
  'BH a partir de R$ 150: motoboy grátis');
select pg_temp.ok((select not exists (select 1 from jsonb_array_elements(r->'options') o where o->>'id' like 'motoboy%') from q3),
  'fora de BH: sem motoboy');

-- Pedido com motoboy a combinar: marcado no Gestor, PIX só dos produtos
update public.payment_settings set mp_enabled = true;
insert into public.wa_conversations (id, wa_id, profile_name) values ('dddddddd-0000-0000-0000-0000000000e1', '5531933332222', 'Eva');
insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('dddddddd-0000-0000-0000-0000000000e2', 'dddddddd-0000-0000-0000-0000000000e1', 'in', 'cliente', 'quero');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('eeeeeeee-0000-0000-0000-0000000000e1', 'dddddddd-0000-0000-0000-0000000000e1', 'dddddddd-0000-0000-0000-0000000000e2');
set role anon; select set_config('request.jwt.claim.sub','', false);
create temp table r1 as select wa_bot_order_pix('eeeeeeee-0000-0000-0000-0000000000e1', '{"nome_completo":"Eva Lima","cep":"30130010","endereco":"Rua A, 1, Centro, Belo Horizonte",
    "entrega":{"tipo":"a_combinar","descricao":"Motoboy em BH (valor a combinar)","valor":0},"itens":[{"nome":"Frete enfeite","quantidade":1,"escolha":"","observacao":""}],"corrigir_pedido":0}') r;
reset role;
select (r->>'pedido')::int as n from r1 \gset
select pg_temp.ok((select (r->>'ok')::boolean and (r->>'pix_valor')::numeric = 14.90 from r1), 'PIX só com os produtos');
select pg_temp.ok((select notes like '%motoboy em BH: valor a combinar%' from orders where number = :n), 'pedido marcado motoboy a combinar');
set role anon; select set_config('request.jwt.claim.sub','', false);
select wa_bot_order_pix('eeeeeeee-0000-0000-0000-0000000000e1', format('{"nome_completo":"Eva Lima","cep":"30130010","endereco":"Rua A, 1, Centro, Belo Horizonte",
    "entrega":{"tipo":"a_combinar","descricao":"Motoboy em BH (valor a combinar)","valor":0},"itens":[{"nome":"Frete enfeite","quantidade":2,"escolha":"","observacao":""}],"corrigir_pedido":%s}', :n)::jsonb);
reset role;
select pg_temp.ok((select (length(notes) - length(replace(notes, 'valor a combinar com o cliente', ''))) / length('valor a combinar com o cliente') = 1 from orders where number = :n),
  'correção não repete a marca');

-- Site: mesma regra no carrinho e na finalização
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'ok')::boolean and r->'options'->0->>'id' = 'motoboy_a_combinar', 'site: BH abaixo de R$ 150 tem motoboy a combinar')
  from (select frete_cotar('30130010', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]') r) x;
select pg_temp.ok((r->>'ok')::boolean and r->'options'->0->>'id' = 'motoboy' and (r->'options'->0->>'free')::boolean, 'site: BH a partir de R$ 150 tem motoboy grátis')
  from (select frete_cotar('30130010', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":11}]') r) x;
create temp table c1 as select loja_checkout('{"nome":"Rui Alves","whatsapp":"31977776666","pagamento":"mercadopago","entrega":"motoboy_a_combinar",
    "cep":"30130010","rua":"Rua B","numero":"10","bairro":"Centro","cidade":"Belo Horizonte","uf":"MG",
    "itens":[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]}') r;
reset role;
select pg_temp.ok((select (r->>'ok')::boolean and (r->>'total')::numeric = 14.90 from c1), 'site: pedido com motoboy a combinar cobra só os produtos');
select pg_temp.ok((select delivery_info like '%motoboy a combinar%' and shipping = 0 from orders where number = (select (r->>'pedido')::int from c1)),
  'site: pedido mostra motoboy a combinar na entrega');
do $$ begin raise notice 'TODOS_OS_TESTES_PASSARAM'; end $$;
