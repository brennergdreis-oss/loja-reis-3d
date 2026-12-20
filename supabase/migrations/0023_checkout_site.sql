-- =====================================================================
-- Compra fechada no próprio site (sem passar pelo WhatsApp).
-- O cliente informa nome, WhatsApp, e-mail, endereço e escolhe a entrega; o banco:
--   - confere cada produto, escolha e preço pelo catálogo (nunca o preço do navegador);
--   - calcula o frete de novo pelo Melhor Envio (frete_cotar) e usa o valor dele;
--   - cadastra o cliente e cria o pedido "Aguardando", sem pagamento;
--   - gera o link de pagamento do Mercado Pago (PIX, cartão, boleto).
-- O pagamento só é registrado quando o PRÓPRIO Mercado Pago diz que foi aprovado:
-- o aviso (webhook) e a página do pedido só mandam o número; o banco pergunta ao
-- Mercado Pago com o token da loja e confere a referência (id do pedido) e o valor.
-- Alternativa sem taxa: PIX direto na chave da loja (QR Code na página do pedido);
-- esse o Brenner confere e registra no Gestor ("PIX conferido"), como no robô.
-- Status do pedido não muda sozinho: o pagamento entra em Recebimentos/Caixa.
-- =====================================================================

create table public.payment_settings (
  id smallint primary key default 1 check (id = 1),
  checkout_enabled boolean not null default true,     -- botão "Finalizar compra" no carrinho
  mp_enabled boolean not null default false,          -- Mercado Pago ligado (precisa do token)
  mp_access_token text,                               -- Access Token de produção (APP_USR-...) ou de teste (TEST-...)
  mp_account text,                                    -- conta conferida no botão Testar
  pix_direct_enabled boolean not null default true,   -- PIX direto na chave da loja (sem taxa, conferido à mão)
  site_url text not null default 'https://reis3d.com.br' check (site_url ~ '^https://[a-z0-9.-]+$'),
  statement text not null default 'REIS3D' check (length(statement) between 1 and 13), -- nome na fatura do cartão
  last_ok_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.payment_settings (id) values (1);
create trigger payment_settings_touch before update on public.payment_settings
  for each row execute function public.touch_updated_at();
alter table public.payment_settings enable row level security;
create policy payment_settings_admin on public.payment_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.payment_settings from anon;
grant select, update on public.payment_settings to authenticated;

-- Pedido feito no site: token secreto da página do pedido (/pedido/<token>) e o pagamento.
create table public.site_orders (
  order_id uuid primary key references public.orders(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  pay_method text not null check (pay_method in ('mercadopago', 'pix')),
  whatsapp text not null,
  email text,
  mp_preference_id text,
  mp_link text,
  mp_status text,            -- último status do Mercado Pago (approved, pending, rejected...)
  mp_status_detail text,
  checked_at timestamptz,    -- última consulta ao Mercado Pago pela página do pedido
  created_at timestamptz not null default now()
);
create index site_orders_wa_idx on public.site_orders (whatsapp, created_at);
create index site_orders_created_idx on public.site_orders (created_at);
alter table public.site_orders enable row level security;
create policy site_orders_admin on public.site_orders for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.site_orders from anon;
grant select, delete on public.site_orders to authenticated;

-- Cada pagamento do Mercado Pago entra uma vez só (o aviso pode chegar várias vezes).
create table public.mp_payments (
  payment_id text primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  status text not null,
  status_detail text,
  amount numeric(12,2),
  method text,
  payment_row uuid references public.payments(id) on delete set null,
  refund_noted boolean not null default false,
  updated_at timestamptz not null default now()
);
create index mp_payments_order_idx on public.mp_payments (order_id);
alter table public.mp_payments enable row level security;
create policy mp_payments_admin on public.mp_payments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.mp_payments from anon;
grant select on public.mp_payments to authenticated;

-- Chamada HTTP ao Mercado Pago (separada para ser simulada nos testes).
create or replace function public.mp_http(p_method text, p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
  select r.status, r.content into status, content
    from extensions.http((
      p_method, p_url,
      array[extensions.http_header('Authorization', 'Bearer ' || p_token),
            extensions.http_header('Accept', 'application/json')],
      'application/json', p_body)::extensions.http_request) r;
end $$;
revoke execute on function public.mp_http(text, text, text, text) from public, anon, authenticated;

-- O que o site precisa saber para mostrar a finalização (sem nenhum segredo).
create or replace function public.loja_checkout_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'enabled', s.checkout_enabled and ((s.mp_enabled and coalesce(s.mp_access_token, '') <> '')
                                       or (s.pix_direct_enabled and coalesce(b.pix_key, '') <> '')),
    'mercadopago', s.mp_enabled and coalesce(s.mp_access_token, '') <> '',
    'pix', s.pix_direct_enabled and coalesce(b.pix_key, '') <> '',
    'frete', public.frete_status()->'enabled')
  from public.payment_settings s cross join public.business_settings b
  where s.id = 1 and b.id = 1
$$;

-- Aplica um pagamento lido do Mercado Pago (objeto de /v1/payments). Interna.
create or replace function public.mp_apply_payment(p_pay jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_id text := p_pay->>'id';
  v_ref text := coalesce(p_pay->>'external_reference', '');
  v_status text := coalesce(p_pay->>'status', '');
  v_amount numeric;
  v_order uuid;
  v_number int;
  v_balance numeric;
  v_method text;
  v_row public.mp_payments;
  v_pay uuid;
  v_paid_on date;
begin
  if v_id is null or v_ref !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return 'ignorado'; end if;
  select so.order_id, o.number into v_order, v_number
    from public.site_orders so join public.orders o on o.id = so.order_id where so.order_id = v_ref::uuid;
  if v_order is null then return 'pedido_desconhecido'; end if;
  v_amount := case when coalesce(p_pay->>'transaction_amount', '') ~ '^\d+(\.\d+)?$' then round((p_pay->>'transaction_amount')::numeric, 2) end;
  v_method := case
    when p_pay->>'payment_method_id' = 'pix' or p_pay->>'payment_type_id' = 'bank_transfer' then 'pix'
    when p_pay->>'payment_type_id' in ('credit_card', 'debit_card', 'prepaid_card') then 'cartao'
    else 'outro' end;

  insert into public.mp_payments as m (payment_id, order_id, status, status_detail, amount, method)
  values (v_id, v_order, v_status, p_pay->>'status_detail', v_amount, v_method)
  on conflict (payment_id) do update set status = excluded.status, status_detail = excluded.status_detail,
    amount = excluded.amount, method = excluded.method, updated_at = now()
  returning * into v_row;
  if v_row.order_id <> v_order then return 'ignorado'; end if;

  update public.site_orders set mp_status = v_status, mp_status_detail = p_pay->>'status_detail'
   where order_id = v_order
     -- um pagamento recusado depois de um aprovado não apaga o "aprovado"
     and not (coalesce(mp_status, '') = 'approved' and v_status <> 'approved'
              and not v_status in ('refunded', 'charged_back'));

  if v_status = 'approved' and coalesce(p_pay->>'currency_id', 'BRL') = 'BRL' and v_amount > 0 and v_row.payment_row is null then
    perform 1 from public.orders where id = v_order for update;
    v_balance := public.order_total(v_order) - public.order_paid(v_order);
    if v_balance > 0 then
      v_paid_on := coalesce(((p_pay->>'date_approved')::timestamptz at time zone 'America/Sao_Paulo')::date,
                            (now() at time zone 'America/Sao_Paulo')::date);
      insert into public.payments (order_id, amount, kind, method, paid_on, notes)
      values (v_order, least(v_amount, v_balance), case when v_amount >= v_balance then 'final' else 'parcial' end,
              v_method, v_paid_on, format('Mercado Pago nº %s (%s), confirmado pelo Mercado Pago', v_id,
                case v_method when 'pix' then 'PIX' when 'cartao' then 'cartão' else coalesce(p_pay->>'payment_method_id', 'outro') end))
      returning id into v_pay;
      update public.mp_payments set payment_row = v_pay where payment_id = v_id;
      if v_amount < v_balance then
        update public.orders set notes = concat_ws(E'\n', notes, format('Mercado Pago pagou %s, menos que o saldo de %s: confira.',
          public.brl_txt(v_amount), public.brl_txt(v_balance))) where id = v_order;
      end if;
    end if;
    return 'aprovado';
  end if;

  -- Estorno ou contestação: avisa no pedido (o Brenner decide; nada é apagado sozinho)
  if v_status in ('refunded', 'charged_back', 'cancelled') and v_row.payment_row is not null and not v_row.refund_noted then
    update public.orders set notes = concat_ws(E'\n', notes, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI')
      || format(' ATENÇÃO: o Mercado Pago marcou o pagamento nº %s como %s. Confira antes de produzir ou enviar.', v_id,
        case v_status when 'refunded' then 'devolvido' when 'charged_back' then 'contestado' else 'cancelado' end))
     where id = v_order;
    update public.mp_payments set refund_noted = true where payment_id = v_id;
  end if;
  return v_status;
end $$;
revoke execute on function public.mp_apply_payment(jsonb) from public, anon, authenticated;

-- Aviso do Mercado Pago (chamado por /api/pagamento/mercadopago com o número do pagamento).
-- Não confia em nada do aviso: busca o pagamento no Mercado Pago com o token da loja.
create or replace function public.mp_webhook(p_payment_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.payment_settings;
  res record;
  body jsonb;
begin
  if coalesce(p_payment_id, '') !~ '^\d{1,20}$' then return jsonb_build_object('ok', false, 'error', 'id inválido'); end if;
  select * into s from public.payment_settings where id = 1;
  if coalesce(s.mp_access_token, '') = '' then return jsonb_build_object('ok', false, 'error', 'sem token'); end if;
  begin
    select * into res from public.mp_http('GET', 'https://api.mercadopago.com/v1/payments/' || p_payment_id, s.mp_access_token, null);
    body := res.content::jsonb;
  exception when others then
    update public.payment_settings set last_error = left('Falha ao consultar o Mercado Pago: ' || sqlerrm, 500) where id = 1;
    return jsonb_build_object('ok', false, 'error', 'falha');
  end;
  if res.status = 404 then return jsonb_build_object('ok', true, 'resultado', 'nao_encontrado'); end if;
  if res.status <> 200 or jsonb_typeof(body) <> 'object' then
    update public.payment_settings set last_error = left(format('Mercado Pago respondeu %s ao consultar o pagamento %s', res.status, p_payment_id), 500) where id = 1;
    return jsonb_build_object('ok', false, 'error', 'falha');
  end if;
  return jsonb_build_object('ok', true, 'resultado', public.mp_apply_payment(body));
end $$;

-- Cria (ou reaproveita) o link de pagamento do pedido. Interna.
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
           'quantity', i.quantity, 'unit_price', i.unit_price, 'currency_id', 'BRL') order by i.position), '[]'::jsonb)
    into v_items from public.order_items i where i.order_id = p_order;
  if o.shipping > 0 then
    v_items := v_items || jsonb_build_array(jsonb_build_object('id', 'frete', 'title', 'Frete / entrega',
      'quantity', 1, 'unit_price', o.shipping, 'currency_id', 'BRL'));
  end if;
  if o.discount > 0 then
    -- o Checkout Pro não aceita item negativo: cobra o total numa linha só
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

-- p = {
--   nome, whatsapp, email, cep, rua, numero, complemento, bairro, cidade, uf,
--   entrega: id da opção do frete_cotar (ou "a_combinar" quando o frete está desligado),
--   pagamento: mercadopago | pix,
--   itens: [{product_id, qty, option, note}]
-- }
create or replace function public.loja_checkout(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  st jsonb := public.loja_checkout_status();
  v_name text := btrim(coalesce(p->>'nome', ''));
  v_wa text := regexp_replace(coalesce(p->>'whatsapp', ''), '\D', '', 'g');
  v_email text := nullif(lower(btrim(coalesce(p->>'email', ''))), '');
  v_cep text := regexp_replace(coalesce(p->>'cep', ''), '\D', '', 'g');
  v_rua text := btrim(coalesce(p->>'rua', ''));
  v_num text := btrim(coalesce(p->>'numero', ''));
  v_comp text := btrim(coalesce(p->>'complemento', ''));
  v_bairro text := btrim(coalesce(p->>'bairro', ''));
  v_cidade text := btrim(coalesce(p->>'cidade', ''));
  v_uf text := upper(btrim(coalesce(p->>'uf', '')));
  v_ent text := btrim(coalesce(p->>'entrega', ''));
  v_pag text := coalesce(p->>'pagamento', '');
  errs text[] := '{}';
  it jsonb;
  pr public.products;
  v_qty int;
  v_opt text;
  v_obs text;
  v_lines jsonb := '[]'::jsonb;
  v_qtys jsonb := '[]'::jsonb;
  q jsonb;
  ship jsonb;
  v_frete numeric := 0;
  v_tipo text;
  v_addr text;
  v_method text;
  v_info text;
  cu public.customers;
  v_order uuid;
  v_number int;
  v_pos int := 0;
  ln jsonb;
  v_token uuid;
  v_link text;
begin
  if not coalesce((st->>'enabled')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', 'A finalização pelo site está desligada no momento. Finalize pelo WhatsApp.');
  end if;
  if v_pag not in ('mercadopago', 'pix') or not coalesce((st->>v_pag)::boolean, false) then
    return jsonb_build_object('ok', false, 'error', 'Escolha uma forma de pagamento.');
  end if;

  -- ---------------- dados do cliente ----------------
  if length(v_name) < 5 or v_name !~ '[[:alpha:]].*\s.*[[:alpha:]]' then errs := errs || 'nome completo'::text; end if;
  if v_wa ~ '^55\d{10,11}$' then v_wa := v_wa;
  elsif v_wa ~ '^\d{10,11}$' then v_wa := '55' || v_wa;
  else errs := errs || 'WhatsApp com DDD'::text; end if;
  if v_email is not null and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 120) then errs := errs || 'e-mail válido'::text; end if;
  if length(v_name) > 120 or length(v_rua) > 150 or length(v_comp) > 100 or length(v_bairro) > 100 or length(v_cidade) > 100 or length(v_num) > 20 then
    errs := errs || 'dados muito longos'::text;
  end if;

  -- ---------------- produtos (preço sempre do banco) ----------------
  if jsonb_typeof(p->'itens') <> 'array' or jsonb_array_length(p->'itens') = 0 then
    errs := errs || 'produtos do carrinho'::text;
  elsif jsonb_array_length(p->'itens') > 30 then
    errs := errs || 'no máximo 30 itens'::text;
  else
    for it in select x from jsonb_array_elements(p->'itens') x loop
      pr := null;
      if coalesce(it->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        select * into pr from public.products where id = (it->>'product_id')::uuid and published;
      end if;
      if pr.id is null then errs := errs || 'um produto do carrinho saiu da loja (atualize a página)'::text; continue; end if;
      v_qty := case when coalesce(it->>'qty', '') ~ '^\d{1,3}$' then (it->>'qty')::int else 0 end;
      if v_qty < 1 or v_qty > 99 then errs := errs || format('quantidade de "%s" (1 a 99)', pr.name); continue; end if;
      v_opt := nullif(btrim(coalesce(it->>'option', '')), '');
      v_obs := nullif(left(btrim(coalesce(it->>'note', '')), 200), '');
      if cardinality(pr.option_values) > 0 then
        select o into v_opt from unnest(pr.option_values) o where o = v_opt limit 1;
        if v_opt is null then errs := errs || format('escolha de %s em "%s"', lower(pr.option_label), pr.name); continue; end if;
      elsif v_opt is not null then
        v_obs := concat_ws(' · ', v_opt, v_obs); v_opt := null;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'product_id', pr.id, 'name', pr.name, 'qty', v_qty, 'price', pr.price,
        'description', nullif(concat_ws(' · ',
          case when v_opt is not null then pr.option_label || ': ' || v_opt end,
          case when v_obs is not null then coalesce(pr.note_label, 'Observação') || ': ' || v_obs end), ''));
      v_qtys := v_qtys || jsonb_build_object('product_id', pr.id, 'qty', v_qty);
    end loop;
  end if;

  if cardinality(errs) > 0 then
    return jsonb_build_object('ok', false, 'error', 'Confira: ' || array_to_string(errs, '; ') || '.');
  end if;

  -- ---------------- entrega (frete calculado de novo aqui) ----------------
  if v_ent = 'retirada' then
    -- retirada não depende do CEP nem do Melhor Envio
    select jsonb_build_object('id', 'retirada', 'name', pickup_label, 'company', '', 'price', 0) into ship
      from public.shipping_settings where id = 1 and pickup_enabled;
    if ship is null then return jsonb_build_object('ok', false, 'error', 'Escolha a entrega.'); end if;
    v_tipo := 'retirada';
  elsif coalesce((st->>'frete')::boolean, false) then
    q := public.frete_cotar(v_cep, v_qtys);
    if not coalesce((q->>'ok')::boolean, false) then
      return jsonb_build_object('ok', false, 'error', coalesce(q->>'error', 'Não consegui calcular o frete. Tente de novo.'));
    end if;
    select x into ship from jsonb_array_elements(q->'options') x where x->>'id' = v_ent limit 1;
    if ship is null then
      return jsonb_build_object('ok', false, 'error', 'O frete mudou. Escolha a entrega de novo.', 'frete_mudou', true);
    end if;
    v_frete := round((ship->>'price')::numeric, 2);
    v_tipo := case v_ent when 'retirada' then 'retirada' when 'motoboy' then 'motoboy' else 'frete' end;
  else
    if v_ent not in ('a_combinar') then
      return jsonb_build_object('ok', false, 'error', 'Escolha a entrega.');
    end if;
    v_tipo := 'a_combinar';
  end if;

  if v_tipo <> 'retirada' then
    if v_cep !~ '^\d{8}$' then errs := errs || 'CEP'::text; end if;
    if length(v_rua) < 3 then errs := errs || 'rua'::text; end if;
    if v_num = '' then errs := errs || 'número (ou "s/n")'::text; end if;
    if length(v_bairro) < 2 then errs := errs || 'bairro'::text; end if;
    if length(v_cidade) < 2 then errs := errs || 'cidade'::text; end if;
    if v_uf !~ '^[A-Z]{2}$' then errs := errs || 'estado (UF)'::text; end if;
    if cardinality(errs) > 0 then
      return jsonb_build_object('ok', false, 'error', 'Confira o endereço: ' || array_to_string(errs, ', ') || '.');
    end if;
    v_addr := v_rua || ', ' || v_num || coalesce(' - ' || nullif(v_comp, ''), '') || ', ' || v_bairro || ', ' || v_cidade || '/' || v_uf
      || ' · CEP ' || substr(v_cep, 1, 5) || '-' || substr(v_cep, 6);
  end if;

  -- ---------------- proteção contra abuso ----------------
  if (select count(*) from public.site_orders where whatsapp = v_wa and created_at > now() - interval '24 hours') >= 5
     or (select count(*) from public.site_orders where created_at > now() - interval '1 hour') >= 60 then
    return jsonb_build_object('ok', false, 'error', 'Muitos pedidos em pouco tempo. Fale com a gente pelo WhatsApp.');
  end if;

  -- ---------------- cliente ----------------
  -- Mesmo WhatsApp = mesmo cliente. Não troca o nome nem o endereço já cadastrados
  -- (o endereço desta compra vai no pedido).
  select * into cu from public.customers
   where right(regexp_replace(coalesce(whatsapp, phone, ''), '\D', '', 'g'), 8) = right(v_wa, 8)
     and length(regexp_replace(coalesce(whatsapp, phone, ''), '\D', '', 'g')) >= 10
   order by created_at limit 1;
  if cu.id is null then
    insert into public.customers (name, whatsapp, address, notes)
    values (v_name, v_wa, v_addr, 'Cadastrado numa compra pelo site' || coalesce(' · e-mail ' || v_email, ''))
    returning * into cu;
  elsif coalesce(cu.address, '') = '' and v_addr is not null then
    update public.customers set address = v_addr where id = cu.id;
  end if;

  -- ---------------- pedido ----------------
  v_method := case
    when v_tipo = 'retirada' then 'retira_local'
    when v_tipo = 'frete' and coalesce(ship->>'company', '') ~* 'correios' then 'correios_sedex'
    else 'entrega' end;
  v_info := concat_ws(' · ',
    case v_tipo
      when 'a_combinar' then 'Frete a combinar com o cliente'
      when 'retirada' then coalesce(ship->>'name', 'Retirada') || ' (combinar com o cliente)'
      else concat_ws(' ', nullif(ship->>'company', ''), ship->>'name')
        || coalesce(', ' || nullif(ship->>'days', '') || ' dias úteis', '')
        || ', ' || case when v_frete = 0 then 'grátis' else public.brl_txt(v_frete) end end,
    v_name, 'WhatsApp ' || v_wa, v_addr);

  insert into public.orders (customer_id, delivery_method, delivery_info, shipping, notes)
  values (cu.id, v_method, v_info, v_frete,
    'Pedido feito no site em ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || '. '
    || case v_pag
         when 'mercadopago' then 'Pagamento pelo Mercado Pago: entra sozinho quando aprovado.'
         else 'Pagamento por PIX direto: conferir o comprovante e registrar o pagamento antes de produzir.' end
    || case when v_name <> cu.name then ' Nome informado: ' || v_name || '.' else '' end
    || coalesce(' E-mail: ' || v_email || '.', ''))
  returning id, number into v_order, v_number;

  for ln in select x from jsonb_array_elements(v_lines) x loop
    insert into public.order_items (order_id, product_id, name, description, quantity, unit_price, position)
    values (v_order, (ln->>'product_id')::uuid, ln->>'name', ln->>'description', (ln->>'qty')::int, (ln->>'price')::numeric, v_pos);
    v_pos := v_pos + 1;
  end loop;
  -- confere o total e cria as partes de produção agora, ainda com a permissão desta função
  set constraints public.order_items_guard, public.order_items_sync_parts immediate;

  insert into public.site_orders (order_id, pay_method, whatsapp, email)
  values (v_order, v_pag, v_wa, v_email) returning token into v_token;

  if v_pag = 'mercadopago' then v_link := public.mp_create_link(v_order); end if;

  return jsonb_build_object('ok', true, 'token', v_token, 'pedido', v_number,
    'total', public.order_total(v_order), 'link', v_link);
end $$;

-- Página do pedido para o cliente (/pedido/<token>). Confere o Mercado Pago se ainda falta pagar.
create or replace function public.loja_pedido(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  so public.site_orders;
  o public.orders;
  s public.payment_settings;
  res record;
  body jsonb;
  pay jsonb;
  v_total numeric;
  v_paid numeric;
  b public.business_settings;
begin
  select * into so from public.site_orders where token = p_token;
  if so.order_id is null then return jsonb_build_object('ok', false, 'error', 'Pedido não encontrado.'); end if;
  select * into s from public.payment_settings where id = 1;

  if so.pay_method = 'mercadopago' and public.order_total(so.order_id) - public.order_paid(so.order_id) > 0
     and coalesce(s.mp_access_token, '') <> '' and (so.checked_at is null or so.checked_at < now() - interval '15 seconds') then
    update public.site_orders set checked_at = now() where order_id = so.order_id;
    begin
      select * into res from public.mp_http('GET', 'https://api.mercadopago.com/v1/payments/search?sort=date_created&criteria=desc&external_reference='
        || so.order_id::text, s.mp_access_token, null);
      body := res.content::jsonb;
      if res.status = 200 and jsonb_typeof(body->'results') = 'array' then
        for pay in select x from jsonb_array_elements(body->'results') x loop
          perform public.mp_apply_payment(pay);
        end loop;
      end if;
    exception when others then
      update public.payment_settings set last_error = left('Falha ao consultar o Mercado Pago: ' || sqlerrm, 500) where id = 1;
    end;
    if so.mp_link is null then perform public.mp_create_link(so.order_id); end if;
    select * into so from public.site_orders where order_id = so.order_id;
  end if;

  select * into o from public.orders where id = so.order_id;
  select * into b from public.business_settings where id = 1;
  v_total := public.order_total(o.id);
  v_paid := public.order_paid(o.id);
  return jsonb_build_object('ok', true,
    'pedido', o.number,
    'criado', o.created_at,
    'status', o.status,
    'entrega_status', o.delivery_status,
    'entrega', o.delivery_info,
    'itens', (select coalesce(jsonb_agg(jsonb_build_object('nome', i.name, 'detalhe', i.description, 'quantidade', i.quantity,
                'preco', i.unit_price, 'subtotal', round(i.quantity * i.unit_price, 2)) order by i.position), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id),
    'frete', o.shipping,
    'desconto', o.discount,
    'total', v_total,
    'pago', v_paid,
    'saldo', greatest(v_total - v_paid, 0),
    'pagamento', so.pay_method,
    'link', case when so.pay_method = 'mercadopago' and v_total > v_paid then so.mp_link end,
    'mp_status', so.mp_status,
    'mp_status_detail', so.mp_status_detail,
    'pix', case when so.pay_method = 'pix' and v_total > v_paid and coalesce(b.pix_key, '') <> '' then
      jsonb_build_object('key', b.pix_key, 'holder', b.pix_holder, 'bank', b.pix_bank, 'city', b.pix_city) end);
end $$;

-- Gestor: confere o token do Mercado Pago (quem é a conta).
create or replace function public.mp_testar()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.payment_settings;
  res record;
  body jsonb;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into s from public.payment_settings where id = 1;
  if coalesce(s.mp_access_token, '') = '' then return jsonb_build_object('ok', false, 'error', 'Cole o Access Token primeiro.'); end if;
  begin
    select * into res from public.mp_http('GET', 'https://api.mercadopago.com/users/me', s.mp_access_token, null);
    body := res.content::jsonb;
  exception when others then
    update public.payment_settings set last_error = left('Falha ao falar com o Mercado Pago: ' || sqlerrm, 500) where id = 1;
    return jsonb_build_object('ok', false, 'error', 'Não consegui falar com o Mercado Pago agora.');
  end;
  if res.status <> 200 then
    update public.payment_settings set last_error = 'Token recusado pelo Mercado Pago. Confira se copiou o Access Token inteiro.' where id = 1;
    return jsonb_build_object('ok', false, 'error', 'Token recusado pelo Mercado Pago.');
  end if;
  update public.payment_settings set mp_account = left(concat_ws(' · ', body->>'nickname', body->>'email'), 200),
    last_ok_at = now(), last_error = null where id = 1;
  return jsonb_build_object('ok', true, 'conta', concat_ws(' · ', body->>'nickname', body->>'email'));
end $$;

revoke execute on function public.loja_checkout(jsonb), public.loja_pedido(uuid), public.mp_webhook(text),
  public.loja_checkout_status(), public.mp_testar() from public;
grant execute on function public.loja_checkout(jsonb), public.loja_pedido(uuid), public.mp_webhook(text),
  public.loja_checkout_status() to anon, authenticated;
grant execute on function public.mp_testar() to authenticated;
