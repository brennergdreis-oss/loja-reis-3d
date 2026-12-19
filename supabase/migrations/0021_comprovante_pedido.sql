-- =====================================================================
-- Comprovante do pedido impresso em casa (etiqueta térmica 10 x 15 cm)
-- - receipt_settings: o que imprimir sozinho (vendas do robô ou todas),
--   a partir de quando, e se reimprime quando o pedido muda.
-- - order_receipts: o que já saiu na impressora (com a "assinatura" do
--   pedido no momento da impressão, para reimprimir se ele mudar).
-- Quem imprime é o Gestor aberto no computador de casa (Chrome com
-- impressão silenciosa). O banco só diz o que falta imprimir e garante
-- que dois computadores/abas não imprimam o mesmo pedido duas vezes.
-- Pedido do robô = linha em public.wa_bot_orders (migração 0020). Se a
-- tabela ainda não existir, "só vendas do robô" não imprime nada.
-- =====================================================================

create table public.receipt_settings (
  id int primary key default 1 check (id = 1),
  auto_from timestamptz,                       -- imprime sozinho só pedidos criados depois disto (null = desligado)
  scope text not null default 'robo' check (scope in ('robo', 'todos')),
  reprint_on_change boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.receipt_settings (id) values (1);
create trigger receipt_settings_touch before update on public.receipt_settings
  for each row execute function public.touch_updated_at();

create table public.order_receipts (
  order_id uuid primary key references public.orders(id) on delete cascade,
  sig text not null,                           -- assinatura do pedido quando foi impresso
  auto boolean not null default false,         -- saiu sozinho (true) ou pelo botão (false)
  copies int not null default 1,               -- quantas vezes já saiu
  printed_at timestamptz not null default now()
);

-- Assinatura do que vai no comprovante (itens, valores, cliente, entrega, observações).
-- Pagamento e status ficam de fora: registrar o PIX não reimprime.
create or replace function public.receipt_sig(p_order uuid)
returns text language sql stable set search_path = public as $$
  select md5(concat_ws('|',
    o.discount, o.shipping, o.delivery_method, o.delivery_info, o.notes, o.due_date,
    c.name, c.whatsapp, c.phone, c.address,
    (select string_agg(concat_ws('~', i.name, i.description, i.quantity, i.unit_price), '#' order by i.position, i.id)
       from public.order_items i where i.order_id = o.id)))
  from public.orders o join public.customers c on c.id = o.customer_id
  where o.id = p_order
$$;

-- É pedido fechado pelo robô do WhatsApp?
create or replace function public.order_is_bot(p_order uuid)
returns boolean language plpgsql stable set search_path = public as $$
declare v boolean;
begin
  if to_regclass('public.wa_bot_orders') is null then return false; end if;
  execute 'select exists (select 1 from public.wa_bot_orders where order_id = $1)' into v using p_order;
  return v;
end $$;

-- Pedidos que o computador de casa deve imprimir agora.
-- Espera 45 s depois de criado (o robô ainda pode estar montando os itens).
create or replace function public.receipts_pending()
returns table (order_id uuid, number int, reprint boolean)
language plpgsql stable security invoker set search_path = public as $$
declare s public.receipt_settings;
begin
  select * into s from public.receipt_settings where id = 1;
  if s.auto_from is null then return; end if;
  return query
    select o.id, o.number, r.order_id is not null
      from public.orders o
      left join public.order_receipts r on r.order_id = o.id
     where o.created_at >= s.auto_from
       and o.created_at <= now() - interval '45 seconds'
       and o.marketplace_id is null
       and exists (select 1 from public.order_items i where i.order_id = o.id)
       and (s.scope = 'todos' or public.order_is_bot(o.id))
       and (r.order_id is null or (s.reprint_on_change and r.sig is distinct from public.receipt_sig(o.id)))
     order by o.created_at
     limit 10;
end $$;

-- Marca o pedido como impresso. Devolve false se outro computador já
-- imprimiu esta mesma versão (aí não imprime de novo).
create or replace function public.receipt_claim(p_order uuid, p_auto boolean default false)
returns boolean language plpgsql security invoker set search_path = public as $$
declare v_sig text := public.receipt_sig(p_order); v_n int;
begin
  if v_sig is null then raise exception 'Pedido não encontrado.'; end if;
  if p_auto then
    update public.order_receipts set sig = v_sig, auto = true, copies = copies + 1, printed_at = now()
     where order_id = p_order and sig is distinct from v_sig;
    get diagnostics v_n = row_count;
    if v_n > 0 then return true; end if;
    insert into public.order_receipts (order_id, sig, auto) values (p_order, v_sig, true)
      on conflict (order_id) do nothing;
    get diagnostics v_n = row_count;
    return v_n > 0;
  end if;
  insert into public.order_receipts (order_id, sig, auto) values (p_order, v_sig, false)
    on conflict (order_id) do update set sig = excluded.sig, copies = public.order_receipts.copies + 1, printed_at = now();
  return true;
end $$;

-- ---------------------------------------------------------------------
-- Segurança: só o administrador
-- ---------------------------------------------------------------------
alter table public.receipt_settings enable row level security;
alter table public.order_receipts enable row level security;
create policy receipt_settings_admin on public.receipt_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy order_receipts_admin on public.order_receipts for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.receipt_settings, public.order_receipts from anon;
grant select, update on public.receipt_settings to authenticated;
grant select, insert, update, delete on public.order_receipts to authenticated;
revoke execute on function public.receipt_sig(uuid) from anon, public;
revoke execute on function public.order_is_bot(uuid) from anon, public;
revoke execute on function public.receipts_pending() from anon, public;
revoke execute on function public.receipt_claim(uuid, boolean) from anon, public;
grant execute on function public.receipt_sig(uuid) to authenticated;
grant execute on function public.order_is_bot(uuid) to authenticated;
grant execute on function public.receipts_pending() to authenticated;
grant execute on function public.receipt_claim(uuid, boolean) to authenticated;
