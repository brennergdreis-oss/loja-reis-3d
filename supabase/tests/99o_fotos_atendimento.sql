-- Fotos do atendimento: só o administrador lê, envia e apaga
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
grant select, insert, delete on storage.objects to anon, authenticated;
select pg_temp.ok((select not public from storage.buckets where id = 'atendimento'), 'bucket das fotos do atendimento é privado');
create temp table adm as select user_id from public.admins limit 1;
select set_config('request.jwt.claim.sub', (select user_id::text from adm), false);
set role authenticated;
insert into storage.objects (bucket_id, name) values ('atendimento', 'c/foto.jpg');
select pg_temp.ok((select count(*) = 1 from storage.objects where bucket_id = 'atendimento'), 'administrador guarda e vê a foto');
select set_config('request.jwt.claim.sub', gen_random_uuid()::text, false);
select pg_temp.ok((select count(*) = 0 from storage.objects where bucket_id = 'atendimento'), 'outro usuário não vê a foto');
do $$ begin
  insert into storage.objects (bucket_id, name) values ('atendimento', 'c/x.jpg');
  raise exception 'FALHOU: outro usuário gravou foto';
exception when insufficient_privilege then raise notice 'ok - outro usuário não grava foto'; end $$;
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.ok((select count(*) = 0 from storage.objects where bucket_id = 'atendimento'), 'visitante não vê a foto');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
