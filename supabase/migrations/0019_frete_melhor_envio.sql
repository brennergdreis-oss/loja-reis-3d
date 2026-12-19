-- =====================================================================
-- Frete no carrinho pelo Melhor Envio.
-- O cliente digita o CEP no carrinho e vê as opções de entrega (Correios PAC/SEDEX/Mini Envios,
-- Loggi, J&T, Jadlog...) com preço e prazo, a mais barata primeiro. A escolha vai na mensagem
-- do WhatsApp.
-- O token do Melhor Envio fica SÓ no banco (tabela de admin). A cotação é feita aqui dentro,
-- pela extensão http do Supabase, então o token nunca chega ao navegador nem ao código do site.
-- Peso do produto: o informado no produto; senão gramas de filamento + embalagem; senão o padrão.
-- Frete grátis (Brenner, 19/12): a partir de R$ 200 em produtos, a opção mais barata sai grátis
-- para MG, SP, RJ e ES. Em BH (CEP 30000-000 a 31999-999), a partir de R$ 150, entrega por
-- motoboy grátis (o Brenner combina o motoboy). Tudo configurável no Gestor.
-- =====================================================================

do $$ begin
  create extension if not exists http with schema extensions;
exception when others then
  raise notice 'extensão http indisponível neste banco (ok em teste local)';
end $$;

create table public.shipping_settings (
  id smallint primary key default 1 check (id = 1),
  enabled boolean not null default false,          -- mostra o cálculo de frete no carrinho
  me_token text,                                   -- token do Melhor Envio (permissão "shipping-calculate")
  sandbox boolean not null default false,          -- true = ambiente de testes do Melhor Envio
  origin_cep text check (origin_cep is null or origin_cep ~ '^\d{8}$'),
  -- pacote padrão (quando o produto não tem peso/medidas próprios)
  default_weight_g integer not null default 300 check (default_weight_g between 1 and 30000),
  packaging_g integer not null default 60 check (packaging_g between 0 and 5000),
  default_length_cm numeric(6,1) not null default 20 check (default_length_cm between 1 and 100),
  default_width_cm numeric(6,1) not null default 15 check (default_width_cm between 1 and 100),
  default_height_cm numeric(6,1) not null default 10 check (default_height_cm between 1 and 100),
  declare_value boolean not null default true,     -- valor declarado (seguro) = preço dos produtos
  extra_days integer not null default 3 check (extra_days between 0 and 60),       -- prazo de produção somado (Brenner: 3 dias)
  extra_fee numeric(10,2) not null default 0 check (extra_fee between 0 and 1000), -- embalagem/manuseio somado
  free_min numeric(10,2) check (free_min is null or free_min >= 0) default 200,   -- null = sem frete grátis
  free_states text[] not null default array['MG','SP','RJ','ES'],
  local_free_min numeric(10,2) check (local_free_min is null or local_free_min >= 0) default 150, -- null = sem motoboy grátis
  local_cep_from text not null default '30000000' check (local_cep_from ~ '^\d{8}$'),
  local_cep_to text not null default '31999999' check (local_cep_to ~ '^\d{8}$'),
  local_label text not null default 'Entrega por motoboy em Belo Horizonte (combinamos pelo WhatsApp)',
  pickup_enabled boolean not null default true,
  pickup_label text not null default 'Retirar em Belo Horizonte (combinamos pelo WhatsApp)',
  last_quote_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.shipping_settings (id) values (1);
alter table public.shipping_settings enable row level security;
create policy shipping_settings_admin on public.shipping_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create trigger shipping_settings_touch before update on public.shipping_settings
  for each row execute function public.touch_updated_at();
revoke all on public.shipping_settings from anon;
grant select, insert, update on public.shipping_settings to authenticated;

-- Peso e medidas da peça já embalada (opcionais)
alter table public.products
  add column ship_weight_g integer check (ship_weight_g is null or ship_weight_g between 1 and 30000),
  add column ship_length_cm numeric(6,1) check (ship_length_cm is null or ship_length_cm between 1 and 100),
  add column ship_width_cm numeric(6,1) check (ship_width_cm is null or ship_width_cm between 1 and 100),
  add column ship_height_cm numeric(6,1) check (ship_height_cm is null or ship_height_cm between 1 and 100);

-- Chamada HTTP ao Melhor Envio (separada para poder ser simulada nos testes).
create or replace function public.frete_http_post(p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '12000');
  select r.status, r.content into status, content
    from extensions.http((
      'POST', p_url,
      array[extensions.http_header('Authorization', 'Bearer ' || p_token),
            extensions.http_header('Accept', 'application/json'),
            extensions.http_header('User-Agent', 'Loja Reis 3D (https://reis3d.com.br)')],
      'application/json', p_body)::extensions.http_request) r;
end $$;

-- Estado (UF) pelo CEP, pelas faixas dos Correios.
create or replace function public.cep_uf(p_cep text)
returns text language sql immutable as $$
  select case
    when n between 1000000 and 19999999 then 'SP' when n between 20000000 and 28999999 then 'RJ'
    when n between 29000000 and 29999999 then 'ES' when n between 30000000 and 39999999 then 'MG'
    when n between 40000000 and 48999999 then 'BA' when n between 49000000 and 49999999 then 'SE'
    when n between 50000000 and 56999999 then 'PE' when n between 57000000 and 57999999 then 'AL'
    when n between 58000000 and 58999999 then 'PB' when n between 59000000 and 59999999 then 'RN'
    when n between 60000000 and 63999999 then 'CE' when n between 64000000 and 64999999 then 'PI'
    when n between 65000000 and 65999999 then 'MA' when n between 66000000 and 68899999 then 'PA'
    when n between 68900000 and 68999999 then 'AP' when n between 69000000 and 69299999 then 'AM'
    when n between 69300000 and 69399999 then 'RR' when n between 69400000 and 69899999 then 'AM'
    when n between 69900000 and 69999999 then 'AC' when n between 70000000 and 72799999 then 'DF'
    when n between 72800000 and 72999999 then 'GO' when n between 73000000 and 73699999 then 'DF'
    when n between 73700000 and 76799999 then 'GO' when n between 76800000 and 76999999 then 'RO'
    when n between 77000000 and 77999999 then 'TO' when n between 78000000 and 78899999 then 'MT'
    when n between 79000000 and 79999999 then 'MS' when n between 80000000 and 87999999 then 'PR'
    when n between 88000000 and 89999999 then 'SC' when n between 90000000 and 99999999 then 'RS'
  end
  from (select case when p_cep ~ '^\d{8}$' then p_cep::int end as n) x
$$;

-- O carrinho pergunta se o frete está ligado (sem expor nada de configuração interna).
create or replace function public.frete_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'enabled', s.enabled and coalesce(s.me_token, '') <> '' and s.origin_cep is not null,
    'pickup_enabled', s.pickup_enabled, 'pickup_label', s.pickup_label,
    'free_min', s.free_min, 'free_states', to_jsonb(s.free_states), 'local_free_min', s.local_free_min,
    'local_cep_from', s.local_cep_from, 'local_cep_to', s.local_cep_to)
  from public.shipping_settings s where s.id = 1
$$;

-- Cotação. p_items = [{"product_id": "...", "qty": 2}, ...]
-- Devolve {"ok": true, "options": [{id, name, company, price, days}], "cep": "..."} ou {"ok": false, "error": "..."}
create or replace function public.frete_cotar(p_cep text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.shipping_settings;
  cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
  products jsonb;
  n_lines integer;
  n_found integer;
  res record;
  body jsonb;
  opts jsonb := '[]'::jsonb;
  o jsonb;
  pickup jsonb;
  subtotal numeric := 0;
  is_local boolean;
  free_ok boolean;
  local_free boolean;
  extra jsonb := '[]'::jsonb;
begin
  select * into s from public.shipping_settings where id = 1;
  if not (s.enabled and coalesce(s.me_token, '') <> '' and s.origin_cep is not null) then
    return jsonb_build_object('ok', false, 'error', 'O cálculo de frete ainda não está ligado. Combinamos a entrega pelo WhatsApp.');
  end if;
  if cep !~ '^\d{8}$' then
    return jsonb_build_object('ok', false, 'error', 'CEP inválido. Digite os 8 números do CEP.');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 50 then
    return jsonb_build_object('ok', false, 'error', 'Carrinho vazio.');
  end if;

  -- Junta as linhas por produto (a mesma peça com escolhas diferentes vira uma linha só)
  with req as (
    select (x->>'product_id')::uuid as product_id, sum(least(greatest(coalesce((x->>'qty')::int, 1), 1), 99))::int as qty
    from jsonb_array_elements(p_items) x
    where (x->>'product_id') ~* '^[0-9a-f-]{36}$'
    group by 1
  ), grams as (
    select pf.product_id, sum(pf.grams) as g from public.product_filaments pf join req using (product_id) group by 1
  )
  select count(*) filter (where p.id is not null), count(*),
         jsonb_agg(jsonb_build_object(
           'id', p.id,
           'width', coalesce(p.ship_width_cm, s.default_width_cm),
           'height', coalesce(p.ship_height_cm, s.default_height_cm),
           'length', coalesce(p.ship_length_cm, s.default_length_cm),
           'weight', round(coalesce(p.ship_weight_g::numeric, g.g + s.packaging_g, s.default_weight_g::numeric) / 1000.0, 3),
           'insurance_value', case when s.declare_value then p.price else 0 end,
           'quantity', req.qty)) filter (where p.id is not null)
    into n_found, n_lines, products
  from req
  left join public.products p on p.id = req.product_id and p.published
  left join grams g on g.product_id = req.product_id;

  if coalesce(n_found, 0) = 0 or n_found <> n_lines then
    return jsonb_build_object('ok', false, 'error', 'Algum produto do carrinho saiu da loja. Atualize a página.');
  end if;

  -- Frete grátis: pelo total dos produtos (preço do banco, não o do navegador)
  select coalesce(sum((x->>'quantity')::int * p.price), 0) into subtotal
    from jsonb_array_elements(products) x join public.products p on p.id = (x->>'id')::uuid;
  is_local := cep between s.local_cep_from and s.local_cep_to;
  local_free := is_local and s.local_free_min is not null and subtotal >= s.local_free_min;
  free_ok := s.free_min is not null and subtotal >= s.free_min and public.cep_uf(cep) = any (s.free_states);

  begin
    select * into res from public.frete_http_post(
      case when s.sandbox then 'https://sandbox.melhorenvio.com.br' else 'https://melhorenvio.com.br' end || '/api/v2/me/shipment/calculate',
      s.me_token,
      jsonb_build_object('from', jsonb_build_object('postal_code', s.origin_cep),
                         'to', jsonb_build_object('postal_code', cep),
                         'products', products,
                         'options', jsonb_build_object('receipt', false, 'own_hand', false))::text);
  exception when others then
    update public.shipping_settings set last_error = left('Falha ao falar com o Melhor Envio: ' || sqlerrm, 500) where id = 1;
    return jsonb_build_object('ok', false, 'error', 'Não consegui calcular o frete agora. Tente de novo ou combine pelo WhatsApp.');
  end;

  if res.status = 401 then
    update public.shipping_settings set last_error = 'Token do Melhor Envio recusado (vencido ou sem permissão de cotação). Gere outro e cole no Gestor.' where id = 1;
    return jsonb_build_object('ok', false, 'error', 'Não consegui calcular o frete agora. Combinamos a entrega pelo WhatsApp.');
  end if;
  begin
    body := res.content::jsonb;
  exception when others then body := null;
  end;
  if res.status <> 200 or body is null then
    update public.shipping_settings set last_error = left(format('Melhor Envio respondeu %s: %s', res.status, coalesce(res.content, '')), 500) where id = 1;
    return jsonb_build_object('ok', false, 'error', 'Não consegui calcular o frete para esse CEP. Confira o CEP ou combine pelo WhatsApp.');
  end if;
  if jsonb_typeof(body) = 'object' then body := jsonb_build_array(body); end if;

  for o in select x from jsonb_array_elements(body) x loop
    continue when coalesce(o->>'error', '') <> '' or coalesce(o->>'custom_price', o->>'price', '') !~ '^\d+(\.\d+)?$';
    opts := opts || jsonb_build_object(
      'id', o->>'id',
      'name', o->>'name',
      'company', coalesce(o#>>'{company,name}', ''),
      'price', round((coalesce(o->>'custom_price', o->>'price'))::numeric + s.extra_fee, 2),
      'days', coalesce(nullif(o->>'custom_delivery_time', '')::int, nullif(o->>'delivery_time', '')::int) + s.extra_days);
  end loop;
  select coalesce(jsonb_agg(x order by (x->>'price')::numeric, (x->>'days')::int nulls last), '[]'::jsonb) into opts
  from jsonb_array_elements(opts) x;

  update public.shipping_settings set last_quote_at = now(), last_error = null where id = 1;

  -- A mais barata sai grátis
  if free_ok and jsonb_array_length(opts) > 0 then
    opts := jsonb_set(jsonb_set(opts, '{0,price}', '0'::jsonb), '{0,free}', 'true'::jsonb);
  end if;
  -- BH: motoboy grátis (prazo = produção)
  if local_free then
    extra := jsonb_build_array(jsonb_build_object('id', 'motoboy', 'name', s.local_label, 'company', '', 'price', 0, 'days', s.extra_days, 'free', true));
  end if;
  if s.pickup_enabled then
    pickup := jsonb_build_array(jsonb_build_object('id', 'retirada', 'name', s.pickup_label, 'company', '', 'price', 0, 'days', null));
  else pickup := '[]'::jsonb;
  end if;
  if jsonb_array_length(opts) = 0 then
    return jsonb_build_object('ok', jsonb_array_length(extra || pickup) > 0, 'cep', cep, 'options', extra || pickup, 'subtotal', subtotal,
      'error', case when jsonb_array_length(extra) = 0 then 'Nenhuma transportadora atende esse CEP pelo site. Combinamos a entrega pelo WhatsApp.' end);
  end if;
  return jsonb_build_object('ok', true, 'cep', cep, 'options', extra || opts || pickup, 'subtotal', subtotal);
end $$;

-- Cotação pelo nome dos produtos, usada pelo atendente do WhatsApp (o catálogo dele traz nomes).
-- p_items = [{"nome": "Papai Noel de tricô", "quantidade": 2}, ...]
create or replace function public.frete_cotar_nomes(p_cep text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ids jsonb;
  missing text[];
  r jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Informe os produtos e as quantidades.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('product_id', p.id, 'qty', greatest(coalesce((x->>'quantidade')::int, 1), 1))) filter (where p.id is not null), '[]'::jsonb),
         array_agg(x->>'nome') filter (where p.id is null)
    into ids, missing
  from jsonb_array_elements(p_items) x
  left join public.products p on p.published and lower(trim(p.name)) = lower(trim(x->>'nome'));
  if missing is not null then
    return jsonb_build_object('ok', false, 'error', 'Produto não encontrado no catálogo: ' || array_to_string(missing, ', ') || '. Use o nome exato do catálogo.');
  end if;
  r := public.frete_cotar(p_cep, ids);
  return r || jsonb_build_object('regras', public.frete_status());
end $$;

revoke execute on function public.frete_http_post(text, text, text) from public, anon, authenticated;
grant execute on function public.frete_status(), public.frete_cotar(text, jsonb), public.frete_cotar_nomes(text, jsonb), public.cep_uf(text) to anon, authenticated;
