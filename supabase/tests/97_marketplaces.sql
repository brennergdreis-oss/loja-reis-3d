-- Testes dos marketplaces. Executar após a migração (local).
\set ON_ERROR_STOP 1
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FALHOU: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (erro: %)', msg, sqlerrm; return; end;
  raise exception 'FALHOU (deveria dar erro): %', msg;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);

select pg_temp.ok((select count(*) from marketplaces) = 3, 'três plataformas iniciais');
create temp table mk as select id, slug from marketplaces;
grant select on mk to authenticated;

-- Shopee: até R$ 79,99 = 20% + R$ 4,50; a partir de 80 = 14% + 16
select pg_temp.ok(marketplace_fee((select id from mk where slug='shopee'), null, null, 29.90) = 10.48, 'Shopee R$ 29,90: 20% + 4,50 = 10,48');
select pg_temp.ok(marketplace_fee((select id from mk where slug='shopee'), null, null, 80) = 27.20, 'Shopee R$ 80: 14% + 16 = 27,20');
-- ML: comissão por tipo + categoria, mais o fixo pela faixa
select pg_temp.ok(marketplace_fee((select id from mk where slug='mercado-livre'), 'Clássico', 'Casa, Móveis e Decoração', 29.90) = 10.09, 'ML Clássico Casa R$ 29,90: 11,5% (3,44) + 6,65');
select pg_temp.ok(marketplace_fee((select id from mk where slug='mercado-livre'), 'Premium', 'Casa, Móveis e Decoração', 100) = 16.50, 'ML Premium R$ 100: só 16,5%');
select pg_temp.ok(marketplace_fee((select id from mk where slug='mercado-livre'), 'Clássico', 'Outra categoria', 19) = 6.65, 'categoria sem regra: só o fixo');
-- TikTok: teto de R$ 50 no programa de envio
select pg_temp.ok(marketplace_fee((select id from mk where slug='tiktok-shop'), null, null, 40) = 10.40, 'TikTok R$ 40: 10% + 4 + 6% envio');
select pg_temp.ok(marketplace_fee((select id from mk where slug='tiktok-shop'), null, null, 1000) = 116, 'TikTok R$ 1000: 6% + 6 + envio limitado a 50');

-- imposto + custo do produto (Precificação) -> lucro e preço sugerido
update business_settings set sales_tax_pct = 4 where id = 1;
insert into products (name, price) values ('Arvore MK', 29.90);
insert into pricing_calcs (title, product_id, filament_g, filament_price_kg, extra_costs) select 'Arvore', id, 50, 100, 0 from products where name='Arvore MK';
select pg_temp.ok(product_cost((select id from products where name='Arvore MK')) = 5, 'custo vem da Precificação');
insert into marketplace_listings (marketplace_id, product_id, price, extra_cost)
  select (select id from mk where slug='shopee'), id, 29.90, 1 from products where name='Arvore MK';
select pg_temp.ok((select fee||'/'||tax||'/'||profit||'/'||store_profit from marketplace_listings_v where product_name='Arvore MK') = '10.48/1.20/12.22/23.70',
  'anúncio: tarifa 10,48, imposto 1,20, lucro 29,90-10,48-1-5-1,20 = 12,22; loja 23,70');
select pg_temp.ok(marketplace_suggest_price((select id from mk where slug='shopee'), null, null, 0, 1, 5, 23.70) = 45.90,
  'preço sugerido para lucrar o mesmo que na loja: R$ 45,90');
select pg_temp.ok(marketplace_profit((select id from mk where slug='shopee'), null, null, 45.90, 0, 1, 5) >= 23.70
  and marketplace_profit((select id from mk where slug='shopee'), null, null, 44.90, 0, 1, 5) < 23.70, 'é o menor ,90 que alcança');
update marketplace_listings set external_id = 'SHP-777', sku = 'ARV-1' where product_id = (select id from products where name='Arvore MK');

-- importação de pedidos
create temp table r1 as select marketplace_ingest_orders((select id from mk where slug='shopee'), jsonb_build_array(
  jsonb_build_object('external_id','A1','status','pago','buyer', jsonb_build_object('ref','u9','name','Maria Shopee'),
    'address','Rua X, 1 - BH','fee', 10.48, 'items', jsonb_build_array(
      jsonb_build_object('external_item_id','SHP-777','title','Árvore','quantity',2,'unit_price',29.90),
      jsonb_build_object('sku','NAO-EXISTE','title','Outra peça','quantity',1,'unit_price',15))),
  jsonb_build_object('external_id','A2','status','pendente','buyer', jsonb_build_object('ref','u9'),'items', jsonb_build_array(
      jsonb_build_object('title','X','quantity',1,'unit_price',10)))
)) as r;
grant select on r1 to authenticated;
select pg_temp.ok((select (r->>'novos')::int = 1 and (r->>'itens_sem_produto')::int = 1 from r1), 'importa só o pedido pago; avisa item sem produto');
create temp table mo as select id from orders where external_order_id = 'A1';
grant select on mo to authenticated;
select pg_temp.ok((select status||'/'||delivery_method from orders where id=(select id from mo)) = 'aguardando/plataforma', 'entra como Aguardando, envio pela plataforma');
select pg_temp.ok((select total from orders_v where id=(select id from mo)) = 74.80, 'total = itens');
select pg_temp.ok((select product_id from order_items where order_id=(select id from mo) and name='Árvore') = (select id from products where name='Arvore MK'), 'item ligado ao produto pelo ID do anúncio');
select pg_temp.ok((select product_id is null from order_items where order_id=(select id from mo) and name='Outra peça'), 'item sem anúncio fica sem produto');
select pg_temp.ok(exists (select 1 from order_parts where order_id=(select id from mo)), 'pedido vai para a Produção');
select pg_temp.ok((select name from customers where marketplace_ref='shopee:u9') = 'Maria Shopee', 'comprador vira cliente');

-- reimportar não duplica; muda o status da plataforma; o pendente que ficou pago entra
select marketplace_ingest_orders((select id from mk where slug='shopee'), jsonb_build_array(
  jsonb_build_object('external_id','A1','status','cancelado','items','[]'::jsonb),
  jsonb_build_object('external_id','A2','status','pago','buyer', jsonb_build_object('ref','u9'),'items', jsonb_build_array(
      jsonb_build_object('title','X','quantity',1,'unit_price',10)))));
select pg_temp.ok((select count(*) from orders where marketplace_id=(select id from mk where slug='shopee')) = 2, 'sem duplicar; A2 entra quando pago');
select pg_temp.ok((select marketplace_status from orders where id=(select id from mo)) = 'cancelado', 'status da plataforma atualizado');
select pg_temp.ok((select count(*) from customers where marketplace_ref='shopee:u9') = 1, 'mesmo comprador, mesmo cliente');

-- repasse: entra a venda, sai a tarifa; nada vira Pago sozinho
select marketplace_mark_received((select id from mo));
select pg_temp.ok((select balance from orders_v where id=(select id from mo)) = 0, 'repasse quita o pedido');
select pg_temp.ok((select status from orders where id=(select id from mo)) = 'aguardando', 'status não muda sozinho');
select pg_temp.ok((select amount from cash_entries where category='tarifas_marketplace') = 10.48, 'tarifa sai no caixa');
select pg_temp.fails($$select marketplace_mark_received((select id from mo))$$, 'não registra o repasse duas vezes');

-- segredos e acesso
reset role;
set role anon;
select pg_temp.fails($$select * from marketplaces$$, 'visitante não vê plataformas');
select pg_temp.fails($$select * from marketplace_listings_v$$, 'visitante não vê anúncios');
reset role;
select 'TODOS os testes de marketplaces passaram';
