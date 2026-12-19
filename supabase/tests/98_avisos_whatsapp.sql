-- Testes dos avisos automáticos pelo WhatsApp. Executar após a migração (local).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;
create or replace function pg_temp.sig(body text) returns text language sql as $$
  select 'sha256=' || encode(hmac(convert_to(body,'UTF8'), convert_to('segredo','UTF8'), 'sha256'), 'hex') $$;

select pg_temp.ok(wa_phone('(31) 98888-1234') = '5531988881234' and wa_phone('+55 31 2880-0363') = '553128800363' and wa_phone('123') is null, 'telefone no formato do WhatsApp');

set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
update whatsapp_settings set app_secret = 'segredo', access_token = 'EAAx', phone_number_id = '123';

-- Desligado: nada é enfileirado
insert into customers (name, whatsapp) values ('Joana Aviso da Silva', '(31) 98888-1234'), ('Sem Zap', null);
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Joana Aviso da Silva'),
  'delivery_method', 'retira_local', 'items', jsonb_build_array(jsonb_build_object('name', 'Rena', 'quantity', 2, 'unit_price', 15))));
create temp table o as select id from orders where customer_id = (select id from customers where name='Joana Aviso da Silva');
update orders set status = 'em_producao' where id = (select id from o);
select pg_temp.ok((select count(*) from wa_notifications) = 0, 'avisos desligados: nada na fila');
update orders set status = 'aguardando' where id = (select id from o);

-- Liga avisos ao cliente
update whatsapp_settings set notify_customers = true;
update orders set status = 'em_producao' where id = (select id from o);
select pg_temp.ok((select count(*) from wa_notifications where order_id = (select id from o) and kind = 'pedido_em_producao' and status = 'pendente') = 1, 'em produção: aviso na fila');
update orders set status = 'aguardando' where id = (select id from o);
update orders set status = 'em_producao' where id = (select id from o);
select pg_temp.ok((select count(*) from wa_notifications where order_id = (select id from o)) = 1, 'mesmo aviso não repete no pedido');

-- Envio do primeiro aviso (fora da janela de 24h: vai como modelo)
create temp table c1 as select wa_notify_claim() as r;
select pg_temp.ok((select jsonb_array_length(r->'items') = 1 from c1), 'claim devolve 1 aviso');
select pg_temp.ok((select r->'items'->0->>'to' = '5531988881234' and r->'items'->0->'params' = jsonb_build_array('Joana', (select number::text from orders where id = (select id from o)))
  and (r->'items'->0->>'window_open')::boolean = false from c1), 'destinatário, primeiro nome e número do pedido');
select pg_temp.ok((select jsonb_array_length(wa_notify_claim()->'items') = 0), 'aviso em envio não sai duas vezes');
select wa_notify_done(array[(select (r->'items'->0->'ids'->>0)::uuid from c1)], 'Olá, Joana! ...', 'modelo', 'wamid.av1', null);
select pg_temp.ok((select status = 'enviada' and via = 'modelo' and sent_at is not null from wa_notifications where wa_message_id = 'wamid.av1'), 'aviso registrado como enviado');

-- Pronto: com saldo e retirada
update orders set status = 'concluido' where id = (select id from o);
create temp table c2 as select wa_notify_claim() as r;
select pg_temp.ok((select r->'items'->0->>'kind' = 'pedido_pronto' and r->'items'->0->'params'->>2 = 'Saldo a pagar: R$ 30,00. É só combinar a retirada respondendo esta mensagem.' from c2), 'pronto: saldo e retirada no texto');
select wa_notify_done(array[(select (r->'items'->0->'ids'->>0)::uuid from c2)], null, 'modelo', null, 'Modelo ainda não aprovado');
select pg_temp.ok((select status = 'falhou' from wa_notifications where order_id = (select id from o) and kind = 'pedido_pronto'), 'falha registrada');
select wa_notify_retry((select id from wa_notifications where order_id = (select id from o) and kind = 'pedido_pronto'));
select pg_temp.ok((select status = 'pendente' from wa_notifications where order_id = (select id from o) and kind = 'pedido_pronto'), 'tentar de novo volta para a fila');

-- Saiu para entrega cancela o "pronto" que não saiu
update orders set delivery_status = 'a_caminho' where id = (select id from o);
select pg_temp.ok((select status = 'cancelada' from wa_notifications where order_id = (select id from o) and kind = 'pedido_pronto'), 'aviso antigo pendente é cancelado');
select pg_temp.ok((select status = 'pendente' from wa_notifications where order_id = (select id from o) and kind = 'pedido_saiu_entrega'), 'saiu para entrega na fila');

-- Cliente com conversa aberta (janela de 24h): vai como texto e aparece na conversa
insert into wa_conversations (wa_id, last_customer_at) values ('5531988881234', now() - interval '1 hour');
create temp table c3 as select wa_notify_claim() as r;
select pg_temp.ok((select (r->'items'->0->>'window_open')::boolean and r->'items'->0->>'conversation_id' is not null from c3), 'janela aberta detectada');
select wa_notify_done(array[(select (r->'items'->0->'ids'->>0)::uuid from c3)], 'Seu pedido saiu para entrega', 'texto', 'wamid.av3', null);
select pg_temp.ok((select count(*) = 1 from wa_messages where wa_message_id = 'wamid.av3' and author = 'robo'), 'aviso aparece na conversa do cliente');

-- Sem WhatsApp cadastrado / pedido sem aviso / pedido de marketplace
select save_order(jsonb_build_object('customer_id', (select id from customers where name='Sem Zap'),
  'items', jsonb_build_array(jsonb_build_object('name', 'Rena', 'quantity', 1, 'unit_price', 15))));
update orders set status = 'em_producao' where customer_id = (select id from customers where name='Sem Zap');
select pg_temp.ok((select jsonb_array_length(wa_notify_claim()->'items') = 0), 'cliente sem WhatsApp não vai para envio');
select pg_temp.ok((select w.status = 'falhou' and w.error like '%sem WhatsApp%' from wa_notifications w join orders x on x.id = w.order_id
  where x.customer_id = (select id from customers where name='Sem Zap')), 'falha explica que falta o WhatsApp');
update orders set wa_notify = false, status = 'aguardando' where id = (select id from o);
update orders set status = 'concluido' where id = (select id from o);
select pg_temp.ok((select count(*) from wa_notifications where order_id = (select id from o) and status = 'pendente') = 0, 'pedido com aviso desligado não envia');

-- Status vindo do webhook
reset role;
set role anon; select set_config('request.jwt.claim.sub','', false);
\set sb '{"entry":[{"changes":[{"field":"messages","value":{"statuses":[{"id":"wamid.av1","status":"read"},{"id":"wamid.av3","status":"failed","errors":[{"title":"x","error_data":{"details":"Número não está no WhatsApp"}}]}]}}]}]}'
select pg_temp.fails(format('select wa_notify_statuses(%L, %L)', :'sb', 'sha256=00'), 'status com assinatura inválida é recusado');
select pg_temp.ok(wa_notify_statuses(:'sb', pg_temp.sig(:'sb')) = 2, 'webhook atualiza 2 avisos');
select pg_temp.fails($$select * from wa_notifications$$, 'visitante não lê avisos');
select pg_temp.fails($$select wa_notify_claim()$$, 'visitante não envia avisos');
reset role;
select pg_temp.ok((select status from wa_notifications where wa_message_id = 'wamid.av1') = 'lida', 'aviso lido');
select pg_temp.ok((select status = 'falhou' and error = 'Número não está no WhatsApp' from wa_notifications where wa_message_id = 'wamid.av3'), 'falha de entrega com motivo');

-- Lembrete de filamento para o Brenner
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
update wa_notifications set status = 'cancelada' where status = 'pendente';
insert into filaments (brand, material, color) values ('Aviso', 'PLA', 'Azul'), ('Aviso', 'PETG', 'Preto');
select register_filament_purchase((select id from filaments where brand='Aviso' and color='Azul'), 1000, null, null, current_date, false);
select register_filament_purchase((select id from filaments where brand='Aviso' and color='Preto'), 1000, null, null, current_date, false);
select pg_temp.fails($$update whatsapp_settings set owner_phone = '3198'$$, 'número do Brenner inválido é recusado');
update whatsapp_settings set notify_stock = true, owner_phone = wa_phone('31 98790-0000');
-- filamentos de testes anteriores que já estavam baixos entram juntos
select pg_temp.ok((select count(*) from wa_notifications w join filaments f on f.id = w.filament_id where f.brand = 'Aviso') = 0, 'filamento com estoque não gera lembrete');
update wa_notifications set status = 'cancelada' where status = 'pendente';
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -750 from filaments where brand='Aviso' and color='Azul';
select pg_temp.ok((select count(*) from wa_notifications w join filaments f on f.id = w.filament_id where f.brand = 'Aviso' and w.status = 'pendente') = 1, 'ficou abaixo do mínimo: lembrete na fila');
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -10 from filaments where brand='Aviso' and color='Azul';
select pg_temp.ok((select count(*) from wa_notifications w join filaments f on f.id = w.filament_id where f.brand = 'Aviso') = 1, 'lembrete não repete enquanto continua baixo');
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -800 from filaments where brand='Aviso' and color='Preto';
create temp table c4 as select wa_notify_claim() as r;
select pg_temp.ok((select jsonb_array_length(r->'items') = 1 and jsonb_array_length(r->'items'->0->'ids') = 2 and r->'items'->0->>'to' = '5531987900000' from c4), 'dois filamentos numa mensagem só para o Brenner');
select pg_temp.ok((select r->'items'->0->'params'->>0 = 'Aviso PETG Preto (200 g); Aviso PLA Azul (240 g)' from c4), 'lista com gramas que sobraram');
select wa_notify_done((select array_agg(x::uuid) from c4, jsonb_array_elements_text(r->'items'->0->'ids') x), 'lembrete', 'modelo', 'wamid.av4', null);
-- compra repõe: pode lembrar de novo depois
select register_filament_purchase((select id from filaments where brand='Aviso' and color='Azul'), 1000, null, null, current_date, false);
select pg_temp.ok((select low_notified_at is null from filaments where brand='Aviso' and color='Azul'), 'compra libera o próximo lembrete');
insert into filament_moves (filament_id, kind, grams) select id, 'consumo', -1000 from filaments where brand='Aviso' and color='Azul';
select pg_temp.ok((select count(*) from wa_notifications w join filaments f on f.id = w.filament_id where f.brand = 'Aviso' and f.color = 'Azul') = 2, 'acabou de novo: novo lembrete');
update whatsapp_settings set notify_stock = false;
select pg_temp.ok((select count(*) from wa_notifications where kind = 'filamento_acabando' and status = 'pendente') = 0, 'desligar o lembrete cancela os pendentes');
reset role;

set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from wa_notifications) = 0, 'não-admin não vê avisos');
select pg_temp.fails($$select wa_notify_claim()$$, 'não-admin não envia avisos');
reset role;
\echo TODOS os testes de avisos passaram
