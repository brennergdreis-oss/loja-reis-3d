-- Segunda escolha do produto (troféu de kimono: cor do kimono, depois cor da faixa)
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;

insert into public.products (id, name, price, option_label, option_values, option2_label, option2_values)
  values ('abababab-0000-0000-0000-000000000001', 'Troféu teste', 99.90, 'Cor do kimono', array['Azul','Branco','Preto'], 'Cor da faixa', array['Branca','Azul','Roxa','Marrom','Preta']);
do $$ begin
  insert into public.products (name, price, option2_label, option2_values) values ('Só a segunda', 10, 'Cor da faixa', array['Azul']);
  raise exception 'FALHOU: aceitou segunda escolha sem a primeira';
exception when check_violation then raise notice 'ok - segunda escolha exige a primeira'; end $$;

-- site
set role anon; select set_config('request.jwt.claim.sub','', false);
do $$ declare r jsonb; b jsonb := '{"nome":"Rita Faixa","whatsapp":"31977001122","pagamento":"pix","entrega":"retirada"}'; begin
  r := loja_checkout(b || '{"itens":[{"product_id":"abababab-0000-0000-0000-000000000001","qty":1,"option":"Azul"}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%escolha de cor da faixa em "Troféu teste"%', 'site: sem a cor da faixa o pedido é recusado');
  r := loja_checkout(b || '{"itens":[{"product_id":"abababab-0000-0000-0000-000000000001","qty":1,"option2":"Roxa"}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%escolha de cor do kimono%', 'site: sem a cor do kimono o pedido é recusado');
  r := loja_checkout(b || '{"itens":[{"product_id":"abababab-0000-0000-0000-000000000001","qty":1,"option":"Azul","option2":"Verde"}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean, 'site: cor de faixa fora da lista é recusada');
  r := loja_checkout(b || '{"itens":[{"product_id":"abababab-0000-0000-0000-000000000001","qty":1,"option":"Azul","option2":"Roxa"}]}');
  perform pg_temp.ok((r->>'ok')::boolean, 'site: pedido com as duas cores');
end $$;
reset role;
select pg_temp.ok((select i.description = 'Cor do kimono: Azul · Cor da faixa: Roxa' from order_items i join site_orders s on s.order_id = i.order_id
  where s.whatsapp = '5531977001122'), 'site: as duas cores vão escritas no pedido');

-- robô
insert into public.wa_conversations (id, wa_id, profile_name) values ('abababab-0000-0000-0000-0000000000c1', '5531977003344', 'Leo');
insert into public.wa_messages (id, conversation_id, direction, author, body)
  values ('abababab-0000-0000-0000-0000000000a1', 'abababab-0000-0000-0000-0000000000c1', 'in', 'cliente', 'quero fechar');
insert into public.wa_bot_jobs (id, conversation_id, message_id)
  values ('abababab-0000-0000-0000-0000000000b1', 'abababab-0000-0000-0000-0000000000c1', 'abababab-0000-0000-0000-0000000000a1');
update public.whatsapp_settings set bot_enabled = true where id = 1;
set role anon;
do $$ declare r jsonb; b jsonb := '{"nome_completo":"Leo Souza","cep":"","endereco":"","entrega":{"tipo":"retirada","descricao":"","valor":0},"corrigir_pedido":0}'; begin
  r := wa_bot_context('abababab-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select x#>>'{escolha2,o_cliente_escolhe}' = 'Cor da faixa' and jsonb_array_length(x#>'{escolha2,opcoes}') = 5
    from jsonb_array_elements(r->'catalog') x where x->>'nome' = 'Troféu teste'), 'robô recebe as cores da faixa');
  r := wa_bot_order('abababab-0000-0000-0000-0000000000b1', b || '{"itens":[{"nome":"Troféu teste","quantidade":1,"escolha":"preto","escolha2":"","observacao":""}]}');
  perform pg_temp.ok(not (r->>'ok')::boolean and r->>'error' like '%cor da faixa de "Troféu teste" (opções: Branca, Azul, Roxa, Marrom, Preta)%', 'robô: falta a faixa, lista as cores');
  r := wa_bot_order('abababab-0000-0000-0000-0000000000b1', b || '{"itens":[{"nome":"Troféu teste","quantidade":1,"escolha":"preto","escolha2":"marrom","observacao":""}]}');
  perform pg_temp.ok((r->>'ok')::boolean, 'robô: pedido com as duas cores');
end $$;
reset role;
select pg_temp.ok((select i.description = 'Cor do kimono: Preto · Cor da faixa: Marrom' from order_items i join wa_bot_orders w on w.order_id = i.order_id
  where w.conversation_id = 'abababab-0000-0000-0000-0000000000c1'), 'robô: as duas cores vão escritas no pedido');
\echo TODOS_OS_TESTES_PASSARAM
