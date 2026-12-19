-- =====================================================================
-- Avisos automáticos pelo WhatsApp (número do robô)
-- - Cliente: pedido entrou em produção, ficou pronto, saiu para entrega.
-- - Brenner: lembrete de compra quando um filamento fica abaixo do mínimo.
--
-- O banco só ENFILEIRA os avisos (wa_notifications). Quem envia é a função
-- /api/whatsapp/notify, chamada pelo Gestor logo depois de cada alteração
-- (todas as mudanças de pedido e de estoque acontecem no Gestor).
-- Fora da janela de 24h do WhatsApp, a Meta só aceita modelos aprovados
-- (pedido_em_producao, pedido_pronto, pedido_saiu_entrega, lembrete_filamento).
-- Dentro da janela vai como mensagem comum (grátis, sem modelo).
-- Tudo começa DESLIGADO: o Brenner liga em Atendimento > Configurar.
-- =====================================================================

alter table public.whatsapp_settings
  add column notify_customers boolean not null default false,
  add column notify_stock boolean not null default false,
  add column owner_phone text check (owner_phone is null or owner_phone ~ '^55[0-9]{10,11}$'),
  add column templates jsonb not null default '{}'::jsonb,   -- {"pedido_pronto": "APPROVED", ...} lido da Meta
  add column templates_checked_at timestamptz;

-- Cliente pode não querer receber avisos de um pedido específico
alter table public.orders add column wa_notify boolean not null default true;
-- Lembrete já enviado para este filamento (volta a nulo quando o estoque sobe)
alter table public.filaments add column low_notified_at timestamptz;

create table public.wa_notifications (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('pedido_em_producao','pedido_pronto','pedido_saiu_entrega','filamento_acabando')),
  order_id uuid references public.orders(id) on delete cascade,
  filament_id uuid references public.filaments(id) on delete cascade,
  status text not null default 'pendente'
    check (status in ('pendente','enviando','enviada','entregue','lida','falhou','cancelada')),
  to_wa text,
  body text,                    -- texto que foi enviado
  via text check (via in ('texto','modelo')),
  wa_message_id text,           -- lembretes agrupados dividem a mesma mensagem
  error text,
  attempts int not null default 0,
  claimed_at timestamptz,       -- quando o Gestor pegou para enviar
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint wa_notifications_target check (
    (kind = 'filamento_acabando' and filament_id is not null) or (kind <> 'filamento_acabando' and order_id is not null))
);
create unique index wa_notifications_order_uq on public.wa_notifications (order_id, kind) where order_id is not null;
create index wa_notifications_wamid_idx on public.wa_notifications (wa_message_id) where wa_message_id is not null;
create index wa_notifications_pending_idx on public.wa_notifications (created_at) where status = 'pendente';
alter table public.wa_notifications enable row level security;
create policy wa_notifications_admin on public.wa_notifications for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Telefone brasileiro em formato do WhatsApp (55 + DDD + número)
create or replace function public.wa_phone(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when d ~ '^55[0-9]{10,11}$' then d
    when d ~ '^[1-9][0-9]{9,10}$' then '55' || d
    else null end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

-- ---------------------------------------------------------------------
-- Pedido: enfileira o aviso quando muda de status / entrega
-- ---------------------------------------------------------------------
create or replace function public.orders_wa_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_kind text;
begin
  if not coalesce((select notify_customers from public.whatsapp_settings where id = 1), false)
     or not new.wa_notify or new.marketplace_id is not null then
    return null;
  end if;
  if new.status is distinct from old.status and new.status = 'em_producao' then
    v_kind := 'pedido_em_producao';
  elsif new.status is distinct from old.status and new.status = 'concluido' then
    v_kind := 'pedido_pronto';
  end if;
  if v_kind is not null then
    -- aviso antigo que ainda não saiu fica sem sentido
    update public.wa_notifications set status = 'cancelada', error = 'substituído por um aviso mais novo'
     where order_id = new.id and status = 'pendente' and kind <> v_kind;
    insert into public.wa_notifications (kind, order_id) values (v_kind, new.id) on conflict do nothing;
  end if;
  if new.delivery_status is distinct from old.delivery_status and new.delivery_status = 'a_caminho' then
    update public.wa_notifications set status = 'cancelada', error = 'substituído por um aviso mais novo'
     where order_id = new.id and status = 'pendente' and kind <> 'pedido_saiu_entrega';
    insert into public.wa_notifications (kind, order_id) values ('pedido_saiu_entrega', new.id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger orders_wa_notify after update of status, delivery_status on public.orders
  for each row execute function public.orders_wa_notify();

-- ---------------------------------------------------------------------
-- Filamento: lembrete de compra uma vez por vez que fica baixo
-- ---------------------------------------------------------------------
create or replace function public.wa_check_filament(p_filament uuid)
returns void language plpgsql security definer set search_path = public as $$
declare f record; s public.whatsapp_settings;
begin
  select v.id, v.low, x.low_notified_at into f
    from public.filaments_v v join public.filaments x on x.id = v.id where v.id = p_filament;
  if not found then return; end if;
  if f.low and f.low_notified_at is null then
    select * into s from public.whatsapp_settings where id = 1;
    if s.notify_stock and s.owner_phone is not null then
      update public.filaments set low_notified_at = now() where id = p_filament;
      insert into public.wa_notifications (kind, filament_id) values ('filamento_acabando', p_filament);
    end if;
  elsif not f.low and f.low_notified_at is not null then
    update public.filaments set low_notified_at = null where id = p_filament;
    update public.wa_notifications set status = 'cancelada', error = 'estoque reposto antes do envio'
     where filament_id = p_filament and status = 'pendente';
  end if;
end $$;

create or replace function public.filament_moves_wa_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op <> 'INSERT' then perform public.wa_check_filament(old.filament_id); end if;
  if tg_op <> 'DELETE' and (tg_op = 'INSERT' or new.filament_id is distinct from old.filament_id or new.grams is distinct from old.grams) then
    perform public.wa_check_filament(new.filament_id);
  end if;
  return null;
end $$;
create trigger filament_moves_wa_check after insert or update or delete on public.filament_moves
  for each row execute function public.filament_moves_wa_check();

create or replace function public.filaments_wa_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin perform public.wa_check_filament(new.id); return null; end $$;
create trigger filaments_wa_check after update of min_g, active, spool_g on public.filaments
  for each row execute function public.filaments_wa_check();

-- Ao ligar o lembrete (ou informar o número), avisa dos que já estão baixos
create or replace function public.whatsapp_settings_wa_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if new.notify_stock and new.owner_phone is not null
     and (not old.notify_stock or old.owner_phone is null) then
    for r in select id from public.filaments loop perform public.wa_check_filament(r.id); end loop;
  end if;
  if not new.notify_stock and old.notify_stock then
    update public.wa_notifications set status = 'cancelada', error = 'lembrete desligado'
     where kind = 'filamento_acabando' and status = 'pendente';
    update public.filaments set low_notified_at = null where low_notified_at is not null;
  end if;
  if not new.notify_customers and old.notify_customers then
    update public.wa_notifications set status = 'cancelada', error = 'avisos ao cliente desligados'
     where kind <> 'filamento_acabando' and status = 'pendente';
  end if;
  return null;
end $$;
create trigger whatsapp_settings_wa_check after update of notify_stock, owner_phone, notify_customers on public.whatsapp_settings
  for each row execute function public.whatsapp_settings_wa_check();

-- ---------------------------------------------------------------------
-- Envio (chamado por /api/whatsapp/notify com o login do administrador)
-- Pega os avisos pendentes e devolve destinatário e variáveis de cada um.
-- Os lembretes de filamento pendentes viram uma única mensagem.
-- ---------------------------------------------------------------------
create or replace function public.wa_notify_claim()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.whatsapp_settings;
  out jsonb := '[]'::jsonb;
  n record; v_to text; v_conv record; v_ids uuid[]; v_list text; v_extra text;
begin
  if not public.is_admin() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select * into s from public.whatsapp_settings where id = 1;

  -- envio que travou no meio (aba fechada): não reenvia às cegas
  update public.wa_notifications set status = 'falhou', error = 'envio interrompido; confira e tente de novo'
   where status = 'enviando' and claimed_at < now() - interval '10 minutes';
  -- aviso velho demais perde o sentido
  update public.wa_notifications set status = 'cancelada', error = 'não foi enviado em 3 dias'
   where status = 'pendente' and created_at < now() - interval '3 days';

  if coalesce(s.access_token, '') = '' or coalesce(s.phone_number_id, '') = '' then
    return jsonb_build_object('items', out, 'reason', 'WhatsApp não conectado');
  end if;

  -- Pedidos
  for n in
    select w.id, w.kind, o.number, o.delivery_method, c.name, coalesce(c.whatsapp, c.phone) as phone,
           v.balance
      from public.wa_notifications w
      join public.orders o on o.id = w.order_id
      join public.orders_v v on v.id = o.id
      join public.customers c on c.id = o.customer_id
     where w.status = 'pendente' and w.order_id is not null
     order by w.created_at
     for update of w skip locked
  loop
    v_to := public.wa_phone(n.phone);
    if v_to is null then
      update public.wa_notifications set status = 'falhou', error = 'cliente sem WhatsApp cadastrado' where id = n.id;
      continue;
    end if;
    select id, wa_id, (last_customer_at > now() - interval '23 hours 50 minutes') as open into v_conv
      from public.wa_conversations where right(wa_id, 8) = right(v_to, 8) order by last_message_at desc limit 1;
    if v_conv.wa_id is not null then v_to := v_conv.wa_id; end if;
    v_extra := case when n.kind = 'pedido_pronto' then
        concat_ws(' ',
          case when n.balance > 0 then 'Saldo a pagar: R$ ' || replace(to_char(n.balance, 'FM999999990.00'), '.', ',') || '.' end,
          case n.delivery_method
            when 'retira_local' then 'É só combinar a retirada respondendo esta mensagem.'
            when 'correios_sedex' then 'Em breve enviamos pelos Correios.'
            else 'Vamos combinar a entrega por aqui.' end)
      end;
    update public.wa_notifications set status = 'enviando', attempts = attempts + 1, claimed_at = now(), to_wa = v_to, error = null where id = n.id;
    out := out || jsonb_build_object(
      'ids', jsonb_build_array(n.id), 'kind', n.kind, 'to', v_to,
      'conversation_id', v_conv.id, 'window_open', coalesce(v_conv.open, false),
      'params', case when n.kind = 'pedido_pronto'
        then jsonb_build_array(split_part(trim(n.name), ' ', 1), n.number::text, v_extra)
        else jsonb_build_array(split_part(trim(n.name), ' ', 1), n.number::text) end);
    v_conv := null;
  end loop;

  -- Filamentos (uma mensagem só)
  select array_agg(w.id order by w.created_at),
         string_agg(format('%s %s %s (%s g)', f.brand, f.material, f.color, round(greatest(f.stock_g, 0))::text), '; ' order by f.brand, f.material, f.color)
    into v_ids, v_list
    from public.wa_notifications w join public.filaments_v f on f.id = w.filament_id
   where w.status = 'pendente' and w.kind = 'filamento_acabando';
  if v_ids is not null then
    if s.owner_phone is null then
      update public.wa_notifications set status = 'falhou', error = 'número para lembretes não informado' where id = any(v_ids);
    else
      select (last_customer_at > now() - interval '23 hours 50 minutes') as open into v_conv
        from public.wa_conversations where right(wa_id, 8) = right(s.owner_phone, 8) order by last_message_at desc limit 1;
      update public.wa_notifications set status = 'enviando', attempts = attempts + 1, claimed_at = now(), to_wa = s.owner_phone, error = null where id = any(v_ids);
      out := out || jsonb_build_object('ids', to_jsonb(v_ids), 'kind', 'filamento_acabando', 'to', s.owner_phone,
        'conversation_id', null, 'window_open', coalesce(v_conv.open, false), 'params', jsonb_build_array(left(v_list, 900)));
    end if;
  end if;

  return jsonb_build_object('items', out, 'templates', s.templates, 'templates_checked_at', s.templates_checked_at);
end $$;

create or replace function public.wa_notify_done(p_ids uuid[], p_text text, p_via text, p_wa_message_id text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv uuid;
begin
  if not public.is_admin() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  update public.wa_notifications set
    status = case when p_error is null then 'enviada' else 'falhou' end,
    body = p_text, via = p_via, wa_message_id = p_wa_message_id, error = p_error,
    sent_at = case when p_error is null then now() end
  where id = any(p_ids) and status = 'enviando';
  -- aviso ao cliente aparece na conversa dele (o robô vê no histórico se o cliente responder)
  if p_error is null and p_wa_message_id is not null then
    select c.id into v_conv from public.wa_notifications w
      join public.wa_conversations c on c.wa_id = w.to_wa
     where w.id = p_ids[1] and w.order_id is not null;
    if v_conv is not null then
      insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status)
      values (v_conv, 'out', 'robo', p_wa_message_id, p_text, 'enviada') on conflict (wa_message_id) do nothing;
      update public.wa_conversations set last_message_at = now(), last_preview = left('Aviso: ' || p_text, 140) where id = v_conv;
    end if;
  end if;
end $$;

-- Gestor: tentar de novo um aviso que falhou
create or replace function public.wa_notify_retry(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  update public.wa_notifications set status = 'pendente', error = null, created_at = now()
   where id = p_id and status in ('falhou','cancelada');
  if not found then raise exception 'Só dá para tentar de novo um aviso que falhou ou foi cancelado.'; end if;
end $$;

-- Webhook: status de entrega/leitura dos avisos (assinatura conferida como em wa_ingest)
create or replace function public.wa_notify_statuses(p_body text, p_signature text)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare s public.whatsapp_settings; st jsonb; n int := 0; k int;
begin
  select * into s from public.whatsapp_settings where id = 1;
  if coalesce(s.app_secret, '') = ''
     or coalesce(p_signature, '') <> 'sha256=' || encode(hmac(convert_to(p_body, 'UTF8'), convert_to(s.app_secret, 'UTF8'), 'sha256'), 'hex') then
    raise exception 'assinatura_invalida' using errcode = '28000';
  end if;
  for st in
    select jsonb_array_elements(coalesce(ch->'value'->'statuses', '[]'::jsonb))
      from jsonb_array_elements(coalesce(p_body::jsonb->'entry', '[]'::jsonb)) e,
           jsonb_array_elements(coalesce(e->'changes', '[]'::jsonb)) ch
  loop
    update public.wa_notifications set
      status = case st->>'status' when 'delivered' then 'entregue' when 'read' then 'lida' when 'failed' then 'falhou' else status end,
      error = case when st->>'status' = 'failed'
                then coalesce(st->'errors'->0->'error_data'->>'details', st->'errors'->0->>'title', st->'errors'->0->>'message', 'falhou')
                else error end
    where wa_message_id = st->>'id'
      and status in ('enviada','entregue','lida')
      and not (status = 'lida' and st->>'status' in ('sent','delivered'))
      and not (status = 'entregue' and st->>'status' = 'sent');
    get diagnostics k = row_count; n := n + k;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke all on public.wa_notifications from anon;
grant select, update on public.wa_notifications to authenticated;
revoke execute on function public.wa_notify_claim(), public.wa_notify_done(uuid[], text, text, text, text),
  public.wa_notify_retry(uuid), public.wa_notify_statuses(text, text), public.wa_check_filament(uuid) from public;
grant execute on function public.wa_notify_claim(), public.wa_notify_done(uuid[], text, text, text, text),
  public.wa_notify_retry(uuid) to authenticated;
grant execute on function public.wa_notify_statuses(text, text) to anon, authenticated;
grant execute on function public.wa_phone(text) to authenticated;
