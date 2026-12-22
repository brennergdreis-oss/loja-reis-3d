-- =====================================================================
-- Robô sabe de qual anúncio o cliente veio (Brenner, 22/12, campanha das canecas).
-- Em anúncio de clique para WhatsApp a Meta manda, junto da mensagem, o objeto "referral"
-- (título, texto e ID do anúncio). Antes só o título ia para a origem da conversa; agora o
-- referral fica guardado na mensagem e vai para o robô, que mostra o produto do anúncio.
-- =====================================================================
alter table public.wa_messages add column if not exists referral jsonb;

-- Resposta de formulário do WhatsApp (nfm_reply) em texto: "[formulário] campo: valor; ..."
create or replace function public.wa_form_text(p_reply jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare v_out text;
begin
  if p_reply is null then return null; end if;
  begin
    select string_agg(key || ': ' || value, '; ') into v_out
      from jsonb_each_text((p_reply->>'response_json')::jsonb) where key <> 'flow_token' and coalesce(value, '') <> '';
  exception when others then v_out := null;
  end;
  return trim('[formulário] ' || coalesce(v_out, ''));
end $$;
revoke execute on function public.wa_form_text(jsonb) from public, anon;
grant execute on function public.wa_form_text(jsonb) to authenticated;

-- Igual à 0005, guardando o referral na mensagem e lendo a resposta de formulário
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
        when 'interactive' then coalesce(m->'interactive'->'button_reply'->>'title', m->'interactive'->'list_reply'->>'title',
          public.wa_form_text(m->'interactive'->'nfm_reply'))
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

      insert into public.wa_messages (conversation_id, direction, author, wa_message_id, type, body, referral, created_at)
      values (v_conv.id, 'in', 'cliente', m->>'id', v_type, v_text, nullif(m->'referral', 'null'::jsonb),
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

-- Igual à 0024, mais 'anuncio'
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
        'escolha', case when cardinality(p.option_values) > 0 then jsonb_build_object('o_cliente_escolhe', p.option_label, 'opcoes', to_jsonb(p.option_values)) end) order by c.sort_order, p.name)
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
