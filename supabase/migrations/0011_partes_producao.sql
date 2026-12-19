-- =====================================================================
-- Produção por partes
-- - product_parts: partes de impressão de um produto (ex.: Papai Noel =
--   parte branca, vermelha, preta e cor de pele). Produto sem partes = peça inteira.
-- - order_parts: andamento de cada parte em cada pedido (aguardando, imprimindo,
--   pronta), com a impressora e, se quiser, a impressão (print_jobs) ligada.
--   As linhas são criadas sozinhas a partir dos itens do pedido e mantêm o
--   andamento quando o pedido é editado.
-- - Impressão ligada terminou: soma as unidades na parte (e vira "pronta" quando
--   completa). Impressão falhou: a parte volta para "aguardando".
-- - Parte começou a imprimir e o pedido estava "Aguardando": pedido vai para
--   "Em produção" (mesma regra de sempre para o estoque). Concluir continua manual.
-- =====================================================================

create table public.product_parts (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  position int not null default 0,
  name text not null check (length(trim(name)) > 0),
  filament_id uuid references public.filaments(id) on delete set null,  -- cor/filamento da parte (opcional)
  created_at timestamptz not null default now()
);
create index product_parts_product_idx on public.product_parts (product_id, position);

create table public.order_parts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  auto boolean not null default true,             -- criada pelos itens do pedido (false = parte avulsa)
  item_key text not null,                         -- produto (id) ou item sem produto ("nome:...")
  product_id uuid references public.products(id) on delete set null,
  part_id uuid references public.product_parts(id) on delete set null,  -- null = peça inteira / avulsa
  item_name text not null,
  name text not null check (length(trim(name)) > 0),
  filament_id uuid references public.filaments(id) on delete set null,
  position int not null default 0,
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  done_qty numeric(10,2) not null default 0 check (done_qty >= 0),
  status text not null default 'pendente' check (status in ('pendente','imprimindo','pronta')),
  printer_name text,
  print_job_id text references public.print_jobs(id) on delete set null,
  job_qty numeric(10,2) check (job_qty is null or job_qty > 0),  -- unidades na impressão ligada
  started_at timestamptz,
  finished_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index order_parts_auto_uq on public.order_parts (order_id, item_key, coalesce(part_id::text, '')) where auto;
create index order_parts_order_idx on public.order_parts (order_id, position);
create index order_parts_job_idx on public.order_parts (print_job_id) where print_job_id is not null;
create trigger order_parts_touch before update on public.order_parts
  for each row execute function public.touch_updated_at();

-- Partes que o pedido deveria ter, pelos itens atuais
create or replace function public.order_parts_desired(p_order uuid)
returns table (item_key text, product_id uuid, part_id uuid, item_name text, name text, filament_id uuid, pos int, quantity numeric)
language sql stable as $$
  with it as (
    select coalesce(i.product_id::text, 'nome:' || lower(trim(i.name))) as k, i.product_id,
           min(i.name) as nm, min(i.position) as pos, sum(i.quantity) as q
      from public.order_items i where i.order_id = p_order
     group by 1, 2)
  select it.k, it.product_id, pp.id, it.nm, pp.name, pp.filament_id, it.pos * 1000 + pp.position + 1, it.q
    from it join public.product_parts pp on pp.product_id = it.product_id
  union all
  select it.k, it.product_id, null::uuid, it.nm, 'Peça inteira', null::uuid, it.pos * 1000, it.q
    from it where not exists (select 1 from public.product_parts pp where pp.product_id = it.product_id)
$$;

create or replace function public.sync_order_parts(p_order uuid)
returns void language plpgsql as $$
begin
  if not exists (select 1 from public.orders where id = p_order) then return; end if;
  delete from public.order_parts op
   where op.order_id = p_order and op.auto
     and not exists (select 1 from public.order_parts_desired(p_order) d
                      where d.item_key = op.item_key and d.part_id is not distinct from op.part_id);
  update public.order_parts op set
      item_name = d.item_name, name = d.name, position = d.pos, product_id = d.product_id,
      filament_id = coalesce(d.filament_id, op.filament_id),
      quantity = d.quantity,
      done_qty = least(op.done_qty, d.quantity),
      status = case when op.status = 'pronta' and op.done_qty < d.quantity then 'pendente'
                    when op.status <> 'pronta' and op.done_qty >= d.quantity then 'pronta' else op.status end
    from public.order_parts_desired(p_order) d
   where op.order_id = p_order and op.auto
     and d.item_key = op.item_key and d.part_id is not distinct from op.part_id
     and (op.item_name, op.name, op.position, op.quantity, op.product_id, op.filament_id)
         is distinct from (d.item_name, d.name, d.pos, d.quantity, d.product_id, coalesce(d.filament_id, op.filament_id));
  insert into public.order_parts (order_id, auto, item_key, product_id, part_id, item_name, name, filament_id, position, quantity)
  select p_order, true, d.item_key, d.product_id, d.part_id, d.item_name, d.name, d.filament_id, d.pos, d.quantity
    from public.order_parts_desired(p_order) d
   where not exists (select 1 from public.order_parts op where op.order_id = p_order and op.auto
                        and op.item_key = d.item_key and op.part_id is not distinct from d.part_id);
end $$;

-- Itens do pedido mudaram: sincroniza no fim da transação (save_order apaga e recria os itens)
create or replace function public.order_items_sync_parts()
returns trigger language plpgsql as $$
begin
  perform public.sync_order_parts(coalesce(new.order_id, old.order_id));
  if tg_op = 'UPDATE' and new.order_id <> old.order_id then perform public.sync_order_parts(old.order_id); end if;
  return null;
end $$;
create constraint trigger order_items_sync_parts after insert or update or delete on public.order_items
  deferrable initially deferred for each row execute function public.order_items_sync_parts();

-- Partes do produto mudaram: atualiza os pedidos em aberto que têm o produto
create or replace function public.product_parts_sync_orders()
returns trigger language plpgsql as $$
declare r record;
begin
  for r in select distinct i.order_id from public.order_items i join public.orders o on o.id = i.order_id
            where i.product_id = coalesce(new.product_id, old.product_id) and o.status in ('aguardando','em_producao') loop
    perform public.sync_order_parts(r.order_id);
  end loop;
  return null;
end $$;
create constraint trigger product_parts_sync_orders after insert or update or delete on public.product_parts
  deferrable initially deferred for each row execute function public.product_parts_sync_orders();

-- Parte excluída do produto: some dos pedidos em aberto ainda não começados; nos demais fica como avulsa (histórico)
create or replace function public.product_parts_before_delete()
returns trigger language plpgsql as $$
begin
  delete from public.order_parts op using public.orders o
   where o.id = op.order_id and op.part_id = old.id and op.status = 'pendente' and op.done_qty = 0
     and o.status in ('aguardando','em_producao');
  update public.order_parts set auto = false, part_id = null where part_id = old.id;
  return old;
end $$;
create trigger product_parts_before_delete before delete on public.product_parts
  for each row execute function public.product_parts_before_delete();

-- ---------------------------------------------------------------------
-- Regras do andamento de cada parte
-- ---------------------------------------------------------------------
create or replace function public.order_parts_rules()
returns trigger language plpgsql as $$
declare j public.print_jobs;
begin
  if tg_op = 'INSERT' and not new.auto then
    new.item_key := coalesce(new.item_key, 'avulsa');
  end if;
  new.done_qty := least(greatest(new.done_qty, 0), new.quantity);
  -- ligou uma impressão: a parte está imprimindo nela
  if new.print_job_id is not null and new.print_job_id is distinct from (case when tg_op = 'UPDATE' then old.print_job_id end) then
    select * into j from public.print_jobs where id = new.print_job_id;
    new.printer_name := coalesce(j.printer_name, new.printer_name);
    new.job_qty := coalesce(new.job_qty, new.quantity - new.done_qty);
    if j.status = 'concluida' then
      new.done_qty := least(new.quantity, new.done_qty + new.job_qty);
      new.print_job_id := null; new.job_qty := null;
      new.status := case when new.done_qty >= new.quantity then 'pronta' else 'pendente' end;
    elsif j.status = 'falhou' then
      raise exception 'Esta impressão falhou. Escolha outra.';
    else
      new.status := 'imprimindo';
      new.started_at := coalesce(j.started_at, now());
    end if;
  end if;
  if new.print_job_id is null then new.job_qty := null; end if;
  -- marcou "pronta" à mão: todas as unidades prontas
  if new.status = 'pronta' and (tg_op = 'INSERT' or old.status <> 'pronta') and new.done_qty < new.quantity
     and (tg_op = 'INSERT' or new.done_qty = old.done_qty) then
    new.done_qty := new.quantity;
  end if;
  -- desfez "pronta" à mão (voltou para aguardando/imprimindo): zera as unidades prontas
  if tg_op = 'UPDATE' and pg_trigger_depth() = 1 and old.status = 'pronta' and new.status <> 'pronta' and new.done_qty = old.done_qty then
    new.done_qty := 0;
  end if;
  if new.done_qty >= new.quantity then new.status := 'pronta'; new.print_job_id := null; new.job_qty := null;
  elsif new.status = 'pronta' then new.status := 'pendente';
  end if;
  if new.status = 'imprimindo' then new.started_at := coalesce(new.started_at, now()); end if;
  if new.status = 'pendente' then new.print_job_id := null; new.job_qty := null; new.started_at := null; end if;
  new.finished_at := case when new.status = 'pronta' then coalesce(new.finished_at, now()) end;
  return new;
end $$;
create trigger order_parts_rules before insert or update on public.order_parts
  for each row execute function public.order_parts_rules();

create or replace function public.order_parts_start_order()
returns trigger language plpgsql as $$
begin
  if new.status <> 'pendente' or new.done_qty > 0 then
    update public.orders set status = 'em_producao' where id = new.order_id and status = 'aguardando';
  end if;
  return null;
end $$;
create trigger order_parts_start_order after insert or update of status, done_qty on public.order_parts
  for each row execute function public.order_parts_start_order();

-- Impressão ligada terminou ou falhou
create or replace function public.print_jobs_update_parts()
returns trigger language plpgsql as $$
begin
  if new.status = 'concluida' then
    update public.order_parts set
        done_qty = least(quantity, done_qty + coalesce(job_qty, quantity - done_qty)),
        status = case when done_qty + coalesce(job_qty, quantity - done_qty) >= quantity then 'pronta' else 'pendente' end,
        print_job_id = null, job_qty = null
     where print_job_id = new.id;
  elsif new.status = 'falhou' then
    update public.order_parts set status = 'pendente', print_job_id = null, job_qty = null,
        notes = left(concat_ws(E'\n', nullif(notes, ''), format('Impressão falhou em %s (%s).',
                  to_char(coalesce(new.ended_at, now()) at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'),
                  coalesce(new.printer_name, 'impressora'))), 1000)
     where print_job_id = new.id;
  end if;
  return null;
end $$;
create trigger print_jobs_update_parts after update of status on public.print_jobs
  for each row when (new.status is distinct from old.status) execute function public.print_jobs_update_parts();

-- Resumo por pedido (lista de pedidos e tela Produção)
create or replace view public.order_parts_progress with (security_invoker = true) as
select order_id,
  count(*)::int as parts,
  count(*) filter (where status = 'pronta')::int as ready,
  count(*) filter (where status = 'imprimindo')::int as printing,
  bool_or(part_id is not null or not auto) as multipart
from public.order_parts group by order_id;

-- Pedidos que já existem ganham suas partes
do $$ declare r record; begin
  for r in select id from public.orders loop perform public.sync_order_parts(r.id); end loop;
end $$;
-- pedidos já concluídos/pagos: partes já estavam prontas
update public.order_parts op set status = 'pronta', done_qty = quantity
  from public.orders o where o.id = op.order_id and o.status in ('concluido','aguardando_pagamento','pago');

-- ---------------------------------------------------------------------
-- Segurança: só o administrador
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['product_parts','order_parts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_admin_all', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
revoke all on public.order_parts_progress from anon;
grant select on public.order_parts_progress to authenticated;
revoke execute on function public.sync_order_parts(uuid) from anon, public;
revoke execute on function public.order_parts_desired(uuid) from anon, public;
