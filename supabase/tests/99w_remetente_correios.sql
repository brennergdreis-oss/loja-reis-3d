-- Remetente da etiqueta dos Correios: só o administrador lê e grava
\set ON_ERROR_STOP on
begin;
create function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$
begin if c is not true then raise exception 'FALHOU: %', m; end if; raise notice 'ok - %', m; end $$;
create function pg_temp.negado(q text) returns boolean language plpgsql as $$
begin execute q; return false; exception when insufficient_privilege then return true; end $$;
update public.shipping_settings set sender = '{"nome":"Reis"}' where id = 1;
select pg_temp.ok((select sender->>'nome' = 'Reis' from public.shipping_settings), 'grava o remetente');
do $$ begin
  update public.shipping_settings set sender = '[]' where id = 1;
  raise exception 'FALHOU: aceitou lista';
exception when check_violation then raise notice 'ok - remetente precisa ser objeto'; end $$;
set local role anon;
select pg_temp.ok(pg_temp.negado('select sender from public.shipping_settings'), 'visitante não lê o endereço da loja');
rollback;
