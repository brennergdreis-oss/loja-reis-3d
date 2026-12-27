-- Follow-up em três mensagens (roda depois de 99q: usa o wa_http_post simulado)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
select pg_temp.ok((select array_agg(minutes || audience || enabled order by step) from wa_followup_steps where step > 1) = array['90todosfalse','300todosfalse'], 'as novas: 1h30 e 5h, para todos, desligadas');
update public._wa_mode set fail = false;
update public.wa_conversations set mode = 'humano';
update public.whatsapp_settings set bot_enabled = true, followup_start_hour = 0, followup_end_hour = 24;
update public.wa_followup_steps set enabled = true, minutes = case step when 1 then 60 when 2 then 90 else 300 end;
update public.wa_followup_steps set enabled_since = now() - interval '3 days';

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

-- avança o relógio da conversa
create or replace function pg_temp.passa(c uuid, m int) returns void language sql as $$
  update wa_messages set created_at = created_at - make_interval(mins => m) where conversation_id = c;
  update wa_conversations set last_customer_at = last_customer_at - make_interval(mins => m) where id = c;
$$;
create or replace function pg_temp.etapas(c uuid) returns int[] language sql as $$
  select array_agg(followup_step order by created_at) from wa_messages where conversation_id = c and followup_step is not null $$;

-- cliente de anúncio, DDD 31: recebe as três nos prazos
create temp table a as select pg_temp.conv('5531910000001', 'Ana', 61) id;
select pg_temp.ok(wa_followup_run() = (select id from a) and wa_followup_run() is null, '1 hora: primeira');
select pg_temp.passa((select id from a), 28);
select pg_temp.ok(wa_followup_run() is null, '1h29: nada');
select pg_temp.passa((select id from a), 3);
select pg_temp.ok(wa_followup_run() = (select id from a) and wa_followup_run() is null, '1h30: segunda');
select pg_temp.passa((select id from a), 200);
select pg_temp.ok(wa_followup_run() is null, 'antes de 5 horas: nada');
select pg_temp.passa((select id from a), 12);
select pg_temp.ok(wa_followup_run() = (select id from a) and pg_temp.etapas((select id from a)) = array[1,2,3], '5 horas: encerramento');
select pg_temp.passa((select id from a), 600);
select pg_temp.ok(wa_followup_run() is null, 'depois do encerramento não sai mais nada');

-- cliente de outro DDD, sem anúncio: só a segunda e o encerramento
create temp table b as select pg_temp.conv('5511910000002', 'Bia', 61, 'site') id;
select pg_temp.ok(wa_followup_run() is null, 'sem anúncio: não recebe a de 1 hora');
select pg_temp.passa((select id from b), 30);
select pg_temp.ok(wa_followup_run() = (select id from b), 'sem anúncio: recebe a segunda com 1h30');
select pg_temp.passa((select id from b), 210);
select pg_temp.ok(wa_followup_run() = (select id from b) and pg_temp.etapas((select id from b)) = array[2,3], 'sem anúncio: recebe o encerramento');

-- parou à noite: de manhã todas venceram, mas saem espaçadas
create temp table c as select pg_temp.conv('5531910000003', 'Caio', 11 * 60) id;
select pg_temp.ok(wa_followup_run() = (select id from c) and wa_followup_run() is null, 'abertura do horário: só uma mensagem');
select pg_temp.passa((select id from c), 31);
select pg_temp.ok(wa_followup_run() = (select id from c) and wa_followup_run() is null, '30 minutos depois: a segunda');
select pg_temp.passa((select id from c), 211);
select pg_temp.ok(wa_followup_run() = (select id from c), '3h30 depois: o encerramento');

-- respondeu à primeira e parou de novo
create temp table d as select pg_temp.conv('5531910000004', 'Duda', 61) id;
select pg_temp.ok(wa_followup_run() = (select id from d), 'recebe a primeira');
select pg_temp.passa((select id from d), 100);
insert into wa_messages (conversation_id, direction, author, body, created_at) select id, 'in', 'cliente', 'Cruzeiro', now() - interval '66 minutes' from d;
insert into wa_messages (conversation_id, direction, author, body, status, created_at) select id, 'out', 'robo', 'Ótimo!', 'lida', now() - interval '65 minutes' from d;
update wa_conversations set last_customer_at = now() - interval '66 minutes' where id = (select id from d);
select pg_temp.ok(wa_followup_run() is null, 'a mesma mensagem não se repete em 24h');
update wa_conversations set mode = 'humano' where id = (select id from d);

create temp table f as select pg_temp.conv('5531910000005', 'Eva', 61) id;
update _wa_mode set fail = true;
select pg_temp.ok(wa_followup_run() = (select id from f), 'primeira falha');
update _wa_mode set fail = false;
select pg_temp.passa((select id from f), 60);
select pg_temp.ok(wa_followup_run() is null, 'se a Meta recusou uma, as seguintes não saem');

update wa_followup_steps set audience = 'todos' where step = 1;
create temp table g as select pg_temp.conv('5511910000006', 'Gil', 61, 'site') id;
select pg_temp.ok(wa_followup_run() = (select id from g) and pg_temp.etapas((select id from g)) = array[1], 'primeira para todos: outro DDD e sem anúncio recebe com 1 hora');
\echo TODOS_OS_TESTES_PASSARAM
