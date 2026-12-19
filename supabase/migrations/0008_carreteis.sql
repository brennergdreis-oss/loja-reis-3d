-- =====================================================================
-- Carretéis fechados x aberto
-- Cada movimentação pode mudar a contagem de carretéis fechados (sealed_delta):
-- compra de 2 carretéis = +2000 g e +2 fechados. O consumo sai do aberto;
-- quando o aberto acaba, um fechado passa a contar como aberto automaticamente.
-- =====================================================================
alter table public.filament_moves add column sealed_delta int not null default 0;
alter table public.filament_moves drop constraint if exists filament_moves_grams_check;
alter table public.filament_moves add constraint filament_moves_change check (grams <> 0 or sealed_delta <> 0);
alter table public.filament_moves drop constraint filament_moves_sign;
alter table public.filament_moves add constraint filament_moves_sign check (
  (kind = 'compra' and grams > 0 and sealed_delta >= 0) or (kind = 'consumo' and grams < 0 and sealed_delta = 0) or kind = 'ajuste');

create or replace view public.filaments_v with (security_invoker = true) as
select f.*,
  coalesce(m.stock_g, 0) as stock_g,
  round(coalesce(m.stock_g, 0) / f.spool_g, 2) as spools,
  coalesce(m.used_30d_g, 0) as used_30d_g,
  (f.active and coalesce(m.stock_g, 0) <= f.min_g) as low,
  s.sealed,
  coalesce(m.stock_g, 0) - s.sealed * f.spool_g as open_g
from public.filaments f
left join lateral (
  select sum(grams) as stock_g,
         -sum(grams) filter (where kind = 'consumo' and occurred_on >= current_date - 30) as used_30d_g,
         sum(sealed_delta) as sealed_raw
  from public.filament_moves where filament_id = f.id) m on true
cross join lateral (
  select greatest(0, least(coalesce(m.sealed_raw, 0), floor(greatest(coalesce(m.stock_g, 0), 0) / f.spool_g)))::int as sealed) s;

-- Compra: carretéis inteiros entram como fechados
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
  insert into public.filament_moves (filament_id, kind, grams, sealed_delta, cost, supplier_id, cash_entry_id, occurred_on, notes)
  values (p_filament, 'compra', p_grams, floor(p_grams / f.spool_g)::int, nullif(p_cost, 0), p_supplier, v_cash,
          coalesce(p_date, current_date), nullif(trim(p_notes), ''))
  returning id into v_id;
  return v_id;
end $$;

-- Conferência: informa quantos carretéis fechados e quanto tem no(s) aberto(s)
create or replace function public.set_filament_count(p_filament uuid, p_sealed int, p_open_g numeric, p_notes text default null)
returns void language plpgsql security invoker as $$
declare v record; v_grams numeric; v_sealed int;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_sealed is null or p_sealed < 0 or p_open_g is null or p_open_g < 0 then raise exception 'Informe quantidades válidas.'; end if;
  select f.spool_g, coalesce((select sum(grams) from public.filament_moves where filament_id = f.id), 0) as stock_g,
         coalesce((select sum(sealed_delta) from public.filament_moves where filament_id = f.id), 0) as sealed_raw
    into v from public.filaments f where f.id = p_filament;
  if not found then raise exception 'Filamento não encontrado.'; end if;
  v_grams := round(p_sealed * v.spool_g + p_open_g - v.stock_g, 2);
  v_sealed := p_sealed - v.sealed_raw;
  if v_grams = 0 and v_sealed = 0 then return; end if;
  insert into public.filament_moves (filament_id, kind, grams, sealed_delta, notes)
  values (p_filament, 'ajuste', v_grams, v_sealed, coalesce(nullif(trim(p_notes), ''), 'Conferência de estoque'));
end $$;
revoke execute on function public.set_filament_count(uuid, int, numeric, text) from anon, public;
grant execute on function public.set_filament_count(uuid, int, numeric, text) to authenticated;
