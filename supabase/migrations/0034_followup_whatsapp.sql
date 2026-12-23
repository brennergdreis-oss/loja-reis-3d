-- =====================================================================
-- Follow-up automático no WhatsApp (Brenner, 23/12): o robô respondeu e o cliente ficou
-- em silêncio (padrão 1 hora): sai UMA mensagem padrão convidando a continuar.
--
-- Só para clientes com DDD 31 que chegaram por anúncio pago (regra do Brenner, 23/12).
--
-- Quem dispara é o próprio banco (pg_cron, a cada minuto): funciona com o Gestor fechado.
-- Cada execução trata no máximo uma conversa, para não segurar outras linhas durante o envio.
--
-- Não envia quando: o Brenner assumiu a conversa; o atendimento foi encerrado ou perdido; já
-- mandou um follow-up a este cliente nas últimas 24h; já fez pedido nos últimos 7 dias; a última mensagem
-- é um aviso de pedido; o cliente se despediu ("obrigado", "depois eu vejo"); está fora do
-- horário configurado (fica para a abertura, se ainda couber na janela de 24h do WhatsApp).
-- Começa DESLIGADO: liga em Atendimento > Configurar.
-- =====================================================================

alter table public.whatsapp_settings
  add column followup_enabled boolean not null default false,
  add column followup_minutes int not null default 60 check (followup_minutes between 15 and 1200),
  add column followup_message text not null
    default '{nome}
{saudacao}, tudo bem?
Gostaria de olhar a caneca de qual clube?
Lembrando que nossa caneca é personalizada com o seu nome.
Não cobramos taxa de entrega em Belo Horizonte a partir de R$ 150.'
    check (length(trim(followup_message)) between 1 and 1000),
  add column followup_start_hour int not null default 8 check (followup_start_hour between 0 and 23),
  add column followup_end_hour int not null default 21 check (followup_end_hour between 1 and 24),
  add column followup_since timestamptz,   -- quando foi ligado: conversas paradas antes disso não recebem
  add constraint whatsapp_settings_followup_hours check (followup_start_hour < followup_end_hour);

alter table public.wa_conversations add column followup_at timestamptz;   -- último follow-up (tentado)

create or replace function public.whatsapp_settings_followup_since()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.followup_enabled and not old.followup_enabled then new.followup_since := now(); end if;
  return new;
end $$;
create trigger whatsapp_settings_followup_since before update of followup_enabled on public.whatsapp_settings
  for each row execute function public.whatsapp_settings_followup_since();

-- Cliente encerrou por conta própria: mensagem curta de despedida ou recusa
create or replace function public.wa_is_goodbye(p_text text)
returns boolean language sql immutable set search_path = public as $$
  select length(coalesce(p_text, '')) <= 60 and lower(coalesce(p_text, '')) ~
    '(obrigad|obg|valeu|vlw|tchau|até (mais|logo|breve)|n[ãa]o (quero|tenho interesse|precisa)|sem interesse|depois (eu )?(vejo|falo|volto|te chamo|chamo|retorno)|vou pensar|mais tarde)'
$$;

-- Texto pronto: {nome} = primeiro nome (some se não for conhecido), {saudacao} = Bom dia/Boa tarde/Boa noite em Brasília
create or replace function public.wa_followup_text(p_template text, p_name text, p_at timestamptz)
returns text language sql immutable set search_path = public as $$
  select btrim(case when n ~ '^[[:alpha:]]{2,}$' then replace(t, '{nome}', n)
                   else regexp_replace(t, ',?\s*\{nome\}', '', 'g') end, E' \n')
    from (select split_part(trim(coalesce(p_name, '')), ' ', 1) n,
                 replace(p_template, '{saudacao}', case when h between 5 and 11 then 'Bom dia'
                   when h between 12 and 17 then 'Boa tarde' else 'Boa noite' end) t
            from (select extract(hour from p_at at time zone 'America/Sao_Paulo')::int h) y) x
$$;

-- Envio de texto pela API da Meta. Separada para ser simulada nos testes.
create or replace function public.wa_http_post(p_url text, p_token text, p_body text, out status integer, out content text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
  select r.status, r.content into status, content
    from extensions.http((
      'POST', p_url,
      array[extensions.http_header('Authorization', 'Bearer ' || p_token)],
      'application/json', p_body)::extensions.http_request) r;
end $$;

-- Procura uma conversa parada e envia o follow-up. Devolve o id da conversa tratada (ou null).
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
  if not s.followup_enabled or not s.bot_enabled
     or coalesce(s.access_token, '') = '' or coalesce(s.phone_number_id, '') = ''
     or v_hour < s.followup_start_hour or v_hour >= s.followup_end_hour then
    return null;
  end if;

  select c.id, c.wa_id, coalesce(cu.name, c.profile_name) as name into v
    from public.wa_conversations c
    left join public.customers cu on cu.id = c.customer_id
    cross join lateral (select * from public.wa_messages m where m.conversation_id = c.id
                         order by m.created_at desc, m.id desc limit 1) ult
    cross join lateral (select m.body from public.wa_messages m where m.conversation_id = c.id and m.direction = 'in'
                         order by m.created_at desc, m.id desc limit 1) cli
   where c.mode = 'robo' and not c.needs_human
     and c.wa_id like '5531%'
     and (c.source = 'anuncio' or exists (select 1 from public.wa_messages m where m.conversation_id = c.id
            and m.referral->>'source_type' = 'ad' and m.created_at >= coalesce(c.bot_since, '-infinity'::timestamptz)))
     and c.stage not in ('concluido', 'perdido')
     and c.last_customer_at > now() - interval '23 hours 50 minutes'          -- janela de 24h do WhatsApp
     and c.last_customer_at > coalesce(c.bot_since, '-infinity'::timestamptz) -- atendimento atual
     and (c.followup_at is null or c.followup_at < now() - interval '24 hours')
     and ult.author = 'robo' and ult.status is distinct from 'falhou'
     and ult.created_at <= now() - make_interval(mins => s.followup_minutes)
     and ult.created_at >= coalesce(s.followup_since, now())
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

  v_text := public.wa_followup_text(s.followup_message, v.name, now());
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
    followup_at = now(),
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

revoke execute on function public.wa_http_post(text, text, text), public.wa_followup_run(),
  public.wa_is_goodbye(text), public.wa_followup_text(text, text, timestamptz), public.whatsapp_settings_followup_since()
  from public, anon, authenticated;

-- Agendamento. Depois de aplicar, conferir: select jobname, active from cron.job;
do $$ begin
  create extension if not exists pg_cron with schema pg_catalog;
  perform cron.schedule('whatsapp-followup', '* * * * *', 'select public.wa_followup_run()');
  perform cron.schedule('limpar-historico-cron', '15 6 * * *',
    $c$delete from cron.job_run_details where end_time < now() - interval '3 days'$c$);
exception when others then
  raise warning 'pg_cron indisponível (ok em teste local): %', sqlerrm;
end $$;
