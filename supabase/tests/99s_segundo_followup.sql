-- Segunda mensagem de follow-up (roda depois de 99q: usa o wa_http_post simulado)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
update public._wa_mode set fail = false;
update public.wa_conversations set mode = 'humano';
update public.whatsapp_settings set bot_enabled = true, followup_enabled = false, followup_minutes = 60, followup_start_hour = 0, followup_end_hour = 24;
update public.whatsapp_settings set followup_enabled = true;
update public.whatsapp_settings set followup_since = now() - interval '3 days';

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

-- volta no tempo a conversa inteira
create or replace function pg_temp.passa(c uuid, m int) returns void language sql as $$
  update wa_messages set created_at = created_at - make_interval(mins => m) where conversation_id = c;
  update wa_conversations set followup_at = followup_at - make_interval(mins => m), followup2_at = followup2_at - make_interval(mins => m),
    last_customer_at = last_customer_at - make_interval(mins => m) where id = c;
$$;
create or replace function pg_temp.liga_falha() returns boolean language plpgsql as $$
begin update whatsapp_settings set followup2_enabled = true, followup2_message = ' '; return false;
exception when check_violation then return true; end $$;

create temp table a as select pg_temp.conv('5531910000001', 'Ana', 70) id;
select pg_temp.ok(wa_followup_run() = (select id from a), 'primeira sai como antes');
select pg_temp.passa((select id from a), 200);
select pg_temp.ok(wa_followup_run() is null, 'segunda desligada não sai');
select pg_temp.ok(pg_temp.liga_falha(), 'não liga sem texto');
update whatsapp_settings set followup2_enabled = true, followup2_minutes = 180, followup2_message = '{saudacao}, {nome}! Segunda.';
select pg_temp.ok(wa_followup_run() is null, 'silêncio anterior a ligar a segunda não recebe');
update whatsapp_settings set followup2_since = now() - interval '3 days', followup2_minutes = 300;
select pg_temp.ok(wa_followup_run() is null, 'antes do prazo a segunda não sai');
update whatsapp_settings set followup2_minutes = 180;
select pg_temp.ok(wa_followup_run() = (select id from a), 'depois do prazo a segunda sai');
select pg_temp.ok((select count(*) = 2 and bool_or(body->'text'->>'body' ~ '^(Bom dia|Boa tarde|Boa noite), Ana! Segunda\.$') from _wa_calls where body->>'to' = '5531910000001'), 'com o texto dela');
select pg_temp.passa((select id from a), 300);
select pg_temp.ok(wa_followup_run() is null, 'não existe terceira');

create temp table b as select pg_temp.conv('5531910000002', 'Bia', 70) id;
select pg_temp.ok(wa_followup_run() = (select id from b), 'outro cliente recebe a primeira');
select pg_temp.passa((select id from b), 200);
insert into wa_messages (conversation_id, direction, author, body, created_at) select id, 'in', 'cliente', 'Cruzeiro', now() - interval '190 minutes' from b;
insert into wa_messages (conversation_id, direction, author, body, status, created_at) select id, 'out', 'robo', 'Ótimo!', 'lida', now() - interval '189 minutes' from b;
update wa_conversations set last_customer_at = now() - interval '190 minutes' where id = (select id from b);
select pg_temp.ok(wa_followup_run() is null, 'quem respondeu à primeira não recebe a segunda');

create temp table c as select pg_temp.conv('5531910000003', 'Caio', 70) id;
select pg_temp.ok(wa_followup_run() = (select id from c), 'terceiro cliente recebe a primeira');
select pg_temp.passa((select id from c), 23 * 60);
select pg_temp.ok(wa_followup_run() is null, 'janela de 24h fechada: a segunda não sai');
create temp table d as select pg_temp.conv('5531910000004', 'Duda', 70) id;
update _wa_mode set fail = true;
select pg_temp.ok(wa_followup_run() = (select id from d), 'primeira falha');
update _wa_mode set fail = false;
select pg_temp.passa((select id from d), 200);
select pg_temp.ok(wa_followup_run() is null, 'se a primeira falhou, a segunda não sai');
\echo TODOS_OS_TESTES_PASSARAM
