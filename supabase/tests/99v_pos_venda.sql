-- Pós-venda e depoimentos (roda depois de 99q: usa o wa_http_post simulado)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;
update _wa_mode set fail = false;
update wa_conversations set mode = 'humano';
update whatsapp_settings set access_token = 'EAAx', phone_number_id = '123', bot_enabled = true, notify_customers = false,
  followup_start_hour = 0, followup_end_hour = 24, templates = '{}';
create or replace function pg_temp.ped(n int, nome text, fone text) returns uuid language plpgsql as $$
declare c uuid; o uuid;
begin
  insert into customers (name, whatsapp) values (nome, fone) returning id into c;
  insert into orders (number, customer_id) values (n, c) returning id into o;
  insert into order_items (order_id, name, quantity, unit_price) values (o, 'Papai Noel', 1, 20);
  return o;
end $$;
create or replace function pg_temp.entrega(o uuid, st text, h int) returns void language sql as $$
  update orders set delivery_status = st where id = o;
  update order_events set created_at = now() - make_interval(hours => h) where order_id = o and kind = 'entrega' and to_value = st; $$;
create temp table t as select pg_temp.ped(9501, 'Ana Lima', '31990000001') a, pg_temp.ped(9502, 'Bia', '31990000002') b, pg_temp.ped(9503, 'Caio', '31990000003') c;
create or replace function pg_temp.o(k text) returns uuid language plpgsql as $$ declare r uuid; begin execute format('select %I from t', k) into r; return r; end $$;

select pg_temp.entrega(pg_temp.o('a'), 'entregue', 25);
select pg_temp.ok(pos_venda_run() is null, 'desligado: nada sai');
update whatsapp_settings set pos_venda_enabled = true;
select pg_temp.ok((select pos_venda_since is not null from whatsapp_settings), 'ligar marca a data');
update whatsapp_settings set templates = '{"pos_venda":"APPROVED"}';
select pg_temp.ok(pos_venda_run() is null, 'entrega anterior a ligar não recebe');
update whatsapp_settings set pos_venda_since = now() - interval '20 days', templates = '{"pos_venda":"PENDING"}';
select pg_temp.ok(pos_venda_run() is null and not exists (select 1 from wa_notifications where kind = 'pos_venda'), 'modelo em análise: espera sem falhar');
update whatsapp_settings set templates = '{"pos_venda":"APPROVED"}';
select pg_temp.entrega(pg_temp.o('b'), 'entregue', 23);
select pg_temp.ok(pos_venda_run() = pg_temp.o('a') and pos_venda_run() is null, 'sai 24h depois da entrega, uma vez só');
select pg_temp.ok((select body->'template'->>'name' = 'pos_venda' and body->'template'->'components'->0->'parameters'->1->>'text' = '9501'
  from _wa_calls order by ctid desc limit 1), 'fora da janela vai como modelo');
select pg_temp.ok((select status = 'enviada' and via = 'modelo' and body like 'Olá, Ana!%nº 9501%' from wa_notifications where order_id = pg_temp.o('a') and kind = 'pos_venda')
  and exists (select 1 from reviews where order_id = pg_temp.o('a')), 'registra o envio e cria o link');
update whatsapp_settings set pos_venda_audience = 'anuncio';
select pg_temp.entrega(pg_temp.o('b'), 'pendente', 0);
delete from order_events where order_id = pg_temp.o('b');
select pg_temp.entrega(pg_temp.o('b'), 'entregue', 25);
select pg_temp.ok(pos_venda_run() is null, 'só anúncio: cliente sem anúncio não recebe');
insert into wa_conversations (wa_id, source, mode, stage, last_customer_at) values ('553190000002', 'anuncio', 'humano', 'concluido', now() - interval '9 days');
select pg_temp.ok(pos_venda_run() = pg_temp.o('b'), 'só anúncio: cliente de anúncio recebe, mesmo com o telefone sem o 9');
select pg_temp.ok((select mode = 'robo' and last_preview like 'Pós-venda:%' from wa_conversations where wa_id = '553190000002'), 'conversa antiga volta para o robô');
update whatsapp_settings set pos_venda_audience = 'todos';
-- segundo pedido do mesmo cliente
insert into orders (id, number, customer_id) select 'dd000000-0000-0000-0000-000000009504', 9504, customer_id from orders where id = pg_temp.o('a');
select pg_temp.entrega('dd000000-0000-0000-0000-000000009504', 'entregue', 30);
select pg_temp.ok(pos_venda_run() is null, 'mesmo cliente não recebe duas perguntas no mês');
-- a caminho há muitos dias
select pg_temp.entrega(pg_temp.o('c'), 'a_caminho', 24 * 11);
select pg_temp.ok(pos_venda_run() is null, 'a caminho há 11 dias: espera');
update order_events set created_at = now() - interval '12 days 1 hour' where order_id = pg_temp.o('c');
select pg_temp.ok(pos_venda_run() = pg_temp.o('c'), 'a caminho há 12 dias: pergunta se recebeu');

-- resposta do cliente
create or replace function pg_temp.job(wa text) returns uuid language plpgsql as $$
declare c uuid; m uuid; j uuid;
begin
  insert into wa_conversations (wa_id) values (wa) on conflict (wa_id) do nothing;
  update wa_conversations set last_customer_at = now(), stage = 'novo' where wa_id = wa returning id into c;
  insert into wa_messages (conversation_id, direction, author, body) values (c, 'in', 'cliente', 'x') returning id into m;
  insert into wa_bot_jobs (conversation_id, message_id) values (c, m) returning id into j;
  return j;
end $$;
create temp table jj as select pg_temp.job('553190000003') c, pg_temp.job('553190000002') b, pg_temp.job('5531900009999') x;
grant select on jj, t to anon, authenticated;
set role anon;
select pg_temp.ok((select wa_bot_pos_venda(x) from jj) is null, 'conversa sem pós-venda: nada muda');
select pg_temp.ok((select (wa_bot_pos_venda(c)->>'pedido')::int = 9503 and wa_bot_pos_venda(c)->>'link' like 'https://reis3d.com.br/depoimento/%' from jj), 'robô sabe o pedido e o link');
select wa_bot_pos_venda_resposta(c, 'nao_recebeu') from jj;
select wa_bot_pos_venda_resposta(b, 'recebido') from jj;
select pg_temp.fails('select * from reviews', 'visitante não lê a tabela');
select pg_temp.fails('select pos_venda_run()', 'visitante não dispara envio');
select pg_temp.fails('select pos_venda_send(gen_random_uuid())', 'visitante não envia');
select pg_temp.fails('select pos_venda_enviar(gen_random_uuid())', 'visitante não envia pelo Gestor');
reset role;
select pg_temp.ok((select stage = 'concluido' from wa_conversations where wa_id = '553190000002'), 'recebido: conversa concluída');
select pg_temp.ok((select delivery_status = 'a_caminho' from orders where id = pg_temp.o('c')) and pos_venda_run() is null, 'não recebeu: continua a caminho');
update reviews set answered_at = now() - interval '3 days' where order_id = pg_temp.o('c');
update wa_notifications set sent_at = now() - interval '4 days' where order_id = pg_temp.o('c');
select pg_temp.entrega(pg_temp.o('c'), 'entregue', 25);
select pg_temp.ok(pos_venda_run() = pg_temp.o('c') and pos_venda_run() is null, 'depois da entrega pergunta de novo, uma vez');
select pg_temp.ok((select body->>'type' = 'interactive' and jsonb_array_length(body->'interactive'->'action'->'buttons') = 3 from _wa_calls order by ctid desc limit 1), 'na janela de 24h vai com botões, sem modelo');

-- follow-up não atropela o pós-venda
update wa_followup_steps set enabled = true, enabled_since = now() - interval '9 days';
insert into wa_messages (conversation_id, direction, author, body, status, created_at) select id, 'out', 'robo', 'Que bom!', 'enviada', now() - interval '2 hours' from wa_conversations where wa_id = '553190000003';
update wa_messages set created_at = now() - interval '3 hours' where body = 'x' or body like 'Olá, Caio%';
update wa_conversations set mode = 'humano' where wa_id not in ('553190000003');
select pg_temp.ok(wa_followup_run() is null, 'sem follow-up de venda para quem respondeu o pós-venda');
update wa_notifications set sent_at = now() - interval '8 days' where kind = 'pos_venda';
update orders set created_at = now() - interval '20 days' where id = pg_temp.o('c');
select pg_temp.ok(wa_followup_run() is not null, 'depois de 7 dias o follow-up volta ao normal');

-- depoimento
create temp table k as select token from reviews where order_id = pg_temp.o('a');
grant select on k to anon, authenticated;
set role anon;
select pg_temp.ok((select loja_depoimento(token)->>'nome' = 'Ana' and not (loja_depoimento(token)->>'enviado')::boolean from k), 'link abre com o primeiro nome');
select pg_temp.ok(not (loja_depoimento(gen_random_uuid())->>'ok')::boolean, 'link inválido');
select pg_temp.ok((select depoimento_aceita_foto(token || '/' || gen_random_uuid() || '.jpg') from k) and not depoimento_aceita_foto(gen_random_uuid() || '/' || gen_random_uuid() || '.jpg'), 'foto só com link válido');
select pg_temp.ok((select loja_depoimento_enviar(token, 6, 'x', 'Ana', null, true)->>'error' like '%estrelas%' from k), 'nota de 1 a 5');
select pg_temp.ok((select loja_depoimento_enviar(token, 5, 'x', 'Ana', token || '/nada.jpg', true)->>'error' like 'A foto%' from k), 'foto que não chegou');
select pg_temp.ok((select (loja_depoimento_enviar(token, 5, ' Amei! ', 'Ana', null, true)->>'ok')::boolean from k), 'envia o depoimento');
select pg_temp.ok((select not (loja_depoimento_enviar(token, 1, 'y', 'Ana', null, true)->>'ok')::boolean and not depoimento_aceita_foto(token || '/' || gen_random_uuid() || '.jpg') from k), 'só uma vez, e a foto também fecha');
select pg_temp.ok(loja_depoimentos() = '[]', 'pendente não aparece');
reset role;
select pg_temp.fails($$update reviews set status = 'aprovado' where order_id = pg_temp.o('b')$$, 'não aprova o que não foi enviado');
update reviews set status = 'aprovado' where order_id = pg_temp.o('a');
select pg_temp.ok(loja_depoimentos() = '[]', 'com 1 aprovado a seção ainda não aparece');
update reviews set rating = 4, display_name = 'B', submitted_at = now(), status = 'pendente' where order_id in (pg_temp.o('b'), pg_temp.o('c'));
select pg_temp.fails($$update reviews set status = 'aprovado' where order_id = pg_temp.o('b')$$, 'sem autorização não publica');
update reviews set allow_publish = true, status = 'aprovado' where order_id in (pg_temp.o('b'), pg_temp.o('c'));
insert into products (id, name, slug, price, published) values ('ee000000-0000-0000-0000-000000000001', 'Peça do depoimento', 'peca-dep', 20, true);
update order_items set product_id = 'ee000000-0000-0000-0000-000000000001' where order_id = pg_temp.o('a');
set role anon;
select pg_temp.ok(jsonb_array_length(loja_depoimentos()) = 3 and loja_depoimentos()::text not like '%order%' and loja_depoimentos()::text not like '%token%', '3 aprovados: aparece, sem dados internos');
select pg_temp.ok(jsonb_array_length(loja_depoimentos('ee000000-0000-0000-0000-000000000001')) = 1
  and loja_depoimentos('ee000000-0000-0000-0000-000000000001')->0->>'slug' = 'peca-dep', 'página do produto: só quem comprou aquele produto');
reset role;
update _wa_mode set fail = true;
select pg_temp.ok(pos_venda_send('dd000000-0000-0000-0000-000000009504') = 'recusado', 'falha devolve o motivo');
select pg_temp.ok((select status = 'falhou' and error = 'recusado' from wa_notifications where order_id = 'dd000000-0000-0000-0000-000000009504' and kind = 'pos_venda'), 'falha fica registrada');
select pg_temp.ok(pos_venda_run() is null, 'falha não é repetida sozinha');
update _wa_mode set fail = false;
\echo TODOS_OS_TESTES_PASSARAM
