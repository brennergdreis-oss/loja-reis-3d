-- =====================================================================
-- Impressão registrada à mão (Anycubic Kobra X, que não tem leitura automática)
-- Entra no mesmo histórico das impressões da Bambu e segue a mesma regra de baixa.
-- =====================================================================

-- p: { printer_name, title?, status: 'concluida'|'falhou', ended_at?, lines: [{ filament_id, grams }] }
create or replace function public.record_manual_print(p jsonb)
returns text language plpgsql security invoker as $$
declare v_id text := 'manual:' || gen_random_uuid(); v_end timestamptz; v_total numeric; ln jsonb; v_from timestamptz; pos int := 0; r record;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if coalesce(p->>'status', '') not in ('concluida','falhou') then raise exception 'Informe se a impressão foi concluída ou falhou.'; end if;
  if jsonb_array_length(coalesce(p->'lines', '[]'::jsonb)) = 0 then raise exception 'Informe o filamento usado.'; end if;
  select coalesce(sum((x->>'grams')::numeric), 0) into v_total from jsonb_array_elements(p->'lines') x;
  if v_total <= 0 or exists (select 1 from jsonb_array_elements(p->'lines') x where coalesce((x->>'grams')::numeric, 0) <= 0 or nullif(x->>'filament_id','') is null) then
    raise exception 'Escolha o filamento e informe os gramas de cada linha.';
  end if;
  v_end := coalesce(nullif(p->>'ended_at','')::timestamptz, now());
  select count_from into v_from from public.printer_settings where id = 1;
  insert into public.print_jobs (id, source, printer_name, title, status, started_at, ended_at, planned_g, used_g, ignored)
  values (v_id, 'manual', coalesce(nullif(trim(p->>'printer_name'), ''), 'Anycubic Kobra X'), nullif(trim(p->>'title'), ''),
          p->>'status', v_end, v_end, v_total, v_total, v_from is null or v_end < v_from);
  for ln in select * from jsonb_array_elements(p->'lines') loop
    insert into public.print_job_lines (job_id, slot, material, color_hex, grams, filament_id)
    select v_id, pos, f.material, '', (ln->>'grams')::numeric, f.id from public.filaments f where f.id = (ln->>'filament_id')::uuid;
    if not found then raise exception 'Filamento não encontrado.'; end if;
    pos := pos + 1;
  end loop;
  for r in select id from public.print_job_lines where job_id = v_id loop perform public.apply_print_line(r.id); end loop;
  return v_id;
end $$;
revoke execute on function public.record_manual_print(jsonb) from anon, public;
grant execute on function public.record_manual_print(jsonb) to authenticated;
