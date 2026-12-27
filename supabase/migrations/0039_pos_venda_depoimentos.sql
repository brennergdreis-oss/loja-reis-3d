-- =====================================================================
-- Pós-venda e depoimentos (Brenner, 27/12)
--
-- 1. Pedido entregue: o cliente recebe no WhatsApp a pergunta "já recebeu? veio tudo certinho?",
--    com três botões. Sai pelo próprio banco (pg_cron), sem depender do Gestor aberto.
--    Também sai se o pedido está "A caminho" há muitos dias e ninguém marcou a entrega.
-- 2. "Recebi, tudo certo!": o robô agradece e manda o link /depoimento/<token> (nota, comentário,
--    foto e autorização). "Ainda não recebi" e "Tive um problema" passam para o Brenner.
-- 3. O depoimento só aparece na loja com a autorização do cliente e a aprovação no Gestor,
--    e a seção só aparece quando houver pelo menos 3 aprovados.
--
-- A pergunta quase sempre sai fora da janela de 24h: precisa do modelo "pos_venda" aprovado na
-- Meta. Ela não fala de depoimento nem de Instagram para continuar na categoria Utilidade.
-- Começa DESLIGADO: liga no Gestor, em Pós-venda e depoimentos.
-- =====================================================================
alter table public.whatsapp_settings
  add column pos_venda_enabled boolean not null default false,
  add column pos_venda_since timestamptz,          -- quando foi ligado: entregas anteriores não recebem
  add column pos_venda_hours int not null default 24 check (pos_venda_hours between 0 and 720),
  add column pos_venda_transit_days int not null default 12 check (pos_venda_transit_days between 0 and 60),  -- 0 = só depois de marcar Entregue
  add column pos_venda_audience text not null default 'todos' check (pos_venda_audience in ('todos', 'anuncio'));

create or replace function public.pos_venda_since()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.pos_venda_enabled and not old.pos_venda_enabled then new.pos_venda_since := now(); end if;
  return new;
end $$;
revoke execute on function public.pos_venda_since() from public, anon, authenticated;
create trigger whatsapp_settings_pos_venda_since before update on public.whatsapp_settings
  for each row execute function public.pos_venda_since();

alter table public.wa_notifications drop constraint wa_notifications_kind_check;
alter table public.wa_notifications add constraint wa_notifications_kind_check
  check (kind in ('pedido_em_producao','pedido_pronto','pedido_saiu_entrega','filamento_acabando','pos_venda'));

-- ---------------------------------------------------------------------
-- Depoimentos: uma linha por pedido, criada quando o link é gerado
-- ---------------------------------------------------------------------
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),   -- endereço do formulário; só o cliente e o Gestor conhecem
  answer text check (answer in ('recebido', 'nao_recebeu', 'problema')),   -- botão tocado no pós-venda
  answered_at timestamptz,
  rating int check (rating between 1 and 5),
  comment text check (length(comment) <= 1000),
  display_name text check (length(display_name) <= 40),
  photo_path text,            -- bucket privado "depoimentos"
  public_photo_path text,     -- cópia no bucket público, feita na aprovação
  allow_publish boolean not null default false,
  status text not null default 'aguardando' check (status in ('aguardando', 'pendente', 'aprovado', 'oculto')),
  submitted_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint reviews_submitted check (status = 'aguardando' or (submitted_at is not null and rating is not null)),
  constraint reviews_authorized check (status <> 'aprovado' or allow_publish)
);
create index reviews_status_idx on public.reviews (status, submitted_at desc);
alter table public.reviews enable row level security;
create policy reviews_admin on public.reviews for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.reviews from anon, authenticated;
-- o Gestor aprova ou oculta; não muda o que o cliente escreveu
grant select, insert (order_id), update (status, public_photo_path, decided_at) on public.reviews to authenticated;

-- Foto do cliente: bucket privado. O visitante só envia, com um link válido e ainda não respondido.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('depoimentos', 'depoimentos', false, 6291456, '{image/jpeg}') on conflict (id) do nothing;

create or replace function public.depoimento_aceita_foto(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     and exists (select 1 from public.reviews r where r.token::text = split_part(p_name, '/', 1) and r.submitted_at is null)
     and (select count(*) from storage.objects o where o.bucket_id = 'depoimentos' and o.name like split_part(p_name, '/', 1) || '/%') < 5
$$;
revoke execute on function public.depoimento_aceita_foto(text) from public;
grant execute on function public.depoimento_aceita_foto(text) to anon, authenticated;
create policy depoimentos_customer_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'depoimentos' and public.depoimento_aceita_foto(name));
create policy depoimentos_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'depoimentos' and public.is_admin());
create policy depoimentos_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'depoimentos' and public.is_admin());

-- ---------------------------------------------------------------------
-- Página do cliente
-- ---------------------------------------------------------------------
create or replace function public.loja_depoimento(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('ok', true, 'pedido', o.number,
      'nome', left(split_part(trim(c.name), ' ', 1), 40),
      'enviado', r.submitted_at is not null,
      'itens', (select coalesce(jsonb_agg(i.name order by i.position), '[]'::jsonb) from public.order_items i where i.order_id = o.id))
    from public.reviews r join public.orders o on o.id = r.order_id join public.customers c on c.id = o.customer_id
   where r.token = p_token), '{"ok": false, "error": "Este link não é válido. Confira a mensagem que você recebeu."}'::jsonb)
$$;

create or replace function public.loja_depoimento_enviar(p_token uuid, p_nota int, p_comentario text, p_nome text, p_foto text, p_autoriza boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.reviews;
  v_comment text := nullif(trim(p_comentario), '');
  v_name text := nullif(trim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
begin
  select * into r from public.reviews where token = p_token for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Este link não é válido.'); end if;
  if r.submitted_at is not null then return jsonb_build_object('ok', false, 'error', 'Este depoimento já foi enviado. Obrigado!'); end if;
  if p_nota is null or p_nota not between 1 and 5 then return jsonb_build_object('ok', false, 'error', 'Escolha de 1 a 5 estrelas.'); end if;
  if length(v_comment) > 1000 then return jsonb_build_object('ok', false, 'error', 'O comentário pode ter até 1000 letras.'); end if;
  if v_name is null or length(v_name) > 40 then return jsonb_build_object('ok', false, 'error', 'Escreva o seu nome (até 40 letras).'); end if;
  if p_foto is not null and not exists (select 1 from storage.objects o
       where o.bucket_id = 'depoimentos' and o.name = p_foto and o.name like r.token::text || '/%') then
    return jsonb_build_object('ok', false, 'error', 'A foto não chegou. Escolha a foto de novo.');
  end if;
  update public.reviews set rating = p_nota, comment = v_comment, display_name = v_name, photo_path = p_foto,
    allow_publish = coalesce(p_autoriza, false), status = 'pendente', submitted_at = now() where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

-- Aprovados para a loja. p_produto = só pedidos com aquele produto. Vazio enquanto houver menos de 3 no total.
create or replace function public.loja_depoimentos(p_produto uuid default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when (select count(*) from public.reviews where status = 'aprovado') < 3 then '[]'::jsonb else
    coalesce((select jsonb_agg(to_jsonb(x) - 'ordem' order by x.ordem desc) from (
      select r.id, r.display_name as nome, r.rating as nota, r.comment as comentario, r.public_photo_path as foto,
             r.submitted_at::date as data, r.submitted_at as ordem, p.name as produto, p.slug
        from public.reviews r
        left join lateral (
          select i.name, pr.slug from public.order_items i
            left join public.products pr on pr.id = i.product_id and pr.published
           where i.order_id = r.order_id
           order by (i.product_id is not distinct from p_produto) desc, i.position limit 1) p on true
       where r.status = 'aprovado'
         and (p_produto is null or exists (select 1 from public.order_items i where i.order_id = r.order_id and i.product_id = p_produto))
       order by r.submitted_at desc limit 12) x), '[]'::jsonb) end
$$;
revoke execute on function public.loja_depoimento(uuid), public.loja_depoimentos(uuid),
  public.loja_depoimento_enviar(uuid, int, text, text, text, boolean) from public;
grant execute on function public.loja_depoimento(uuid), public.loja_depoimentos(uuid),
  public.loja_depoimento_enviar(uuid, int, text, text, text, boolean) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Envio da pergunta de pós-venda
-- ---------------------------------------------------------------------
-- Envia para um pedido. Devolve null se saiu, ou o motivo da falha.
create or replace function public.pos_venda_send(p_order uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  s public.whatsapp_settings;
  o record; v_conv public.wa_conversations;
  v_to text; v_open boolean; v_name text; v_text text; v_payload jsonb;
  res record; r jsonb; v_wamid text; v_error text;
  v_buttons constant text[] := array['Recebi, tudo certo!', 'Ainda não recebi', 'Tive um problema'];  -- iguais em functions/_lib/notify.ts
begin
  select * into s from public.whatsapp_settings where id = 1;
  select x.number, c.name, coalesce(nullif(c.whatsapp, ''), c.phone) as phone into o
    from public.orders x join public.customers c on c.id = x.customer_id where x.id = p_order;
  v_to := public.wa_phone(o.phone);
  if v_to is null then v_error := 'cliente sem WhatsApp cadastrado';
  else
    select * into v_conv from public.wa_conversations where public.phone_key(wa_id) = public.phone_key(v_to)
      order by last_message_at desc limit 1;
    v_to := coalesce(v_conv.wa_id, v_to);
    v_open := coalesce(v_conv.last_customer_at > now() - interval '23 hours 50 minutes', false);
    v_name := split_part(trim(o.name), ' ', 1);
    -- mesmo texto do modelo "pos_venda" em functions/_lib/notify.ts
    v_text := format('Olá, %s! Aqui é da Reis Impressão 3D. Você já recebeu o seu pedido nº %s? Veio tudo certinho, do jeito que você queria? Toque em uma das opções abaixo.', v_name, o.number);
    if v_open then
      v_payload := jsonb_build_object('type', 'interactive', 'interactive', jsonb_build_object('type', 'button',
        'body', jsonb_build_object('text', v_text),
        'action', jsonb_build_object('buttons', (select jsonb_agg(jsonb_build_object('type', 'reply',
          'reply', jsonb_build_object('id', 'pos_venda_' || n, 'title', b)) order by n) from unnest(v_buttons) with ordinality t(b, n)))));
    elsif s.templates->>'pos_venda' = 'APPROVED' then
      v_payload := jsonb_build_object('type', 'template', 'template', jsonb_build_object('name', 'pos_venda',
        'language', jsonb_build_object('code', 'pt_BR'),
        'components', jsonb_build_array(jsonb_build_object('type', 'body', 'parameters', jsonb_build_array(
          jsonb_build_object('type', 'text', 'text', v_name), jsonb_build_object('type', 'text', 'text', o.number::text))))));
    else v_error := 'o modelo "pos_venda" ainda não foi aprovado pela Meta';
    end if;
  end if;

  if v_error is null then
    begin
      select * into res from public.wa_http_post(
        'https://graph.facebook.com/v23.0/' || s.phone_number_id || '/messages', s.access_token,
        (jsonb_build_object('messaging_product', 'whatsapp', 'recipient_type', 'individual', 'to', v_to) || v_payload)::text);
      r := res.content::jsonb;
      v_wamid := r->'messages'->0->>'id';
      if v_wamid is null then
        v_error := left(coalesce(r->'error'->'error_data'->>'details', r->'error'->>'message', 'resposta ' || res.status), 300);
      end if;
    exception when others then v_error := left(sqlerrm, 300);
    end;
  end if;

  -- Grava mesmo se falhou: o automático não insiste; o Gestor mostra o motivo e permite tentar de novo
  insert into public.wa_notifications as n (kind, order_id, status, to_wa, body, via, wa_message_id, error, attempts, sent_at)
  values ('pos_venda', p_order, case when v_error is null then 'enviada' else 'falhou' end, v_to, v_text,
          case when v_open then 'texto' else 'modelo' end, v_wamid, v_error, 1, case when v_error is null then now() end)
  on conflict (order_id, kind) where order_id is not null do update set
    status = excluded.status, to_wa = excluded.to_wa, body = excluded.body, via = excluded.via,
    wa_message_id = excluded.wa_message_id, error = excluded.error, attempts = n.attempts + 1, sent_at = excluded.sent_at;
  if v_error is not null then return v_error; end if;

  insert into public.reviews (order_id) values (p_order) on conflict (order_id) do nothing;
  if v_conv.id is not null then
    insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status)
    values (v_conv.id, 'out', 'robo', v_wamid, v_text, 'enviada') on conflict (wa_message_id) do nothing;
    update public.wa_conversations set last_message_at = now(), last_preview = left('Pós-venda: ' || v_text, 140),
      -- conversa antiga que ficou assumida: volta para o robô responder. Se alguém espera o Brenner, não mexe.
      mode = case when not v_open and not needs_human then 'robo' else mode end
    where id = v_conv.id;
  end if;
  return null;
end $$;

-- A cada minuto: envia para no máximo um pedido que já venceu o prazo
create or replace function public.pos_venda_run()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  s public.whatsapp_settings;
  v_order uuid;
  v_hour int := extract(hour from now() at time zone 'America/Sao_Paulo');
begin
  select * into s from public.whatsapp_settings where id = 1;
  if not s.pos_venda_enabled or coalesce(s.access_token, '') = '' or coalesce(s.phone_number_id, '') = ''
     or v_hour < s.followup_start_hour or v_hour >= s.followup_end_hour then
    return null;
  end if;

  select o.id into v_order
    from public.orders o
    join public.customers c on c.id = o.customer_id
    left join public.wa_notifications n on n.order_id = o.id and n.kind = 'pos_venda'
    left join public.reviews r on r.order_id = o.id
    cross join lateral (select max(e.created_at) as at from public.order_events e
      where e.order_id = o.id and e.kind = 'entrega' and e.to_value = o.delivery_status) ev
    cross join lateral (select case o.delivery_status
        when 'entregue' then ev.at + make_interval(hours => s.pos_venda_hours)
        when 'a_caminho' then case when s.pos_venda_transit_days > 0 then ev.at + make_interval(days => s.pos_venda_transit_days) end
      end as at) due
   where o.marketplace_id is null and o.wa_notify
     and public.wa_phone(coalesce(nullif(c.whatsapp, ''), c.phone)) is not null
     and due.at <= now() and due.at > now() - interval '30 days'
     -- entrega marcada depois de ligar; "A caminho" conta pelo vencimento do prazo
     and (case o.delivery_status when 'entregue' then ev.at else due.at end) >= s.pos_venda_since
     -- uma vez por pedido. Quem respondeu "ainda não recebi" recebe de novo depois da entrega
     and (n.id is null or (n.status <> 'falhou' and o.delivery_status = 'entregue' and r.answer = 'nao_recebeu'
          and r.submitted_at is null and ev.at > r.answered_at and n.sent_at < r.answered_at))
     -- já deu o depoimento por um link enviado à mão
     and r.submitted_at is null
     -- cliente com vários pedidos: no máximo uma pergunta por mês
     and not exists (select 1 from public.wa_notifications n2 join public.orders o2 on o2.id = n2.order_id
           where n2.kind = 'pos_venda' and o2.customer_id = o.customer_id and o2.id <> o.id and n2.sent_at > now() - interval '30 days')
     and (s.pos_venda_audience = 'todos' or exists (select 1 from public.wa_conversations w
           where public.phone_key(w.wa_id) = public.phone_key(coalesce(nullif(c.whatsapp, ''), c.phone))
             and (w.source = 'anuncio' or exists (select 1 from public.wa_messages m
                   where m.conversation_id = w.id and m.referral->>'source_type' = 'ad'))))
     -- sem modelo aprovado só dá para falar com quem escreveu nas últimas 24h; os outros esperam a aprovação
     and (coalesce(s.templates->>'pos_venda', '') = 'APPROVED' or exists (select 1 from public.wa_conversations w
           where public.phone_key(w.wa_id) = public.phone_key(coalesce(nullif(c.whatsapp, ''), c.phone))
             and w.last_customer_at > now() - interval '23 hours 50 minutes'))
   order by due.at limit 1
   for update of o skip locked;
  if v_order is null then return null; end if;
  perform public.pos_venda_send(v_order);
  return v_order;
end $$;

-- Gestor: enviar agora (clientes que receberam antes do pós-venda existir, ou envio que falhou)
create or replace function public.pos_venda_enviar(p_order uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_error text; o public.orders;
begin
  if not public.is_admin() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if o.id is null then return jsonb_build_object('ok', false, 'error', 'Pedido não encontrado.'); end if;
  if o.marketplace_id is not null then return jsonb_build_object('ok', false, 'error', 'Pedidos de marketplace não recebem mensagens da loja.'); end if;
  if exists (select 1 from public.reviews where order_id = p_order and submitted_at is not null) then
    return jsonb_build_object('ok', false, 'error', 'Este cliente já enviou o depoimento.'); end if;
  if exists (select 1 from public.wa_notifications where order_id = p_order and kind = 'pos_venda' and sent_at > now() - interval '24 hours') then
    return jsonb_build_object('ok', false, 'error', 'O pós-venda deste pedido já foi enviado hoje.'); end if;
  v_error := public.pos_venda_send(p_order);
  return jsonb_build_object('ok', v_error is null, 'error', v_error);
end $$;

-- ---------------------------------------------------------------------
-- Robô: pós-venda em aberto nesta conversa (perguntado há até 10 dias, sem compra nova depois)
-- ---------------------------------------------------------------------
create or replace function public.pos_venda_da_conversa(p_job uuid)
returns table (order_id uuid, conversation_id uuid) language sql stable security definer set search_path = public as $$
  select n.order_id, c.id
    from public.wa_bot_jobs j
    join public.wa_conversations c on c.id = j.conversation_id
    join public.wa_notifications n on n.kind = 'pos_venda' and public.phone_key(n.to_wa) = public.phone_key(c.wa_id)
    join public.orders o on o.id = n.order_id
   where j.id = p_job and not j.used and j.created_at > now() - interval '10 minutes'
     and n.status in ('enviada', 'entregue', 'lida') and n.sent_at > now() - interval '10 days'
     and not exists (select 1 from public.orders o2 where o2.customer_id = o.customer_id and o2.created_at > n.sent_at)
   order by n.sent_at desc limit 1
$$;

create or replace function public.wa_bot_pos_venda(p_job uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('pedido', o.number, 'nome', split_part(trim(cu.name), ' ', 1),
      'link', 'https://reis3d.com.br/depoimento/' || r.token,
      'resposta', r.answer, 'ja_enviou', r.submitted_at is not null,
      'rastreio', o.tracking_code,
      'rastreio_link', case when coalesce(o.tracking_code, '') <> '' then coalesce(o.tracking_url, 'https://www.melhorrastreio.com.br/rastreio/' || o.tracking_code) end)
    from public.pos_venda_da_conversa(p_job) p
    join public.orders o on o.id = p.order_id
    join public.customers cu on cu.id = o.customer_id
    join public.reviews r on r.order_id = o.id
$$;

-- Registra o botão tocado. "Recebi" também marca a entrega e tira a conversa da coluna Novo.
create or replace function public.wa_bot_pos_venda_resposta(p_job uuid, p_answer text)
returns void language plpgsql security definer set search_path = public as $$
declare p record;
begin
  select * into p from public.pos_venda_da_conversa(p_job);
  if p.order_id is null then return; end if;
  update public.reviews set answer = p_answer, answered_at = now() where order_id = p.order_id;
  if p_answer = 'recebido' then
    update public.orders set delivery_status = 'entregue' where id = p.order_id and delivery_status <> 'entregue';
    update public.wa_conversations set stage = 'concluido' where id = p.conversation_id and stage = 'novo';
  end if;
end $$;

revoke execute on function public.pos_venda_send(uuid), public.pos_venda_run(), public.pos_venda_da_conversa(uuid),
  public.pos_venda_enviar(uuid), public.wa_bot_pos_venda(uuid), public.wa_bot_pos_venda_resposta(uuid, text) from public, anon, authenticated;
grant execute on function public.pos_venda_enviar(uuid) to authenticated;
grant execute on function public.wa_bot_pos_venda(uuid), public.wa_bot_pos_venda_resposta(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Follow-up: igual à 0038, sem perguntar "ficou alguma dúvida?" a quem está respondendo o pós-venda
-- ---------------------------------------------------------------------
create or replace function public.wa_followup_run()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  s public.whatsapp_settings;
  v record;
  res record;
  r jsonb;
  v_text text; v_wamid text; v_error text;
  v_hour int := extract(hour from now() at time zone 'America/Sao_Paulo');
begin
  select * into s from public.whatsapp_settings where id = 1;
  if not s.bot_enabled or coalesce(s.access_token, '') = '' or coalesce(s.phone_number_id, '') = ''
     or v_hour < s.followup_start_hour or v_hour >= s.followup_end_hour then
    return null;
  end if;

  select c.id, c.wa_id, coalesce(cu.name, c.profile_name) as name, st.step,
         case when conversou.sim then coalesce(nullif(trim(st.message_active), ''), st.message) else st.message end as message into v
    from public.wa_conversations c
    left join public.customers cu on cu.id = c.customer_id
    -- última mensagem de verdade (sem contar follow-ups): é dela que contam os prazos
    cross join lateral (select * from public.wa_messages m where m.conversation_id = c.id and m.followup_step is null
                         order by m.created_at desc, m.id desc limit 1) ult
    cross join lateral (select m.body from public.wa_messages m where m.conversation_id = c.id and m.direction = 'in'
                         order by m.created_at desc, m.id desc limit 1) cli
    -- último follow-up deste silêncio
    left join lateral (select m.followup_step, m.created_at, m.status, p.minutes
                         from public.wa_messages m left join public.wa_followup_steps p on p.step = m.followup_step
                        where m.conversation_id = c.id and m.followup_step is not null and m.created_at > ult.created_at
                        order by m.created_at desc limit 1) fu on true
    -- próxima mensagem que já venceu
    cross join lateral (
      select e.step, e.message, e.message_active from public.wa_followup_steps e
       where e.enabled and e.step > coalesce(fu.followup_step, 0)
         and ult.created_at >= e.enabled_since
         and ult.created_at <= now() - make_interval(mins => e.minutes)
         and (fu.created_at is null or fu.created_at <= now() - make_interval(mins => greatest(e.minutes - fu.minutes, 15)))
         and (e.audience = 'todos' or (c.wa_id like '5531%'
              and (c.source = 'anuncio' or exists (select 1 from public.wa_messages m where m.conversation_id = c.id
                     and m.referral->>'source_type' = 'ad' and m.created_at >= coalesce(c.bot_since, '-infinity'::timestamptz)))))
         and not exists (select 1 from public.wa_messages m where m.conversation_id = c.id
                          and m.followup_step = e.step and m.created_at > now() - interval '24 hours')
       order by e.step limit 1) st
    -- já estava conversando: mandou mais de uma mensagem neste atendimento, sem contar o "Ver mais" do carrossel
    cross join lateral (select count(*) > 1 as sim from public.wa_messages m
       where m.conversation_id = c.id and m.direction = 'in' and m.type <> 'reaction'
         and coalesce(m.body, '') !~ '^Ver mais \d+/\d+$'
         and m.created_at >= greatest(coalesce(c.bot_since, '-infinity'::timestamptz), now() - interval '48 hours')) conversou
   where c.mode = 'robo' and not c.needs_human
     and c.stage not in ('concluido', 'perdido')
     and c.last_customer_at > now() - interval '23 hours 50 minutes'          -- janela de 24h do WhatsApp
     and c.last_customer_at > coalesce(c.bot_since, '-infinity'::timestamptz) -- atendimento atual
     and ult.author = 'robo' and ult.status is distinct from 'falhou'
     and fu.status is distinct from 'falhou'
     and not public.wa_is_goodbye(cli.body)
     and not exists (select 1 from public.wa_notifications n where n.wa_message_id = ult.wa_message_id)
     and not exists (select 1 from public.wa_notifications n where n.kind = 'pos_venda' and n.sent_at > now() - interval '7 days'
                      and public.phone_key(n.to_wa) = public.phone_key(c.wa_id))
     and not exists (select 1 from public.orders o
                      where o.created_at > now() - interval '7 days'
                        and (o.customer_id = c.customer_id
                             or o.id in (select b.order_id from public.wa_bot_orders b where b.conversation_id = c.id)))
   order by ult.created_at
   limit 1
   for update of c skip locked;
  if not found then return null; end if;

  v_text := public.wa_followup_text(v.message, v.name, now());
  begin
    select * into res from public.wa_http_post(
      'https://graph.facebook.com/v23.0/' || s.phone_number_id || '/messages', s.access_token,
      jsonb_build_object('messaging_product', 'whatsapp', 'recipient_type', 'individual', 'to', v.wa_id,
        'type', 'text', 'text', jsonb_build_object('body', v_text))::text);
    r := res.content::jsonb;
    v_wamid := r->'messages'->0->>'id';
    if v_wamid is null then
      v_error := coalesce(r->'error'->'error_data'->>'details', r->'error'->>'message', 'resposta ' || res.status);
    end if;
  exception when others then
    v_error := sqlerrm;
  end;

  -- Grava mesmo se falhou: não insiste com o cliente nem trava a fila
  insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status, error, followup_step)
  values (v.id, 'out', 'robo', v_wamid, v_text, case when v_error is null then 'enviada' else 'falhou' end, left(v_error, 300), v.step);
  if v_error is null then
    update public.wa_conversations set last_message_at = now(), last_preview = left('Robô: ' || v_text, 140) where id = v.id;
  else
    update public.whatsapp_settings set last_error = left('Follow-up: ' || v_error, 500) where id = 1;
  end if;
  return v.id;
end $$;
revoke execute on function public.wa_followup_run() from public, anon, authenticated;

-- Agendamento. Depois de aplicar, conferir: select jobname, active from cron.job;
do $$ begin
  perform cron.schedule('whatsapp-pos-venda', '* * * * *', 'select public.pos_venda_run()');
exception when others then
  raise warning 'pg_cron indisponível (ok em teste local): %', sqlerrm;
end $$;
