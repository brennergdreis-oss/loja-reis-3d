-- =====================================================================
-- Versões de um produto com preços diferentes (Brenner, 30/12, troféu de kimono:
-- Simples R$ 99,90 e Completo R$ 120,90). Cada versão é um produto de verdade, com foto, preço,
-- partes e precificação próprias: carrinho, pagamento, pedidos e robô seguem iguais.
-- version_of liga a versão ao produto principal; a loja mostra um cartão só e botões para trocar.
-- =====================================================================
alter table public.products
  add column if not exists version_of uuid references public.products(id) on delete set null,
  add column if not exists version_label text;
create index if not exists products_version_of_idx on public.products (version_of) where version_of is not null;

alter table public.products drop constraint if exists products_version_chk;
alter table public.products add constraint products_version_chk check (
  (version_label is null or length(trim(version_label)) > 0)
  and (version_of is null or (version_of <> id and version_label is not null))
);

-- Só um nível: a versão aponta para o principal, nunca para outra versão
create or replace function public.products_version_check()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.products where id = new.version_of and version_of is not null) then
    raise exception 'Escolha o produto principal, não outra versão dele.' using errcode = '23514';
  end if;
  if exists (select 1 from public.products where version_of = new.id) then
    raise exception 'Este produto já tem versões ligadas a ele, então não pode ser versão de outro.' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists products_version_check on public.products;
create trigger products_version_check before insert or update of version_of on public.products
  for each row when (new.version_of is not null) execute function public.products_version_check();
