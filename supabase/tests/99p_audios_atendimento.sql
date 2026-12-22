-- Áudio recebido no WhatsApp guarda o ID do arquivo para tocar no Gestor
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.send(id text, m jsonb) returns jsonb language sql as $$
  select wa_ingest(b, 'sha256=' || encode(hmac(convert_to(b,'UTF8'), convert_to('segredo','UTF8'), 'sha256'), 'hex')) from (
    select jsonb_build_object('entry', jsonb_build_array(jsonb_build_object('changes', jsonb_build_array(jsonb_build_object('field', 'messages',
      'value', jsonb_build_object('messages', jsonb_build_array(jsonb_build_object('from', '5531911113333', 'id', id,
        'timestamp', extract(epoch from clock_timestamp())::bigint::text) || m)))))))::text b) x $$;
update whatsapp_settings set app_secret = 'segredo';
set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.send('wamid.au1', '{"type":"audio","audio":{"id":"998877","mime_type":"audio/ogg; codecs=opus","voice":true}}');
select pg_temp.send('wamid.au2', '{"type":"text","text":{"body":"oi"}}');
select pg_temp.send('wamid.au3', '{"type":"image","image":{"id":"5566","caption":"esta"}}');
reset role;
select pg_temp.ok((select type = 'audio' and body = '[áudio]' and media_id = '998877' and media_path is null from wa_messages where wa_message_id = 'wamid.au1'), 'áudio recebido guarda o ID do arquivo');
select pg_temp.ok((select body = 'oi' and media_id is null from wa_messages where wa_message_id = 'wamid.au2'), 'texto continua igual, sem arquivo');
select pg_temp.ok((select body = '[foto] esta' and media_id = '5566' from wa_messages where wa_message_id = 'wamid.au3'), 'foto recebida também guarda o ID');
\echo TODOS_OS_TESTES_PASSARAM
