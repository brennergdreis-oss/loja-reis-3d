-- =====================================================================
-- Robô do WhatsApp cobra pelo Mercado Pago (Brenner, 20/12: "controlar tudo por lá").
-- Quando o Mercado Pago está ligado no Gestor, o pedido registrado pelo robô ganha o mesmo
-- link de pagamento do site (PIX, cartão, boleto) e a página /pedido/<token>. O pagamento
-- entra sozinho quando o Mercado Pago aprova (mesmo caminho do site: aviso + consulta).
-- Sem Mercado Pago, continua como antes (chave PIX e o Brenner confere).
-- =====================================================================

-- Correção: o Mercado Pago exige quantidade inteira (a coluna é numeric e ia como 3.00).
-- Quantidade fracionada (pedido editado no Gestor) ou desconto: cobra o total numa linha só.
create or replace function public.mp_create_link(p_order uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  s public.payment_settings;
  so public.site_orders;
  o public.orders;
  cu public.customers;
  v_items jsonb;
  v_digits text;
  body jsonb;
  res record;
  r jsonb;
begin
  select * into so from public.site_orders where order_id = p_order;
  if so.order_id is null or so.pay_method <> 'mercadopago' then return null; end if;
  if so.mp_link is not null then return so.mp_link; end if;
  select * into s from public.payment_settings where id = 1;
  if not s.mp_enabled or coalesce(s.mp_access_token, '') = '' then return null; end if;
  select * into o from public.orders where id = p_order;
  select * into cu from public.customers where id = o.customer_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', coalesce(i.product_id::text, i.id::text),
           'title', left(i.name || coalesce(' (' || i.description || ')', ''), 250),
           'quantity', i.quantity::int, 'unit_price', i.unit_price, 'currency_id', 'BRL') order by i.position), '[]'::jsonb)
    into v_items from public.order_items i where i.order_id = p_order;
  if o.shipping > 0 then
    v_items := v_items || jsonb_build_array(jsonb_build_object('id', 'frete', 'title', 'Frete / entrega',
      'quantity', 1, 'unit_price', o.shipping, 'currency_id', 'BRL'));
  end if;
  if o.discount > 0 or exists (select 1 from public.order_items where order_id = p_order and quantity <> trunc(quantity)) then
    v_items := jsonb_build_array(jsonb_build_object('id', 'pedido', 'title', format('Pedido nº %s - Reis Impressão 3D', o.number),
      'quantity', 1, 'unit_price', public.order_total(p_order), 'currency_id', 'BRL'));
  end if;
  v_digits := regexp_replace(so.whatsapp, '^55', '');

  body := jsonb_build_object(
    'items', v_items,
    'payer', jsonb_strip_nulls(jsonb_build_object('name', cu.name, 'email', so.email,
      'phone', jsonb_build_object('area_code', left(v_digits, 2), 'number', substr(v_digits, 3)))),
    'external_reference', p_order::text,
    'notification_url', s.site_url || '/api/pagamento/mercadopago',
    'back_urls', jsonb_build_object('success', s.site_url || '/pedido/' || so.token,
                                    'pending', s.site_url || '/pedido/' || so.token,
                                    'failure', s.site_url || '/pedido/' || so.token),
    'auto_return', 'approved',
    'statement_descriptor', s.statement,
    'metadata', jsonb_build_object('pedido', o.number));
  begin
    select * into res from public.mp_http('POST', 'https://api.mercadopago.com/checkout/preferences', s.mp_access_token, body::text);
    r := res.content::jsonb;
  exception when others then
    update public.payment_settings set last_error = left('Falha ao criar o link no Mercado Pago: ' || sqlerrm, 500) where id = 1;
    return null;
  end;
  if res.status not in (200, 201) or coalesce(r->>'init_point', '') !~ '^https://' then
    update public.payment_settings set last_error = left(format('Mercado Pago recusou o link (%s): %s', res.status,
      coalesce(r->>'message', res.content, '')), 500) where id = 1;
    return null;
  end if;
  update public.site_orders set mp_preference_id = r->>'id',
    mp_link = case when s.mp_access_token like 'TEST-%' then coalesce(r->>'sandbox_init_point', r->>'init_point') else r->>'init_point' end
   where order_id = p_order returning mp_link into so.mp_link;
  update public.payment_settings set last_ok_at = now(), last_error = null where id = 1;
  return so.mp_link;
end $$;
revoke execute on function public.mp_create_link(uuid) from public, anon, authenticated;

create or replace function public.wa_bot_order_pay(p_job uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb := public.wa_bot_order(p_job, p);
  s public.payment_settings;
  v_conv uuid;
  v_wa text;
  v_order uuid;
  so public.site_orders;
  v_link text;
begin
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  select * into s from public.payment_settings where id = 1;
  if not (s.mp_enabled and coalesce(s.mp_access_token, '') <> '') then return r; end if;

  select j.conversation_id, c.wa_id into v_conv, v_wa
    from public.wa_bot_jobs j join public.wa_conversations c on c.id = j.conversation_id where j.id = p_job;
  select o.id into v_order from public.orders o join public.wa_bot_orders b on b.order_id = o.id
   where b.conversation_id = v_conv and o.number = (r->>'pedido')::int;
  if v_order is null then return r; end if;

  insert into public.site_orders (order_id, pay_method, whatsapp)
  values (v_order, 'mercadopago', v_wa)
  on conflict (order_id) do update set pay_method = 'mercadopago',
    -- pedido corrigido: o valor mudou, gera outro link
    mp_link = case when coalesce((r->>'corrigido')::boolean, false) then null else site_orders.mp_link end,
    mp_preference_id = case when coalesce((r->>'corrigido')::boolean, false) then null else site_orders.mp_preference_id end
  returning * into so;

  if not coalesce((r->>'corrigido')::boolean, false) then
    update public.orders set notes = replace(notes,
      'Pagamento por PIX: conferir o comprovante e registrar o pagamento antes de produzir.',
      'Pagamento pelo link do Mercado Pago enviado pelo robô: entra sozinho quando aprovado.')
     where id = v_order;
  end if;

  v_link := public.mp_create_link(v_order);
  return r || jsonb_build_object('link_pagamento', v_link,
    'pagina_do_pedido', s.site_url || '/pedido/' || so.token);
end $$;

revoke execute on function public.wa_bot_order_pay(uuid, jsonb) from public;
grant execute on function public.wa_bot_order_pay(uuid, jsonb) to anon, authenticated;
