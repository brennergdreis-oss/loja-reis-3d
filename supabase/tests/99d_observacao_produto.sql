do $$
declare pid uuid;
begin
  insert into public.products (name, price, note_label) values ('Caneca teste observação', 10, 'Nome para personalizar') returning id into pid;
  if (select note_label from public.products where id = pid) <> 'Nome para personalizar' then raise exception 'FALHOU - observação'; end if;
  raise notice 'ok - produto pede observação';
  begin
    update public.products set note_label = '  ' where id = pid;
    raise exception 'FALHOU - aceitou rótulo vazio';
  exception when check_violation then raise notice 'ok - rótulo da observação não pode ser vazio'; end;
end $$;
