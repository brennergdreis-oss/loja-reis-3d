do $$
declare pid uuid;
begin
  insert into public.products (name, price, option_label, option_values)
    values ('Caneca teste opções', 10, 'Clube', array['Cruzeiro','Atlético']) returning id into pid;
  if (select cardinality(option_values) from public.products where id = pid) <> 2 then raise exception 'FALHOU - opções não salvas'; end if;
  raise notice 'ok - produto com opções';
  begin
    insert into public.products (name, price, option_values) values ('Sem rótulo', 10, array['A']);
    raise exception 'FALHOU - aceitou opções sem rótulo';
  exception when check_violation then raise notice 'ok - opções exigem rótulo'; end;
  insert into public.products (name, price) values ('Produto sem opções', 5);
  raise notice 'ok - produto sem opções continua igual';
end $$;
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'wa_bot_context' and prosrc like '%option_values%') then raise exception 'FALHOU - atendente sem opções'; end if;
  raise notice 'ok - atendente do WhatsApp recebe as opções';
end $$;
