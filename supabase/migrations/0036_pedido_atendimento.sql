-- =====================================================================
-- Fechar o pedido dentro do Atendimento (Brenner, 25/12): na conversa do WhatsApp o Brenner
-- monta o pedido, preenche os dados do cliente e a entrega, e gera ali mesmo o link do
-- Mercado Pago ou o PIX copia e cola, sem passar por Clientes nem por Pedidos.
--   wa_close_order   cadastra/atualiza o cliente, liga à conversa e cria o pedido "Aguardando";
--   wa_order_charge  gera (ou reaproveita) a cobrança do pedido. Separada para poder tentar de
--                    novo se o Mercado Pago falhar, sem duplicar o pedido.
-- O pagamento entra sozinho quando o Mercado Pago aprova (mesmo caminho do site e do robô).
-- =====================================================================

-- Marca "fechado no Atendimento" (os do robô continuam em wa_bot_orders).
create table public.wa_manual_orders (
  order_id uuid primary key references public.orders(id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index wa_manual_orders_conv_idx on public.wa_manual_orders (conversation_id, created_at);
alter table public.wa_manual_orders enable row level security;
create policy wa_manual_orders_admin on public.wa_manual_orders for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.wa_manual_orders from anon;
grant select, delete on public.wa_manual_orders to authenticated;

-- Valor cobrado no link: se o pedido mudar depois, a próxima cobrança gera outro link.
alter table public.site_orders add column if not exists mp_amount numeric(12,2);

-- p = { customer_id?, nome, endereco?, items: [...], discount, shipping, delivery_method, delivery_info, due_date?, notes? }
-- items, discount etc. no formato do save_order. Preço livre: quem fecha é o administrador.
create or replace function public.wa_close_order(p_conv uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v public.wa_conversations;
  v_name text := btrim(coalesce(p->>'nome', ''));
  v_addr text := nullif(btrim(coalesce(p->>'endereco', '')), '');
  v_customer uuid;
  v_order uuid;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into v from public.wa_conversations where id = p_conv for update;
  if v.id is null then raise exception 'Conversa não encontrada.'; end if;
  if length(v_name) < 3 or v_name !~ '[[:alpha:]]' then raise exception 'Informe o nome do cliente.'; end if;

  v_customer := coalesce(v.customer_id, nullif(p->>'customer_id', '')::uuid);
  if v_customer is null then
    insert into public.customers (name, whatsapp, address, notes)
    values (v_name, v.wa_id, v_addr, 'Cadastrado pelo Atendimento') returning id into v_customer;
  else
    update public.customers set name = v_name, address = coalesce(v_addr, address),
      whatsapp = coalesce(nullif(whatsapp, ''), v.wa_id) where id = v_customer;
    if not found then raise exception 'Cliente não encontrado.'; end if;
  end if;

  v_order := public.save_order((p - 'id') || jsonb_build_object('customer_id', v_customer,
    'notes', concat_ws(E'\n', 'Pedido fechado no Atendimento em '
      || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || '.', nullif(btrim(coalesce(p->>'notes', '')), ''))));
  -- cria as partes de produção agora, ainda com a permissão desta função
  set constraints public.order_items_sync_parts immediate;
  if public.order_total(v_order) <= 0 then raise exception 'O total do pedido precisa ser maior que zero.'; end if;

  insert into public.wa_manual_orders (order_id, conversation_id) values (v_order, v.id);
  update public.wa_conversations set customer_id = v_customer, stage = 'aguardando_pagamento',
    mode = 'humano', needs_human = false where id = v.id;

  return (select jsonb_build_object('order_id', o.id, 'number', o.number, 'total', public.order_total(o.id))
            from public.orders o where o.id = v_order);
end $$;
revoke execute on function public.wa_close_order(uuid, jsonb) from public, anon;
grant execute on function public.wa_close_order(uuid, jsonb) to authenticated;

-- p_method: 'link' (cartão, PIX ou boleto na página do Mercado Pago) ou 'pix' (copia e cola).
create or replace function public.wa_order_charge(p_order uuid, p_method text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o public.orders;
  s public.payment_settings;
  so public.site_orders;
  v_wa text;
  v_total numeric;
  v_balance numeric;
  v_link text;
  v_pix jsonb;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if coalesce(p_method, '') not in ('link', 'pix') then raise exception 'Forma de pagamento inválida.'; end if;
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'Pedido não encontrado.'; end if;
  select c.wa_id into v_wa from public.wa_conversations c
   where c.id in (select conversation_id from public.wa_manual_orders where order_id = p_order
                  union all select conversation_id from public.wa_bot_orders where order_id = p_order) limit 1;
  if v_wa is null then raise exception 'Este pedido não é de uma conversa do Atendimento.'; end if;
  v_total := public.order_total(p_order);
  v_balance := v_total - public.order_paid(p_order);
  if v_balance <= 0 then raise exception 'Este pedido já está pago.'; end if;
  if p_method = 'link' and v_balance < v_total then
    raise exception 'Este pedido já tem um pagamento. Cobre o saldo pelo PIX copia e cola.';
  end if;
  select * into s from public.payment_settings where id = 1;
  if not s.mp_enabled or coalesce(s.mp_access_token, '') = '' then
    raise exception 'O Mercado Pago está desligado. Ligue em Configurações > Pagamento no site.';
  end if;

  insert into public.site_orders (order_id, pay_method, whatsapp) values (p_order, 'mercadopago', v_wa)
  on conflict (order_id) do update set pay_method = 'mercadopago' returning * into so;

  if p_method = 'link' then
    if so.mp_link is not null and so.mp_amount is distinct from v_total then
      update public.site_orders set mp_link = null, mp_preference_id = null where order_id = p_order;
    end if;
    v_link := public.mp_create_link(p_order);
    if v_link is not null then update public.site_orders set mp_amount = v_total where order_id = p_order; end if;
  else
    v_pix := public.mp_create_pix(p_order);
  end if;
  if v_link is null and v_pix is null then
    -- sem exception: ela desfaria o last_error gravado para a tela de Configurações
    return jsonb_build_object('ok', false, 'error', coalesce((select last_error from public.payment_settings where id = 1),
      'O Mercado Pago não respondeu.'));
  end if;
  return jsonb_build_object('ok', true, 'number', o.number, 'amount', v_balance, 'link', v_link, 'pix', v_pix->>'codigo');
end $$;
revoke execute on function public.wa_order_charge(uuid, text) from public, anon;
grant execute on function public.wa_order_charge(uuid, text) to authenticated;
