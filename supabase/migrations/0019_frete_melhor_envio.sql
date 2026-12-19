-- =====================================================================
-- Frete no carrinho pelo Melhor Envio.
-- O cliente digita o CEP no carrinho e vê as opções de entrega (Correios PAC/SEDEX/Mini Envios,
-- Loggi, J&T, Jadlog...) com preço e prazo, a mais barata primeiro. A escolha vai na mensagem
-- do WhatsApp.
-- O token do Melhor Envio fica SÓ no banco (tabela de admin). A cotação é feita aqui dentro,
-- pela extensão http do Supabase, então o token nunca chega ao navegador nem ao código do site.
-- Peso do produto: o informado no produto; senão gramas de filamento + embalagem; senão o padrão.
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

-- O carrinho pergunta se o frete está ligado (sem expor nada de configuração interna).
create or replace function public.frete_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'enabled', s.enabled and coalesce(s.me_token, '') <> '' and s.origin_cep is not null,
    'pickup_enabled', s.pickup_enabled, 'pickup_label', s.pickup_label)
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

  if s.pickup_enabled then
    pickup := jsonb_build_array(jsonb_build_object('id', 'retirada', 'name', s.pickup_label, 'company', '', 'price', 0, 'days', null));
  else pickup := '[]'::jsonb;
  end if;
  if jsonb_array_length(opts) = 0 then
    return jsonb_build_object('ok', jsonb_array_length(pickup) > 0, 'cep', cep, 'options', pickup,
      'error', 'Nenhuma transportadora atende esse CEP pelo site. Combinamos a entrega pelo WhatsApp.');
  end if;
  return jsonb_build_object('ok', true, 'cep', cep, 'options', opts || pickup);
end $$;

revoke execute on function public.frete_http_post(text, text, text) from public, anon, authenticated;
grant execute on function public.frete_status(), public.frete_cotar(text, jsonb) to anon, authenticated;
