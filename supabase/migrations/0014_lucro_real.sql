-- =====================================================================
-- Lucro real por pedido e relatório semanal
-- - order_print_jobs: guarda para sempre quais impressões (print_jobs) foram
--   feitas para cada pedido. É preenchida sozinha quando uma parte do pedido é
--   ligada a uma impressão (tela Impressoras ou Produção) e também aceita ligar
--   à mão uma impressão já terminada (ex.: uma falha que foi para o lixo).
--   A ligação continua depois que a impressão termina ou falha.
-- - Custo de uma impressão = filamento gasto (gramas reais, falhas pelo que
--   chegou a gastar) x preço do grama + horas de impressora x custo da hora.
--   Preço do grama: média das compras do filamento com valor; sem compra com
--   valor, o "Preço do filamento (R$/kg)" de Configurações.
--   Custo da hora: energia (W x R$/kWh) + desgaste (valor da impressora / vida útil).
-- - Impressão com vários pedidos na mesma mesa: custo dividido pelas unidades.
-- - Lucro real = total do pedido - tarifa da plataforma - imposto - impressões.
-- - weekly_report(data): vendas, mais vendidos, filamento gasto, contas a receber.
-- =====================================================================

create table public.order_print_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  -- parte do pedido impressa (null = impressão ligada ao pedido inteiro, à mão)
  order_part_id uuid references public.order_parts(id) on delete set null deferrable initially deferred,
  print_job_id text not null references public.print_jobs(id) on delete cascade,
  qty numeric(10,2) check (qty is null or qty > 0),   -- unidades desta parte nesta impressão
  label text,                                          -- "Papai Noel · Vermelha" (fica mesmo se a parte sumir)
  created_at timestamptz not null default now()
);
create unique index order_print_jobs_part_uq on public.order_print_jobs (order_part_id, print_job_id) where order_part_id is not null;
create index order_print_jobs_order_idx on public.order_print_jobs (order_id);
create index order_print_jobs_job_idx on public.order_print_jobs (print_job_id);

-- Parte ligada a uma impressão: registra (antes de order_parts_rules, que solta a
-- ligação quando a impressão já terminou). Nome em ordem alfabética antes de "rules".
create or replace function public.order_parts_job_log()
returns trigger language plpgsql as $$
begin
  if new.print_job_id is not null and new.print_job_id is distinct from (case when tg_op = 'UPDATE' then old.print_job_id end) then
    insert into public.order_print_jobs (order_id, order_part_id, print_job_id, qty, label)
    values (new.order_id, new.id, new.print_job_id, coalesce(new.job_qty, greatest(new.quantity - new.done_qty, 0), new.quantity),
            left(new.item_name || ' · ' || new.name, 200))
    on conflict (order_part_id, print_job_id) where order_part_id is not null
      do update set qty = excluded.qty, label = excluded.label;
  end if;
  return new;
end $$;
create trigger order_parts_job_log before insert or update of print_job_id on public.order_parts
  for each row execute function public.order_parts_job_log();

-- Ligação desfeita à mão antes de a impressão terminar: não conta no custo.
-- (Quando a impressão termina ou falha, a parte solta a ligação mas o registro fica.)
create or replace function public.order_parts_job_unlog()
returns trigger language plpgsql as $$
begin
  if old.print_job_id is not null and new.print_job_id is distinct from old.print_job_id then
    delete from public.order_print_jobs opj using public.print_jobs j
     where opj.order_part_id = old.id and opj.print_job_id = old.print_job_id
       and j.id = old.print_job_id and j.status in ('imprimindo','a_confirmar');
  end if;
  return null;
end $$;
create trigger order_parts_job_unlog after update of print_job_id on public.order_parts
  for each row execute function public.order_parts_job_unlog();

-- O que já está ligado hoje (impressões em andamento) entra no registro
insert into public.order_print_jobs (order_id, order_part_id, print_job_id, qty, label)
select op.order_id, op.id, op.print_job_id, coalesce(op.job_qty, greatest(op.quantity - op.done_qty, 0), op.quantity),
       left(op.item_name || ' · ' || op.name, 200)
  from public.order_parts op where op.print_job_id is not null
on conflict do nothing;

-- ---------------------------------------------------------------------
-- Custos
-- ---------------------------------------------------------------------
-- Preço do grama de um filamento (média das compras com valor; senão o padrão de Configurações)
create or replace function public.filament_cost_per_g(p_filament uuid)
returns numeric language sql stable as $$
  select coalesce(
    (select sum(cost) / nullif(sum(grams), 0) from public.filament_moves
      where filament_id = p_filament and kind = 'compra' and cost > 0 and grams > 0),
    (select nullif(filament_price_kg, 0) / 1000 from public.business_settings where id = 1))
$$;

-- Custo de uma hora de impressora (energia + desgaste), pelos valores de Configurações
create or replace function public.printer_hour_cost()
returns numeric language sql stable as $$
  select round(printer_power_w / 1000 * energy_price_kwh
               + case when printer_life_hours > 0 then printer_price / printer_life_hours else 0 end, 4)
    from public.business_settings where id = 1
$$;

-- Custo de cada impressão terminada (concluída ou falha)
create or replace view public.print_job_costs with (security_invoker = true) as
select j.id, j.source, j.title, j.printer_name, j.status, j.started_at, j.ended_at,
  x.grams, x.filament_cost,
  x.missing_price,
  y.hours,
  round(y.hours * coalesce(public.printer_hour_cost(), 0), 2) as machine_cost,
  round(x.filament_cost + y.hours * coalesce(public.printer_hour_cost(), 0), 2) as cost
from public.print_jobs j
cross join lateral (select case when j.planned_g > 0 then j.used_g / j.planned_g else 1 end as factor) f
cross join lateral (
  select round(coalesce(sum(l.g), j.used_g), 2) as grams,
         round(coalesce(sum(l.g * coalesce(l.cpg, 0)), j.used_g * coalesce(public.filament_cost_per_g(null), 0)), 2) as filament_cost,
         coalesce(bool_or(l.cpg is null and l.g > 0), j.used_g > 0 and public.filament_cost_per_g(null) is null) as missing_price
    from (select pl.grams * f.factor as g, public.filament_cost_per_g(pl.filament_id) as cpg
            from public.print_job_lines pl where pl.job_id = j.id) l) x
cross join lateral (
  select round(case
    when j.source = 'bambu' and j.started_at is not null and j.ended_at > j.started_at
      then extract(epoch from (j.ended_at - j.started_at)) / 3600
    else coalesce(j.cost_seconds, 0)::numeric / 3600 * f.factor end, 2) as hours) y
where j.status in ('concluida','falhou');

-- Parte de cada impressão que cabe a cada pedido (dividida pelas unidades da mesa)
create or replace view public.order_print_costs with (security_invoker = true) as
select opj.id, opj.order_id, opj.order_part_id, opj.print_job_id, opj.qty, opj.label, opj.created_at,
  c.title, c.printer_name, c.status, c.ended_at, c.missing_price,
  round(coalesce(opj.qty, 1) / s.total_qty, 4) as share,
  round(c.grams * coalesce(opj.qty, 1) / s.total_qty, 2) as grams,
  round(c.hours * coalesce(opj.qty, 1) / s.total_qty, 2) as hours,
  round(c.filament_cost * coalesce(opj.qty, 1) / s.total_qty, 2) as filament_cost,
  round(c.machine_cost * coalesce(opj.qty, 1) / s.total_qty, 2) as machine_cost,
  round(c.cost * coalesce(opj.qty, 1) / s.total_qty, 2) as cost
from public.order_print_jobs opj
join public.print_job_costs c on c.id = opj.print_job_id
cross join lateral (select sum(coalesce(o2.qty, 1)) as total_qty from public.order_print_jobs o2 where o2.print_job_id = opj.print_job_id) s;

-- Lucro de cada pedido: real (pelas impressões) e estimado (pela Precificação)
create or replace view public.order_profit_v with (security_invoker = true) as
select o.id as order_id, o.number, o.status, o.created_at, o.customer_name, o.total,
  coalesce(x.marketplace_fee, 0) as fee,
  round(o.total * coalesce(b.sales_tax_pct, 0) / 100, 2) as tax,
  coalesce(p.prints, 0) as prints,
  coalesce(p.failed_prints, 0) as failed_prints,
  coalesce(p.grams, 0) as grams,
  coalesce(p.failed_grams, 0) as failed_grams,
  coalesce(p.hours, 0) as hours,
  coalesce(p.filament_cost, 0) as filament_cost,
  coalesce(p.machine_cost, 0) as machine_cost,
  coalesce(p.failed_cost, 0) as failed_cost,
  coalesce(p.cost, 0) as real_cost,
  coalesce(p.missing_price, false) as missing_price,
  e.estimated_cost,
  e.items_without_cost,
  case when p.prints > 0 then round(o.total - coalesce(x.marketplace_fee, 0) - round(o.total * coalesce(b.sales_tax_pct, 0) / 100, 2) - p.cost, 2) end as real_profit,
  case when e.estimated_cost is not null then round(o.total - coalesce(x.marketplace_fee, 0) - round(o.total * coalesce(b.sales_tax_pct, 0) / 100, 2) - e.estimated_cost, 2) end as estimated_profit
from public.orders_v o
join public.orders x on x.id = o.id
cross join (select sales_tax_pct from public.business_settings where id = 1) b
left join lateral (
  select count(*)::int as prints,
         count(*) filter (where c.status = 'falhou')::int as failed_prints,
         sum(c.grams) as grams, sum(c.grams) filter (where c.status = 'falhou') as failed_grams,
         sum(c.hours) as hours, sum(c.filament_cost) as filament_cost, sum(c.machine_cost) as machine_cost,
         sum(c.cost) filter (where c.status = 'falhou') as failed_cost, sum(c.cost) as cost,
         bool_or(c.missing_price) as missing_price
    from public.order_print_costs c where c.order_id = o.id) p on true
left join lateral (
  select case when count(*) > 0 and count(*) filter (where pc is null) < count(*)
              then round(sum(i.quantity * pc), 2) end as estimated_cost,
         count(*) filter (where pc is null)::int as items_without_cost
    from public.order_items i
    cross join lateral (select public.product_cost(i.product_id) as pc) z
   where i.order_id = o.id) e on true;

-- ---------------------------------------------------------------------
-- Relatório semanal (segunda a domingo, horário de Brasília)
-- ---------------------------------------------------------------------
create or replace function public.weekly_report(p_day date default null)
returns jsonb language plpgsql stable security invoker as $$
declare
  d0 date := date_trunc('week', coalesce(p_day, (now() at time zone 'America/Sao_Paulo')::date))::date;
  t0 timestamptz; t1 timestamptz; v jsonb;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  t0 := d0::timestamp at time zone 'America/Sao_Paulo';
  t1 := (d0 + 7)::timestamp at time zone 'America/Sao_Paulo';
  with
  wo as (select * from public.order_profit_v where created_at >= t0 and created_at < t1),
  po as (select * from public.orders_v where created_at >= t0 - interval '7 days' and created_at < t0),
  top as (
    select coalesce(p.name, min(i.name)) as name, sum(i.quantity) as qty, sum(round(i.quantity * i.unit_price, 2)) as revenue
      from public.order_items i join wo on wo.order_id = i.order_id
      left join public.products p on p.id = i.product_id
     group by coalesce(i.product_id::text, 'nome:' || lower(trim(i.name))), p.name
     order by 2 desc, 3 desc limit 10),
  jobs as (select * from public.print_job_costs where ended_at >= t0 and ended_at < t1),
  fil as (
    select coalesce(f.brand || ' ' || f.material || ' ' || f.color,
                    nullif(trim(pl.material || ' ' || case when pl.color_hex <> '' then '#' || pl.color_hex else '' end), ''),
                    'Sem filamento ligado') as name,
           round(sum(pl.grams * case when j.planned_g > 0 then j.used_g / j.planned_g else 1 end), 2) as grams,
           round(sum(pl.grams * case when j.planned_g > 0 then j.used_g / j.planned_g else 1 end) filter (where j.status = 'falhou'), 2) as failed_grams
      from public.print_jobs j
      join public.print_job_lines pl on pl.job_id = j.id
      left join public.filaments f on f.id = pl.filament_id
     where j.status in ('concluida','falhou') and j.ended_at >= t0 and j.ended_at < t1
     group by 1 order by 2 desc),
  buys as (
    select coalesce(sum(grams), 0) as grams, coalesce(sum(cost), 0) as cost from public.filament_moves
     where kind = 'compra' and occurred_on >= d0 and occurred_on < d0 + 7),
  rec as (
    select count(*) filter (where balance > 0)::int as orders, coalesce(sum(balance) filter (where balance > 0), 0) as total,
           count(*) filter (where balance > 0 and due_date < (now() at time zone 'America/Sao_Paulo')::date)::int as overdue_orders,
           coalesce(sum(balance) filter (where balance > 0 and due_date < (now() at time zone 'America/Sao_Paulo')::date), 0) as overdue_total
      from public.orders_v),
  debtors as (
    select customer_id, min(customer_name) as name, count(*)::int as orders, sum(balance) as total
      from public.orders_v where balance > 0 group by customer_id order by 4 desc limit 10)
  select jsonb_build_object(
    'start', d0, 'end', d0 + 6,
    'sales', (select jsonb_build_object(
        'orders', count(*), 'total', coalesce(sum(total), 0),
        'items', (select coalesce(sum(i.quantity), 0) from public.order_items i join wo w2 on w2.order_id = i.order_id),
        'prev_orders', (select count(*) from po), 'prev_total', (select coalesce(sum(total), 0) from po),
        'received', (select coalesce(sum(amount), 0) from public.payments where paid_on >= d0 and paid_on < d0 + 7),
        'fees', coalesce(sum(fee), 0), 'tax', coalesce(sum(tax), 0),
        'real_orders', count(*) filter (where prints > 0),
        'estimated_orders', count(*) filter (where prints = 0 and estimated_cost is not null),
        'no_cost_orders', count(*) filter (where prints = 0 and estimated_cost is null),
        'cost', coalesce(sum(case when prints > 0 then real_cost else estimated_cost end), 0),
        'profit', coalesce(sum(coalesce(case when prints > 0 then real_profit end, estimated_profit)), 0)
      ) from wo),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('id', order_id, 'number', number, 'customer', customer_name, 'status', status,
        'total', total, 'cost', case when prints > 0 then real_cost else estimated_cost end,
        'cost_kind', case when prints > 0 then 'real' when estimated_cost is not null then 'estimado' end,
        'profit', coalesce(case when prints > 0 then real_profit end, estimated_profit)) order by number), '[]') from wo),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'revenue', revenue)), '[]') from top),
    'filament', (select jsonb_build_object(
        'prints', count(*), 'failed', count(*) filter (where status = 'falhou'),
        'grams', coalesce(sum(grams), 0), 'failed_grams', coalesce(sum(grams) filter (where status = 'falhou'), 0),
        'hours', coalesce(sum(hours), 0), 'cost', coalesce(sum(cost), 0),
        'failed_cost', coalesce(sum(cost) filter (where status = 'falhou'), 0),
        'missing_price', coalesce(bool_or(missing_price), false),
        'unlinked_prints', count(*) filter (where not exists (select 1 from public.order_print_jobs x where x.print_job_id = jobs.id)),
        'by_filament', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'grams', grams, 'failed_grams', coalesce(failed_grams, 0))), '[]') from fil),
        'bought_g', (select grams from buys), 'bought_cost', (select cost from buys)
      ) from jobs),
    'receivables', (select jsonb_build_object('orders', orders, 'total', total, 'overdue_orders', overdue_orders, 'overdue_total', overdue_total,
        'customers', (select coalesce(jsonb_agg(jsonb_build_object('id', customer_id, 'name', name, 'orders', orders, 'total', total)), '[]') from debtors)) from rec),
    'hour_cost', public.printer_hour_cost(),
    'default_g_cost', public.filament_cost_per_g(null)
  ) into v;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- Segurança: só o administrador
-- ---------------------------------------------------------------------
alter table public.order_print_jobs enable row level security;
create policy order_print_jobs_admin_all on public.order_print_jobs for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.order_print_jobs, public.print_job_costs, public.order_print_costs, public.order_profit_v from anon;
grant select, insert, update, delete on public.order_print_jobs to authenticated;
grant select on public.print_job_costs, public.order_print_costs, public.order_profit_v to authenticated;
revoke execute on function public.weekly_report(date) from anon, public;
revoke execute on function public.filament_cost_per_g(uuid) from anon, public;
revoke execute on function public.printer_hour_cost() from anon, public;
grant execute on function public.weekly_report(date) to authenticated;
grant execute on function public.filament_cost_per_g(uuid) to authenticated;
grant execute on function public.printer_hour_cost() to authenticated;
