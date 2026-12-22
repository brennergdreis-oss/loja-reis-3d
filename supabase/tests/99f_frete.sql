-- Frete no carrinho (Melhor Envio). A chamada HTTP é simulada.
create table public._frete_calls (url text, token text, body jsonb);
grant all on public._frete_calls to anon, authenticated;
create table public._frete_resp (status int, content text);
grant all on public._frete_resp to anon, authenticated;
insert into public._frete_resp values (200, '[
  {"id": 1, "name": "PAC", "price": "21.90", "delivery_time": 6, "company": {"name": "Correios"}},
  {"id": 2, "name": "SEDEX", "price": "35.10", "delivery_time": 2, "company": {"name": "Correios"}},
  {"id": 17, "name": "Mini Envios", "error": "Peso excede o limite", "company": {"name": "Correios"}},
  {"id": 31, "name": "Loggi Express", "price": "12.72", "custom_price": "12.72", "delivery_time": 4, "company": {"name": "Loggi"}}
]');
create or replace function public.frete_http_post(p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public as $$
begin
  insert into public._frete_calls values (p_url, p_token, p_body::jsonb);
  select r.status, r.content into status, content from public._frete_resp r limit 1;
end $$;
revoke execute on function public.frete_http_post(text, text, text) from public, anon, authenticated;

insert into public.products (id, name, price) values ('aaaaaaaa-0000-0000-0000-000000000001', 'Frete enfeite', 14.90);
insert into public.products (id, name, price, ship_weight_g, ship_length_cm, ship_width_cm, ship_height_cm)
  values ('aaaaaaaa-0000-0000-0000-000000000002', 'Frete caneca', 49.90, 450, 14, 14, 16);
insert into public.filaments (id, brand, material, color) values ('bbbbbbbb-0000-0000-0000-000000000001', 'T', 'PLA', 'Frete');
insert into public.product_filaments values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 40);

set role anon;
do $$ declare r jsonb; begin
  if (public.frete_status()->>'enabled')::boolean then raise exception 'FALHOU - frete ligado sem token'; end if;
  r := public.frete_cotar('30140-000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]');
  if (r->>'ok')::boolean or exists (select 1 from public._frete_calls) then raise exception 'FALHOU - cotou sem configuração: %', r; end if;
  raise notice 'ok - frete desligado até configurar o token';
  begin
    perform 1 from public.shipping_settings;
    raise exception 'FALHOU - visitante leu o token do frete';
  exception when insufficient_privilege then raise notice 'ok - visitante não lê o token do Melhor Envio'; end;
  begin
    perform public.frete_http_post('https://x', 'y', '{}');
    raise exception 'FALHOU - visitante chamou o Melhor Envio direto';
  exception when insufficient_privilege then raise notice 'ok - visitante não chama o Melhor Envio direto'; end;
end $$;
reset role;

update public.shipping_settings set enabled = true, me_token = 'tok-123', origin_cep = '30110000', extra_days = 3, extra_fee = 1.5;

set role anon;
do $$ declare r jsonb; c jsonb; opts jsonb; begin
  if not (public.frete_status()->>'enabled')::boolean then raise exception 'FALHOU - frete não ligou'; end if;
  r := public.frete_cotar('abc', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1}]');
  if (r->>'ok')::boolean or r->>'error' not like 'CEP inválido%' then raise exception 'FALHOU - aceitou CEP inválido'; end if;
  raise notice 'ok - CEP inválido recusado';

  r := public.frete_cotar('30140-000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":1},
    {"product_id":"aaaaaaaa-0000-0000-0000-000000000001","qty":2},{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]');
  if not (r->>'ok')::boolean then raise exception 'FALHOU - cotação: %', r; end if;
  -- BH abaixo de R$ 150: motoboy a combinar vem primeiro (0030); o resto continua igual
  if r->'options'->0->>'id' <> 'motoboy_a_combinar' then raise exception 'FALHOU - motoboy a combinar em BH: %', r; end if;
  opts := (r->'options') - 0;
  if jsonb_array_length(opts) <> 4 then raise exception 'FALHOU - opções: %', opts; end if;
  if opts->0->>'company' <> 'Loggi' or (opts->0->>'price')::numeric <> 14.22 or (opts->0->>'days')::int <> 7 then raise exception 'FALHOU - mais barata primeiro com taxa e prazo: %', opts->0; end if;
  if opts->1->>'name' <> 'PAC' or opts->2->>'name' <> 'SEDEX' then raise exception 'FALHOU - ordem por preço: %', opts; end if;
  if opts->3->>'id' <> 'retirada' or (opts->3->>'price')::numeric <> 0 then raise exception 'FALHOU - retirada no fim: %', opts; end if;
  if opts::text like '%Mini Envios%' then raise exception 'FALHOU - serviço com erro apareceu'; end if;
  raise notice 'ok - opções da mais barata para a mais cara, com prazo de produção e taxa somados, e retirada';
  if r->>'cep' <> '30140000' then raise exception 'FALHOU - cep'; end if;
end $$;
reset role;

do $$ declare c record; p1 jsonb; p2 jsonb; begin
  select * into c from public._frete_calls order by ctid desc limit 1;
  if c.token <> 'tok-123' or c.url <> 'https://melhorenvio.com.br/api/v2/me/shipment/calculate' then raise exception 'FALHOU - url/token: %', c.url; end if;
  if c.body#>>'{from,postal_code}' <> '30110000' or c.body#>>'{to,postal_code}' <> '30140000' then raise exception 'FALHOU - CEPs'; end if;
  select x into p1 from jsonb_array_elements(c.body->'products') x where x->>'id' = 'aaaaaaaa-0000-0000-0000-000000000001';
  select x into p2 from jsonb_array_elements(c.body->'products') x where x->>'id' = 'aaaaaaaa-0000-0000-0000-000000000002';
  if (p1->>'quantity')::int <> 3 then raise exception 'FALHOU - quantidade somada: %', p1; end if;
  if (p1->>'weight')::numeric <> 0.100 then raise exception 'FALHOU - peso pelo filamento + embalagem: %', p1; end if;
  if (p1->>'length')::numeric <> 20 or (p1->>'insurance_value')::numeric <> 14.90 then raise exception 'FALHOU - medidas padrão/valor: %', p1; end if;
  if (p2->>'weight')::numeric <> 0.450 or (p2->>'height')::numeric <> 16 then raise exception 'FALHOU - peso/medida do produto: %', p2; end if;
  if (select last_quote_at from public.shipping_settings) is null then raise exception 'FALHOU - última cotação'; end if;
  raise notice 'ok - peso pelo produto ou pelo filamento + embalagem, quantidades somadas';
end $$;

-- Produto despublicado
update public.products set published = false where id = 'aaaaaaaa-0000-0000-0000-000000000002';
set role anon;
do $$ declare r jsonb; begin
  r := public.frete_cotar('30140000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]');
  if (r->>'ok')::boolean then raise exception 'FALHOU - cotou produto fora da loja'; end if;
  raise notice 'ok - produto fora da loja não é cotado';
end $$;
reset role;

-- Token vencido
update public.products set published = true where id = 'aaaaaaaa-0000-0000-0000-000000000002';
update public._frete_resp set status = 401, content = '{"message":"Unauthenticated."}';
set role anon;
do $$ declare r jsonb; begin
  r := public.frete_cotar('01310100', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]');
  if (r->>'ok')::boolean then raise exception 'FALHOU - 401 virou ok'; end if;
  -- em BH, mesmo sem transportadora, ainda dá motoboy a combinar e retirada
  r := public.frete_cotar('30140000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]');
  if not (r->>'ok')::boolean or r->'options'->0->>'id' <> 'motoboy_a_combinar' or r->'options'->1->>'id' <> 'retirada' then raise exception 'FALHOU - BH sem transportadora: %', r; end if;
end $$;
reset role;
do $$ begin
  if (select last_error from public.shipping_settings) not like 'Token do Melhor Envio recusado%' then raise exception 'FALHOU - erro do token não registrado'; end if;
  raise notice 'ok - token vencido avisa no Gestor e o cliente combina pelo WhatsApp';
end $$;

-- Nenhuma transportadora atende: sobra a retirada
update public._frete_resp set status = 200, content = '[{"id":1,"name":"PAC","error":"CEP não atendido"}]';
set role anon;
do $$ declare r jsonb; begin
  r := public.frete_cotar('69000000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":1}]');
  if not (r->>'ok')::boolean or jsonb_array_length(r->'options') <> 1 or r->'options'->0->>'id' <> 'retirada' then raise exception 'FALHOU - sem transportadora: %', r; end if;
  raise notice 'ok - sem transportadora para o CEP, oferece retirada e avisa';
end $$;
reset role;

-- Frete grátis
update public._frete_resp set status = 200, content = '[
  {"id": 1, "name": "PAC", "price": "21.90", "delivery_time": 6, "company": {"name": "Correios"}},
  {"id": 31, "name": "Express", "price": "12.72", "delivery_time": 4, "company": {"name": "Loggi"}}]';
set role anon;
do $$ declare r jsonb; begin
  if public.cep_uf('30140000') <> 'MG' or public.cep_uf('01310100') <> 'SP' or public.cep_uf('40000000') <> 'BA' or public.cep_uf('x') is not null then raise exception 'FALHOU - UF pelo CEP'; end if;
  -- 3 canecas = 149,70: BH ainda paga
  r := public.frete_cotar('30140000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":3}]');
  if r->'options'->0->>'id' <> 'motoboy_a_combinar' or (r->'options'->0->>'faltam_para_gratis')::numeric <> 0.30
     or (r->'options')::text like '%"id": "motoboy"%' or (r->'options'->1->>'price')::numeric = 0 then raise exception 'FALHOU - grátis abaixo de 150: %', r; end if;
  -- 4 canecas = 199,60: BH ganha motoboy grátis primeiro; transportadora ainda paga
  r := public.frete_cotar('30140000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":4}]');
  if r->'options'->0->>'id' <> 'motoboy' or (r->'options'->0->>'price')::numeric <> 0 or (r->'options'->0->>'days')::int <> 3 then raise exception 'FALHOU - motoboy grátis em BH: %', r; end if;
  if (r->'options'->1->>'price')::numeric = 0 then raise exception 'FALHOU - transportadora grátis abaixo de 200'; end if;
  raise notice 'ok - BH: motoboy grátis a partir de R$ 150';
  -- SP abaixo de 200: paga; sem motoboy
  r := public.frete_cotar('01310100', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":4}]');
  if r::text like '%motoboy%' or (r->'options'->0->>'price')::numeric = 0 then raise exception 'FALHOU - SP abaixo de 200: %', r; end if;
  -- SP com 5 canecas = 249,50: a mais barata grátis, a outra paga
  r := public.frete_cotar('01310100', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":5}]');
  if r->'options'->0->>'company' <> 'Loggi' or (r->'options'->0->>'price')::numeric <> 0 or not (r->'options'->0->>'free')::boolean then raise exception 'FALHOU - mais barata grátis: %', r; end if;
  if (r->'options'->1->>'price')::numeric = 0 then raise exception 'FALHOU - só a mais barata é grátis'; end if;
  raise notice 'ok - a partir de R$ 200 a mais barata sai grátis no Sudeste';
  -- Bahia: não está nos estados
  r := public.frete_cotar('40000000', '[{"product_id":"aaaaaaaa-0000-0000-0000-000000000002","qty":5}]');
  if (r->'options'->0->>'price')::numeric = 0 then raise exception 'FALHOU - grátis fora dos estados'; end if;
  raise notice 'ok - fora de MG/SP/RJ/ES o frete é cobrado';
end $$;
reset role;

-- Cotação pelo nome (atendente do WhatsApp)
set role anon;
do $$ declare r jsonb; begin
  r := public.frete_cotar_nomes('01310100', '[{"nome":"frete CANECA ","quantidade":5}]');
  if not (r->>'ok')::boolean or (r->'options'->0->>'price')::numeric <> 0 or (r#>>'{regras,free_min}')::numeric <> 200 then raise exception 'FALHOU - cotação pelo nome: %', r; end if;
  r := public.frete_cotar_nomes('01310100', '[{"nome":"Produto que não existe","quantidade":1}]');
  if (r->>'ok')::boolean or r->>'error' not like '%não encontrado%' then raise exception 'FALHOU - nome inexistente: %', r; end if;
  raise notice 'ok - atendente cota o frete pelo nome do produto, com as regras de frete grátis';
end $$;
reset role;
