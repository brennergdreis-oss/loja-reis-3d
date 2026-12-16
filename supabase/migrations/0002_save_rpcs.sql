-- =====================================================================
-- Salvamento atômico de pedidos e orçamentos (cabeçalho + itens numa só transação)
-- =====================================================================

-- p: { id?, customer_id, status?, delivery_method?, delivery_status?, delivery_info?, discount?, shipping?,
--      due_date?, notes?, items: [{ product_id?, name, description?, quantity, unit_price }] }
create or replace function public.save_order(p jsonb)
returns uuid language plpgsql security invoker as $$
declare v_id uuid := nullif(p->>'id','')::uuid; it jsonb; pos int := 0;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then
    raise exception 'Adicione pelo menos um item ao pedido.';
  end if;
  if v_id is null then
    insert into public.orders (customer_id, delivery_method, delivery_status, delivery_info, discount, shipping, due_date, notes)
    values ((p->>'customer_id')::uuid,
            coalesce(p->>'delivery_method','retira_local'), coalesce(p->>'delivery_status','pendente'),
            nullif(p->>'delivery_info',''), coalesce((p->>'discount')::numeric,0), coalesce((p->>'shipping')::numeric,0),
            nullif(p->>'due_date','')::date, nullif(p->>'notes',''))
    returning id into v_id;
  else
    update public.orders set
      customer_id = (p->>'customer_id')::uuid,
      delivery_method = coalesce(p->>'delivery_method', delivery_method),
      delivery_status = coalesce(p->>'delivery_status', delivery_status),
      delivery_info = nullif(p->>'delivery_info',''),
      discount = coalesce((p->>'discount')::numeric,0),
      shipping = coalesce((p->>'shipping')::numeric,0),
      due_date = nullif(p->>'due_date','')::date,
      notes = nullif(p->>'notes','')
    where id = v_id;
    if not found then raise exception 'Pedido não encontrado.'; end if;
    delete from public.order_items where order_id = v_id;
  end if;
  for it in select * from jsonb_array_elements(p->'items') loop
    insert into public.order_items (order_id, product_id, name, description, quantity, unit_price, position)
    values (v_id, nullif(it->>'product_id','')::uuid, it->>'name', nullif(it->>'description',''),
            (it->>'quantity')::numeric, (it->>'unit_price')::numeric, pos);
    pos := pos + 1;
  end loop;
  -- verifica imediatamente que o total não ficou abaixo do já recebido
  set constraints public.order_items_guard immediate;
  -- pedido pago que ganhou itens volta a aguardar pagamento
  update public.orders set status = 'aguardando_pagamento'
   where id = v_id and status = 'pago' and public.order_total(v_id) > public.order_paid(v_id);
  return v_id;
end $$;

create or replace function public.save_quote(p jsonb)
returns uuid language plpgsql security invoker as $$
declare v_id uuid := nullif(p->>'id','')::uuid; it jsonb; pos int := 0;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then
    raise exception 'Adicione pelo menos um item ao orçamento.';
  end if;
  if v_id is null then
    insert into public.quotes (customer_id, status, lead_time, valid_until, discount, shipping, notes)
    values ((p->>'customer_id')::uuid, coalesce(p->>'status','aberto'), nullif(p->>'lead_time',''),
            nullif(p->>'valid_until','')::date, coalesce((p->>'discount')::numeric,0),
            coalesce((p->>'shipping')::numeric,0), nullif(p->>'notes',''))
    returning id into v_id;
  else
    if (select status from public.quotes where id = v_id) = 'convertido' then
      raise exception 'Orçamento já convertido em pedido não pode ser alterado.';
    end if;
    update public.quotes set
      customer_id = (p->>'customer_id')::uuid, status = coalesce(p->>'status', status),
      lead_time = nullif(p->>'lead_time',''), valid_until = nullif(p->>'valid_until','')::date,
      discount = coalesce((p->>'discount')::numeric,0), shipping = coalesce((p->>'shipping')::numeric,0),
      notes = nullif(p->>'notes','')
    where id = v_id;
    if not found then raise exception 'Orçamento não encontrado.'; end if;
    delete from public.quote_items where quote_id = v_id;
  end if;
  for it in select * from jsonb_array_elements(p->'items') loop
    insert into public.quote_items (quote_id, product_id, name, description, quantity, unit_price, position)
    values (v_id, nullif(it->>'product_id','')::uuid, it->>'name', nullif(it->>'description',''),
            (it->>'quantity')::numeric, (it->>'unit_price')::numeric, pos);
    pos := pos + 1;
  end loop;
  return v_id;
end $$;

-- Resumo financeiro por cliente (pendências)
create or replace view public.customers_v with (security_invoker = true) as
select c.*,
  coalesce(s.orders_count, 0) as orders_count,
  coalesce(s.total, 0) as orders_total,
  coalesce(s.paid, 0) as paid_total,
  coalesce(s.balance, 0) as balance
from public.customers c
left join lateral (
  select count(*) as orders_count, sum(total) as total, sum(paid) as paid, sum(balance) as balance
  from public.orders_v o where o.customer_id = c.id) s on true;

-- Lançamentos gerados por pagamentos só mudam através do pagamento (evita divergência)
create or replace function public.cash_entries_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.payment_id is not null and pg_trigger_depth() = 1 then
      raise exception 'Receitas de pedidos são criadas automaticamente pelos pagamentos.';
    end if;
    return new;
  end if;
  if old.payment_id is not null and pg_trigger_depth() = 1 then
    raise exception 'Este lançamento vem de um pagamento de pedido. Altere ou exclua o pagamento no pedido.';
  end if;
  return coalesce(new, old);
end $$;
create trigger cash_entries_guard before insert or update or delete on public.cash_entries
  for each row execute function public.cash_entries_guard();
