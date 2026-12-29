-- =====================================================================
-- Segunda escolha do cliente no produto (Brenner, 29/12, troféu de kimono):
-- depois da cor do kimono, o cliente escolhe a cor da faixa. As duas vão escritas no pedido.
-- =====================================================================
alter table public.products
  add column if not exists option2_label text,
  add column if not exists option2_values text[] not null default '{}';

alter table public.products drop constraint if exists products_option2_chk;
alter table public.products add constraint products_option2_chk check (
  (cardinality(option2_values) = 0 and option2_label is null)
  or (cardinality(option2_values) > 0 and cardinality(option_values) > 0
      and option2_label is not null and length(trim(option2_label)) > 0)
);

-- Igual à 0031, mais 'escolha2'
create or replace function public.wa_bot_context(p_job uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.wa_bot_jobs; s public.whatsapp_settings; v public.wa_conversations;
begin
  select * into j from public.wa_bot_jobs where id = p_job and not used and created_at > now() - interval '10 minutes';
  if not found then raise exception 'job_invalido' using errcode = '28000'; end if;
  select * into v from public.wa_conversations where id = j.conversation_id;
  select * into s from public.whatsapp_settings where id = 1;

  -- Cliente mandou outra mensagem depois desta, ou alguém assumiu: este job não responde
  if v.mode <> 'robo' or not s.bot_enabled or exists (
      select 1 from public.wa_messages x, public.wa_messages me
      where me.id = j.message_id and x.conversation_id = j.conversation_id and x.direction = 'in'
        and (x.created_at, x.id) > (me.created_at, me.id)) then
    update public.wa_bot_jobs set used = true where id = p_job;
    return jsonb_build_object('skip', true);
  end if;

  return jsonb_build_object(
    'skip', false,
    'access_token', s.access_token,
    'phone_number_id', s.phone_number_id,
    'anthropic_api_key', s.anthropic_api_key,
    'ai_model', s.ai_model,
    'bot_instructions', s.bot_instructions,
    'handoff_message', s.handoff_message,
    'wa_id', v.wa_id,
    'profile_name', coalesce((select name from public.customers where id = v.customer_id), v.profile_name),
    'store', (select to_jsonb(t) from (select store_name, company_name, whatsapp, instagram, tagline from public.store_settings where id = 1) t),
    'pix', (select to_jsonb(t) from (select pix_key, pix_holder, pix_bank from public.business_settings where id = 1) t),
    'catalog', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', p.name, 'preco', p.price, 'disponivel', p.available,
        'categoria', c.name, 'link', 'https://reis3d.com.br/produto/' || p.slug, 'descricao', p.description,
        'observacao', p.note_label,
        'escolha', case when cardinality(p.option_values) > 0 then jsonb_build_object('o_cliente_escolhe', p.option_label, 'opcoes', to_jsonb(p.option_values)) end,
        'escolha2', case when cardinality(p.option2_values) > 0 then jsonb_build_object('o_cliente_escolhe', p.option2_label, 'opcoes', to_jsonb(p.option2_values)) end) order by c.sort_order, p.name)
      from public.products p left join public.categories c on c.id = p.category_id where p.published), '[]'::jsonb),
    -- último anúncio em que o cliente clicou neste atendimento; novo = a loja ainda não respondeu depois do clique
    'anuncio', (select jsonb_build_object('titulo', x.referral->>'headline', 'texto', x.referral->>'body',
        'novo', not exists (select 1 from public.wa_messages o
          where o.conversation_id = v.id and o.direction = 'out' and o.created_at > x.created_at))
      from public.wa_messages x
      where x.conversation_id = v.id and x.referral is not null
        and x.created_at >= greatest(coalesce(v.bot_since, '-infinity'::timestamptz), now() - interval '3 days')
      order by x.created_at desc limit 1),
    'history', coalesce((select jsonb_agg(jsonb_build_object('author', author, 'body', body, 'at', created_at) order by created_at)
      from (select * from public.wa_messages where conversation_id = v.id
              and created_at >= coalesce(v.bot_since, '-infinity'::timestamptz) order by created_at desc limit 40) h), '[]'::jsonb)
  );
end $$;

-- Igual à 0022, mais a segunda escolha (escolha2)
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
  v_opt2 text;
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
      -- segunda escolha (ex.: cor da faixa)
      v_opt2 := nullif(btrim(coalesce(it->>'escolha2', '')), '');
      if cardinality(pr.option2_values) > 0 then
        select o into v_opt2 from unnest(pr.option2_values) o where lower(btrim(o)) = lower(coalesce(v_opt2, '')) limit 1;
        if v_opt2 is null then
          errs := errs || format('%s de "%s" (opções: %s)', lower(pr.option2_label), pr.name, array_to_string(pr.option2_values, ', '));
          continue;
        end if;
      elsif v_opt2 is not null then
        v_obs := concat_ws(' · ', v_opt2, v_obs); v_opt2 := null;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'product_id', pr.id, 'name', pr.name, 'qty', v_qty, 'price', pr.price,
        'description', nullif(concat_ws(' · ',
          case when v_opt is not null then pr.option_label || ': ' || v_opt end,
          case when v_opt2 is not null then pr.option2_label || ': ' || v_opt2 end,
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

-- Igual à 0023 com o ajuste do motoboy da 0030, mais a segunda escolha (option2)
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
  v_opt2 text;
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
      -- segunda escolha (ex.: cor da faixa)
      v_opt2 := null;
      if cardinality(pr.option2_values) > 0 then
        select o into v_opt2 from unnest(pr.option2_values) o where o = btrim(coalesce(it->>'option2', '')) limit 1;
        if v_opt2 is null then errs := errs || format('escolha de %s em "%s"', lower(pr.option2_label), pr.name); continue; end if;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'product_id', pr.id, 'name', pr.name, 'qty', v_qty, 'price', pr.price,
        'description', nullif(concat_ws(' · ',
          case when v_opt is not null then pr.option_label || ': ' || v_opt end,
          case when v_opt2 is not null then pr.option2_label || ': ' || v_opt2 end,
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
        || ', ' || case when coalesce((ship->>'a_combinar')::boolean, false) then 'valor do motoboy a combinar com o cliente (não cobrado no pedido)'
             when v_frete = 0 then 'grátis' else public.brl_txt(v_frete) end end,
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
