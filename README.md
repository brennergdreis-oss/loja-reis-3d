# Loja Reis 3D

Plataforma da **Reis Impressão 3D**: loja virtual pública + **Gestor** (painel administrativo) usando o mesmo banco de dados.

- Frontend: React + TypeScript (Vite), hospedado no Cloudflare Pages (reis3d.com.br).
- Banco, login e fotos: Supabase (PostgreSQL + Auth + Storage).
- Regras financeiras (totais, saldos, pagamentos, fluxo de caixa) ficam **no banco**, com gatilhos e testes.

## Rotas

| Rota | O que é |
| --- | --- |
| `/` | Catálogo com busca e categorias |
| `/produto/:slug` | Página do produto (WhatsApp e compartilhar) |
| `/gestor/login` | Login do administrador |
| `/gestor/...` | Painel (produtos, categorias, configurações) |

## Atendimento por WhatsApp

Menu **Atendimento** no Gestor: Kanban de clientes por etapa, origem de cada cliente, conversas em tempo quase real e botão para assumir a conversa do robô.

- Webhook da Meta: `/api/whatsapp/webhook` (Pages Function). A assinatura `X-Hub-Signature-256` é conferida **no banco** (`wa_ingest`), com o *app secret* salvo em `whatsapp_settings`; o Cloudflare não guarda segredos.
- Robô: `functions/_lib/bot.ts` chama a API do Claude (modelo configurável, padrão Claude Haiku 5.5) com o catálogo e as informações da loja, e passa para humano quando o cliente quer fechar, pede algo personalizado ou pergunta algo fora das informações cadastradas.
- Cliente que vem de anúncio de clique para WhatsApp: a Meta manda o título e o texto do anúncio na mensagem (`referral`), o banco guarda em `wa_messages.referral` e o robô mostra o produto do anúncio (fotos das opções ou cartões da categoria) no lugar do menu geral. A ligação é pelas palavras do anúncio e do nome do produto (`findAdTarget`), sem cadastro. Links `wa.me` não trazem esses dados. Migração `0031_anuncio_no_robo.sql`, teste `supabase/tests/99n_anuncio_no_robo.sql`.
- Retomar cliente sem resposta (follow-up): `wa_followup_run()` roda a cada minuto pelo **pg_cron** do Supabase (não depende do Gestor aberto) e manda até três mensagens quando o cliente fica em silêncio depois da resposta do robô (`wa_followup_steps`: primeira, segunda e encerramento, cada uma com prazo, público, texto e liga/desliga). O público "DDD 31 de anúncio" usa a origem `anuncio` ou o `referral` de anúncio na mensagem. Tudo em Atendimento > Configurar. Migrações `0034_followup_whatsapp.sql`, `0037_etapas_followup.sql` e `0038_followup_meio_da_conversa.sql` (texto próprio para quem já tinha mandado mais de uma mensagem), testes `99q`, `99t` e `99u`. Conferir o agendamento: `select jobname, active from cron.job`.
- Encerrar quem não respondeu: `wa_close_silent_run()` roda todo dia às 8h de Brasília (pg_cron, job `whatsapp-encerrar-sem-resposta`) e passa para Perdido, com atendimento encerrado, a conversa cuja última mensagem é o último follow-up ligado e que já passou das 24h. Não mexe em conversa assumida, nem em quem tem pedido recente ou não pago. Migração `0041_encerrar_sem_resposta.sql`, teste `99x`.
- Motoboy: Belo Horizonte inteira grátis a partir de R$ 150 (abaixo, a combinar); Contagem, Betim e cidades próximas (CEP 32000-000 a 34999-999) sempre a combinar. Migrações `0030` e `0035_motoboy_cidades_proximas.sql`.
- Fechar pedido na conversa: aba **Pedido** (`src/admin/ConversaPedido.tsx`). `wa_close_order` cadastra o cliente e cria o pedido; `wa_order_charge` gera o link ou o PIX do Mercado Pago (link novo se o total mudou). A mensagem só sai depois de conferida. Migração `0036_pedido_atendimento.sql`, testes `supabase/tests/99s_pedido_atendimento.sql` e `tests/e2e/pedido-atendimento.mjs`.
- Respostas manuais: `/api/whatsapp/send` (só admin, dentro da janela de 24h do WhatsApp).
- Configuração e ligação na Meta (registro do número, inscrição do app e webhook): `/gestor/atendimento/configurar` → `/api/whatsapp/connect`.

## Avisos automáticos no WhatsApp
- Migração `0013_avisos_whatsapp.sql`. Liga em Atendimento > Configurar > Avisos automáticos (começa desligado).
- Cliente: aviso quando o pedido vai para Em produção, Concluído (pronto, com saldo e retirada/entrega) e entrega Encaminhado. Dá para desligar por pedido; pedidos de marketplace não recebem.
- Brenner: lembrete quando um filamento fica abaixo do mínimo (uma vez até o estoque subir; vários juntos numa mensagem).
- O banco enfileira (`wa_notifications`); o Gestor chama `/api/whatsapp/notify` depois de cada mudança e a cada minuto. Janela de 24h aberta: texto comum; fora dela: modelos de Utilidade (`functions/_lib/notify.ts`), criados pelo botão "Criar modelos na Meta" (`/api/whatsapp/templates`). Status de entrega chega pelo webhook (`wa_notify_statuses`).

## Estoque de filamentos

Menu **Filamentos** no Gestor: cada marca + material + cor com estoque em gramas (carretel de 1 kg), compras (opcionalmente lançadas no fluxo de caixa), ajustes pelo peso real e histórico.

- Ficha do produto (Produtos → Editar → *Filamento por unidade*): gramas de cada filamento para 1 unidade.
- Quando o pedido sai de *Aguardando*, o banco baixa o filamento pela ficha (uma vez só; gatilho `orders_consume_filaments`). No pedido dá para trocar a cor, corrigir os gramas, lançar consumo de itens sem ficha ou recalcular.
- Abaixo do mínimo de cada filamento (padrão 300 g): aviso no Dashboard, no menu e no pedido.
- Testes: `supabase/tests/50_filamentos.sql` e `tests/e2e/filamentos.mjs`.

## Impressoras (baixa pelo histórico de impressões)

Menu **Impressoras**: conecta a conta Bambu Lab (P2S e A1 Mini; e-mail + senha + código, só o token fica salvo em `printer_settings`), lê o histórico de impressões (`/api/impressoras/sync`, no máximo a cada 15 min ao abrir o Gestor) e grava em `print_jobs`/`print_job_lines` (`ingest_print_jobs`).

- Cada cor da impressora (material + cor) é ligada uma vez a um filamento do estoque (`printer_color_links`).
- Com `stock_source = 'impressoras'` (botão "Baixar pelas impressoras"), só as impressões baixam estoque, a partir da data escolhida; falha baixa o proporcional ao tempo impresso; pedidos só mostram estimativa.
- A Bambu não tem API pública oficial; usamos os mesmos endereços do Bambu Studio/Home Assistant (`functions/_lib/bambu.ts`). Impressões só em rede local ou pelo cartão não aparecem.
- Testes: `supabase/tests/60_impressoras.sql` e `tests/e2e/impressoras.mjs` (depois de `filamentos.mjs`).

## Anycubic Kobra X (programa no PC)

A Kobra X não tem leitura automática pela nuvem. O AnycubicSlicerNext grava um `.gcode.3mf` em `%TEMP%\ACGcode3mf` a cada envio, com os gramas por cor em `Metadata/slice_info.config`. `tools/kobra-x/kobra_sync.py` (Python, só biblioteca padrão) lê esses arquivos, guarda cópia em `historico.jsonl` e envia para `submit_slicer_jobs` com uma chave própria (gerada em Gestor > Impressoras; só o hash fica no banco). Os envios chegam como **a confirmar**; no Gestor, Impressa / Falhou (% impresso) / Não imprimi (`confirm_slicer_job`). `instalar.ps1` agenda todo dia às 22h (ou ao ligar o PC).

## Produção por partes

Peças impressas em etapas (ex.: Papai Noel: parte branca, vermelha, preta e cor de pele) têm as **partes de impressão** cadastradas no produto (`product_parts`). Cada pedido ganha sozinho uma linha por parte (`order_parts`, sincronizada pelos itens no fim da transação, mantendo o andamento quando o pedido é editado); produto sem partes vira "Peça inteira", e dá para acrescentar partes avulsas no pedido. Cada parte fica Aguardando / Imprimindo (impressora) / Pronta, com unidades prontas quando a quantidade é maior que 1. Parte que começa leva o pedido de Aguardando para Em produção; Concluído continua manual (o Gestor oferece o botão quando todas ficam prontas). Em Impressoras, "Ligar a pedido" liga uma impressão a uma parte: quando a impressão termina, as unidades entram como prontas; se falha, a parte volta para Aguardando com uma anotação. Tela `/gestor/producao`: o que está imprimindo agora e o andamento de cada pedido em aberto.
- Migração `0011_partes_producao.sql`. Testes: `supabase/tests/95_partes_producao.sql` e `tests/e2e/partes.mjs`.
- **Fila por cor** (na tela Produção, sem mudança no banco): junta as partes que faltam imprimir de todos os pedidos em aberto pela cor do filamento (o da parte ou, na peça inteira, a única cor da ficha do produto), ordena pelo prazo mais próximo, mostra o estoque da cor e as impressoras livres, e "Imprimir este grupo" marca as partes escolhidas como imprimindo numa impressora. Teste: `tests/e2e/fila.mjs`.

## Marketplaces (Mercado Livre, Shopee, TikTok Shop)

Menu **Marketplaces**: uma aba por plataforma (e "+ Plataforma" para outras, sem integração).

- **Taxas** (`marketplace_fee_rules`): regras somadas por tipo de anúncio, categoria e faixa de preço (percentual + fixo, teto opcional). Valores iniciais pesquisados em 19/12/2026, editáveis.
- **Imposto** (`business_settings.sales_tax_pct`): alíquota sobre a venda (ex.: Simples Nacional), usada em todos os cálculos.
- **Anúncios e preços** (`marketplace_listings` / `marketplace_listings_v`): preço na plataforma, tarifa, imposto, envio, embalagem, custo (último cálculo da Precificação) e lucro; preço sugerido = menor final ,90 que lucra o mesmo que na loja (`marketplace_suggest_price`). O ID do anúncio (ou SKU) liga os pedidos importados ao produto.
- **Conexão**: app de desenvolvedor de cada plataforma (credenciais em `marketplaces`, só admin). `/api/marketplaces/auth-url` → login na plataforma → `/gestor/marketplaces/retorno` → `/api/marketplaces/connect` troca o código pelo token. `/api/marketplaces/sync` lê os pedidos (ML `/orders/search`, Shopee `get_order_list`/`get_order_detail`, TikTok `order/202309/orders/search`) e grava por `marketplace_ingest_orders`: só pedidos pagos, sem duplicar, comprador vira cliente, pedido entra como Aguardando com envio pela plataforma e vai para a Produção.
- **Repasse** (`marketplace_mark_received`): registrado à mão; entra a venda e sai a tarifa no fluxo de caixa. Nada vira Pago sozinho.
- Migração `0012_marketplaces.sql`. Testes: `supabase/tests/97_marketplaces.sql` e `tests/e2e/marketplaces.mjs`.

## Lucro real por pedido e relatório semanal

- **Custo de cada impressão** (`print_job_costs`): gramas reais de cada cor (falha conta só o que gastou) × preço do grama + horas de impressora × custo da hora. Preço do grama = média das compras do filamento com valor; sem compra com valor, "Preço do filamento (R$/kg)" de Configurações. Custo da hora = consumo (W) × energia (R$/kWh) + valor da impressora ÷ vida útil (Configurações). Horas: Bambu pelo início/fim reais; Kobra X pelo tempo do fatiador (× % impresso na falha); impressão registrada à mão não tem tempo.
- **Impressões de cada pedido** (`order_print_jobs`): gravadas sozinhas quando uma parte do pedido é ligada a uma impressão (e mantidas depois que ela termina ou falha); ligação desfeita antes de terminar sai. Impressão já terminada (ex.: uma falha) pode ser ligada à mão: no pedido ("+ Ligar impressão") ou em Impressoras ("Custo para pedido"). Mesa com peças de vários pedidos: custo dividido pelas unidades (`order_print_costs`).
- **Lucro do pedido** (`order_profit_v`, painel no pedido): real = total − tarifa da plataforma − imposto − impressões (falhas incluídas); sem impressão ligada, estimado pela Precificação dos produtos.
- **Relatório semanal** (`weekly_report(data)`, tela `/gestor/relatorio`): segunda a domingo (Brasília); vendas (pedidos criados na semana, comparação com a anterior, recebido, custo e lucro), mais vendidos, filamento gasto por cor com falhas, tempo e custo das impressoras, compras de filamento, contas a receber hoje. Botões "Copiar resumo" (texto para WhatsApp) e "Imprimir / PDF".
- Migração `0014_lucro_real.sql`. Testes: `supabase/tests/99_lucro_real.sql` e `tests/e2e/lucro.mjs`.

## Configuração do Supabase

1. Em **SQL Editor**, rode os arquivos de `supabase/migrations/` em ordem.
2. Em **Authentication > Sign In / Providers**, desative *Allow new users to sign up*.
3. Em **Authentication > Users > Add user**, crie o usuário do administrador (e-mail e senha, marque *Auto Confirm*).
4. Entre em `/gestor/login` com esse usuário. O **primeiro** login vira administrador automaticamente.

## Variáveis de ambiente (build no Cloudflare Pages e `.env.local`)

```
VITE_SUPABASE_URL=https://SEU-PROJETO.supabase.co
VITE_SUPABASE_ANON_KEY=chave anon/publishable
```

A chave anon é pública por natureza; a segurança vem das regras RLS do banco. **Nunca** coloque a chave `service_role` no frontend.

## Publicação (Cloudflare Pages)

Projeto `loja-reis-3d` no Cloudflare Pages, domínio reis3d.com.br. Para publicar uma nova versão:

```
npm run build
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler pages deploy dist --project-name loja-reis-3d --branch main
```

`.env.production` guarda a URL e a chave publishable do Supabase (valores públicos).

## Desenvolvimento

```
npm install
npm run dev
```

## Testes do banco

Com um PostgreSQL 16 local escutando em `/tmp:5433`:

```
supabase/tests/run_local.sh
```

Os testes cobrem: produto sem foto, duplicidades, entrada/saldo, pagamento acima do saldo, "Concluído" nunca vira "Pago", marcar "Pago" registra o saldo uma única vez no caixa, cobrança de vários pedidos, orçamento → pedido, precificação e permissões (visitante, usuário comum, admin).

## Teste de ponta a ponta (local)

Com Docker: `npx supabase start`, `tests/e2e/reset-local.sh`, `.env.local` apontando para `http://127.0.0.1:54321` e `npx vite --port 5173`. Depois `node tests/e2e/run.mjs` percorre loja, login, produtos, pedidos, pagamentos, cobrança, caixa, orçamentos, entregas, fornecedores, precificação e backup.

## Backups

O plano gratuito do Supabase não guarda backups automáticos acessíveis. Até a exportação pelo Gestor ficar pronta, use **Database > Backups** (planos pagos) ou exporte as tabelas em CSV pelo Table Editor.
