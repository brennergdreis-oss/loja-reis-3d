-- =====================================================================
-- Marketplaces (Mercado Livre, Shopee, TikTok Shop e outros)
-- - marketplaces: cada plataforma, com a conta (CPF/CNPJ), situação e a
--   conexão com a API (credenciais do app e tokens; só o admin lê).
-- - marketplace_fee_rules: regras de tarifa somadas na venda. Cada regra vale
--   para um tipo de anúncio e/ou categoria (vazio = todos) e uma faixa de preço:
--   percentual + valor fixo por unidade (com teto opcional).
-- - business_settings.sales_tax_pct: imposto sobre a venda (ex.: Simples Nacional).
-- - marketplace_listings: o produto anunciado em cada plataforma (preço,
--   tipo de anúncio, categoria, envio, embalagem, ID do anúncio para ligar os
--   pedidos importados) e marketplace_listings_v com taxa, imposto, custo e lucro.
-- - Pedidos importados (marketplace_ingest_orders): entram em Pedidos como
--   "Aguardando" (vão para a Produção pelas regras de sempre). O repasse da
--   plataforma é registrado à mão (marketplace_mark_received): entra a venda
--   e sai a tarifa no fluxo de caixa. Nada vira Pago sozinho.
-- =====================================================================

create table public.marketplaces (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null check (length(trim(name)) > 0),
  position int not null default 0,
  provider text not null default 'manual' check (provider in ('mercadolivre','shopee','tiktok','manual')),
  status text not null default 'preparacao' check (status in ('preparacao','ativo','pausado')),
  account_type text check (account_type in ('cpf','cnpj')),
  store_url text check (store_url is null or store_url ~* '^https://'),
  default_shipping_cost numeric(12,2) not null default 0 check (default_shipping_cost >= 0),
  fees_checked_on date,
  fees_source text,
  notes text,
  -- conexão com a API (app de desenvolvedor criado pelo dono da conta)
  app_id text,                 -- ML: client_id · Shopee: partner_id · TikTok: app_key
  app_secret text,             -- ML: client_secret · Shopee: partner_key · TikTok: app_secret
  redirect_uri text,
  oauth_state text,
  access_token text,
  refresh_token text,
  token_expires_at timestamptz,
  seller_id text,              -- ML: user_id · Shopee: shop_id · TikTok: shop_cipher
  seller_name text,
  connected_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger marketplaces_touch before update on public.marketplaces
  for each row execute function public.touch_updated_at();

create table public.marketplace_fee_rules (
  id uuid primary key default gen_random_uuid(),
  marketplace_id uuid not null references public.marketplaces(id) on delete cascade,
  position int not null default 0,
  label text not null check (length(trim(label)) > 0),
  listing_type text,           -- null = todos os tipos de anúncio
  category text,               -- null = todas as categorias
  price_min numeric(12,2) not null default 0 check (price_min >= 0),
  price_max numeric(12,2) check (price_max is null or price_max > price_min),  -- até menos de
  pct numeric(7,3) not null default 0 check (pct >= 0 and pct < 100),
  fixed_fee numeric(12,2) not null default 0 check (fixed_fee >= 0),
  max_fee numeric(12,2) check (max_fee is null or max_fee >= 0),              -- teto desta regra por unidade
  notes text,
  created_at timestamptz not null default now()
);
create index marketplace_fee_rules_mkt_idx on public.marketplace_fee_rules (marketplace_id, position);

alter table public.business_settings
  add column sales_tax_pct numeric(7,3) check (sales_tax_pct is null or (sales_tax_pct >= 0 and sales_tax_pct < 100)),
  add column tax_regime text;

create table public.marketplace_listings (
  id uuid primary key default gen_random_uuid(),
  marketplace_id uuid not null references public.marketplaces(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  listing_type text,
  category text,
  price numeric(12,2) not null check (price > 0),
  shipping_cost numeric(12,2) check (shipping_cost is null or shipping_cost >= 0),  -- null = padrão da plataforma
  extra_cost numeric(12,2) not null default 0 check (extra_cost >= 0),           -- embalagem etc.
  status text not null default 'rascunho' check (status in ('rascunho','publicado','pausado')),
  external_id text,            -- ID do anúncio na plataforma (MLB..., item_id, product_id)
  sku text,
  url text check (url is null or url ~* '^https://'),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index marketplace_listings_uq on public.marketplace_listings (marketplace_id, product_id, coalesce(listing_type, ''));
create unique index marketplace_listings_ext_uq on public.marketplace_listings (marketplace_id, external_id) where external_id is not null;
create trigger marketplace_listings_touch before update on public.marketplace_listings
  for each row execute function public.touch_updated_at();

-- Pedidos e clientes vindos das plataformas
alter table public.orders
  add column marketplace_id uuid references public.marketplaces(id) on delete restrict,
  add column external_order_id text,
  add column marketplace_status text,
  add column marketplace_fee numeric(12,2) check (marketplace_fee is null or marketplace_fee >= 0),
  add column marketplace_received_at timestamptz;
alter table public.orders drop constraint orders_delivery_method_check;
alter table public.orders add constraint orders_delivery_method_check
  check (delivery_method in ('retira_local','correios_sedex','entrega','plataforma'));
create unique index orders_marketplace_uq on public.orders (marketplace_id, external_order_id) where marketplace_id is not null;
alter table public.customers add column marketplace_ref text;
create unique index customers_marketplace_ref_uq on public.customers (marketplace_ref) where marketplace_ref is not null;

-- ---------------------------------------------------------------------
-- Cálculos (fonte única; a tela usa as mesmas fórmulas em src/lib/marketplaces.ts)
-- ---------------------------------------------------------------------
-- Tarifa da plataforma por unidade: soma das regras que valem para o tipo, a categoria e o preço
create or replace function public.marketplace_fee(p_marketplace uuid, p_listing_type text, p_category text, p_price numeric)
returns numeric language sql stable as $$
  select coalesce(sum(case when r.max_fee is null then f else least(f, r.max_fee) end), 0)
    from public.marketplace_fee_rules r
    cross join lateral (select round(p_price * r.pct / 100 + r.fixed_fee, 2) as f) x
   where r.marketplace_id = p_marketplace
     and (r.listing_type is null or r.listing_type = p_listing_type)
     and (r.category is null or r.category = p_category)
     and p_price >= r.price_min and (r.price_max is null or p_price < r.price_max)
$$;

-- Custo de produção do produto: último cálculo salvo em Precificação
create or replace function public.product_cost(p_product uuid)
returns numeric language sql stable as $$
  select total_cost from public.pricing_calcs_v where product_id = p_product order by created_at desc limit 1
$$;

-- Lucro por unidade vendendo na plataforma a um preço
create or replace function public.marketplace_profit(p_marketplace uuid, p_listing_type text, p_category text,
  p_price numeric, p_shipping numeric, p_extra numeric, p_cost numeric)
returns numeric language sql stable as $$
  select round(p_price - public.marketplace_fee(p_marketplace, p_listing_type, p_category, p_price)
         - coalesce(p_shipping, 0) - coalesce(p_extra, 0) - coalesce(p_cost, 0)
         - round(p_price * coalesce((select sales_tax_pct from public.business_settings where id = 1), 0) / 100, 2), 2)
$$;

-- Menor preço terminado em ,90 que dá pelo menos o lucro desejado (null se não achar até R$ 5.000)
create or replace function public.marketplace_suggest_price(p_marketplace uuid, p_listing_type text, p_category text,
  p_shipping numeric, p_extra numeric, p_cost numeric, p_target numeric)
returns numeric language sql stable as $$
  select min(n + 0.90) from generate_series(0, 4999) n
   where public.marketplace_profit(p_marketplace, p_listing_type, p_category, n + 0.90, p_shipping, p_extra, p_cost) >= p_target
$$;

create or replace view public.marketplace_listings_v with (security_invoker = true) as
select l.*, p.name as product_name, p.price as store_price, m.name as marketplace_name,
  coalesce(l.shipping_cost, m.default_shipping_cost) as shipping_used,
  public.marketplace_fee(l.marketplace_id, l.listing_type, l.category, l.price) as fee,
  round(l.price * coalesce(b.sales_tax_pct, 0) / 100, 2) as tax,
  c.cost,
  public.marketplace_profit(l.marketplace_id, l.listing_type, l.category, l.price,
    coalesce(l.shipping_cost, m.default_shipping_cost), l.extra_cost, c.cost) as profit,
  -- lucro que a mesma peça dá vendida na loja (preço da loja - imposto - custo)
  round(p.price - round(p.price * coalesce(b.sales_tax_pct, 0) / 100, 2) - coalesce(c.cost, 0), 2) as store_profit
from public.marketplace_listings l
join public.products p on p.id = l.product_id
join public.marketplaces m on m.id = l.marketplace_id
cross join (select sales_tax_pct from public.business_settings where id = 1) b
cross join lateral (select public.product_cost(l.product_id) as cost) c;

-- Visão segura das plataformas (sem segredos), para listas e telas
create or replace view public.marketplaces_v with (security_invoker = true) as
select id, slug, name, position, provider, status, account_type, store_url, default_shipping_cost,
  fees_checked_on, fees_source, notes, app_id, redirect_uri, seller_id, seller_name, connected_at,
  last_sync_at, last_error, (app_secret is not null and app_secret <> '') as has_secret,
  (access_token is not null) as connected, token_expires_at
from public.marketplaces;

-- ---------------------------------------------------------------------
-- Importação de pedidos
-- p: [{ external_id, status, created_at?, buyer: { ref, name, phone? }, address?, fee?, shipping?,
--       items: [{ external_item_id?, sku?, title, quantity, unit_price }] }]
-- status normalizado: 'pago' | 'cancelado' | 'pendente' (ainda não pago) | outro texto da plataforma
-- ---------------------------------------------------------------------
create or replace function public.marketplace_ingest_orders(p_marketplace uuid, p jsonb)
returns jsonb language plpgsql security invoker as $$
declare
  m public.marketplaces; o jsonb; it jsonb; v_order uuid; v_customer uuid; v_ref text; v_prod uuid;
  v_new int := 0; v_upd int := 0; v_skip int := 0; v_unlinked int := 0; pos int; v_status text;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into m from public.marketplaces where id = p_marketplace;
  if not found then raise exception 'Plataforma não encontrada.'; end if;

  for o in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    v_status := coalesce(o->>'status', '');
    select id into v_order from public.orders where marketplace_id = m.id and external_order_id = o->>'external_id';
    if found then
      update public.orders set marketplace_status = v_status,
             marketplace_fee = coalesce(nullif(o->>'fee','')::numeric, marketplace_fee)
       where id = v_order and (marketplace_status is distinct from v_status
             or marketplace_fee is distinct from coalesce(nullif(o->>'fee','')::numeric, marketplace_fee));
      if found then v_upd := v_upd + 1; end if;
      continue;
    end if;
    -- só entram pedidos pagos (não cria pedido cancelado ou sem pagamento)
    if v_status <> 'pago' or jsonb_array_length(coalesce(o->'items','[]'::jsonb)) = 0 then
      v_skip := v_skip + 1; continue;
    end if;

    v_ref := m.slug || ':' || coalesce(nullif(o->'buyer'->>'ref',''), 'pedido-' || (o->>'external_id'));
    select id into v_customer from public.customers where marketplace_ref = v_ref;
    if not found then
      insert into public.customers (name, phone, address, notes, marketplace_ref)
      values (coalesce(nullif(trim(o->'buyer'->>'name'),''), 'Cliente ' || m.name),
              nullif(o->'buyer'->>'phone',''), nullif(o->>'address',''),
              'Comprador do ' || m.name, v_ref)
      returning id into v_customer;
    end if;

    insert into public.orders (customer_id, delivery_method, delivery_info, shipping, notes,
                               marketplace_id, external_order_id, marketplace_status, marketplace_fee, created_at)
    values (v_customer, 'plataforma', nullif(o->>'address',''), 0,
            format('Pedido %s nº %s', m.name, o->>'external_id'),
            m.id, o->>'external_id', v_status, nullif(o->>'fee','')::numeric,
            coalesce(nullif(o->>'created_at','')::timestamptz, now()))
    returning id into v_order;
    pos := 0;
    for it in select * from jsonb_array_elements(o->'items') loop
      select l.product_id into v_prod from public.marketplace_listings l
       where l.marketplace_id = m.id
         and ((nullif(it->>'external_item_id','') is not null and l.external_id = it->>'external_item_id')
           or (nullif(it->>'sku','') is not null and l.sku = it->>'sku'))
       order by (l.external_id = it->>'external_item_id') desc nulls last limit 1;
      if v_prod is null then v_unlinked := v_unlinked + 1; end if;
      insert into public.order_items (order_id, product_id, name, quantity, unit_price, position)
      values (v_order, v_prod, coalesce(nullif(trim(it->>'title'),''), 'Item ' || m.name),
              greatest((it->>'quantity')::numeric, 1), (it->>'unit_price')::numeric, pos);
      v_prod := null; pos := pos + 1;
    end loop;
    v_new := v_new + 1;
  end loop;

  update public.marketplaces set last_sync_at = now(), last_error = null where id = m.id;
  return jsonb_build_object('novos', v_new, 'atualizados', v_upd, 'ignorados', v_skip, 'itens_sem_produto', v_unlinked);
end $$;

-- Repasse da plataforma recebido: registra a venda (pagamento) e a tarifa como saída no caixa
create or replace function public.marketplace_mark_received(p_order uuid, p_fee numeric default null, p_paid_on date default current_date)
returns void language plpgsql security invoker as $$
declare o public.orders; v_name text; v_balance numeric; v_fee numeric;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found or o.marketplace_id is null then raise exception 'Pedido de marketplace não encontrado.'; end if;
  if o.marketplace_received_at is not null then raise exception 'O repasse deste pedido já foi registrado.'; end if;
  select name into v_name from public.marketplaces where id = o.marketplace_id;
  v_fee := coalesce(p_fee, o.marketplace_fee, 0);
  if v_fee < 0 then raise exception 'Tarifa inválida.'; end if;
  v_balance := public.order_total(p_order) - public.order_paid(p_order);
  if v_balance > 0 then
    insert into public.payments (order_id, amount, kind, method, paid_on, notes)
    values (p_order, v_balance, 'final', 'outro', p_paid_on, 'Repasse ' || v_name);
  end if;
  if v_fee > 0 then
    insert into public.cash_entries (direction, category, amount, occurred_on, description)
    values ('saida', 'tarifas_marketplace', v_fee, p_paid_on, format('Tarifa %s - pedido #%s', v_name, o.number));
  end if;
  update public.orders set marketplace_fee = v_fee, marketplace_received_at = now() where id = p_order;
end $$;

-- ---------------------------------------------------------------------
-- Segurança: tudo só para o admin; visitantes não veem nada
-- ---------------------------------------------------------------------
alter table public.marketplaces enable row level security;
alter table public.marketplace_fee_rules enable row level security;
alter table public.marketplace_listings enable row level security;
create policy marketplaces_admin on public.marketplaces for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy marketplace_fee_rules_admin on public.marketplace_fee_rules for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy marketplace_listings_admin on public.marketplace_listings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.marketplaces, public.marketplace_fee_rules, public.marketplace_listings,
  public.marketplace_listings_v, public.marketplaces_v from anon;
grant select, insert, update, delete on public.marketplaces, public.marketplace_fee_rules, public.marketplace_listings to authenticated;
grant select on public.marketplace_listings_v, public.marketplaces_v to authenticated;
revoke execute on function public.marketplace_ingest_orders(uuid, jsonb), public.marketplace_mark_received(uuid, numeric, date) from anon;

-- ---------------------------------------------------------------------
-- Plataformas e tarifas iniciais (pesquisadas em 19/12/2026; editáveis no Gestor).
-- Fontes: guias de mercado atualizados entre nov. e dez./2026; conferir na
-- central do vendedor de cada plataforma ao cadastrar.
-- ---------------------------------------------------------------------
insert into public.marketplaces (slug, name, position, provider, account_type, fees_checked_on, fees_source, notes) values
  ('mercado-livre', 'Mercado Livre', 1, 'mercadolivre', 'cpf', '2026-12-19',
   'https://yav.com.br/blog/quanto-custa-vender-mercado-livre-2026/ · https://www.koncili.com/blog/categorias-do-mercado-livre/',
   'Aceita CPF; dá para passar a conta para CNPJ depois mantendo reputação. A taxa exata de cada categoria aparece ao anunciar.'),
  ('shopee', 'Shopee', 2, 'shopee', 'cpf', '2026-12-19',
   'https://viniensina.com.br/taxa-da-shopee/ (tabela vigente desde 01/10/2026)',
   'Aceita CPF (acima de 450 pedidos em 90 dias, CPF paga R$ 3 a mais por item). Migração para CNPJ mantém a loja.'),
  ('tiktok-shop', 'TikTok Shop', 3, 'tiktok', 'cnpj', '2026-12-19',
   'https://yav.com.br/blog/quanto-custa-vender-tiktok-shop/ (tabela vigente desde 15/07/2026)',
   'Só aceita CNPJ com atividade de comércio. Loja nova: 0% de comissão por 60 dias (até R$ 17 mil), por missões.');

insert into public.marketplace_fee_rules (marketplace_id, position, label, listing_type, category, price_min, price_max, pct, fixed_fee, max_fee, notes)
select m.id, r.pos, r.label, r.lt, r.cat, r.pmin, r.pmax, r.pct, r.fixed, r.maxf, r.notes
from public.marketplaces m
join (values
  ('mercado-livre', 1, 'Comissão Clássico', 'Clássico', 'Casa, Móveis e Decoração', 0::numeric, null::numeric, 11.5, 0::numeric, null::numeric, null::text),
  ('mercado-livre', 2, 'Comissão Premium', 'Premium', 'Casa, Móveis e Decoração', 0, null, 16.5, 0, null, 'Premium parcela em até 12x sem juros'),
  ('mercado-livre', 3, 'Comissão Clássico', 'Clássico', 'Brinquedos e Hobbies', 0, null, 11.5, 0, null, null),
  ('mercado-livre', 4, 'Comissão Premium', 'Premium', 'Brinquedos e Hobbies', 0, null, 16.5, 0, null, null),
  ('mercado-livre', 5, 'Comissão Clássico', 'Clássico', 'Festas e Lembrancinhas', 0, null, 11.5, 0, null, null),
  ('mercado-livre', 6, 'Comissão Premium', 'Premium', 'Festas e Lembrancinhas', 0, null, 16.5, 0, null, null),
  ('mercado-livre', 7, 'Comissão Clássico', 'Clássico', 'Arte, Papelaria e Armarinho', 0, null, 11.5, 0, null, null),
  ('mercado-livre', 8, 'Comissão Premium', 'Premium', 'Arte, Papelaria e Armarinho', 0, null, 16.5, 0, null, null),
  ('mercado-livre', 9, 'Custo fixo abaixo de R$ 79', null, null, 0, 19, 0, 6.25, null, 'Valor do Envios Flex. Em Coleta/Agência/Full vale o custo de envio que o ML mostrar: informe no anúncio.'),
  ('mercado-livre', 10, 'Custo fixo abaixo de R$ 79', null, null, 19, 49, 0, 6.65, null, 'Valor do Envios Flex.'),
  ('mercado-livre', 11, 'Custo fixo abaixo de R$ 79', null, null, 49, 79, 0, 7.75, null, 'Valor do Envios Flex. A partir de R$ 79 o frete grátis é do vendedor: informe o custo de envio no anúncio.'),
  ('shopee', 1, 'Comissão até R$ 79,99', null, null, 0, 80, 20, 4.50, null, 'Já inclui a taxa de transação.'),
  ('shopee', 2, 'Comissão R$ 80 a R$ 99,99', null, null, 80, 100, 14, 16, null, null),
  ('shopee', 3, 'Comissão R$ 100 a R$ 199,99', null, null, 100, 200, 14, 20, null, null),
  ('shopee', 4, 'Comissão a partir de R$ 200', null, null, 200, null, 14, 26, null, null),
  ('tiktok-shop', 1, 'Comissão abaixo de R$ 50', null, null, 0, 50, 10, 4, null, null),
  ('tiktok-shop', 2, 'Comissão a partir de R$ 50', null, null, 50, null, 6, 6, null, null),
  ('tiktok-shop', 3, 'Programa de Taxa de Envio', null, null, 0, null, 6, 0, 50, 'Inscrição automática; teto de R$ 50 por item.')
) as r(slug, pos, label, lt, cat, pmin, pmax, pct, fixed, maxf, notes) on r.slug = m.slug;
