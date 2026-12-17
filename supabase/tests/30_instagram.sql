\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
update instagram_settings set access_token = 'tok', username = 'reis.impressao3d';
insert into instagram_posts (id, media_type, permalink) values ('1', 'IMAGE', 'https://instagram.com/p/x');
select pg_temp.ok((select username from instagram_settings) = 'reis.impressao3d', 'admin salva token do Instagram');
reset role; set role anon; select set_config('request.jwt.claim.sub','', false);
select pg_temp.fails($$select access_token from instagram_settings$$, 'visitante não lê o token');
select pg_temp.ok((select count(*) from instagram_posts) = 1, 'visitante vê posts sincronizados');
select pg_temp.fails($$insert into instagram_posts (id, media_type, permalink) values ('2','IMAGE','https://x')$$, 'visitante não grava posts');
reset role; set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select pg_temp.ok((select count(*) from instagram_settings) = 0, 'não-admin não lê o token');
reset role;
\echo TODOS_OS_TESTES_PASSARAM
