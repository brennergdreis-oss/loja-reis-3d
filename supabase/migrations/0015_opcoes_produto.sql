-- Escolha do cliente no produto (ex.: Caneca personalizada de clubes: "Clube" = Cruzeiro, Atlético...)
-- Um produto só, com uma lista de opções; o cliente escolhe na página do produto e a opção vai na mensagem do pedido.
alter table public.products
  add column if not exists option_label text,
  add column if not exists option_values text[] not null default '{}';

alter table public.products drop constraint if exists products_option_chk;
alter table public.products add constraint products_option_chk check (
  (cardinality(option_values) = 0 and option_label is null)
  or (cardinality(option_values) > 0 and option_label is not null and length(trim(option_label)) > 0)
);

-- O atendente do WhatsApp passa a saber as opções de cada produto (ex.: quais clubes tem a caneca)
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
        'categoria', c.name, 'link', 'https://reis3d.com.br/produto/' || p.slug, 'descricao', p.description,
        'escolha', case when cardinality(p.option_values) > 0 then jsonb_build_object('o_cliente_escolhe', p.option_label, 'opcoes', to_jsonb(p.option_values)) end) order by c.sort_order, p.name)
      from public.products p left join public.categories c on c.id = p.category_id where p.published), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('author', author, 'body', body, 'at', created_at) order by created_at)
      from (select * from public.wa_messages where conversation_id = v.id order by created_at desc limit 40) h), '[]'::jsonb)
  );
end $$;
