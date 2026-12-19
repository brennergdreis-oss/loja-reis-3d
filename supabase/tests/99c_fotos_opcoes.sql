do $$
declare pid uuid;
begin
  insert into public.products (name, price, option_label, option_values, option_images)
    values ('Caneca teste fotos', 10, 'Clube', array['Cruzeiro'], '{"Cruzeiro":"produtos/x.jpg"}') returning id into pid;
  if (select option_images->>'Cruzeiro' from public.products where id = pid) <> 'produtos/x.jpg' then raise exception 'FALHOU - foto da opção'; end if;
  raise notice 'ok - foto por opção';
  begin
    update public.products set option_images = '[]' where id = pid;
    raise exception 'FALHOU - aceitou fotos fora do formato';
  exception when check_violation then raise notice 'ok - fotos das opções em formato certo'; end;
end $$;
