-- =====================================================================
-- Encerrar sozinho quem não respondeu aos follow-ups (Brenner, 28/12): todo dia às 8h (Brasília),
-- a conversa em que o cliente recebeu a última mensagem de follow-up, não respondeu e já passou das
-- 24h do WhatsApp vai para a etapa "Perdido" e o atendimento é encerrado. Nada é enviado ao cliente.
-- Se ele voltar a escrever, wa_ingest() reabre a conversa como "Novo" e o robô atende.
--
-- Não mexe em: conversa assumida ou esperando o Brenner; já concluída ou perdida; follow-up que
-- falhou; conversa com qualquer mensagem depois do follow-up; cliente com pedido nos últimos 7 dias
-- ou com pedido ainda não pago.
-- =====================================================================
create or replace function public.wa_close_silent_run()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.wa_conversations c set
    stage = 'perdido', unread = 0, bot_since = now(),
    notes = concat_ws(E'\n', c.notes, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI')
      || ' encerrado automaticamente: não respondeu aos follow-ups.')
  where c.mode = 'robo' and not c.needs_human
    and c.stage not in ('concluido', 'perdido')
    and c.last_customer_at <= now() - interval '24 hours'
    -- a última mensagem da conversa é o último follow-up ligado (hoje, o terceiro)
    and exists (
      select 1 from (select m.followup_step, m.status from public.wa_messages m where m.conversation_id = c.id
                      order by m.created_at desc, m.id desc limit 1) ult
       where ult.followup_step >= (select max(e.step) from public.wa_followup_steps e where e.enabled)
         and ult.status is distinct from 'falhou')
    and not exists (select 1 from public.orders o
                     where (o.created_at > now() - interval '7 days' or o.status <> 'pago')
                       and (o.customer_id = c.customer_id
                            or o.id in (select b.order_id from public.wa_bot_orders b where b.conversation_id = c.id)));
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.wa_close_silent_run() from public, anon, authenticated;

-- 11h UTC = 8h em Brasília. Depois de aplicar, conferir: select jobname, schedule, active from cron.job;
do $$ begin
  perform cron.schedule('whatsapp-encerrar-sem-resposta', '0 11 * * *', 'select public.wa_close_silent_run()');
exception when others then
  raise warning 'pg_cron indisponível (ok em teste local): %', sqlerrm;
end $$;
