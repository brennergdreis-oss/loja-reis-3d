-- =====================================================================
-- Follow-up em três mensagens (Brenner, 27/12). Todos os prazos contam desde a última resposta do
-- robô que ficou sem retorno do cliente:
--   1. 1 hora: a mensagem que já existia (0034). Era só para DDD 31 de anúncio; agora vai para todos
--   2. 1h30 (30 minutos depois da primeira)
--   3. 5 horas: encerramento, loja à disposição
-- Prazo, público, texto e liga/desliga de cada uma ficam em wa_followup_steps (Gestor > Atendimento
-- > Configurar). As novas começam desligadas.
--
-- Se mais de uma estiver vencida (ex.: de manhã, na abertura do horário), sai uma de cada vez,
-- com o mesmo intervalo que existe entre os prazos. A mesma mensagem não se repete para o mesmo
-- cliente em 24h. As demais regras da 0034 continuam: não vai para conversa assumida ou encerrada,
-- quem fez pedido em 7 dias, quem se despediu, nem fora da janela de 24h do WhatsApp.
-- =====================================================================
create table public.wa_followup_steps (
  step int primary key check (step between 1 and 3),
  enabled boolean not null default false,
  minutes int not null check (minutes between 15 and 1200),
  audience text not null check (audience in ('anuncio_31', 'todos')),
  message text not null check (length(trim(message)) between 1 and 1000),
  enabled_since timestamptz,   -- quando foi ligada: silêncios que começaram antes disso não recebem
  updated_at timestamptz not null default now()
);
alter table public.wa_followup_steps enable row level security;
create policy wa_followup_steps_admin on public.wa_followup_steps for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.wa_followup_steps from anon, authenticated;
grant select, update on public.wa_followup_steps to authenticated;

-- A primeira mantém prazo e texto atuais e passa a ir para todos; conta só silêncios a partir de agora
insert into public.wa_followup_steps (step, enabled, minutes, audience, message, enabled_since)
  select 1, followup_enabled, followup_minutes, 'todos', followup_message, case when followup_enabled then now() end from public.whatsapp_settings where id = 1;
insert into public.wa_followup_steps (step, minutes, audience, message) values
  (2, 90, 'todos', 'Oi, {nome}! Conseguiu ver nossos produtos? Se quiser, me conta o que você procura que eu te ajudo a escolher. 😊'),
  (3, 300, 'todos', '{saudacao}, {nome}! Vou encerrar o nosso atendimento por agora, mas continuamos à disposição. Qualquer dúvida sobre os nossos produtos, é só mandar uma mensagem por aqui. 😊');

create or replace function public.wa_followup_steps_since()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.enabled and not old.enabled then new.enabled_since := now(); end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.wa_followup_steps_since() from public, anon, authenticated;
create trigger wa_followup_steps_since before update on public.wa_followup_steps
  for each row execute function public.wa_followup_steps_since();

-- Marca na conversa quais mensagens são follow-up (e qual)
alter table public.wa_messages add column followup_step int;
update public.wa_messages m set followup_step = 1
  from public.wa_conversations c
 where c.id = m.conversation_id and m.direction = 'out' and m.author = 'robo' and m.created_at = c.followup_at;

drop trigger whatsapp_settings_followup_since on public.whatsapp_settings;
drop function public.whatsapp_settings_followup_since();
alter table public.whatsapp_settings
  drop column followup_enabled, drop column followup_minutes, drop column followup_message, drop column followup_since;
alter table public.wa_conversations drop column followup_at;

-- Procura uma conversa parada e envia a próxima mensagem dela. Devolve o id da conversa tratada (ou null).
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

  select c.id, c.wa_id, coalesce(cu.name, c.profile_name) as name, st.step, st.message into v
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
      select e.step, e.message from public.wa_followup_steps e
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
