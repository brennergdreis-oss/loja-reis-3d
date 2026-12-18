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

-- admin configura
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
update whatsapp_settings set app_secret = 'segredo', access_token = 'EAAx', phone_number_id = '123', anthropic_api_key = 'sk-ant-x';
reset role;
insert into customers (name, whatsapp) values ('Maria Cliente', '(31) 99999-1234');

-- webhook chega como visitante (anon)
set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.fails($$select verify_token from whatsapp_settings$$, 'visitante não lê configurações do WhatsApp');
select pg_temp.ok(not wa_webhook_verify('errado'), 'verify token errado é recusado');

\set body1 '{"entry":[{"changes":[{"field":"messages","value":{"contacts":[{"wa_id":"5531999991234","profile":{"name":"Maria"}}],"messages":[{"from":"5531999991234","id":"wamid.1","timestamp":"1766000000","type":"text","text":{"body":"Oi, quanto custa o Papai Noel?"},"referral":{"source_type":"ad","headline":"Enfeites de Natal","source_url":"https://fb.me/x"}}]}}]}]}'
select pg_temp.fails(format('select wa_ingest(%L, %L)', :'body1', 'sha256=00'), 'assinatura inválida é recusada');
create temp table r as select wa_ingest(:'body1', pg_temp.sig(:'body1')) as res;
select pg_temp.ok((select jsonb_array_length(res->'jobs') = 1 from r), 'mensagem nova cria 1 job do robô');
select pg_temp.ok((select (wa_ingest(:'body1', pg_temp.sig(:'body1'))->>'new_messages')::int = 0), 'reenvio da Meta não duplica');
select pg_temp.fails($$select * from wa_conversations$$, 'visitante não lê conversas');

-- contexto do robô
create temp table ctx as select wa_bot_context((select (res->'jobs'->0->>'job')::uuid from r)) as c;
select pg_temp.ok((select c->>'skip' = 'false' and c->>'wa_id' = '5531999991234' and jsonb_typeof(c->'catalog') = 'array' from ctx), 'job libera o contexto do robô');
select pg_temp.fails($$select wa_bot_context(gen_random_uuid())$$, 'job inexistente é recusado');
select wa_bot_reply((select (res->'jobs'->0->>'job')::uuid from r), 'Custa R$ 14,90!', 'wamid.out1', false, null, null);
select pg_temp.fails(format('select wa_bot_reply(%L, %L, null, false, null, null)', (select res->'jobs'->0->>'job' from r), 'de novo'), 'job só responde uma vez');

-- segunda mensagem pedindo humano
\set body2 '{"entry":[{"changes":[{"field":"messages","value":{"messages":[{"from":"5531999991234","id":"wamid.2","timestamp":"1766000100","type":"text","text":{"body":"quero fechar"}}],"statuses":[{"id":"wamid.out1","status":"read"}]}}]}]}'
create temp table r2 as select wa_ingest(:'body2', pg_temp.sig(:'body2')) as res;
select wa_bot_reply((select (res->'jobs'->0->>'job')::uuid from r2), 'Vou chamar o Brenner', 'wamid.out2', true, 'cliente quer fechar', null);
reset role;
select pg_temp.ok((select source = 'anuncio' and source_detail like 'Enfeites de Natal%' from wa_conversations), 'origem: anúncio com título');
select pg_temp.ok((select customer_id is not null from wa_conversations), 'conversa ligada ao cliente cadastrado');
select pg_temp.ok((select mode = 'humano' and needs_human and stage = 'em_atendimento' from wa_conversations), 'robô passou para humano');
select pg_temp.ok((select status = 'lida' from wa_messages where wa_message_id = 'wamid.out1'), 'status de leitura registrado');
select pg_temp.ok((select count(*) = 4 from wa_messages), '4 mensagens registradas');

-- com humano no comando, robô não cria job
set role anon;
\set body3 '{"entry":[{"changes":[{"field":"messages","value":{"messages":[{"from":"5531999991234","id":"wamid.3","timestamp":"1766000200","type":"text","text":{"body":"oi?"}}]}}]}]}'
select pg_temp.ok((select jsonb_array_length(wa_ingest(:'body3', pg_temp.sig(:'body3'))->'jobs') = 0), 'modo humano: robô não responde');
reset role;

-- não-admin logado não vê nada
set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from wa_conversations) = 0 and (select count(*) from whatsapp_settings) = 0, 'não-admin não vê conversas nem tokens');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
