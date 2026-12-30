-- Follow-up automático: cliente em silêncio depois da resposta do robô
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;

select pg_temp.ok((select bool_and(audience = 'todos') and count(*) = 3 from wa_followup_steps), 'as três mensagens vão para todos');

create table public._wa_calls (url text, body jsonb);
create table public._wa_mode (fail boolean); insert into public._wa_mode values (false);
create or replace function public.wa_http_post(p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public as $$
begin
  insert into public._wa_calls values (p_url, p_body::jsonb);
  if (select fail from public._wa_mode) then status := 400; content := '{"error":{"message":"recusado"}}';
  else status := 200; content := format('{"messages":[{"id":"wamid.fu%s"}]}', (select count(*) from public._wa_calls)); end if;
end $$;

-- isola das conversas criadas pelos testes anteriores
update public.wa_conversations set mode = 'humano';
update public.whatsapp_settings set access_token = 'EAAx', phone_number_id = '123', bot_enabled = true,
  followup_start_hour = 0, followup_end_hour = 24;

-- conversa: cliente falou há p_min+1 minutos e o robô respondeu há p_min minutos
create or replace function pg_temp.conv(p_wa text, p_name text, p_min int, p_said text default 'quanto custa?') returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.wa_conversations (wa_id, profile_name, source, last_customer_at) values (p_wa, p_name, 'anuncio', now() - make_interval(mins => p_min + 1)) returning id into v;
  insert into public.wa_messages (conversation_id, direction, author, body, created_at) values (v, 'in', 'cliente', p_said, now() - make_interval(mins => p_min + 1));
  insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status, created_at)
    values (v, 'out', 'robo', 'wamid.r' || p_wa, 'R$ 49,90', 'lida', now() - make_interval(mins => p_min));
  return v;
end $$;

create temp table a as select pg_temp.conv('5531900000001', 'Ana Souza', 70) id;
select pg_temp.ok(wa_followup_run() is null, 'desligado não envia');
update wa_followup_steps set enabled = true, audience = 'anuncio_31' where step = 1;
select pg_temp.ok(wa_followup_run() is null, 'conversa parada antes de ligar não recebe');
update wa_followup_steps set enabled_since = now() - interval '3 days' where step = 1;

update whatsapp_settings set followup_start_hour = case when h >= 12 then 0 else 13 end, followup_end_hour = case when h >= 12 then 1 else 14 end
  from (select extract(hour from now() at time zone 'America/Sao_Paulo') h) x;
select pg_temp.ok(wa_followup_run() is null, 'fora do horário não envia');
update whatsapp_settings set followup_start_hour = 0, followup_end_hour = 24;

select pg_temp.ok(wa_followup_run() = (select id from a), 'após 1 hora de silêncio envia');
select pg_temp.ok((select url like '%/123/messages' and body->>'to' = '5531900000001' and body->'text'->>'body' ~ '^(Bom dia|Boa tarde|Boa noite), Ana! Me conta qual é o seu time' from _wa_calls), 'texto vai para o cliente com o primeiro nome');
select pg_temp.ok((select author = 'robo' and status = 'enviada' and wa_message_id = 'wamid.fu1' from wa_messages where conversation_id = (select id from a) order by created_at desc limit 1), 'aparece na conversa');
update wa_messages set created_at = created_at - interval '2 hours' where conversation_id = (select id from a);
select pg_temp.ok(wa_followup_run() is null, 'não manda de novo para quem continua em silêncio');

select pg_temp.conv('5531900000002', 'Bia', 40);
select pg_temp.ok(wa_followup_run() is null, 'antes de 1 hora não envia');
select pg_temp.conv('5531900000003', 'Caio', 24 * 60);
select pg_temp.ok(wa_followup_run() is null, 'janela de 24h fechada não envia');
select pg_temp.conv('5531900000004', 'Duda', 70, 'ok, obrigada!');
select pg_temp.ok(wa_followup_run() is null, 'cliente que se despediu não recebe');
create temp table e as select pg_temp.conv('5531900000005', 'Eva', 70) id;
update wa_conversations set mode = 'humano' where id = (select id from e);
select pg_temp.ok(wa_followup_run() is null, 'conversa assumida pelo Brenner não recebe');
update wa_conversations set mode = 'robo', stage = 'concluido' where id = (select id from e);
select pg_temp.ok(wa_followup_run() is null, 'atendimento encerrado não recebe');
update wa_conversations set stage = 'novo' where id = (select id from e);
insert into wa_messages (conversation_id, direction, author, body) select id, 'in', 'cliente', 'oi?' from e;
select pg_temp.ok(wa_followup_run() is null, 'última mensagem é do cliente: não envia');
delete from wa_messages where body = 'oi?';

-- só DDD 31 vindo de anúncio
select pg_temp.conv('5511900000006', 'Fabio', 70);
update wa_conversations set source = 'site' where id = (select id from e);
select pg_temp.ok(wa_followup_run() is null, 'outro DDD e quem não veio de anúncio não recebem');
update wa_messages set referral = '{"source_type":"ad"}' where conversation_id = (select id from e) and direction = 'in';

-- quem já fez pedido
create temp table o as select id from orders limit 1;
select pg_temp.ok((select count(*) = 1 from o), 'há um pedido para o teste');
update orders set created_at = now() where id = (select id from o);
delete from wa_bot_orders where order_id = (select id from o);
insert into wa_bot_orders (order_id, conversation_id) select o.id, e.id from o, e;
select pg_temp.ok(wa_followup_run() is null, 'quem já fez pedido não recebe');
delete from wa_bot_orders where order_id = (select id from o);

-- falha da Meta: registra e não insiste
update _wa_mode set fail = true;
select pg_temp.ok(wa_followup_run() = (select id from e), 'cliente antigo que clicou num anúncio agora recebe');
select pg_temp.ok((select status = 'falhou' and error = 'recusado' from wa_messages where conversation_id = (select id from e) order by created_at desc limit 1)
  and (select last_error like 'Follow-up:%' from whatsapp_settings), 'falha fica registrada');
select pg_temp.ok(wa_followup_run() is null, 'falha não é repetida');

select pg_temp.ok(wa_followup_text(E'{nome}\n{saudacao}!', null, '2026-12-23 11:59-03') = 'Bom dia!' and wa_followup_text('Oi, {nome}!', '😊✨', now()) = 'Oi!', 'sem nome o texto continua certo');
select pg_temp.ok(wa_followup_text('{saudacao}, {nome}', 'Ana', '2026-12-23 12:00-03') = 'Boa tarde, Ana' and wa_followup_text('{saudacao}, {nome}', 'Ana', '2026-12-23 18:00-03') = 'Boa noite, Ana', 'saudação segue o horário de Brasília');
do $$ begin
  begin set local role anon; perform public.wa_followup_run(); raise exception 'FALHOU: visitante disparou follow-up';
  exception when insufficient_privilege then raise notice 'ok - visitante não dispara follow-up'; end;
end $$;
reset role;
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
update wa_followup_steps set enabled = false where step = 1; update wa_followup_steps set enabled = true, minutes = 120 where step = 1;
select pg_temp.ok((select minutes = 120 and enabled_since >= now() - interval '1 minute' from wa_followup_steps where step = 1), 'administrador liga e ajusta pelo Gestor');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
