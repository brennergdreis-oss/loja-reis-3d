-- =====================================================================
-- Segunda mensagem de follow-up no WhatsApp (Brenner, 27/12): o cliente não respondeu nem a de
-- 1 hora (0034). Sai uma vez, contada a partir da primeira, com as mesmas regras de quem recebe
-- e o mesmo horário. Prazo, texto e liga/desliga próprios em Atendimento > Configurar.
-- Começa DESLIGADA e sem texto. Continua valendo o limite de 24h da última mensagem do cliente.
-- =====================================================================
alter table public.whatsapp_settings
  add column followup2_enabled boolean not null default false,
  add column followup2_minutes int not null default 180 check (followup2_minutes between 15 and 1200),
  add column followup2_message text check (length(followup2_message) <= 1000),
  add column followup2_since timestamptz,
  add constraint whatsapp_settings_followup2_text check (not followup2_enabled or coalesce(trim(followup2_message), '') <> '');
alter table public.wa_conversations add column followup2_at timestamptz;

create or replace function public.whatsapp_settings_followup_since()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.followup_enabled and not old.followup_enabled then new.followup_since := now(); end if;
  if new.followup2_enabled and not old.followup2_enabled then new.followup2_since := now(); end if;
  return new;
end $$;
drop trigger whatsapp_settings_followup_since on public.whatsapp_settings;
create trigger whatsapp_settings_followup_since before update of followup_enabled, followup2_enabled on public.whatsapp_settings
  for each row execute function public.whatsapp_settings_followup_since();

-- Igual à 0034, mais a segunda mensagem. Procura uma conversa parada e envia o follow-up. Devolve o id da conversa tratada (ou null).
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
  if not (s.followup_enabled or s.followup2_enabled) or not s.bot_enabled
     or coalesce(s.access_token, '') = '' or coalesce(s.phone_number_id, '') = ''
     or v_hour < s.followup_start_hour or v_hour >= s.followup_end_hour then
    return null;
  end if;

  select c.id, c.wa_id, coalesce(cu.name, c.profile_name) as name, p.segunda into v
    from public.wa_conversations c
    left join public.customers cu on cu.id = c.customer_id
    cross join lateral (select * from public.wa_messages m where m.conversation_id = c.id
                         order by m.created_at desc, m.id desc limit 1) ult
    cross join lateral (select m.body from public.wa_messages m where m.conversation_id = c.id and m.direction = 'in'
                         order by m.created_at desc, m.id desc limit 1) cli
    -- o primeiro follow-up grava a mensagem e followup_at no mesmo instante: se a última mensagem é ele, é a vez do segundo
    cross join lateral (select ult.created_at = c.followup_at as segunda) p
   where c.mode = 'robo' and not c.needs_human
     and c.wa_id like '5531%'
     and (c.source = 'anuncio' or exists (select 1 from public.wa_messages m where m.conversation_id = c.id
            and m.referral->>'source_type' = 'ad' and m.created_at >= coalesce(c.bot_since, '-infinity'::timestamptz)))
     and c.stage not in ('concluido', 'perdido')
     and c.last_customer_at > now() - interval '23 hours 50 minutes'          -- janela de 24h do WhatsApp
     and c.last_customer_at > coalesce(c.bot_since, '-infinity'::timestamptz) -- atendimento atual
     and ult.author = 'robo' and ult.status is distinct from 'falhou'
     and case when coalesce(p.segunda, false) then
           s.followup2_enabled and coalesce(trim(s.followup2_message), '') <> ''
           and ult.created_at <= now() - make_interval(mins => s.followup2_minutes)
           and ult.created_at >= coalesce(s.followup2_since, now())
         else
           s.followup_enabled
           and (c.followup_at is null or c.followup_at < now() - interval '24 hours')
           and ult.created_at <= now() - make_interval(mins => s.followup_minutes)
           and ult.created_at >= coalesce(s.followup_since, now())
         end
     and not public.wa_is_goodbye(cli.body)
     and not exists (select 1 from public.wa_notifications n where n.wa_message_id = ult.wa_message_id)
     and not exists (select 1 from public.orders o
                      where o.created_at > now() - interval '7 days'
                        and (o.customer_id = c.customer_id
                             or o.id in (select b.order_id from public.wa_bot_orders b where b.conversation_id = c.id)))
   order by ult.created_at
   limit 1
   for update of c skip locked;
  if not found then return null; end if;

  v_text := public.wa_followup_text(case when v.segunda then s.followup2_message else s.followup_message end, v.name, now());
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

  -- Marca mesmo se falhou: não insiste com o cliente nem trava a fila
  update public.wa_conversations set
    followup_at = case when v.segunda then followup_at else now() end,
    followup2_at = case when v.segunda then now() else followup2_at end,
    last_message_at = case when v_error is null then now() else last_message_at end,
    last_preview = case when v_error is null then left('Robô: ' || v_text, 140) else last_preview end
  where id = v.id;
  insert into public.wa_messages (conversation_id, direction, author, wa_message_id, body, status, error)
  values (v.id, 'out', 'robo', v_wamid, v_text, case when v_error is null then 'enviada' else 'falhou' end, left(v_error, 300));
  if v_error is not null then
    update public.whatsapp_settings set last_error = left('Follow-up: ' || v_error, 500) where id = 1;
  end if;
  return v.id;
end $$;
revoke execute on function public.wa_followup_run() from public, anon, authenticated;
