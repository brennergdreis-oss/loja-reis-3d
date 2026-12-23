-- =====================================================================
-- Contagem, Betim e cidades próximas de BH (Brenner, 23/12): o site e o robô também oferecem
-- o motoboy com VALOR A COMBINAR, para qualquer valor de compra. Antes, fora de BH só apareciam
-- as transportadoras e a retirada, que continuam aparecendo.
-- Belo Horizonte não muda (cidade toda, com Venda Nova e Barreiro): grátis a partir do mínimo do
-- Gestor (R$ 150) e a combinar abaixo dele. O frete grátis por estado (R$ 200 em MG) não muda.
--
-- Faixa 32000-000 a 34999-999 (fonte: ceps.io/MG/faixas-de-cep): Betim, Brumadinho, Caeté,
-- Confins, Contagem, Esmeraldas, Ibirité, Igarapé, Lagoa Santa, Mário Campos, Nova Lima, Nova
-- União, Pedro Leopoldo, Raposos, Ribeirão das Neves, Rio Acima, Sabará, Santa Luzia, São Joaquim
-- de Bicas, São José da Lapa, Sarzedo, Taquaraçu de Minas, Vespasiano.
-- =====================================================================
alter table public.shipping_settings
  add column nearby_enabled boolean not null default true,
  add column nearby_cep_from text not null default '32000000' check (nearby_cep_from ~ '^\d{8}$'),
  add column nearby_cep_to text not null default '34999999' check (nearby_cep_to ~ '^\d{8}$');

-- Igual à 0030, mais as cidades próximas (opção no fim da lista, sem "faltam R$ X": lá não fica grátis)
create or replace function public.frete_cotar(p_cep text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb := public.frete_cotar_base(p_cep, p_items);
  s public.shipping_settings;
  v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
  v_local boolean;
  v_sub numeric;
  v_opt jsonb;
  v_pickup jsonb := '[]'::jsonb;
begin
  select * into s from public.shipping_settings where id = 1;
  if not s.enabled or v_cep !~ '^\d{8}$' or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return r;
  end if;
  v_local := v_cep between s.local_cep_from and s.local_cep_to;
  if not v_local and not (s.nearby_enabled and v_cep between s.nearby_cep_from and s.nearby_cep_to) then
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
    'name', case when v_local then 'Entrega por motoboy em Belo Horizonte (valor a combinar pelo WhatsApp)'
                 else 'Entrega por motoboy (valor a combinar pelo WhatsApp)' end,
    'company', '', 'price', 0, 'days', s.extra_days, 'a_combinar', true,
    'faltam_para_gratis', case when v_local and s.local_free_min is not null then greatest(s.local_free_min - v_sub, 0) end);
  if coalesce((r->>'ok')::boolean, false) then
    return jsonb_set(r, '{options}', case when v_local
      then jsonb_build_array(v_opt) || coalesce(r->'options', '[]'::jsonb)
      else coalesce(r->'options', '[]'::jsonb) || jsonb_build_array(v_opt) end);
  end if;
  -- Melhor Envio falhou ou não atende: ainda dá para escolher motoboy ou retirada
  if s.pickup_enabled then
    v_pickup := jsonb_build_array(jsonb_build_object('id', 'retirada', 'name', s.pickup_label, 'company', '', 'price', 0, 'days', null));
  end if;
  return jsonb_build_object('ok', true, 'cep', v_cep, 'options', jsonb_build_array(v_opt) || v_pickup, 'subtotal', v_sub);
end $$;
revoke execute on function public.frete_cotar(text, jsonb) from public;
grant execute on function public.frete_cotar(text, jsonb) to anon, authenticated;

-- A marca no pedido do robô vale para qualquer cidade: tira o "em BH".
do $$
declare
  src text := pg_get_functiondef('public.wa_bot_order_pix(uuid,jsonb)'::regprocedure);
  old text := 'Entrega por motoboy em BH: valor a combinar';
begin
  if position(old in src) = 0 then raise exception 'wa_bot_order_pix mudou: não achei a marca do motoboy'; end if;
  execute replace(src, old, 'Entrega por motoboy: valor a combinar');
end $$;
