-- Remetente da etiqueta dos Correios (Gestor > pedido > Envio pelos Correios).
-- Fica em shipping_settings porque só o administrador lê essa tabela: o endereço
-- da loja não pode aparecer no site (store_settings é pública).
-- { nome, rua, complemento, cep, cidade, uf }
alter table public.shipping_settings
  add column if not exists sender jsonb check (sender is null or jsonb_typeof(sender) = 'object');
