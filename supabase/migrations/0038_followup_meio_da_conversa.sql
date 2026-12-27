-- =====================================================================
-- Follow-up com texto próprio para quem parou no MEIO da conversa (Brenner, 27/12): quem já estava
-- escolhendo ou comprando não recebe "Qual produto você procura?", e sim uma pergunta se ficou
-- alguma dúvida. Vale quando o cliente mandou mais de uma mensagem no atendimento.
-- Texto em branco = usa o texto geral daquela mensagem (caso da segunda e do encerramento).
-- =====================================================================
alter table public.wa_followup_steps add column message_active text check (length(message_active) <= 1000);
update public.wa_followup_steps set message_active =
  'Oi, {nome}! Ficou alguma dúvida ou tem algo em que eu possa ajudar? Se quiser continuar o seu pedido, é só me responder por aqui. 😊' where step = 1;

-- Primeira palavra só de letras: "⚽ Wesley ⚽" -> Wesley; "vagnerjds40" fica sem nome
create or replace function public.wa_followup_text(p_template text, p_name text, p_at timestamptz)
returns text language sql immutable set search_path = public as $$
  select btrim(case when n is not null then replace(t, '{nome}', n)
                   else regexp_replace(t, ',?\s*\{nome\}', '', 'g') end, E' \n')
    from (select substring(coalesce(p_name, '') from '(?:^|\s)([[:alpha:]]{2,})(?:\s|$)') n,
                 replace(p_template, '{saudacao}', case when h between 5 and 11 then 'Bom dia'
                   when h between 12 and 17 then 'Boa tarde' else 'Boa noite' end) t
            from (select extract(hour from p_at at time zone 'America/Sao_Paulo')::int h) y) x
$$;

-- Igual à 0037, escolhendo o texto. Procura uma conversa parada e envia a próxima mensagem dela. Devolve o id da conversa tratada (ou null).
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
