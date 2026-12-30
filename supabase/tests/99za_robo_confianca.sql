-- Robô com mais confiança: nomes de perfil, textos e fotos reais (roda depois de 99u)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
select pg_temp.ok(wa_followup_text('Oi, {nome}!', 'Deus é fiel', now()) = 'Oi!' and wa_followup_text('Oi, {nome}!', 'Loja da Ana', now()) = 'Oi!', 'perfil "Deus é fiel" ou "Loja..." fica sem nome');
select pg_temp.ok(wa_followup_text('Oi, {nome}!', 'José Silva', now()) = 'Oi, José!' and wa_followup_text('Oi, {nome}!', '⚽ Wesley ⚽', now()) = 'Oi, Wesley!', 'nome de verdade continua');
select pg_temp.ok((select message like '%qual é o seu time%' and message_active like '%Mercado Pago%CEP%' from wa_followup_steps where step = 1), 'primeira retomada com os textos novos');
select pg_temp.ok((select message like '%instagram.com/reis.impressao3d%' and message_active like '%de onde paramos%' from wa_followup_steps where step = 2), 'segunda retomada com o Instagram');
select pg_temp.ok((select message like '%Vou encerrar%' and message_active is null from wa_followup_steps where step = 3), 'encerramento não mudou');
do $$ begin
  begin insert into products (name, slug, price, real_photos) values ('x', 'x-real', 1, '{}'); raise exception 'FALHOU: aceitou objeto';
  exception when check_violation then raise notice 'ok - real_photos só aceita lista'; end;
end $$;
\echo TODOS_OS_TESTES_PASSARAM
