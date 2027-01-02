-- Primeira retomada para quem procura outra peça que não a caneca
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
update public._wa_mode set fail = false;
update public.wa_conversations set mode = 'humano';
insert into products (name, slug, price, published) values ('Troféu de Teste', 'trofeu-teste-fu', 99.90, true);
-- cliente manda uma mensagem só e para há 61 minutos; devolve o texto da retomada
create or replace function pg_temp.fu(p_wa text, p_body text, p_ref jsonb, p_antes boolean default false) returns text language plpgsql as $$
declare v uuid; t text;
begin
  insert into wa_conversations (wa_id, profile_name, source, last_customer_at) values (p_wa, 'Rita', 'anuncio', now() - interval '62 minutes') returning id into v;
  if p_antes then insert into wa_messages (conversation_id, direction, author, body, created_at) values (v, 'in', 'cliente', 'Oi', now() - interval '65 minutes'); end if;
  insert into wa_messages (conversation_id, direction, author, body, referral, created_at) values (v, 'in', 'cliente', p_body, p_ref, now() - interval '62 minutes');
  insert into wa_messages (conversation_id, direction, author, wa_message_id, body, status, created_at)
    values (v, 'out', 'robo', 'wamid.o' || p_wa, 'Oi!', 'lida', now() - interval '61 minutes');
  if wa_followup_run() is distinct from v then return null; end if;
  select body into t from wa_messages where conversation_id = v and followup_step = 1;
  return t;
end $$;
\set kimono '{"source_type":"ad","headline":"Troféu Kimono de Jiu-Jitsu","body":"Com a faixa da sua graduação"}'
\set caneca '{"source_type":"ad","headline":"Caneca do seu time do coração","body":"Todos os times"}'
select pg_temp.ok(t like '%, Rita! Ficou alguma dúvida sobre a peça%' and t not like '%caneca%', 'anúncio do troféu: retomada não fala de caneca')
  from pg_temp.fu('5561920000001', 'Quero mais informações', :'kimono') t;
select pg_temp.ok(t like '%qual é o seu time%', 'anúncio da caneca: texto de sempre') from pg_temp.fu('5561920000002', 'Quero mais informações', :'caneca') t;
select pg_temp.ok(t like '%qual é o seu time%', 'sem anúncio e sem dizer o que procura: texto de sempre') from pg_temp.fu('5561920000003', 'oi', null) t;
select pg_temp.ok(t like '%sobre a peça%', 'sem anúncio, citou o troféu: texto da outra peça') from pg_temp.fu('5561920000004', 'Quero o troféu, tem?', null) t;
select pg_temp.ok(t like '%qual é o seu time%', 'veio do troféu mas pediu caneca: texto de sempre') from pg_temp.fu('5561920000005', 'tem caneca?', :'kimono') t;
select pg_temp.ok(t like '%Mercado Pago%', 'parou no meio da conversa: continua o texto próprio') from pg_temp.fu('5561920000006', 'quanto custa?', :'kimono', true) t;
update wa_followup_steps set message_other = null where step = 1;
select pg_temp.ok(t like '%qual é o seu time%', 'campo em branco no Gestor: usa o texto geral') from pg_temp.fu('5561920000007', 'oi', :'kimono') t;
\echo TODOS_OS_TESTES_PASSARAM
