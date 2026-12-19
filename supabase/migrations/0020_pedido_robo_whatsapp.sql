-- =====================================================================
-- O atendente do WhatsApp lança o pedido no Gestor sozinho.
-- Quando o cliente já passou produtos, nome, endereço e a entrega, o robô chama wa_bot_order()
-- (com o mesmo "job" de uso único do atendimento). O banco:
--   - confere cada produto pelo nome do catálogo e usa SEMPRE o preço do banco;
--   - confere a escolha obrigatória (ex.: clube da caneca);
--   - cadastra ou atualiza o cliente (nome, WhatsApp, endereço com CEP) e liga à conversa;
--   - cria o pedido com status "Aguardando" e SEM pagamento: o Brenner confere o comprovante
--     do PIX e registra o pagamento no Gestor (nada vira Pago automaticamente);
--   - devolve o número e o total do pedido, que o robô usa na mensagem do PIX.
-- Antes do pagamento o robô pode corrigir o mesmo pedido (corrigir_pedido = número).
-- A marca "veio do robô" fica em wa_bot_orders (não mexe em orders nem no orders_v).
-- =====================================================================

create table public.wa_bot_orders (
  order_id uuid primary key references public.orders(id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index wa_bot_orders_conv_idx on public.wa_bot_orders (conversation_id, created_at);
alter table public.wa_bot_orders enable row level security;
create policy wa_bot_orders_admin on public.wa_bot_orders for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.wa_bot_orders from anon;
grant select, delete on public.wa_bot_orders to authenticated;

create or replace function public.brl_txt(v numeric)
returns text language sql immutable as $$
  select 'R$ ' || replace(to_char(round(coalesce(v, 0), 2), 'FM999999990.00'), '.', ',')
$$;

-- p = {
--   nome_completo, cep, endereco,
--   entrega: { tipo: frete | motoboy | retirada | a_combinar, descricao, valor },
--   itens: [{ nome, quantidade, escolha, observacao }],
--   corrigir_pedido: número do pedido que o robô já criou nesta conversa (0 = pedido novo)
-- }
create or replace function public.wa_bot_order(p_job uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j public.wa_bot_jobs;
  v public.wa_conversations;
  cu public.customers;
  v_name text := btrim(coalesce(p->>'nome_completo', ''));
  v_cep text := regexp_replace(coalesce(p->>'cep', ''), '\D', '', 'g');
  v_addr text := btrim(coalesce(p->>'endereco', ''));
  v_tipo text := lower(btrim(coalesce(p#>>'{entrega,tipo}', '')));
  v_desc text := btrim(coalesce(p#>>'{entrega,descricao}', ''));
  v_valor_txt text := coalesce(p#>>'{entrega,valor}', '0');
  v_fix_txt text := coalesce(p->>'corrigir_pedido', '0');
  v_fix int;
  v_frete numeric := 0;
  v_method text;
  v_info text;
  v_full_addr text;
  it jsonb;
  pr public.products;
  v_qty int;
  v_opt text;
  v_obs text;
  v_lines jsonb := '[]'::jsonb;
  errs text[] := '{}';
  v_order uuid;
  v_number int;
  v_pos int := 0;
  v_items_total numeric := 0;
  v_out jsonb := '[]'::jsonb;
  ln jsonb;
begin
  select * into j from public.wa_bot_jobs where id = p_job and not used and created_at > now() - interval '10 minutes';
  if not found then raise exception 'job_invalido' using errcode = '28000'; end if;
  select * into v from public.wa_conversations where id = j.conversation_id;
  if v.mode <> 'robo' then
    return jsonb_build_object('ok', false, 'error', 'O Brenner está atendendo esta conversa: não registre o pedido.');
  end if;

  -- ---------------- conferência dos dados ----------------
  if length(v_name) < 3 or v_name !~ '[[:alpha:]]' then errs := errs || 'nome completo do cliente'; end if;
  if v_tipo not in ('frete', 'motoboy', 'retirada', 'a_combinar') then
    errs := errs || 'entrega.tipo deve ser frete, motoboy, retirada ou a_combinar';
  end if;
  if v_tipo in ('frete', 'motoboy', 'a_combinar') then
    if v_cep !~ '^\d{8}$' then errs := errs || 'CEP com 8 números'; end if;
    if length(v_addr) < 8 then errs := errs || 'endereço completo (rua, número, bairro e cidade)'; end if;
  end if;
  if v_valor_txt !~ '^\d+(\.\d+)?$' then errs := errs || 'entrega.valor (número, 0 se grátis)';
  else v_frete := round(v_valor_txt::numeric, 2);
  end if;
  if v_tipo = 'frete' and v_desc = '' then errs := errs || 'entrega.descricao (transportadora e prazo)'; end if;
  if v_tipo in ('retirada', 'a_combinar') then v_frete := 0; end if;
  if v_frete > 1000 then errs := errs || 'valor do frete fora do normal'; end if;
  v_fix := case when v_fix_txt ~ '^\d{1,9}$' then v_fix_txt::int else 0 end;

  if jsonb_typeof(p->'itens') <> 'array' or jsonb_array_length(p->'itens') = 0 then
    errs := errs || 'itens do pedido';
  elsif jsonb_array_length(p->'itens') > 30 then
    errs := errs || 'no máximo 30 itens';
  else
    for it in select x from jsonb_array_elements(p->'itens') x loop
      select * into pr from public.products where published and lower(btrim(name)) = lower(btrim(coalesce(it->>'nome', '')));
      if not found then
        errs := errs || format('produto "%s" não está no catálogo (use o nome exato)', coalesce(it->>'nome', ''));
        continue;
      end if;
      if not pr.available then errs := errs || format('"%s" está indisponível', pr.name); continue; end if;
      v_qty := case when coalesce(it->>'quantidade', '') ~ '^\d{1,3}$' then (it->>'quantidade')::int else 0 end;
      if v_qty < 1 or v_qty > 99 then errs := errs || format('quantidade de "%s" (1 a 99)', pr.name); continue; end if;
      v_opt := nullif(btrim(coalesce(it->>'escolha', '')), '');
      v_obs := nullif(btrim(coalesce(it->>'observacao', '')), '');
      if cardinality(pr.option_values) > 0 then
        select o into v_opt from unnest(pr.option_values) o where lower(btrim(o)) = lower(coalesce(v_opt, '')) limit 1;
        if v_opt is null then
          errs := errs || format('%s de "%s" (opções: %s)', lower(pr.option_label), pr.name, array_to_string(pr.option_values, ', '));
          continue;
        end if;
      elsif v_opt is not null then
        -- produto sem lista de opções: o que o cliente pediu vai como observação
        v_obs := concat_ws(' · ', v_opt, v_obs); v_opt := null;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'product_id', pr.id, 'name', pr.name, 'qty', v_qty, 'price', pr.price,
        'description', nullif(concat_ws(' · ',
          case when v_opt is not null then pr.option_label || ': ' || v_opt end,
          case when v_obs is not null then coalesce(pr.note_label, 'Observação') || ': ' || v_obs end), ''));
    end loop;
  end if;

  if cardinality(errs) > 0 then
    return jsonb_build_object('ok', false, 'error', 'Pedido não registrado. Confira: ' || array_to_string(errs, '; ') || '.');
  end if;

  -- Proteção: no máximo 5 pedidos novos do robô por conversa em 24h
  if v_fix = 0 and (select count(*) from public.wa_bot_orders where conversation_id = v.id and created_at > now() - interval '24 hours') >= 5 then
    return jsonb_build_object('ok', false, 'error', 'Muitos pedidos nesta conversa hoje: transfira para o Brenner.');
  end if;

  -- ---------------- cliente ----------------
  if v_tipo <> 'retirada' then
    v_full_addr := v_addr || ' · CEP ' || substr(v_cep, 1, 5) || '-' || substr(v_cep, 6);
  end if;
  if v.customer_id is not null then
    select * into cu from public.customers where id = v.customer_id;
  end if;
  if cu.id is null then
    select * into cu from public.customers
     where right(regexp_replace(coalesce(whatsapp, phone, ''), '\D', '', 'g'), 8) = right(v.wa_id, 8)
     order by created_at limit 1;
  end if;
  if cu.id is null then
    insert into public.customers (name, whatsapp, address, notes)
    values (v_name, v.wa_id, v_full_addr, 'Cadastrado pelo robô do WhatsApp')
    returning * into cu;
  else
    update public.customers set
      -- o nome só é trocado se era o nome do perfil do WhatsApp (o Brenner pode ter cadastrado outro)
      name = case when lower(btrim(name)) = lower(btrim(coalesce(v.profile_name, ''))) then v_name else name end,
      address = coalesce(v_full_addr, address),
      whatsapp = coalesce(nullif(whatsapp, ''), v.wa_id)
    where id = cu.id
    returning * into cu;
  end if;

  -- ---------------- pedido ----------------
  v_method := case
    when v_tipo = 'retirada' then 'retira_local'
    when v_tipo = 'frete' and v_desc ~* '(correios|sedex|pac|mini envios)' then 'correios_sedex'
    else 'entrega' end;
  v_info := concat_ws(' · ',
    case v_tipo
      when 'frete' then v_desc || ', ' || case when v_frete = 0 then 'frete grátis' else public.brl_txt(v_frete) end
      when 'motoboy' then coalesce(nullif(v_desc, ''), 'Motoboy') || ', ' || case when v_frete = 0 then 'grátis' else public.brl_txt(v_frete) end
      when 'retirada' then coalesce(nullif(v_desc, ''), 'Retirada') || ' (combinar com o cliente)'
      else 'Frete a combinar com o cliente' end,
    v_name, v_full_addr);

  if v_fix > 0 then
    select o.id into v_order from public.orders o join public.wa_bot_orders b on b.order_id = o.id
     where b.conversation_id = v.id and o.number = v_fix and o.status = 'aguardando' and public.order_paid(o.id) = 0
     for update of o;
    if v_order is null then
      return jsonb_build_object('ok', false, 'error', format('O pedido nº %s não pode ser alterado pelo robô (não é desta conversa, já tem pagamento ou já mudou de status). Transfira para o Brenner.', v_fix));
    end if;
    update public.orders set customer_id = cu.id, delivery_method = v_method, delivery_info = v_info, shipping = v_frete,
      notes = concat_ws(E'\n', notes, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' robô corrigiu o pedido a pedido do cliente.')
     where id = v_order returning number into v_number;
    delete from public.order_items where order_id = v_order;
  else
    insert into public.orders (customer_id, delivery_method, delivery_info, shipping, notes)
    values (cu.id, v_method, v_info, v_frete,
      'Pedido feito pelo robô do WhatsApp em ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
      || '. Pagamento por PIX: conferir o comprovante e registrar o pagamento antes de produzir.')
    returning id, number into v_order, v_number;
    insert into public.wa_bot_orders (order_id, conversation_id) values (v_order, v.id);
  end if;

  for ln in select x from jsonb_array_elements(v_lines) x loop
    insert into public.order_items (order_id, product_id, name, description, quantity, unit_price, position)
    values (v_order, (ln->>'product_id')::uuid, ln->>'name', ln->>'description', (ln->>'qty')::int, (ln->>'price')::numeric, v_pos);
    v_pos := v_pos + 1;
    v_items_total := v_items_total + round((ln->>'qty')::int * (ln->>'price')::numeric, 2);
    v_out := v_out || jsonb_build_object('nome', ln->>'name', 'quantidade', (ln->>'qty')::int,
      'detalhe', ln->'description', 'preco_unitario', (ln->>'price')::numeric,
      'subtotal', round((ln->>'qty')::int * (ln->>'price')::numeric, 2));
  end loop;
  -- Confere o total e cria as partes de produção agora, ainda com a permissão desta função
  -- (no fim da transação já seria o visitante do webhook, sem acesso a pedidos e pagamentos).
  set constraints public.order_items_guard, public.order_items_sync_parts immediate;

  update public.wa_conversations set customer_id = cu.id,
    stage = case when stage in ('concluido', 'perdido') then stage else 'aguardando_pagamento' end
   where id = v.id;

  return jsonb_build_object('ok', true, 'pedido', v_number, 'corrigido', v_fix > 0,
    'itens', v_out, 'total_produtos', v_items_total, 'frete', v_frete,
    'total_a_pagar', public.order_total(v_order),
    'entrega', v_info);
end $$;

revoke execute on function public.wa_bot_order(uuid, jsonb) from public;
grant execute on function public.wa_bot_order(uuid, jsonb) to anon, authenticated;
