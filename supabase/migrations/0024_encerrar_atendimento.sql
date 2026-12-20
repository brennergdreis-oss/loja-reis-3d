-- Botão "Encerrar atendimento" (Brenner, 20/12): fecha a conversa e devolve ao robô.
-- A próxima mensagem do cliente começa um atendimento novo: o robô só lê as mensagens
-- depois do encerramento (bot_since), então não mistura com o pedido anterior.
-- (Quando o cliente manda mensagem, wa_ingest já tira a etapa de "Concluído" para "Novo".)
alter table public.wa_conversations add column if not exists bot_since timestamptz;

create or replace function public.wa_close_conversation(p_conv uuid)
returns void language plpgsql security invoker set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  update public.wa_conversations set
    mode = 'robo', needs_human = false, unread = 0, bot_since = now(),
    stage = case when stage = 'perdido' then stage else 'concluido' end,
    notes = concat_ws(E'\n', notes, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' atendimento encerrado; próxima mensagem vai para o robô.')
  where id = p_conv;
  if not found then raise exception 'Conversa não encontrada.'; end if;
end $$;
revoke execute on function public.wa_close_conversation(uuid) from public, anon;
grant execute on function public.wa_close_conversation(uuid) to authenticated;

-- O robô lê só o atendimento atual (mensagens depois do último encerramento)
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
    'history', coalesce((select jsonb_agg(jsonb_build_object('author', author, 'body', body, 'at', created_at) order by created_at)
      from (select * from public.wa_messages where conversation_id = v.id
              and created_at >= coalesce(v.bot_since, '-infinity'::timestamptz) order by created_at desc limit 40) h), '[]'::jsonb)
  );
end $$;
