do $$
declare a uuid; b uuid;
begin
  insert into public.products (name, price, version_label) values ('Troféu teste versões', 99.90, 'Simples') returning id into a;
  insert into public.products (name, price, version_of, version_label) values ('Kit teste versões', 120.90, a, 'Completo') returning id into b;
  raise notice 'ok - versão ligada ao produto principal';
  begin
    insert into public.products (name, price, version_of) values ('Versão sem nome', 1, a);
    raise exception 'FALHOU - aceitou versão sem nome';
  exception when check_violation then raise notice 'ok - versão precisa de nome'; end;
  begin
    insert into public.products (name, price, version_of, version_label) values ('Versão da versão', 1, b, 'X');
    raise exception 'FALHOU - aceitou versão de versão';
  exception when check_violation then raise notice 'ok - não aceita versão de versão'; end;
  begin
    update public.products set version_of = b where id = a;
    raise exception 'FALHOU - aceitou ligação em círculo';
  exception when check_violation then raise notice 'ok - não aceita ligação em círculo'; end;
  delete from public.products where id = a;
  if (select version_of from public.products where id = b) is not null then raise exception 'FALHOU - ligação ficou solta'; end if;
  raise notice 'ok - excluir o principal mantém a versão como produto';
end $$;
