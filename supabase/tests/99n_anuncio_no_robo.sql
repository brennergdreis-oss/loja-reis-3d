-- Anúncio de clique para WhatsApp chega ao robô
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.sig(body text) returns text language sql as $$
  select 'sha256=' || encode(hmac(convert_to(body,'UTF8'), convert_to('segredo','UTF8'), 'sha256'), 'hex') $$;
update whatsapp_settings set app_secret = 'segredo', access_token = 'EAAx', anthropic_api_key = 'sk-ant-x', bot_enabled = true;

create or replace function pg_temp.msg(id text, m jsonb) returns text language sql as $$
  select jsonb_build_object('entry', jsonb_build_array(jsonb_build_object('changes', jsonb_build_array(jsonb_build_object('field', 'messages',
    'value', jsonb_build_object('messages', jsonb_build_array(jsonb_build_object('from', '5531911112222', 'id', id,
      'timestamp', extract(epoch from clock_timestamp())::bigint::text) || m)))))))::text $$;
create or replace function pg_temp.send(id text, m jsonb) returns uuid language sql as $$
  select (wa_ingest(b, pg_temp.sig(b))->'jobs'->0->>'job')::uuid from (select pg_temp.msg(id, m) b) x $$;

set role anon; select set_config('request.jwt.claim.sub','', false);
create temp table t1 as select pg_temp.send('wamid.ad0', '{"type":"text","text":{"body":"oi"}}') as job;
select pg_temp.ok((select wa_bot_context(job)->'anuncio' = 'null'::jsonb from t1), 'sem anúncio: robô não recebe anúncio');
reset role;
update wa_messages set created_at = now() - interval '1 hour' where wa_message_id = 'wamid.ad0';
insert into wa_messages (conversation_id, direction, author, body, created_at)
  select conversation_id, 'out', 'robo', 'resposta antiga', now() - interval '59 minutes' from wa_messages where wa_message_id = 'wamid.ad0';

set role anon;
create temp table t2 as select pg_temp.send('wamid.ad1', '{"type":"text","text":{"body":"Quero mais informações"},"referral":{"source_type":"ad","source_id":"1","headline":"Caneca do seu time do coração","body":"Fazemos para todos os times"}}') as job;
create temp table c2 as select wa_bot_context(job)->'anuncio' as a from t2;
select pg_temp.ok((select a->>'titulo' = 'Caneca do seu time do coração' and a->>'texto' = 'Fazemos para todos os times' and a->>'novo' = 'true' from c2),
  'cliente antigo que clica no anúncio: robô recebe o anúncio como novo');
select wa_bot_reply((select job from t2), 'Olá!', 'wamid.adout', false, null, null);
reset role;
update wa_messages set created_at = created_at + interval '2 seconds' where wa_message_id = 'wamid.adout';
insert into wa_messages (id, conversation_id, direction, author, body, created_at)
  select 'ffffffff-0000-0000-0000-0000000000c2', conversation_id, 'in', 'cliente', 'Cruzeiro', now() + interval '5 seconds' from wa_messages where wa_message_id = 'wamid.ad1';
insert into wa_bot_jobs (id, conversation_id, message_id)
  select 'ffffffff-0000-0000-0000-0000000000d2', conversation_id, id from wa_messages where id = 'ffffffff-0000-0000-0000-0000000000c2';
set role anon;
select pg_temp.ok((select a->>'novo' = 'false' from (select wa_bot_context('ffffffff-0000-0000-0000-0000000000d2')->'anuncio' a) x),
  'depois da resposta o anúncio continua conhecido, mas não é mais novo');
reset role;
select pg_temp.ok(wa_form_text('{"response_json":"{\"flow_token\":\"x\",\"nome\":\"Ana\"}"}') = '[formulário] nome: Ana', 'resposta de formulário vira texto');
select pg_temp.ok(wa_form_text('{"response_json":"quebrado"}') = '[formulário]', 'formulário ilegível não derruba o recebimento');
\echo TODOS_OS_TESTES_PASSARAM
