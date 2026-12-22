-- =====================================================================
-- Venda inteira pelo WhatsApp (Brenner, 22/12): quem chega pelo WhatsApp fecha a compra ali,
-- sem ir ao site. O pedido registrado pelo robô ganha um PIX "copia e cola" gerado pelo
-- Mercado Pago (cobrança continua toda no Mercado Pago, decisão de 19/12), que o robô manda
-- numa mensagem separada. O pagamento entra sozinho quando o Mercado Pago aprova (mesmo
-- caminho do site: aviso em /api/pagamento/mercadopago -> mp_webhook -> mp_apply_payment).
-- O link do Mercado Pago (cartão) continua disponível para quem pedir cartão.
-- =====================================================================

alter table public.site_orders
  add column if not exists pix_payment_id text,       -- pagamento PIX criado no Mercado Pago
  add column if not exists pix_code text,             -- código copia e cola
  add column if not exists pix_amount numeric(12,2),  -- valor cobrado nesse código
  add column if not exists pix_expires_at timestamptz;

-- POST com X-Idempotency-Key (o /v1/payments do Mercado Pago exige). Separada para ser simulada nos testes.
create or replace function public.mp_http_idem(p_url text, p_token text, p_body text, p_key text, out status integer, out content text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
  select r.status, r.content into status, content
    from extensions.http((
      'POST', p_url,
      array[extensions.http_header('Authorization', 'Bearer ' || p_token),
            extensions.http_header('Accept', 'application/json'),
            extensions.http_header('X-Idempotency-Key', p_key)],
      'application/json', p_body)::extensions.http_request) r;
end $$;
revoke execute on function public.mp_http_idem(text, text, text, text) from public, anon, authenticated;

-- Cria (ou reaproveita) o PIX copia e cola do saldo do pedido. Interna. Devolve {codigo, valor, expira} ou null.
create or replace function public.mp_create_pix(p_order uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.payment_settings;
  so public.site_orders;
  o public.orders;
  cu public.customers;
  v_amount numeric;
  v_expires timestamptz := now() + interval '24 hours';
  v_email text;
  body jsonb;
  res record;
  r jsonb;
  v_code text;
begin
  select * into so from public.site_orders where order_id = p_order;
  if so.order_id is null then return null; end if;
  select * into s from public.payment_settings where id = 1;
  if not s.mp_enabled or coalesce(s.mp_access_token, '') = '' then return null; end if;
  select * into o from public.orders where id = p_order;
  v_amount := round(public.order_total(p_order) - public.order_paid(p_order), 2);
  if v_amount <= 0 then return null; end if;
  -- mesmo valor e ainda válido por mais de 1 hora: reaproveita
  if so.pix_code is not null and so.pix_amount = v_amount and so.pix_expires_at > now() + interval '1 hour' then
    return jsonb_build_object('codigo', so.pix_code, 'valor', so.pix_amount, 'expira', so.pix_expires_at);
  end if;
  select * into cu from public.customers where id = o.customer_id;
  -- o Mercado Pago exige e-mail do pagador; o robô não pede e-mail ao cliente
  v_email := coalesce(nullif(so.email, ''), format('pedido%s@reis3d.com.br', o.number));

  body := jsonb_build_object(
    'transaction_amount', v_amount,
    'description', format('Pedido nº %s - Reis Impressão 3D', o.number),
    'payment_method_id', 'pix',
    'external_reference', p_order::text,
    'notification_url', s.site_url || '/api/pagamento/mercadopago',
    'date_of_expiration', to_char(v_expires at time zone 'America/Sao_Paulo', 'YYYY-MM-DD"T"HH24:MI:SS.MS"-03:00"'),
    'payer', jsonb_strip_nulls(jsonb_build_object('email', v_email,
      'first_name', nullif(split_part(coalesce(cu.name, ''), ' ', 1), ''),
      'last_name', nullif(trim(substr(coalesce(cu.name, ''), length(split_part(coalesce(cu.name, ''), ' ', 1)) + 1)), ''))),
    'metadata', jsonb_build_object('pedido', o.number, 'origem', 'whatsapp'));
  begin
    select * into res from public.mp_http_idem('https://api.mercadopago.com/v1/payments', s.mp_access_token, body::text,
      format('pix-%s-%s-%s', p_order, v_amount, extract(epoch from now())::bigint));
    r := res.content::jsonb;
  exception when others then
    update public.payment_settings set last_error = left('Falha ao criar o PIX no Mercado Pago: ' || sqlerrm, 500) where id = 1;
    return null;
  end;
  v_code := r->'point_of_interaction'->'transaction_data'->>'qr_code';
  if res.status not in (200, 201) or coalesce(v_code, '') = '' then
    update public.payment_settings set last_error = left(format('Mercado Pago recusou o PIX (%s): %s', res.status,
      coalesce(r->>'message', res.content, '')), 500) where id = 1;
    return null;
  end if;
  update public.site_orders set pix_payment_id = r->>'id', pix_code = v_code, pix_amount = v_amount, pix_expires_at = v_expires
   where order_id = p_order;
  update public.payment_settings set last_ok_at = now(), last_error = null where id = 1;
  return jsonb_build_object('codigo', v_code, 'valor', v_amount, 'expira', v_expires);
end $$;
revoke execute on function public.mp_create_pix(uuid) from public, anon, authenticated;

-- O robô recebe também o PIX copia e cola (o código vai numa mensagem separada, enviada pelo sistema).
create or replace function public.wa_bot_order_pix(p_job uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb := public.wa_bot_order_pay(p_job, p);
  v_conv uuid;
  v_order uuid;
  v_pix jsonb;
begin
  if not coalesce((r->>'ok')::boolean, false) or not (r ? 'link_pagamento') then return r; end if;
  select j.conversation_id into v_conv from public.wa_bot_jobs j where j.id = p_job;
  select o.id into v_order from public.orders o join public.wa_bot_orders b on b.order_id = o.id
   where b.conversation_id = v_conv and o.number = (r->>'pedido')::int;
  if v_order is null then return r; end if;
  if coalesce((r->>'corrigido')::boolean, false) then
    update public.site_orders set pix_code = null, pix_amount = null, pix_payment_id = null, pix_expires_at = null where order_id = v_order;
  end if;
  v_pix := public.mp_create_pix(v_order);
  return (r - 'pagina_do_pedido') || jsonb_build_object(
    'pix_copia_e_cola', case when v_pix is null then null else 'enviado automaticamente numa mensagem separada' end,
    'pix_valor', v_pix->'valor',
    '_pix_codigo', v_pix->>'codigo');
end $$;
revoke execute on function public.wa_bot_order_pix(uuid, jsonb) from public;
grant execute on function public.wa_bot_order_pix(uuid, jsonb) to anon, authenticated;
