-- Encerramento diário de quem não respondeu aos follow-ups
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
begin;
update wa_conversations set mode = 'humano';
update wa_followup_steps set enabled = true;
create temp table t (k text primary key, id uuid);
-- cliente falou há p_h horas, robô respondeu e mandou os follow-ups de 1 até p_steps
create or replace function pg_temp.conv(k text, p_h numeric, p_steps int, p_status text default 'lida') returns uuid language plpgsql as $$
declare v uuid; t0 timestamptz := now() - p_h * interval '1 hour';
begin
  insert into wa_conversations (wa_id, last_customer_at, unread, notes) values ('55319700' || lpad((select count(*) from t)::text, 5, '0'), t0, 2, 'quer azul') returning id into v;
  insert into t values (k, v);
  insert into wa_messages (conversation_id, direction, author, body, created_at) values (v, 'in', 'cliente', 'oi', t0), (v, 'out', 'robo', 'olá', t0 + interval '1 minute');
  insert into wa_messages (conversation_id, direction, author, body, status, followup_step, created_at)
    select v, 'out', 'robo', 'f' || g, p_status, g, t0 + g * interval '1 hour' from generate_series(1, p_steps) g;
  return v;
end $$;
create or replace function pg_temp.st(p text) returns text language sql as $$ select stage from wa_conversations c join t on t.id = c.id where t.k = p $$;

select pg_temp.conv('silencio', 25, 3), pg_temp.conv('janela', 23, 3), pg_temp.conv('dois', 25, 2), pg_temp.conv('falhou', 25, 3, 'falhou'),
  pg_temp.conv('humano', 25, 3), pg_temp.conv('chamou', 25, 3), pg_temp.conv('concluido', 25, 3), pg_temp.conv('respondeu', 30, 3),
  pg_temp.conv('loja', 30, 3), pg_temp.conv('pedido', 25, 3), pg_temp.conv('devendo', 25, 3), pg_temp.conv('antigo', 25, 3);
update wa_conversations set mode = 'humano' where id = (select id from t where k = 'humano');
update wa_conversations set needs_human = true where id = (select id from t where k = 'chamou');
update wa_conversations set stage = 'concluido' where id = (select id from t where k = 'concluido');
insert into wa_messages (conversation_id, direction, author, body, created_at)
  select id, case k when 'loja' then 'out' else 'in' end, case k when 'loja' then 'humano' else 'cliente' end, 'x', now() - interval '24 hours 30 minutes' from t where k in ('respondeu', 'loja');
insert into customers (id, name) select id, k from t where k in ('pedido', 'devendo', 'antigo');
update wa_conversations c set customer_id = c.id from t where t.id = c.id and t.k in ('pedido', 'devendo', 'antigo');
insert into orders (customer_id, status, created_at)
  select id, case k when 'devendo' then 'aguardando_pagamento' else 'pago' end, now() - case k when 'pedido' then interval '2 days' else interval '30 days' end
    from t where k in ('pedido', 'devendo', 'antigo');

create temp table msgs as select count(*) n from wa_messages;
select pg_temp.ok(wa_close_silent_run() = 2, 'encerra só os dois que se enquadram');
select pg_temp.ok(pg_temp.st('silencio') = 'perdido' and pg_temp.st('antigo') = 'perdido', '3 follow-ups sem resposta e 24h: perdido (compra antiga já paga não impede)');
select pg_temp.ok((select unread = 0 and mode = 'robo' and bot_since = now() and notes like 'quer azul%encerrado automaticamente%' from wa_conversations where id = (select id from t where k = 'silencio')), 'atendimento encerrado, anotação preservada');
select pg_temp.ok(pg_temp.st('janela') = 'novo', 'dentro das 24h continua aberta');
select pg_temp.ok(pg_temp.st('dois') = 'novo' and pg_temp.st('falhou') = 'novo', 'faltando follow-up ou com envio que falhou continua aberta');
select pg_temp.ok(pg_temp.st('humano') = 'novo' and pg_temp.st('chamou') = 'novo', 'assumida ou esperando o Brenner continua aberta');
select pg_temp.ok(pg_temp.st('concluido') = 'concluido', 'concluída não vira perdida');
select pg_temp.ok(pg_temp.st('respondeu') = 'novo' and pg_temp.st('loja') = 'novo', 'com mensagem depois do follow-up continua aberta');
select pg_temp.ok(pg_temp.st('pedido') = 'novo' and pg_temp.st('devendo') = 'novo', 'com pedido recente ou não pago continua aberta');
select pg_temp.ok((select count(*) from wa_messages) = (select n from msgs), 'não envia nada ao cliente');
select pg_temp.ok(wa_close_silent_run() = 0, 'rodar de novo não muda nada');
update wa_followup_steps set enabled = false;
select pg_temp.conv('desligado', 25, 3);
select pg_temp.ok(wa_close_silent_run() = 0, 'com os follow-ups desligados não encerra ninguém');
select pg_temp.ok(not has_function_privilege('anon', 'public.wa_close_silent_run()', 'execute') and not has_function_privilege('authenticated', 'public.wa_close_silent_run()', 'execute'), 'só o agendamento chama');
rollback;
\echo TODOS_OS_TESTES_PASSARAM
