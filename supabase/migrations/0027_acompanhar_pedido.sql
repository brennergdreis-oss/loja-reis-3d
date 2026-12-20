-- Acompanhar pedido na loja: o cliente informa o número do pedido e o telefone do pedido
-- e vê as etapas (recebido, em produção, pronto, saiu para entrega, entregue) e o código de rastreio.

-- Código de rastreio (preenchido no Gestor). O link é opcional: sem ele a loja usa o Melhor Rastreio.
alter table public.orders
  add column tracking_code text check (tracking_code is null or length(tracking_code) between 4 and 60),
  add column tracking_url text check (tracking_url is null or tracking_url ~ '^https://[^\s]+$');

-- Chave de comparação do telefone: DDD + últimos 8 dígitos (ignora +55, zero na frente e o 9 extra).
create or replace function public.phone_key(p text)
returns text language sql immutable set search_path = public as $$
  select case when length(d) >= 10 then left(d, 2) || right(d, 8)
              when length(d) >= 8 then right(d, 8) end
  from (select regexp_replace(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '^(55(?=[0-9]{10,11}$)|0+)', '') as d) x
$$;

-- Tentativas erradas por número de pedido (trava quem tenta adivinhar o telefone).
create table public.track_attempts (
  id bigint generated always as identity primary key,
  order_number int not null,
  created_at timestamptz not null default now()
);
create index track_attempts_idx on public.track_attempts (order_number, created_at);
alter table public.track_attempts enable row level security;
revoke all on public.track_attempts from anon, authenticated;

-- Andamento do pedido (uso interno das funções abaixo).
create or replace function public.order_tracking(p_order uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  o public.orders;
  v_total numeric;
  v_paid numeric;
  ev record;
  v_prod timestamptz; v_ready timestamptz; v_out timestamptz; v_done timestamptz;
begin
  select * into o from public.orders where id = p_order;
  if o.id is null then return null; end if;
  -- primeira vez que o pedido chegou em cada etapa
  for ev in select kind, to_value, min(created_at) as at from public.order_events
             where order_id = o.id group by kind, to_value loop
    if ev.kind = 'status' and ev.to_value = 'em_producao' then v_prod := ev.at;
    elsif ev.kind = 'status' and ev.to_value = 'concluido' then v_ready := ev.at;
    elsif ev.kind = 'entrega' and ev.to_value = 'a_caminho' then v_out := ev.at;
    elsif ev.kind = 'entrega' and ev.to_value = 'entregue' then v_done := ev.at;
    end if;
  end loop;
  v_total := public.order_total(o.id);
  v_paid := public.order_paid(o.id);
  return jsonb_build_object(
    'pedido', o.number,
    'criado', o.created_at,
    'status', o.status,
    'entrega_status', o.delivery_status,
    'entrega_metodo', o.delivery_method,
    'etapas', jsonb_build_object(
      'recebido', o.created_at,
      'producao', v_prod,
      'pronto', v_ready,
      'saiu', v_out,
      'entregue', v_done),
    -- etapa atual (1 recebido, 2 em produção, 3 pronto, 4 saiu para entrega, 5 entregue)
    'etapa', case
      when o.delivery_status = 'entregue' then 5
      when o.delivery_status = 'a_caminho' or coalesce(o.tracking_code, '') <> '' then 4
      when o.status = 'concluido' or v_ready is not null then 3
      when o.status = 'em_producao' or v_prod is not null then 2
      else 1 end,
    'itens', (select coalesce(jsonb_agg(jsonb_build_object('nome', i.name, 'detalhe', i.description, 'quantidade', i.quantity)
                order by i.position), '[]'::jsonb) from public.order_items i where i.order_id = o.id),
    'total', v_total,
    'pago', v_paid,
    'saldo', greatest(v_total - v_paid, 0),
    'rastreio', case when coalesce(o.tracking_code, '') <> '' then jsonb_build_object(
      'codigo', o.tracking_code,
      'link', coalesce(o.tracking_url, 'https://www.melhorrastreio.com.br/rastreio/' || o.tracking_code)) end);
end $$;
revoke execute on function public.order_tracking(uuid) from public, anon, authenticated;

-- Loja: acompanhar pedido pelo número + telefone informado no pedido.
create or replace function public.loja_acompanhar(p_numero int, p_telefone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_key text := public.phone_key(p_telefone);
  o public.orders;
  c public.customers;
  so public.site_orders;
  v_ok boolean := false;
  v_fails int;
  r jsonb;
begin
  if p_numero is null or p_numero <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Informe o número do pedido.');
  end if;
  if v_key is null or length(v_key) < 10 then
    return jsonb_build_object('ok', false, 'error', 'Informe o telefone com DDD, o mesmo que você usou no pedido.');
  end if;
  select count(*) into v_fails from public.track_attempts
   where order_number = p_numero and created_at > now() - interval '15 minutes';
  if v_fails >= 8 then
    return jsonb_build_object('ok', false, 'error', 'Muitas tentativas para este pedido. Espere 15 minutos e tente de novo.');
  end if;

  select * into o from public.orders where number = p_numero;
  if o.id is not null then
    select * into c from public.customers where id = o.customer_id;
    select * into so from public.site_orders where order_id = o.id;
    v_ok := exists (select 1 from unnest(array[c.whatsapp, c.phone, so.whatsapp]) t(p)
                     where public.phone_key(p) is not null
                       and (public.phone_key(p) = v_key
                            or (length(public.phone_key(p)) = 8 and public.phone_key(p) = right(v_key, 8))));
  end if;
  if not v_ok then
    insert into public.track_attempts (order_number) values (p_numero);
    delete from public.track_attempts where created_at < now() - interval '1 day';
    return jsonb_build_object('ok', false,
      'error', 'Não encontramos um pedido com esse número e telefone. Confira os dois e tente de novo.');
  end if;

  r := public.order_tracking(o.id);
  return r || jsonb_build_object('ok', true,
    'cliente', split_part(trim(c.name), ' ', 1),
    'token', so.token);
end $$;

-- Página do pedido do site (/pedido/<token>): mesmo andamento e rastreio.
create or replace function public.loja_pedido_andamento(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_order uuid;
begin
  select order_id into v_order from public.site_orders where token = p_token;
  if v_order is null then return jsonb_build_object('ok', false, 'error', 'Pedido não encontrado.'); end if;
  return public.order_tracking(v_order) || jsonb_build_object('ok', true);
end $$;

revoke execute on function public.loja_acompanhar(int, text), public.loja_pedido_andamento(uuid), public.phone_key(text) from public;
grant execute on function public.loja_acompanhar(int, text), public.loja_pedido_andamento(uuid) to anon, authenticated;
grant execute on function public.phone_key(text) to authenticated;
