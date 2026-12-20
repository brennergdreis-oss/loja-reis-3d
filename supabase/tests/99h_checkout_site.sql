-- Compra fechada no site com link do Mercado Pago (chamadas HTTP simuladas).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

-- Mercado Pago simulado: guarda as chamadas e responde conforme a URL.
create table public._mp_calls (method text, url text, token text, body jsonb);
create table public._mp_pay (id text primary key, body jsonb);
grant all on public._mp_calls, public._mp_pay to anon, authenticated;
create or replace function public.mp_http(p_method text, p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public as $$
declare v_id text; v_ref text;
begin
  insert into public._mp_calls values (p_method, p_url, p_token, p_body::jsonb);
  if p_url like '%/checkout/preferences' then
    status := 201; content := '{"id":"pref-1","init_point":"https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1","sandbox_init_point":"https://sandbox.mercadopago.com.br/x"}';
  elsif p_url like '%/v1/payments/search%' then
    v_ref := substring(p_url from 'external_reference=([0-9a-f-]+)');
    status := 200;
    content := jsonb_build_object('results', coalesce((select jsonb_agg(body) from public._mp_pay where body->>'external_reference' = v_ref), '[]'::jsonb))::text;
  elsif p_url like '%/v1/payments/%' then
    v_id := substring(p_url from '/v1/payments/(\d+)$');
    select 200, body::text into status, content from public._mp_pay where id = v_id;
    if status is null then status := 404; content := '{"message":"not found"}'; end if;
  elsif p_url like '%/users/me' then
    status := case when p_token = 'APP_USR-ok' then 200 else 401 end; content := '{"nickname":"REIS3D","email":"loja@exemplo.com"}';
  end if;
end $$;
revoke execute on function public.mp_http(text, text, text, text) from public, anon, authenticated;

insert into public.products (id, name, price, option_label, option_values, note_label)
  values ('ffffffff-0000-0000-0000-000000000001', 'Caneca site', 59.90, 'Clube', array['Cruzeiro','Atlético-MG'], 'Nome na caneca');
insert into public.products (id, name, price, ship_weight_g) values ('ffffffff-0000-0000-0000-000000000002', 'Enfeite site', 14.90, 100);
insert into public.products (id, name, price, published) values ('ffffffff-0000-0000-0000-000000000003', 'Fora da loja', 9.90, false);

-- Sem Mercado Pago e com PIX direto (chave já vem cadastrada): só o PIX aparece
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((loja_checkout_status()->>'enabled')::boolean and (loja_checkout_status()->>'pix')::boolean
  and not (loja_checkout_status()->>'mercadopago')::boolean, 'sem token do Mercado Pago só o PIX direto aparece');
select pg_temp.fails($$select * from payment_settings$$, 'visitante não lê o token do Mercado Pago');
select pg_temp.fails($$select * from site_orders$$, 'visitante não lista pedidos do site');
select pg_temp.fails($$select mp_http('GET','https://x','y',null)$$, 'visitante não chama o Mercado Pago direto');
select pg_temp.fails($$select mp_apply_payment('{}')$$, 'visitante não aplica pagamento direto');
select pg_temp.fails($$select mp_testar()$$, 'visitante não testa o token');
do $$ declare r jsonb; begin
  r := loja_checkout('{"nome":"Maria Souza","whatsapp":"(31) 99999-1111","pagamento":"mercadopago","entrega":"retirada",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%forma de pagamento%', 'Mercado Pago desligado é recusado');
end $$;
reset role;

-- Liga o Mercado Pago
update public.payment_settings set mp_enabled = true, mp_access_token = 'APP_USR-ok';

set role anon; select set_config('request.jwt.claim.sub','', false);
do $$ declare r jsonb; v_ord uuid; v_tok uuid; b jsonb; begin
  -- erros de dados
  r := loja_checkout('{"nome":"Ma","whatsapp":"123","email":"x@","pagamento":"mercadopago","entrega":"retirada",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000001","qty":1,"option":"Flamengo"},{"product_id":"ffffffff-0000-0000-0000-000000000003","qty":1}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%nome completo%' and r->>'error' like '%WhatsApp%'
    and r->>'error' like '%e-mail%' and r->>'error' like '%escolha de clube%' and r->>'error' like '%saiu da loja%', 'dados, escolha e produto fora da loja são conferidos');

  -- opção de frete que não existe para esse CEP
  r := loja_checkout('{"nome":"Maria Souza","whatsapp":"31999991111","pagamento":"mercadopago","entrega":"999",
    "cep":"01310100","rua":"Av. Paulista","numero":"1000","bairro":"Bela Vista","cidade":"São Paulo","uf":"SP",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and (r->>'frete_mudou')::boolean, 'opção de frete inválida é recusada');

  -- endereço incompleto
  r := loja_checkout('{"nome":"Maria Souza","whatsapp":"31999991111","pagamento":"mercadopago","entrega":"1",
    "cep":"01310100","rua":"","numero":"","bairro":"Bela Vista","cidade":"São Paulo","uf":"SP",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%rua%número%', 'endereço incompleto é recusado');

  -- pedido certo: PAC (21,90 + 1,50 de taxa) recalculado no banco, preço do banco (o navegador manda 1,00)
  r := loja_checkout('{"nome":"Maria Souza","whatsapp":"(31) 99999-1111","email":"Maria@Exemplo.com","pagamento":"mercadopago","entrega":"1",
    "cep":"01310-100","rua":"Av. Paulista","numero":"1000","complemento":"ap 5","bairro":"Bela Vista","cidade":"São Paulo","uf":"sp",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000001","qty":2,"option":"Cruzeiro","note":"Ana","price":1},
             {"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}');
  perform pg_temp.ok((r->>'ok')::boolean and (r->>'total')::numeric = 59.90*2 + 14.90 + 23.40
    and r->>'link' like 'https://www.mercadopago.com.br/%', 'pedido criado com preço e frete do banco e link do Mercado Pago');
  v_tok := (r->>'token')::uuid;
  select body into b from public._mp_calls where url like '%/checkout/preferences';
  perform pg_temp.ok(jsonb_array_length(b->'items') = 3 and b->'items'->2->>'id' = 'frete' and (b->'items'->2->>'unit_price')::numeric = 23.40
    and b->'items'->0->'quantity' = '2'::jsonb and b->'items'->0->>'title' = 'Caneca site (Clube: Cruzeiro · Nome na caneca: Ana)' and b#>>'{payer,email}' = 'maria@exemplo.com'
    and b->>'notification_url' = 'https://reis3d.com.br/api/pagamento/mercadopago'
    and b#>>'{back_urls,success}' = 'https://reis3d.com.br/pedido/' || v_tok, 'link com itens, frete, e-mail, aviso e volta para a página do pedido');

  -- página do pedido: aguardando, sem pagamento
  r := loja_pedido(v_tok);
  perform pg_temp.ok((r->>'ok')::boolean and (r->>'saldo')::numeric = 158.10 and (r->>'pago')::numeric = 0 and r->>'link' like 'https://%'
    and r->>'entrega' like '%PAC%' and r->>'entrega' like '%CEP 01310-100%' and r->'pix' = 'null'::jsonb, 'página do pedido mostra saldo e link');
  perform pg_temp.ok(not (loja_pedido(gen_random_uuid())->>'ok')::boolean, 'token desconhecido não mostra pedido');
end $$;
reset role;

-- O cliente existe e o pedido ficou certo
select pg_temp.ok((select count(*) from customers where whatsapp = '5531999991111') = 1, 'cliente cadastrado com WhatsApp 55...');
select pg_temp.ok((select status = 'aguardando' and shipping = 23.40 and delivery_method = 'correios_sedex' from orders o join site_orders s on s.order_id = o.id
  where s.whatsapp = '5531999991111'), 'pedido Aguardando, com frete e Correios');

-- Aviso do Mercado Pago: pagamento recusado, depois aprovado (PIX), repetido, e de outro pedido
insert into public._mp_pay select '111', jsonb_build_object('id', 111, 'status', 'rejected', 'status_detail', 'cc_rejected_other_reason',
  'transaction_amount', 158.10, 'currency_id', 'BRL', 'payment_type_id', 'credit_card', 'payment_method_id', 'visa', 'external_reference', order_id::text)
  from site_orders where whatsapp = '5531999991111';
insert into public._mp_pay select '222', jsonb_build_object('id', 222, 'status', 'approved', 'status_detail', 'accredited',
  'transaction_amount', 158.10, 'currency_id', 'BRL', 'payment_type_id', 'bank_transfer', 'payment_method_id', 'pix',
  'date_approved', '2026-12-20T10:00:00.000-03:00', 'external_reference', order_id::text)
  from site_orders where whatsapp = '5531999991111';
insert into public._mp_pay values ('333', '{"id":333,"status":"approved","transaction_amount":50,"currency_id":"BRL","external_reference":"00000000-0000-0000-0000-000000000000"}');

set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((mp_webhook('abc')->>'ok')::boolean is false, 'aviso com id inválido é ignorado');
select pg_temp.ok(mp_webhook('111')->>'resultado' = 'rejected', 'pagamento recusado não registra nada');
select pg_temp.ok(mp_webhook('333')->>'resultado' = 'pedido_desconhecido', 'pagamento de outro pedido é ignorado');
select pg_temp.ok(mp_webhook('999')->>'resultado' = 'nao_encontrado', 'pagamento inexistente é ignorado');
select pg_temp.ok(mp_webhook('222')->>'resultado' = 'aprovado', 'pagamento aprovado é registrado');
select pg_temp.ok((mp_webhook('222')->>'ok')::boolean, 'aviso repetido não duplica');
reset role;
select pg_temp.ok((select count(*) = 1 and sum(amount) = 158.10 and min(method) = 'pix' and min(kind) = 'final' and min(paid_on) = '2026-12-20'
  from payments p join site_orders s on s.order_id = p.order_id where s.whatsapp = '5531999991111'), 'um pagamento PIX de 171,30 no pedido');
select pg_temp.ok((select count(*) = 1 from cash_entries c join payments p on p.id = c.payment_id join site_orders s on s.order_id = p.order_id
  where s.whatsapp = '5531999991111'), 'entrada no caixa');
select pg_temp.ok((select o.status = 'aguardando' from orders o join site_orders s on s.order_id = o.id where s.whatsapp = '5531999991111'),
  'status do pedido não muda sozinho');

select token as tok1 from site_orders where whatsapp = '5531999991111' order by created_at limit 1 \gset
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((r->>'saldo')::numeric = 0 and (r->>'pago')::numeric = 158.10 and r->'link' = 'null'::jsonb and r->>'mp_status' = 'approved', 'página mostra pago e some o link')
  from (select loja_pedido(:'tok1'::uuid) r) x;
reset role;

-- Estorno: avisa no pedido, não apaga
update public._mp_pay set body = jsonb_set(body, '{status}', '"refunded"') where id = '222';
set role anon; select set_config('request.jwt.claim.sub','', false);
select mp_webhook('222');
reset role;
select pg_temp.ok((select o.notes like '%como devolvido%' from orders o join site_orders s on s.order_id = o.id where s.whatsapp = '5531999991111')
  and (select count(*) = 1 from payments p join site_orders s on s.order_id = p.order_id where s.whatsapp = '5531999991111'), 'estorno vira aviso no pedido');

-- PIX direto: sem link, mostra a chave; pagamento aprovado chega pela página do pedido (consulta ao Mercado Pago)
set role anon; select set_config('request.jwt.claim.sub','', false);
do $$ declare r jsonb; begin
  r := loja_checkout('{"nome":"Maria Souza","whatsapp":"31999991111","pagamento":"pix","entrega":"retirada",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":3}]}');
  perform pg_temp.ok((r->>'ok')::boolean and r->'link' = 'null'::jsonb and (r->>'total')::numeric = 44.70, 'pedido com PIX direto e retirada sem endereço');
  r := loja_pedido((r->>'token')::uuid);
  perform pg_temp.ok(r#>>'{pix,key}' = '+5531987994651' and (r->>'saldo')::numeric = 44.70, 'página mostra a chave PIX da loja');
end $$;
reset role;
select pg_temp.ok((select count(*) from customers where whatsapp = '5531999991111') = 1, 'mesmo WhatsApp não duplica cliente');

-- Pagamento achado pela página (sem aviso)
set role anon; select set_config('request.jwt.claim.sub','', false);
select loja_checkout('{"nome":"José Lima","whatsapp":"31988887777","pagamento":"mercadopago","entrega":"retirada",
    "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}')->>'ok';
reset role;
select token as tok2 from site_orders where whatsapp = '5531988887777' \gset
insert into public._mp_pay select '444', jsonb_build_object('id', 444, 'status', 'approved', 'transaction_amount', 14.90, 'currency_id', 'BRL',
    'payment_type_id', 'credit_card', 'external_reference', order_id::text) from site_orders where whatsapp = '5531988887777';
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.ok((loja_pedido(:'tok2'::uuid)->>'saldo')::numeric = 0, 'pagamento aprovado é achado pela página do pedido');
reset role;
select pg_temp.ok((select method = 'cartao' from payments where notes like 'Mercado Pago nº 444%'), 'cartão registrado como cartão');

-- Limite por WhatsApp
set role anon; select set_config('request.jwt.claim.sub','', false);
do $$ declare r jsonb; i int; begin
  for i in 1..4 loop
    r := loja_checkout('{"nome":"Maria Souza","whatsapp":"31999991111","pagamento":"pix","entrega":"retirada",
      "itens":[{"product_id":"ffffffff-0000-0000-0000-000000000002","qty":1}]}');
  end loop;
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like 'Muitos pedidos%', 'no máximo 5 pedidos por WhatsApp em 24h');
end $$;
reset role;

-- Gestor: testar token
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select pg_temp.ok((mp_testar()->>'ok')::boolean, 'Gestor confere o token do Mercado Pago');
select pg_temp.ok((select mp_account from payment_settings) like 'REIS3D%', 'conta do Mercado Pago aparece no Gestor');
reset role;
select set_config('request.jwt.claim.sub','', false);
do $$ begin raise notice 'TODOS_OS_TESTES_PASSARAM'; end $$;
