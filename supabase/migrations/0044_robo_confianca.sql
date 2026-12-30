-- =====================================================================
-- Abordagem do robô com mais confiança (Brenner, 30/12). Das 72 conversas de 22 a 29/12, a maioria
-- parou antes de escolher o time ou quando o robô pediu nome e quantidade juntos; outras pararam na
-- hora de pagar ("que garantia eu tenho?").
--   1. products.real_photos: fotos de peças prontas, que o robô manda quando o cliente escolhe a opção
--   2. mensagens de retomada: pedem o time e o CEP e respondem à dúvida de segurança
--   3. perfis como "Deus é fiel" ou "Loja X" não viram nome ("Oi, Deus!")
-- =====================================================================
alter table public.products add column real_photos jsonb not null default '[]'::jsonb
  constraint products_real_photos_chk check (jsonb_typeof(real_photos) = 'array');

create or replace function public.wa_followup_text(p_template text, p_name text, p_at timestamptz)
returns text language sql immutable set search_path = public as $$
  select btrim(case when n is not null then replace(t, '{nome}', n)
                   else regexp_replace(t, ',?\s*\{nome\}', '', 'g') end, E' \n')
    from (select case when lower(w) in ('deus', 'jesus', 'cristo', 'senhor', 'jeova', 'jeová', 'fé', 'fe', 'só', 'so', 'eu', 'sou', 'meu', 'minha',
                        'amor', 'família', 'familia', 'loja', 'empresa', 'cliente', 'tudo', 'gratidão', 'gratidao') then null else w end n,
                 replace(p_template, '{saudacao}', case when h between 5 and 11 then 'Bom dia'
                   when h between 12 and 17 then 'Boa tarde' else 'Boa noite' end) t
            from (select extract(hour from p_at at time zone 'America/Sao_Paulo')::int h,
                         substring(coalesce(p_name, '') from '(?:^|\s)([[:alpha:]]{2,})(?:\s|$)') w) y) x
$$;

-- Só troca os textos que ainda são os de 27/12: o que o Brenner mudou no Gestor fica como está
update public.wa_followup_steps set message =
  E'{saudacao}, {nome}! Me conta qual é o seu time que eu te mando a foto da caneca. O seu nome vai nela sem custo a mais. 😊\nSe procura outra peça, é só me dizer qual.'
 where step = 1 and (message like '%Qual produto você procura?%' or message like '%Gostaria de olhar a caneca de qual clube%');
update public.wa_followup_steps set message_active =
  E'Oi, {nome}! Ficou alguma dúvida? O pagamento é pelo Mercado Pago, e se a peça chegar com defeito ou diferente do pedido, fazemos outra ou devolvemos o valor.\nMe passa o seu CEP que eu já te digo quanto fica com a entrega. 😊'
 where step = 1 and message_active like 'Oi, {nome}! Ficou alguma dúvida ou tem algo em que eu possa ajudar?%';
update public.wa_followup_steps set message =
  E'Oi, {nome}! Se quiser conhecer melhor a loja, as peças que fazemos estão no nosso Instagram: https://www.instagram.com/reis.impressao3d\nPosso te ajudar a escolher a sua? 😊'
 where step = 2 and message like 'Oi, {nome}! Conseguiu ver nossos produtos?%';
update public.wa_followup_steps set message_active =
  E'Oi, {nome}! Se quiser conhecer melhor a loja, as peças que fazemos estão no nosso Instagram: https://www.instagram.com/reis.impressao3d\nQuer continuar de onde paramos? 😊'
 where step = 2 and (message_active is null or message_active like 'Oi, {nome}! Ainda estou por aqui.%');
