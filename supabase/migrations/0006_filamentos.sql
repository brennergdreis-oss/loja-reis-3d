-- =====================================================================
-- Estoque de filamentos
-- - filaments: cada carretel/cor (marca + material + cor), com alerta de compra
-- - filament_moves: entradas (compra), saídas (consumo) e ajustes, em gramas.
--   O estoque é sempre a soma das movimentações (nada de saldo solto).
-- - product_filaments: ficha do produto (gramas de cada filamento por unidade)
-- - Pedido que sai de "Aguardando" (vai para produção) baixa o filamento pela
--   ficha dos produtos, uma única vez. As linhas podem ser corrigidas no pedido.
-- =====================================================================

create table public.filaments (
  id uuid primary key default gen_random_uuid(),
  brand text not null check (length(trim(brand)) > 0),        -- 3D Lab, Multifila, Masterprint...
  material text not null check (length(trim(material)) > 0),  -- PLA, PETG, PLA Silk, PLA Matte...
  color text not null check (length(trim(color)) > 0),
  spool_g numeric(10,2) not null default 1000 check (spool_g > 0),  -- peso de um carretel cheio
  min_g numeric(10,2) not null default 300 check (min_g >= 0),      -- abaixo disto: lembrar de comprar
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index filaments_uq on public.filaments (lower(trim(brand)), lower(trim(material)), lower(trim(color)));
create trigger filaments_touch before update on public.filaments
  for each row execute function public.touch_updated_at();

create table public.filament_moves (
  id uuid primary key default gen_random_uuid(),
  filament_id uuid not null references public.filaments(id) on delete cascade,
  kind text not null check (kind in ('compra','consumo','ajuste')),
  grams numeric(10,2) not null check (grams <> 0),   -- positivo entra, negativo sai
  order_id uuid references public.orders(id) on delete cascade,
  auto boolean not null default false,              -- gerado pela ficha do produto
  cost numeric(12,2) check (cost is null or cost >= 0),
  supplier_id uuid references public.suppliers(id) on delete set null,
  cash_entry_id uuid unique references public.cash_entries(id) on delete set null,
  occurred_on date not null default current_date,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint filament_moves_sign check (
    (kind = 'compra' and grams > 0) or (kind = 'consumo' and grams < 0) or kind = 'ajuste')
);
create index filament_moves_filament_idx on public.filament_moves (filament_id, occurred_on);
create index filament_moves_order_idx on public.filament_moves (order_id);

create table public.product_filaments (
  product_id uuid not null references public.products(id) on delete cascade,
  filament_id uuid not null references public.filaments(id) on delete cascade,
  grams numeric(10,2) not null check (grams > 0),   -- por unidade do produto
  primary key (product_id, filament_id)
);
create index product_filaments_filament_idx on public.product_filaments (filament_id);

-- Estoque calculado
create or replace view public.filaments_v with (security_invoker = true) as
select f.*,
  coalesce(m.stock_g, 0) as stock_g,
  round(coalesce(m.stock_g, 0) / f.spool_g, 2) as spools,
  coalesce(m.used_30d_g, 0) as used_30d_g,
  (f.active and coalesce(m.stock_g, 0) <= f.min_g) as low
from public.filaments f
left join lateral (
  select sum(grams) as stock_g,
         -sum(grams) filter (where kind = 'consumo' and occurred_on >= current_date - 30) as used_30d_g
  from public.filament_moves where filament_id = f.id) m on true;

-- ---------------------------------------------------------------------
-- Baixa pela ficha dos produtos
-- ---------------------------------------------------------------------
create or replace function public.orders_consume_filaments()
returns trigger language plpgsql as $$
begin
  -- pedido entrou em produção (ou pulou direto para concluído/pago): baixa uma vez só
  if old.status = 'aguardando' and new.status <> 'aguardando'
     and not exists (select 1 from public.filament_moves where order_id = new.id) then
    insert into public.filament_moves (filament_id, kind, grams, order_id, auto, notes)
    select pf.filament_id, 'consumo', -round(sum(i.quantity * pf.grams), 2), new.id, true, format('Pedido #%s', new.number)
      from public.order_items i
      join public.product_filaments pf on pf.product_id = i.product_id
     where i.order_id = new.id
     group by pf.filament_id
    having round(sum(i.quantity * pf.grams), 2) > 0;
  end if;
  return new;
end $$;
create trigger orders_consume_filaments after update of status on public.orders
  for each row execute function public.orders_consume_filaments();

-- Recalcular pelo botão do pedido: troca todas as linhas de consumo do pedido pelas da ficha atual
create or replace function public.consume_order_filaments(p_order uuid)
returns int language plpgsql security invoker as $$
declare v_number int; v_count int;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select number into v_number from public.orders where id = p_order;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  delete from public.filament_moves where order_id = p_order and kind = 'consumo';
  insert into public.filament_moves (filament_id, kind, grams, order_id, auto, notes)
  select pf.filament_id, 'consumo', -round(sum(i.quantity * pf.grams), 2), p_order, true, format('Pedido #%s', v_number)
    from public.order_items i
    join public.product_filaments pf on pf.product_id = i.product_id
   where i.order_id = p_order
   group by pf.filament_id
  having round(sum(i.quantity * pf.grams), 2) > 0;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Linha de consumo editada à mão deixa de ser marcada como "pela ficha"
create or replace function public.filament_moves_manual()
returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() = 1 and old.auto
     and (new.grams, new.filament_id) is distinct from (old.grams, old.filament_id) then
    new.auto := false;
  end if;
  return new;
end $$;
create trigger filament_moves_manual before update on public.filament_moves
  for each row execute function public.filament_moves_manual();

-- ---------------------------------------------------------------------
-- Compra de carretéis (opcionalmente lança a despesa no fluxo de caixa)
-- ---------------------------------------------------------------------
create or replace function public.register_filament_purchase(
  p_filament uuid, p_grams numeric, p_cost numeric default null, p_supplier uuid default null,
  p_date date default current_date, p_to_cash boolean default true, p_notes text default null)
returns uuid language plpgsql security invoker as $$
declare f public.filaments; v_cash uuid; v_id uuid;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_grams is null or p_grams <= 0 then raise exception 'Informe a quantidade comprada.'; end if;
  select * into f from public.filaments where id = p_filament;
  if not found then raise exception 'Filamento não encontrado.'; end if;
  if p_to_cash and coalesce(p_cost, 0) > 0 then
    insert into public.cash_entries (direction, category, amount, occurred_on, description, supplier_id)
    values ('saida', 'filamento', p_cost, coalesce(p_date, current_date),
            format('Filamento %s %s %s (%s kg)', f.brand, f.material, f.color,
                   replace(trim(trailing '.' from trim(trailing '0' from round(p_grams / 1000, 3)::text)), '.', ',')),
            p_supplier)
    returning id into v_cash;
  end if;
  insert into public.filament_moves (filament_id, kind, grams, cost, supplier_id, cash_entry_id, occurred_on, notes)
  values (p_filament, 'compra', p_grams, nullif(p_cost, 0), p_supplier, v_cash, coalesce(p_date, current_date), nullif(trim(p_notes), ''))
  returning id into v_id;
  return v_id;
end $$;

-- Excluir a compra remove também a despesa lançada junto com ela
create or replace function public.filament_moves_drop_cash()
returns trigger language plpgsql as $$
begin
  if old.cash_entry_id is not null then
    delete from public.cash_entries where id = old.cash_entry_id;
  end if;
  return old;
end $$;
create trigger filament_moves_drop_cash after delete on public.filament_moves
  for each row execute function public.filament_moves_drop_cash();

-- ---------------------------------------------------------------------
-- Segurança: tudo só para o administrador
-- ---------------------------------------------------------------------
alter table public.filaments enable row level security;
alter table public.filament_moves enable row level security;
alter table public.product_filaments enable row level security;
create policy filaments_admin_all on public.filaments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy filament_moves_admin_all on public.filament_moves for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy product_filaments_admin_all on public.product_filaments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

revoke all on public.filaments, public.filament_moves, public.product_filaments, public.filaments_v from anon;
grant select, insert, update, delete on public.filaments, public.filament_moves, public.product_filaments to authenticated;
grant select on public.filaments_v to authenticated;
revoke execute on function public.consume_order_filaments(uuid) from anon, public;
revoke execute on function public.register_filament_purchase(uuid, numeric, numeric, uuid, date, boolean, text) from anon, public;
grant execute on function public.consume_order_filaments(uuid) to authenticated;
grant execute on function public.register_filament_purchase(uuid, numeric, numeric, uuid, date, boolean, text) to authenticated;
