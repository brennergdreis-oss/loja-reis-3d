-- Campo de observação para o cliente preencher no pedido (ex.: nome para personalizar a caneca).
-- null = o produto não pede observação; o texto é o rótulo mostrado na página do produto.
alter table public.products
  add column if not exists note_label text;
alter table public.products drop constraint if exists products_note_label_chk;
alter table public.products add constraint products_note_label_chk check (note_label is null or length(trim(note_label)) > 0);
