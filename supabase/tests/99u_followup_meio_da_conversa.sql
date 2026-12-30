-- Follow-up para quem parou no meio da conversa (roda depois de 99t)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
update public._wa_mode set fail = false;
update public.wa_conversations set mode = 'humano';
-- conversa: cliente falou há p_min+1 minutos e o robô respondeu há p_min minutos
create or replace function pg_temp.conv(p_wa text, p_name text, p_min int, p_source text default 'anuncio') returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.wa_conversations (wa_id, profile_name, source, last_customer_at) values (p_wa, p_name, p_source, now() - make_interval(mins => p_min + 1)) returning id into v;
  insert into public.wa_messages (conversation_id, direction, author, body, created_at) values (v, 'in', 'cliente', 'quanto custa?', now() - make_interval(mins => p_min + 1));
  insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status, created_at)
    values (v, 'out', 'robo', 'wamid.r' || p_wa, 'R$ 49,90', 'lida', now() - make_interval(mins => p_min));
  return v;
end $$;

create or replace function pg_temp.antes(c uuid, body text, m int) returns void language sql as $$
  insert into wa_messages (conversation_id, direction, author, body, created_at) values (c, 'in', 'cliente', body, now() - make_interval(mins => m)) $$;
create or replace function pg_temp.saiu(c uuid) returns text language sql as $$
  select body from wa_messages where conversation_id = c and followup_step is not null order by created_at desc, followup_step desc limit 1 $$;
create temp table a as select pg_temp.conv('5561910000001', '⚽ Wesley ⚽', 61) id;
select pg_temp.antes((select id from a), 'Olá! Posso ter mais informações sobre isso?', 65);
select pg_temp.ok(wa_followup_run() = (select id from a) and pg_temp.saiu((select id from a)) like 'Oi, Wesley! Ficou alguma dúvida%', 'parou no meio: pergunta se ficou dúvida, com o nome mesmo entre emojis');
update wa_messages set created_at = created_at - interval '31 minutes' where conversation_id = (select id from a);
select pg_temp.ok(wa_followup_run() = (select id from a) and pg_temp.saiu((select id from a)) like 'Oi, Wesley! Se quiser conhecer%continuar de onde paramos%', 'segunda leva ao Instagram e retoma');
update wa_messages set created_at = created_at - interval '211 minutes' where conversation_id = (select id from a);
select pg_temp.ok(wa_followup_run() = (select id from a) and pg_temp.saiu((select id from a)) like '%Wesley! Vou encerrar%', 'encerramento usa o texto geral');

create temp table b as select pg_temp.conv('5521910000002', 'Rita', 61) id;
select pg_temp.antes((select id from b), 'Ver mais 2/2', 63);
select pg_temp.antes((select id from b), 'mensagem de outra semana', 7 * 24 * 60);
select pg_temp.ok(wa_followup_run() = (select id from b) and pg_temp.saiu((select id from b)) not like '%Ficou alguma dúvida%', 'só a primeira mensagem e "Ver mais": texto geral');
select pg_temp.ok(wa_followup_text('Oi, {nome}!', 'vagnerjds40', now()) = 'Oi!' and wa_followup_text('Oi, {nome}!', 'José Silva', now()) = 'Oi, José!', 'apelido com número fica sem nome');
\echo TODOS_OS_TESTES_PASSARAM
