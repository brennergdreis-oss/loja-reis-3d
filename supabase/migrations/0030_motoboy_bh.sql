-- =====================================================================
-- Motoboy em Belo Horizonte (Brenner, 22/12), no site e no WhatsApp:
-- para CEP de BH sempre aparece o motoboy. A partir de R$ 150 em produtos ele já era grátis
-- (frete_cotar). Abaixo disso o motoboy não aparecia; agora aparece com "valor a combinar":
-- o pedido é cobrado só pelos produtos, fica marcado "motoboy a combinar" no Gestor e o
-- Brenner acerta a entrega com o cliente. A opção avisa quanto falta para sair grátis.
-- =====================================================================

-- frete_cotar original vira frete_cotar_base; o novo frete_cotar acrescenta o motoboy a combinar.
-- (loja_checkout e frete_cotar_nomes chamam frete_cotar pelo nome e passam a ver a opção nova.)
alter function public.frete_cotar(text, jsonb) rename to frete_cotar_base;
revoke execute on function public.frete_cotar_base(text, jsonb) from public, anon, authenticated;

create or replace function public.frete_cotar(p_cep text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb := public.frete_cotar_base(p_cep, p_items);
  s public.shipping_settings;
  v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
  v_sub numeric;
  v_opt jsonb;
  v_pickup jsonb := '[]'::jsonb;
begin
  select * into s from public.shipping_settings where id = 1;
  if not s.enabled or v_cep !~ '^\d{8}$' or not (v_cep between s.local_cep_from and s.local_cep_to)
     or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return r;
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(r->'options', '[]'::jsonb)) o where o->>'id' = 'motoboy') then
    return r;  -- já tem o motoboy grátis
  end if;
  -- produto que saiu da loja: deixa o erro da cotação
  if (select count(*) from jsonb_array_elements(p_items) x
       left join public.products p on p.published and (x->>'product_id') ~* '^[0-9a-f-]{36}$' and p.id = (x->>'product_id')::uuid
      where p.id is null) > 0 then
    return r;
  end if;
  select coalesce(sum(p.price * least(greatest(coalesce((x->>'qty')::int, 1), 1), 99)), 0) into v_sub
    from jsonb_array_elements(p_items) x join public.products p on p.id = (x->>'product_id')::uuid;

  v_opt := jsonb_build_object(
    'id', 'motoboy_a_combinar',
    'name', 'Entrega por motoboy em Belo Horizonte (valor a combinar pelo WhatsApp)',
    'company', '', 'price', 0, 'days', s.extra_days, 'a_combinar', true,
    'faltam_para_gratis', case when s.local_free_min is not null then greatest(s.local_free_min - v_sub, 0) end);
  if coalesce((r->>'ok')::boolean, false) then
    return jsonb_set(r, '{options}', jsonb_build_array(v_opt) || coalesce(r->'options', '[]'::jsonb));
  end if;
  -- Melhor Envio falhou ou não atende: em BH ainda dá para escolher motoboy ou retirada
  if s.pickup_enabled then
    v_pickup := jsonb_build_array(jsonb_build_object('id', 'retirada', 'name', s.pickup_label, 'company', '', 'price', 0, 'days', null));
  end if;
  return jsonb_build_object('ok', true, 'cep', v_cep, 'options', jsonb_build_array(v_opt) || v_pickup, 'subtotal', v_sub);
end $$;
revoke execute on function public.frete_cotar(text, jsonb) from public;
grant execute on function public.frete_cotar(text, jsonb) to anon, authenticated;

-- Site: o pedido com motoboy a combinar diz isso na entrega (e não "grátis").
do $$
declare
  src text := pg_get_functiondef('public.loja_checkout(jsonb)'::regprocedure);
  old text := $q$|| ', ' || case when v_frete = 0 then 'grátis' else public.brl_txt(v_frete) end end,$q$;
  new text := $q$|| ', ' || case when coalesce((ship->>'a_combinar')::boolean, false) then 'valor do motoboy a combinar com o cliente (não cobrado no pedido)'
             when v_frete = 0 then 'grátis' else public.brl_txt(v_frete) end end,$q$;
begin
  if position(old in src) = 0 then raise exception 'loja_checkout mudou: não achei o trecho da entrega'; end if;
  execute replace(src, old, new);
end $$;

-- Pedido do robô com motoboy a combinar: marca no pedido para o Brenner acertar a entrega.
create or replace function public.wa_bot_order_pix(p_job uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb := public.wa_bot_order_pay(p_job, p);
  v_conv uuid;
  v_order uuid;
  v_pix jsonb;
  v_note text := 'Entrega por motoboy em BH: valor a combinar com o cliente (não está no PIX).';
begin
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  select j.conversation_id into v_conv from public.wa_bot_jobs j where j.id = p_job;
  select o.id into v_order from public.orders o join public.wa_bot_orders b on b.order_id = o.id
   where b.conversation_id = v_conv and o.number = (r->>'pedido')::int;
  if v_order is null then return r; end if;
  if p->'entrega'->>'tipo' = 'a_combinar' and coalesce(p->'entrega'->>'descricao', '') ~* 'motoboy' then
    update public.orders set notes = concat_ws(E'\n', notes, v_note)
     where id = v_order and position(v_note in coalesce(notes, '')) = 0;
  end if;
  if not (r ? 'link_pagamento') then return r; end if;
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
