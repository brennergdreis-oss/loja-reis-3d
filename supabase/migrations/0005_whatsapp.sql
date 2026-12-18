-- =====================================================================
-- Atendimento por WhatsApp (WhatsApp Business Cloud API + robô Claude)
--
-- O webhook da Meta chega numa Pages Function sem login. Ela não guarda
-- segredos: repassa o corpo bruto e a assinatura para wa_ingest(), que
-- confere a assinatura HMAC com o "app secret" guardado aqui. Para cada
-- mensagem nova que o robô deve responder, wa_ingest() cria um "job" de
-- uso único (10 min) que libera os dados do robô (wa_bot_context) e o
-- registro da resposta (wa_bot_reply).
-- =====================================================================

create table public.whatsapp_settings (
  id smallint primary key default 1 check (id = 1),
  access_token text,            -- token permanente (usuário do sistema) da Meta
  phone_number_id text,         -- ID do número na API
  waba_id text,                 -- ID da conta do WhatsApp Business
  app_id text,                  -- ID do app "Loja Reis 3D" na Meta
  app_secret text,              -- chave secreta do app (confere a assinatura do webhook)
  verify_token text not null default encode(gen_random_bytes(16), 'hex'),
  register_pin text,            -- PIN de 6 dígitos da verificação em duas etapas
  display_phone text,
  verified_name text,
  anthropic_api_key text,
  ai_model text not null default 'claude-haiku-5-5',
  bot_enabled boolean not null default true,
  bot_instructions text,        -- regras extras da loja para o robô (prazos, entrega, pagamento...)
  handoff_message text not null default 'Vou chamar o Brenner para continuar seu atendimento. Ele já te responde por aqui! 😊',
  last_webhook_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.whatsapp_settings (id) values (1);
alter table public.whatsapp_settings enable row level security;
create policy whatsapp_settings_admin on public.whatsapp_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create trigger whatsapp_settings_touch before update on public.whatsapp_settings
  for each row execute function public.touch_updated_at();

create table public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  wa_id text not null unique check (wa_id ~ '^[0-9]{8,15}$'),
  profile_name text,
  customer_id uuid references public.customers(id) on delete set null,
  stage text not null default 'novo'
    check (stage in ('novo','em_atendimento','orcamento','aguardando_pagamento','concluido','perdido')),
  source text not null default 'direto'
    check (source in ('anuncio','instagram','facebook','site','indicacao','direto','outro')),
  source_detail text,
  mode text not null default 'robo' check (mode in ('robo','humano')),
  needs_human boolean not null default false,
  unread int not null default 0 check (unread >= 0),
  last_message_at timestamptz not null default now(),
  last_customer_at timestamptz,          -- abre a janela de 24h para responder grátis
  last_preview text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index wa_conversations_last_idx on public.wa_conversations (last_message_at desc);
alter table public.wa_conversations enable row level security;
create policy wa_conversations_admin on public.wa_conversations for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create trigger wa_conversations_touch before update on public.wa_conversations
  for each row execute function public.touch_updated_at();

create table public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  author text not null check (author in ('cliente','robo','humano')),
  wa_message_id text unique,
  type text not null default 'text',
  body text,
  status text,                -- enviada / entregue / lida / falhou (mensagens da loja)
  error text,
  created_at timestamptz not null default now()
);
create index wa_messages_conv_idx on public.wa_messages (conversation_id, created_at);
alter table public.wa_messages enable row level security;
create policy wa_messages_admin on public.wa_messages for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create table public.wa_bot_jobs (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  message_id uuid not null references public.wa_messages(id) on delete cascade,
  used boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.wa_bot_jobs enable row level security;   -- sem políticas: só as funções abaixo usam

-- ---------------------------------------------------------------------
-- Origem do cliente a partir da primeira mensagem
-- ---------------------------------------------------------------------
create or replace function public.wa_guess_source(p_text text, p_referral jsonb, out source text, out detail text)
language plpgsql immutable set search_path = public as $$
declare t text := lower(coalesce(p_text, ''));
begin
  if p_referral is not null then
    source := case when p_referral->>'source_type' = 'ad' then 'anuncio'
                   when coalesce(p_referral->>'source_url','') ilike '%instagram%' then 'instagram'
                   when coalesce(p_referral->>'source_url','') ilike '%facebook%' or coalesce(p_referral->>'source_url','') ilike '%fb.%' then 'facebook'
                   else 'anuncio' end;
    detail := nullif(concat_ws(' · ', nullif(p_referral->>'headline',''), nullif(p_referral->>'source_url','')), '');
  elsif t like '%pelo site%' or t like '%reis3d.com.br%' or t like '%loja-reis-3d.pages.dev%' or t like '%vim pela loja%' then source := 'site'; detail := left(p_text, 200);
  elsif t like '%pelo instagram%' or t like '%no instagram%' then source := 'instagram';
  elsif t like '%pelo facebook%' or t like '%no facebook%' then source := 'facebook';
  elsif t like '%indica%' then source := 'indicacao';
  else source := 'direto';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Webhook: verificação (GET) e recebimento (POST)
-- ---------------------------------------------------------------------
create or replace function public.wa_webhook_verify(p_token text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_token, '') <> '' and p_token = (select verify_token from public.whatsapp_settings where id = 1)
$$;

create or replace function public.wa_ingest(p_body text, p_signature text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  s public.whatsapp_settings;
  payload jsonb;
  ch jsonb; m jsonb; st jsonb; c jsonb;
  v_wa text; v_name text; v_text text; v_type text; v_src record;
  v_conv public.wa_conversations; v_msg_id uuid; v_job uuid;
  jobs jsonb := '[]'::jsonb;
  v_new int := 0;
begin
  select * into s from public.whatsapp_settings where id = 1;
  if s.app_secret is null or s.app_secret = '' then
    raise exception 'whatsapp_nao_configurado' using errcode = '28000';
  end if;
  if coalesce(p_signature, '') <> 'sha256=' || encode(hmac(convert_to(p_body, 'UTF8'), convert_to(s.app_secret, 'UTF8'), 'sha256'), 'hex') then
    raise exception 'assinatura_invalida' using errcode = '28000';
  end if;
  payload := p_body::jsonb;
  update public.whatsapp_settings set last_webhook_at = now() where id = 1;

  for ch in select jsonb_array_elements(e->'changes') from jsonb_array_elements(coalesce(payload->'entry','[]'::jsonb)) e loop
    if ch->>'field' <> 'messages' then continue; end if;

    -- Mensagens recebidas
    for m in select jsonb_array_elements(coalesce(ch->'value'->'messages','[]'::jsonb)) loop
      v_wa := m->>'from';
      if v_wa is null or v_wa !~ '^[0-9]{8,15}$' then continue; end if;
      select c2->'profile'->>'name' into v_name
        from jsonb_array_elements(coalesce(ch->'value'->'contacts','[]'::jsonb)) c2 where c2->>'wa_id' = v_wa limit 1;
      v_type := coalesce(m->>'type', 'text');
      v_text := case v_type
        when 'text' then m->'text'->>'body'
        when 'button' then m->'button'->>'text'
        when 'interactive' then coalesce(m->'interactive'->'button_reply'->>'title', m->'interactive'->'list_reply'->>'title')
        when 'image' then coalesce('[foto] ' || (m->'image'->>'caption'), '[foto]')
        when 'video' then coalesce('[vídeo] ' || (m->'video'->>'caption'), '[vídeo]')
        when 'document' then '[documento] ' || coalesce(m->'document'->>'filename', '')
        when 'audio' then '[áudio]'
        when 'sticker' then '[figurinha]'
        when 'location' then '[localização] ' || coalesce(m->'location'->>'name', '') || ' ' || coalesce(m->'location'->>'address', '')
        when 'reaction' then '[reação] ' || coalesce(m->'reaction'->>'emoji', '')
        else '[' || v_type || ']' end;

      select * into v_conv from public.wa_conversations where wa_id = v_wa;
      if not found then
        select * into v_src from public.wa_guess_source(v_text, m->'referral');
        insert into public.wa_conversations (wa_id, profile_name, source, source_detail, customer_id)
        values (v_wa, v_name, v_src.source, v_src.detail,
          (select id from public.customers
            where right(regexp_replace(coalesce(whatsapp, phone, ''), '\D', '', 'g'), 8) = right(v_wa, 8)
            order by created_at limit 1))
        returning * into v_conv;
      elsif m->'referral' is not null and v_conv.source = 'direto' then
        select * into v_src from public.wa_guess_source(v_text, m->'referral');
        update public.wa_conversations set source = v_src.source, source_detail = v_src.detail where id = v_conv.id;
      end if;

      insert into public.wa_messages (conversation_id, direction, author, wa_message_id, type, body, created_at)
      values (v_conv.id, 'in', 'cliente', m->>'id', v_type, v_text,
              coalesce(to_timestamp((m->>'timestamp')::bigint), now()))
      on conflict (wa_message_id) do nothing
      returning id into v_msg_id;
      if v_msg_id is null then continue; end if;   -- reenvio da Meta: já registrada
      v_new := v_new + 1;

      update public.wa_conversations set
        profile_name = coalesce(v_name, profile_name),
        unread = unread + 1,
        last_message_at = now(), last_customer_at = now(),
        last_preview = left(v_text, 140),
        stage = case when stage in ('concluido','perdido') then 'novo' else stage end
      where id = v_conv.id returning * into v_conv;

      if s.bot_enabled and v_conv.mode = 'robo' and v_type <> 'reaction'
         and coalesce(s.access_token,'') <> '' and coalesce(s.anthropic_api_key,'') <> '' then
        insert into public.wa_bot_jobs (conversation_id, message_id) values (v_conv.id, v_msg_id) returning id into v_job;
        jobs := jobs || jsonb_build_object('job', v_job);
      end if;
      v_msg_id := null;
    end loop;

    -- Status das mensagens enviadas pela loja
    for st in select jsonb_array_elements(coalesce(ch->'value'->'statuses','[]'::jsonb)) loop
      update public.wa_messages set
        status = case st->>'status' when 'sent' then 'enviada' when 'delivered' then 'entregue'
                   when 'read' then 'lida' when 'failed' then 'falhou' else status end,
        error = coalesce(st->'errors'->0->>'title', st->'errors'->0->>'message', error)
      where wa_message_id = st->>'id'
        and not (status = 'lida' and st->>'status' in ('sent','delivered'))
        and not (status = 'entregue' and st->>'status' = 'sent');
    end loop;
  end loop;

  delete from public.wa_bot_jobs where created_at < now() - interval '1 day';
  return jsonb_build_object('ok', true, 'new_messages', v_new, 'jobs', jobs);
end $$;

-- ---------------------------------------------------------------------
-- Robô: dados para responder e registro da resposta
-- ---------------------------------------------------------------------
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
    'pix', (select to_jsonb(t) from (select pix_holder, pix_bank from public.business_settings where id = 1) t),
    'catalog', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', p.name, 'preco', p.price, 'disponivel', p.available,
        'categoria', c.name, 'link', 'https://reis3d.com.br/produto/' || p.slug, 'descricao', p.description) order by c.sort_order, p.name)
      from public.products p left join public.categories c on c.id = p.category_id where p.published), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('author', author, 'body', body, 'at', created_at) order by created_at)
      from (select * from public.wa_messages where conversation_id = v.id order by created_at desc limit 40) h), '[]'::jsonb)
  );
end $$;

create or replace function public.wa_bot_reply(p_job uuid, p_text text, p_wa_message_id text, p_handoff boolean, p_reason text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare j public.wa_bot_jobs;
begin
  update public.wa_bot_jobs set used = true
   where id = p_job and not used and created_at > now() - interval '10 minutes' returning * into j;
  if not found then raise exception 'job_invalido' using errcode = '28000'; end if;
  if coalesce(p_text, '') <> '' then
    insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status, error)
    values (j.conversation_id, 'out', 'robo', p_wa_message_id, p_text,
            case when p_error is null then 'enviada' else 'falhou' end, p_error);
  end if;
  update public.wa_conversations set
    last_message_at = case when coalesce(p_text,'') <> '' then now() else last_message_at end,
    last_preview = case when coalesce(p_text,'') <> '' then left('Robô: ' || p_text, 140) else last_preview end,
    needs_human = needs_human or coalesce(p_handoff, false) or p_error is not null,
    mode = case when coalesce(p_handoff, false) then 'humano' else mode end,
    stage = case when coalesce(p_handoff, false) and stage = 'novo' then 'em_atendimento' else stage end,
    notes = case when coalesce(p_handoff, false) and coalesce(p_reason,'') <> ''
              then concat_ws(E'\n', notes, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' robô: ' || p_reason)
              else notes end
  where id = j.conversation_id;
  if p_error is not null then
    update public.whatsapp_settings set last_error = left(p_error, 500) where id = 1;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke all on public.whatsapp_settings, public.wa_conversations, public.wa_messages, public.wa_bot_jobs from anon;
revoke all on public.wa_bot_jobs from authenticated;
grant select, insert, update, delete on public.whatsapp_settings, public.wa_conversations, public.wa_messages to authenticated;
revoke execute on function public.wa_webhook_verify(text), public.wa_ingest(text, text), public.wa_bot_context(uuid),
  public.wa_bot_reply(uuid, text, text, boolean, text, text), public.wa_guess_source(text, jsonb) from public;
grant execute on function public.wa_webhook_verify(text), public.wa_ingest(text, text), public.wa_bot_context(uuid),
  public.wa_bot_reply(uuid, text, text, boolean, text, text) to anon, authenticated;
grant execute on function public.wa_guess_source(text, jsonb) to authenticated;
