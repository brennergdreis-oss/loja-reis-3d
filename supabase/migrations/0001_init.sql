-- =====================================================================
-- LOJA REIS 3D - esquema inicial
-- Loja pública + Gestor administrativo no mesmo banco (Supabase/Postgres)
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists unaccent;

-- ---------------------------------------------------------------------
-- Administradores e funções auxiliares
-- ---------------------------------------------------------------------
create table public.admins (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create policy admins_self_read on public.admins
  for select to authenticated using (user_id = auth.uid());

-- Primeiro acesso: o primeiro usuário logado vira administrador (só funciona com a tabela vazia).
-- Recomendado: desativar "Allow new users to sign up" no Supabase e criar o usuário pelo painel.
create or replace function public.claim_first_admin()
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  lock table public.admins in exclusive mode;
  if exists (select 1 from public.admins) then return public.is_admin(); end if;
  insert into public.admins (user_id) values (auth.uid());
  return true;
end $$;
revoke execute on function public.claim_first_admin() from anon;

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function public.slugify(txt text)
returns text language sql immutable as $$
  select trim(both '-' from regexp_replace(lower(public.unaccent('public.unaccent'::regdictionary, coalesce(txt,''))), '[^a-z0-9]+', '-', 'g'));
$$;

-- ---------------------------------------------------------------------
-- Configurações
-- store_settings: dados públicos da loja (lidos pelo site)
-- business_settings: dados internos (PIX, custos padrão) - só admin
-- ---------------------------------------------------------------------
create table public.store_settings (
  id smallint primary key default 1 check (id = 1),
  store_name text not null default 'Loja Reis 3D',
  company_name text not null default 'Reis Impressão 3D',
  whatsapp text not null default '5531988908516',
  instagram text not null default 'reis.impressao3d',
  tagline text,
  updated_at timestamptz not null default now()
);
insert into public.store_settings (id) values (1);

create table public.business_settings (
  id smallint primary key default 1 check (id = 1),
  pix_key text,
  pix_holder text not null default 'Brenner Reis',
  pix_bank text not null default 'Nubank',
  pix_city text not null default 'BELO HORIZONTE',
  -- padrões da calculadora de precificação
  filament_price_kg numeric(12,2) not null default 0 check (filament_price_kg >= 0),
  energy_price_kwh numeric(12,4) not null default 0 check (energy_price_kwh >= 0),
  printer_power_w numeric(10,2) not null default 0 check (printer_power_w >= 0),
  printer_price numeric(12,2) not null default 0 check (printer_price >= 0),
  printer_life_hours numeric(12,2) not null default 0 check (printer_life_hours >= 0),
  default_margin_pct numeric(7,2) not null default 0 check (default_margin_pct >= 0),
  updated_at timestamptz not null default now()
);
-- chave PIX informada pelo Brenner (telefone); editável em Configurações
insert into public.business_settings (id, pix_key) values (1, '+5531987994651');

create trigger store_settings_touch before update on public.store_settings
  for each row execute function public.touch_updated_at();
create trigger business_settings_touch before update on public.business_settings
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- Catálogo
-- ---------------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  slug text not null unique,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create unique index categories_name_uq on public.categories (lower(trim(name)));

create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  slug text not null unique,
  description text,
  price numeric(12,2) not null default 0 check (price >= 0),   -- valor de venda (independente do custo)
  category_id uuid references public.categories(id) on delete set null,
  available boolean not null default true,     -- disponibilidade
  published boolean not null default true,     -- aparece na loja
  makerworld_url text check (makerworld_url is null or makerworld_url ~* '^https://'),
  image_path text,                             -- opcional: produto pode ser salvo sem foto
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index products_category_idx on public.products (category_id);
create unique index products_name_uq on public.products (lower(trim(name)));
create trigger products_touch before update on public.products
  for each row execute function public.touch_updated_at();

create or replace function public.set_slug()
returns trigger language plpgsql as $$
declare base text; candidate text; taken boolean;
begin
  if new.slug is null or new.slug = ''
     or (tg_op = 'UPDATE' and new.name is distinct from old.name and new.slug = old.slug) then
    base := coalesce(nullif(public.slugify(new.name), ''), 'item');
    candidate := base;
    loop
      execute format('select exists(select 1 from %I.%I where slug = $1 and id <> $2)', tg_table_schema, tg_table_name)
        into taken using candidate, new.id;
      exit when not taken;
      candidate := base || '-' || substr(md5(random()::text), 1, 4);
    end loop;
    new.slug := candidate;
  end if;
  return new;
end $$;

create trigger categories_slug before insert or update on public.categories
  for each row execute function public.set_slug();
create trigger products_slug before insert or update on public.products
  for each row execute function public.set_slug();

-- ---------------------------------------------------------------------
-- Clientes
-- ---------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  phone text,
  whatsapp text,
  address text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- evita cliente duplicado com mesmo WhatsApp
create unique index customers_whatsapp_uq on public.customers (regexp_replace(whatsapp, '\D', '', 'g'))
  where whatsapp is not null and whatsapp <> '';
create trigger customers_touch before update on public.customers
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- Fornecedores
-- ---------------------------------------------------------------------
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  kind text not null default 'diversos'
    check (kind in ('filamentos','pecas','equipamentos','embalagens','diversos')),
  contact text,
  phone text,
  website text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index suppliers_name_uq on public.suppliers (lower(trim(name)));
create trigger suppliers_touch before update on public.suppliers
  for each row execute function public.touch_updated_at();

create table public.supplier_prices (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  item text not null check (length(trim(item)) > 0),
  unit text not null default 'un',     -- ex.: kg, un, rolo
  price numeric(12,2) not null check (price >= 0),
  quoted_on date not null default current_date,
  notes text,
  created_at timestamptz not null default now()
);
create index supplier_prices_supplier_idx on public.supplier_prices (supplier_id);

-- ---------------------------------------------------------------------
-- Precificação (cálculos salvos)
-- ---------------------------------------------------------------------
create table public.pricing_calcs (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  product_id uuid references public.products(id) on delete set null,
  filament_g numeric(12,2) not null default 0 check (filament_g >= 0),
  filament_price_kg numeric(12,2) not null default 0 check (filament_price_kg >= 0),
  print_hours numeric(10,2) not null default 0 check (print_hours >= 0),
  printer_power_w numeric(10,2) not null default 0 check (printer_power_w >= 0),
  energy_price_kwh numeric(12,4) not null default 0 check (energy_price_kwh >= 0),
  printer_price numeric(12,2) not null default 0 check (printer_price >= 0),
  printer_life_hours numeric(12,2) not null default 0 check (printer_life_hours >= 0),
  extra_costs numeric(12,2) not null default 0 check (extra_costs >= 0),
  margin_pct numeric(7,2) not null default 0 check (margin_pct >= 0),
  -- calculados pelo banco (fonte única de verdade)
  material_cost numeric(12,2) generated always as (round(filament_g / 1000 * filament_price_kg, 2)) stored,
  energy_cost numeric(12,2) generated always as (round(printer_power_w / 1000 * print_hours * energy_price_kwh, 2)) stored,
  depreciation_cost numeric(12,2) generated always as (
    case when printer_life_hours > 0 then round(printer_price / printer_life_hours * print_hours, 2) else 0 end) stored,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger pricing_calcs_touch before update on public.pricing_calcs
  for each row execute function public.touch_updated_at();

create or replace view public.pricing_calcs_v with (security_invoker = true) as
select p.*,
  (p.material_cost + p.energy_cost + p.depreciation_cost + p.extra_costs) as total_cost,
  round((p.material_cost + p.energy_cost + p.depreciation_cost + p.extra_costs) * (1 + p.margin_pct/100), 2) as suggested_price,
  round((p.material_cost + p.energy_cost + p.depreciation_cost + p.extra_costs) * (p.margin_pct/100), 2) as profit
from public.pricing_calcs p;

-- ---------------------------------------------------------------------
-- Orçamentos
-- ---------------------------------------------------------------------
create sequence public.quote_number_seq start 1;
create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  number int not null unique default nextval('public.quote_number_seq'),
  customer_id uuid not null references public.customers(id) on delete restrict,
  status text not null default 'aberto' check (status in ('aberto','aprovado','recusado','convertido')),
  lead_time text,                 -- prazo estimado
  valid_until date,               -- validade
  discount numeric(12,2) not null default 0 check (discount >= 0),
  shipping numeric(12,2) not null default 0 check (shipping >= 0),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger quotes_touch before update on public.quotes
  for each row execute function public.touch_updated_at();

create table public.quote_items (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references public.quotes(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  description text,
  quantity numeric(10,2) not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  position int not null default 0
);
create index quote_items_quote_idx on public.quote_items (quote_id);

-- ---------------------------------------------------------------------
-- Pedidos
-- ---------------------------------------------------------------------
create sequence public.order_number_seq start 1;
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  number int not null unique default nextval('public.order_number_seq'),
  customer_id uuid not null references public.customers(id) on delete restrict,
  quote_id uuid unique references public.quotes(id) on delete set null,  -- 1 orçamento => no máx. 1 pedido
  status text not null default 'aguardando'
    check (status in ('aguardando','em_producao','concluido','aguardando_pagamento','pago')),
  delivery_method text not null default 'retira_local'
    check (delivery_method in ('retira_local','correios_sedex','entrega')),
  delivery_status text not null default 'pendente'
    check (delivery_status in ('pendente','a_caminho','entregue','retira_local','correios_sedex')),
  delivery_info text,             -- endereço / código de rastreio / observações de entrega
  discount numeric(12,2) not null default 0 check (discount >= 0),
  shipping numeric(12,2) not null default 0 check (shipping >= 0),
  due_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index orders_customer_idx on public.orders (customer_id);
create trigger orders_touch before update on public.orders
  for each row execute function public.touch_updated_at();

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  description text,
  quantity numeric(10,2) not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  position int not null default 0
);
create index order_items_order_idx on public.order_items (order_id);

-- Histórico de status e de entrega
create table public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text not null check (kind in ('status','entrega')),
  from_value text,
  to_value text not null,
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index order_events_order_idx on public.order_events (order_id, created_at);

-- ---------------------------------------------------------------------
-- Cobranças (agrupam vários pedidos do mesmo cliente)
-- ---------------------------------------------------------------------
create table public.charges (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  order_ids uuid[] not null check (cardinality(order_ids) > 0),
  amount numeric(12,2) not null check (amount >= 0),
  notes text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Pagamentos (entradas, parciais e finais)
-- ---------------------------------------------------------------------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  kind text not null default 'parcial' check (kind in ('entrada','parcial','final')),
  method text not null default 'pix' check (method in ('pix','dinheiro','cartao','transferencia','outro')),
  paid_on date not null default current_date,
  charge_id uuid references public.charges(id) on delete set null,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index payments_order_idx on public.payments (order_id);

-- ---------------------------------------------------------------------
-- Fluxo de caixa
-- Receitas de pedidos são geradas SOMENTE a partir de payments (1:1),
-- garantindo que não haja duplicidade com pagamentos parciais.
-- ---------------------------------------------------------------------
create table public.cash_entries (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('entrada','saida')),
  category text not null default 'outros',
  amount numeric(12,2) not null check (amount > 0),
  occurred_on date not null default current_date,
  description text,
  payment_id uuid unique references public.payments(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index cash_entries_date_idx on public.cash_entries (occurred_on);
create trigger cash_entries_touch before update on public.cash_entries
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- Totais de pedidos (fonte única de verdade para valores)
-- ---------------------------------------------------------------------
create or replace function public.order_total(p_order uuid)
returns numeric language sql stable as $$
  select greatest(0, coalesce((select sum(round(quantity * unit_price, 2)) from public.order_items where order_id = p_order), 0)
         - o.discount + o.shipping)
  from public.orders o where o.id = p_order;
$$;

create or replace function public.order_paid(p_order uuid)
returns numeric language sql stable as $$
  select coalesce(sum(amount), 0) from public.payments where order_id = p_order;
$$;

create or replace view public.orders_v with (security_invoker = true) as
select o.*,
  c.name as customer_name,
  c.whatsapp as customer_whatsapp,
  t.items_total,
  greatest(0, t.items_total - o.discount + o.shipping) as total,
  coalesce(p.paid, 0) as paid,
  greatest(0, t.items_total - o.discount + o.shipping) - coalesce(p.paid, 0) as balance
from public.orders o
join public.customers c on c.id = o.customer_id
cross join lateral (
  select coalesce(sum(round(i.quantity * i.unit_price, 2)), 0) as items_total
  from public.order_items i where i.order_id = o.id) t
left join lateral (
  select sum(amount) as paid from public.payments where order_id = o.id) p on true;

create or replace view public.quotes_v with (security_invoker = true) as
select q.*,
  c.name as customer_name,
  c.whatsapp as customer_whatsapp,
  greatest(0, coalesce((select sum(round(i.quantity * i.unit_price, 2)) from public.quote_items i where i.quote_id = q.id), 0)
    - q.discount + q.shipping) as total
from public.quotes q join public.customers c on c.id = q.customer_id;

-- Pagamento não pode ultrapassar o saldo do pedido
create or replace function public.payments_guard()
returns trigger language plpgsql as $$
declare v_total numeric; v_paid numeric;
begin
  perform 1 from public.orders where id = new.order_id for update;  -- serializa pagamentos do mesmo pedido
  v_total := public.order_total(new.order_id);
  select coalesce(sum(amount),0) into v_paid from public.payments
    where order_id = new.order_id and id <> new.id;
  if v_paid + new.amount > v_total then
    raise exception 'Pagamento de R$ % excede o saldo pendente de R$ % do pedido.', new.amount, (v_total - v_paid)
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger payments_guard before insert or update of amount, order_id on public.payments
  for each row execute function public.payments_guard();

-- Pagamento => lançamento de receita no caixa (1:1) e status do pedido
create or replace function public.payments_to_cash()
returns trigger language plpgsql as $$
declare v_number int; v_customer text; v_status text;
begin
  select o.number, c.name, o.status into v_number, v_customer, v_status
    from public.orders o join public.customers c on c.id = o.customer_id where o.id = new.order_id;
  if tg_op = 'INSERT' then
    insert into public.cash_entries (direction, category, amount, occurred_on, description, payment_id)
    values ('entrada', 'vendas', new.amount, new.paid_on,
            format('Pedido #%s - %s (%s)', v_number, v_customer, new.kind), new.id);
  else
    update public.cash_entries set amount = new.amount, occurred_on = new.paid_on,
      description = format('Pedido #%s - %s (%s)', v_number, v_customer, new.kind)
    where payment_id = new.id;
  end if;
  return new;
end $$;
create trigger payments_to_cash after insert or update on public.payments
  for each row execute function public.payments_to_cash();

-- Se um pagamento for removido e o pedido deixar de estar quitado, sai de "Pago"
create or replace function public.payments_after_delete()
returns trigger language plpgsql as $$
begin
  update public.orders set status = 'aguardando_pagamento'
   where id = old.order_id and status = 'pago'
     and public.order_total(old.order_id) - public.order_paid(old.order_id) > 0;
  return old;
end $$;
create trigger payments_after_delete after delete on public.payments
  for each row execute function public.payments_after_delete();

-- Marcar como Pago: registra o saldo restante como pagamento final.
create or replace function public.orders_status_guard()
returns trigger language plpgsql as $$
declare v_balance numeric;
begin
  if new.status is distinct from old.status then
    if new.status = 'pago' then
      v_balance := public.order_total(new.id) - public.order_paid(new.id);
      if v_balance > 0 then
        -- quem altera status para pago diretamente sem saldo zerado: lança pagamento final
        insert into public.payments (order_id, amount, kind, method, notes)
        values (new.id, v_balance, 'final', 'pix', 'Saldo quitado ao marcar como Pago');
      end if;
    end if;
    insert into public.order_events (order_id, kind, from_value, to_value)
    values (new.id, 'status', old.status, new.status);
  end if;
  if new.delivery_status is distinct from old.delivery_status then
    insert into public.order_events (order_id, kind, from_value, to_value)
    values (new.id, 'entrega', old.delivery_status, new.delivery_status);
  end if;
  return new;
end $$;
create trigger orders_status_guard after update on public.orders
  for each row execute function public.orders_status_guard();

create or replace function public.orders_initial_event()
returns trigger language plpgsql as $$
begin
  insert into public.order_events (order_id, kind, to_value) values (new.id, 'status', new.status);
  return new;
end $$;
create trigger orders_initial_event after insert on public.orders
  for each row execute function public.orders_initial_event();

-- Itens não podem baixar o total abaixo do que já foi pago
create or replace function public.order_items_guard()
returns trigger language plpgsql as $$
declare v_order uuid := coalesce(new.order_id, old.order_id);
begin
  if public.order_paid(v_order) > public.order_total(v_order) then
    raise exception 'O total do pedido ficaria menor que o valor já recebido. Ajuste os pagamentos antes.'
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger order_items_guard after insert or update or delete on public.order_items
  deferrable initially deferred
  for each row execute function public.order_items_guard();

-- ---------------------------------------------------------------------
-- RPCs de negócio
-- ---------------------------------------------------------------------
-- Converter orçamento aprovado em pedido (sem recadastrar)
create or replace function public.convert_quote_to_order(p_quote uuid)
returns uuid language plpgsql security invoker as $$
declare q public.quotes; v_order uuid;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into q from public.quotes where id = p_quote for update;
  if not found then raise exception 'Orçamento não encontrado'; end if;
  if q.status = 'convertido' then raise exception 'Este orçamento já foi convertido em pedido.'; end if;
  if q.status = 'recusado' then raise exception 'Orçamento recusado não pode virar pedido.'; end if;
  insert into public.orders (customer_id, quote_id, discount, shipping, notes)
  values (q.customer_id, q.id, q.discount, q.shipping, q.notes)
  returning id into v_order;
  insert into public.order_items (order_id, product_id, name, description, quantity, unit_price, position)
  select v_order, product_id, name, description, quantity, unit_price, position
    from public.quote_items where quote_id = q.id;
  update public.quotes set status = 'convertido' where id = q.id;
  return v_order;
end $$;

-- Marcar pedido como Pago registrando o saldo com forma de pagamento/data escolhidas
create or replace function public.mark_order_paid(p_order uuid, p_method text default 'pix',
                                                  p_paid_on date default current_date, p_notes text default null)
returns void language plpgsql security invoker as $$
declare v_balance numeric;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  v_balance := public.order_total(p_order) - public.order_paid(p_order);
  if v_balance > 0 then
    insert into public.payments (order_id, amount, kind, method, paid_on, notes)
    values (p_order, v_balance, 'final', p_method, p_paid_on, p_notes);
  end if;
  update public.orders set status = 'pago' where id = p_order;
end $$;

-- Registrar uma cobrança de vários pedidos e (opcionalmente) seu pagamento,
-- distribuído do pedido mais antigo para o mais novo.
create or replace function public.pay_orders(p_order_ids uuid[], p_amount numeric, p_method text default 'pix',
                                             p_paid_on date default current_date, p_notes text default null)
returns int language plpgsql security invoker as $$
declare r record; v_left numeric := p_amount; v_pay numeric; v_count int := 0;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Informe um valor maior que zero.'; end if;
  if (select sum(balance) from public.orders_v where id = any(p_order_ids)) < p_amount then
    raise exception 'O valor informado é maior que o saldo pendente somado dos pedidos.';
  end if;
  for r in select id, balance, total, paid from public.orders_v
           where id = any(p_order_ids) and balance > 0 order by created_at loop
    exit when v_left <= 0;
    v_pay := least(v_left, r.balance);
    insert into public.payments (order_id, amount, kind, method, paid_on, notes)
    values (r.id, v_pay, case when v_pay = r.balance then 'final' when r.paid = 0 then 'entrada' else 'parcial' end,
            p_method, p_paid_on, p_notes);
    v_left := v_left - v_pay; v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------
-- Auditoria financeira (histórico imutável)
-- ---------------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_id text not null,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  actor uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log (table_name, row_id, action, old_data, new_data)
  values (tg_table_name, coalesce(new.id, old.id)::text, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end $$;
create trigger audit_payments after insert or update or delete on public.payments
  for each row execute function public.audit_trigger();
create trigger audit_cash after insert or update or delete on public.cash_entries
  for each row execute function public.audit_trigger();
create trigger audit_orders after delete on public.orders
  for each row execute function public.audit_trigger();

-- ---------------------------------------------------------------------
-- Segurança (RLS)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['store_settings','business_settings','categories','products','customers','suppliers',
    'supplier_prices','pricing_calcs','quotes','quote_items','orders','order_items','order_events','charges',
    'payments','cash_entries','audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  -- tudo é restrito ao admin...
  foreach t in array array['store_settings','business_settings','categories','products','customers','suppliers',
    'supplier_prices','pricing_calcs','quotes','quote_items','orders','order_items','order_events','charges',
    'payments','cash_entries'] loop
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
                   t || '_admin_all', t);
  end loop;
end $$;

-- ...exceto o que a loja pública precisa ler
create policy store_settings_public_read on public.store_settings for select to anon, authenticated using (true);
create policy categories_public_read on public.categories for select to anon, authenticated using (true);
create policy products_public_read on public.products for select to anon, authenticated using (published);

-- auditoria: só leitura para admin; ninguém altera/apaga
create policy audit_admin_read on public.audit_log for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------
-- Fotos dos produtos (Supabase Storage)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('product-images', 'product-images', true)
  on conflict (id) do nothing;
create policy product_images_public_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'product-images');
create policy product_images_admin_write on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin());
create policy product_images_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and public.is_admin());
create policy product_images_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.is_admin());
