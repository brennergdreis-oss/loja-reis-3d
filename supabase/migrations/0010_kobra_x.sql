-- =====================================================================
-- Anycubic Kobra X pelo programa do PC (kobra_sync.py)
-- O AnycubicSlicerNext grava um .gcode.3mf a cada envio para a Kobra X, com
-- os gramas por cor. O programa do PC manda esses envios para cá como
-- "a confirmar"; o Brenner confirma no Gestor se imprimiu, falhou ou não imprimiu.
-- O programa usa uma chave própria (só o hash fica no banco) e só consegue
-- incluir envios a confirmar: não lê nada nem baixa estoque.
-- =====================================================================
alter table public.print_jobs drop constraint print_jobs_status_check;
alter table public.print_jobs add constraint print_jobs_status_check
  check (status in ('imprimindo','concluida','falhou','outro','a_confirmar'));
alter table public.print_jobs drop constraint print_jobs_source_check;
alter table public.print_jobs add constraint print_jobs_source_check
  check (source in ('bambu','anycubic','manual','fatiador'));
alter table public.print_jobs add column file_name text;
alter table public.print_jobs add column possible_duplicate boolean not null default false;

alter table public.printer_settings add column slicer_key_hash text;
alter table public.printer_settings add column slicer_last_seen timestamptz;

-- Gera a chave do programa do PC (mostrada uma vez só)
create or replace function public.new_slicer_key()
returns text language plpgsql security invoker as $$
declare v_key text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  update public.printer_settings set slicer_key_hash = encode(sha256(convert_to(v_key, 'UTF8')), 'hex') where id = 1;
  return v_key;
end $$;

-- Chamado pelo programa do PC (sem login, com a chave).
-- p: [{ file, printer_name, title, started_at, ended_at, planned_g, cost_seconds, lines: [{ slot, material, color_hex, grams, profile }] }]
create or replace function public.submit_slicer_jobs(p_key text, p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare j jsonb; ln jsonb; v_id text; v_new int := 0; v_hash text;
begin
  select slicer_key_hash into v_hash from public.printer_settings where id = 1;
  if v_hash is null or p_key is null or encode(sha256(convert_to(p_key, 'UTF8')), 'hex') <> v_hash then
    raise exception 'Chave do programa inválida.' using errcode = '42501';
  end if;
  if jsonb_array_length(coalesce(p, '[]'::jsonb)) > 200 then raise exception 'Envie no máximo 200 por vez.'; end if;
  for j in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    v_id := 'fatiador:' || left(coalesce(j->>'file', ''), 200);
    if coalesce(j->>'file', '') = '' or exists (select 1 from public.print_jobs where id = v_id) then continue; end if;
    insert into public.print_jobs (id, source, printer_name, title, status, started_at, ended_at, planned_g, used_g,
                                   cost_seconds, ignored, file_name, possible_duplicate)
    values (v_id, 'fatiador', left(coalesce(nullif(j->>'printer_name', ''), 'Anycubic Kobra X'), 80), left(j->>'title', 200), 'a_confirmar',
            nullif(j->>'started_at', '')::timestamptz, nullif(j->>'ended_at', '')::timestamptz,
            greatest(coalesce((j->>'planned_g')::numeric, 0), 0), 0, nullif(j->>'cost_seconds', '')::int, true,
            left(j->>'file', 200),
            exists (select 1 from public.print_jobs o where o.source = 'fatiador' and o.title = left(j->>'title', 200)
                      and abs(o.planned_g - coalesce((j->>'planned_g')::numeric, 0)) < 0.5
                      and abs(extract(epoch from (o.started_at - nullif(j->>'started_at', '')::timestamptz))) < 1800));
    for ln in select * from jsonb_array_elements(coalesce(j->'lines', '[]'::jsonb)) loop
      insert into public.print_job_lines (job_id, slot, material, color_hex, grams, filament_id)
      values (v_id, coalesce((ln->>'slot')::int, 0), left(coalesce(ln->>'material', ''), 40), upper(left(coalesce(ln->>'color_hex', ''), 6)),
              greatest(coalesce((ln->>'grams')::numeric, 0), 0),
              (select filament_id from public.printer_color_links
                where material = coalesce(ln->>'material', '') and color_hex = upper(left(coalesce(ln->>'color_hex', ''), 6))))
      on conflict (job_id, slot) do nothing;
    end loop;
    v_new := v_new + 1;
  end loop;
  update public.printer_settings set slicer_last_seen = now() where id = 1;
  return v_new;
end $$;
revoke execute on function public.submit_slicer_jobs(text, jsonb) from public;
grant execute on function public.submit_slicer_jobs(text, jsonb) to anon, authenticated;

-- Confirmação no Gestor: 'concluida', 'falhou' (com % impresso) ou 'nao_impressa' (apaga)
create or replace function public.confirm_slicer_job(p_id text, p_result text, p_printed_pct numeric default null)
returns void language plpgsql security invoker as $$
declare j public.print_jobs; v_from timestamptz; r record;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into j from public.print_jobs where id = p_id and status = 'a_confirmar';
  if not found then raise exception 'Envio não encontrado ou já confirmado.'; end if;
  if p_result = 'nao_impressa' then
    delete from public.print_jobs where id = p_id;
    return;
  end if;
  if p_result not in ('concluida','falhou') then raise exception 'Opção inválida.'; end if;
  if p_result = 'falhou' and (p_printed_pct is null or p_printed_pct < 0 or p_printed_pct > 100) then
    raise exception 'Informe quanto da peça chegou a ser impresso (0 a 100%%).';
  end if;
  select count_from into v_from from public.printer_settings where id = 1;
  update public.print_jobs set status = p_result,
    used_g = case when p_result = 'falhou' then round(planned_g * p_printed_pct / 100, 2) else planned_g end,
    ignored = v_from is null or coalesce(ended_at, started_at, now()) < v_from
  where id = p_id;
  for r in select id from public.print_job_lines where job_id = p_id loop perform public.apply_print_line(r.id); end loop;
end $$;
revoke execute on function public.new_slicer_key() from anon, public;
revoke execute on function public.confirm_slicer_job(text, text, numeric) from anon, public;
grant execute on function public.new_slicer_key() to authenticated;
grant execute on function public.confirm_slicer_job(text, text, numeric) to authenticated;

