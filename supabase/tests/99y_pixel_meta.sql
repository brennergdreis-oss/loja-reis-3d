-- Pixel da Meta: visitante lê o ID, mas só o administrador muda
\set ON_ERROR_STOP on
begin;
create function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$
begin if c is not true then raise exception 'FALHOU: %', m; end if; raise notice 'ok - %', m; end $$;
select pg_temp.ok((select meta_pixel_id is null from public.store_settings where id = 1), 'pixel começa desligado');
update public.store_settings set meta_pixel_id = '1234567890123456' where id = 1;
do $$ begin
  update public.store_settings set meta_pixel_id = 'abc' where id = 1;
  raise exception 'FALHOU: aceitou ID inválido';
exception when check_violation then raise notice 'ok - ID só com números'; end $$;
set local role anon;
select pg_temp.ok((select meta_pixel_id = '1234567890123456' from public.store_settings where id = 1), 'site lê o ID');
do $$ begin
  update public.store_settings set meta_pixel_id = '9999999999999999' where id = 1;
exception when insufficient_privilege then null; end $$;
select pg_temp.ok((select meta_pixel_id = '1234567890123456' from public.store_settings where id = 1), 'visitante não troca o ID');
rollback;
