do $$ begin
  if not exists (select 1 from pg_proc where proname = 'wa_bot_context' and prosrc like '%pix_key, pix_holder, pix_bank%') then raise exception 'FALHOU - atendente sem a chave PIX'; end if;
  if not exists (select 1 from pg_proc where proname = 'wa_bot_context' and prosrc like '%option_values%' and prosrc like '%note_label%') then raise exception 'FALHOU - atendente perdeu opções/observação'; end if;
  raise notice 'ok - atendente recebe a chave PIX cadastrada, opções e observação';
end $$;
