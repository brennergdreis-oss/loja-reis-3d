-- Botão "Encerrar atendimento"
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;

insert into public.wa_conversations (id, wa_id, mode, needs_human, unread, stage)
  values ('ffffffff-0000-0000-0000-000000000001', '5531955554444', 'humano', true, 2, 'aguardando_pagamento');
insert into public.wa_messages (conversation_id, direction, author, body, created_at)
  values ('ffffffff-0000-0000-0000-000000000001', 'in', 'cliente', 'pedido antigo', now() - interval '1 hour');

set role anon;
select pg_temp.fails($$select wa_close_conversation('ffffffff-0000-0000-0000-000000000001')$$, 'visitante não encerra conversa');
reset role;
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select wa_close_conversation('ffffffff-0000-0000-0000-000000000001');
reset role;
select pg_temp.ok((select mode = 'robo' and not needs_human and unread = 0 and stage = 'concluido' and bot_since is not null
  and notes like '%atendimento encerrado%' from wa_conversations where id = 'ffffffff-0000-0000-0000-000000000001'),
  'encerrar devolve ao robô e marca Concluído');

insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('ffffffff-0000-0000-0000-0000000000a2', 'ffffffff-0000-0000-0000-000000000001', 'in', 'cliente', 'quero outra compra');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('ffffffff-0000-0000-0000-0000000000b1', 'ffffffff-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-0000000000a2');
set role anon;
select pg_temp.ok((select jsonb_array_length(c->'history') = 1 and c->'history'->0->>'body' = 'quero outra compra'
  from (select wa_bot_context('ffffffff-0000-0000-0000-0000000000b1') c) x), 'robô só lê o atendimento novo');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
