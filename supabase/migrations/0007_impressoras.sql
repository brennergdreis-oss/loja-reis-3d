-- =====================================================================
-- Impressões das impressoras (Bambu Lab P2S / A1 Mini pela conta Bambu)
-- - print_jobs / print_job_lines: histórico de cada impressão e o gasto por
--   cor (gramas), vindo da nuvem da Bambu.
-- - printer_color_links: "PLA amarelo F4D976 da impressora" = filamento X do estoque.
-- - Com stock_source = 'impressoras', o estoque é baixado SÓ pelas impressões
--   (falhas incluídas, proporcional ao tempo impresso) e os pedidos passam a
--   mostrar apenas uma estimativa.
-- =====================================================================

create table public.printer_settings (
  id smallint primary key default 1 check (id = 1),
  stock_source text not null default 'pedidos' check (stock_source in ('pedidos','impressoras')),
  count_from timestamptz,                 -- impressões que terminaram antes disto não baixam estoque
  bambu_email text,
  bambu_token text,                       -- token da conta Bambu (só admin lê)
  bambu_connected_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.printer_settings (id) values (1);
create trigger printer_settings_touch before update on public.printer_settings
  for each row execute function public.touch_updated_at();

create table public.print_jobs (
  id text primary key,                    -- ex.: bambu:35237965
  source text not null default 'bambu' check (source in ('bambu','anycubic','manual')),
  printer_id text,
  printer_name text,
  title text,
  status text not null check (status in ('imprimindo','concluida','falhou','outro')),
  started_at timestamptz,
  ended_at timestamptz,
  planned_g numeric(10,2) not null default 0,   -- peso previsto da impressão inteira
  used_g numeric(10,2) not null default 0,      -- gasto considerado (falha: proporcional ao tempo)
  cost_seconds int,
  cover text check (cover is null or cover ~* '^https://'),
  ignored boolean not null default false,       -- antes de count_from: só histórico
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index print_jobs_ended_idx on public.print_jobs (ended_at desc);
create trigger print_jobs_touch before update on public.print_jobs
  for each row execute function public.touch_updated_at();

create table public.print_job_lines (
  id uuid primary key default gen_random_uuid(),
  job_id text not null references public.print_jobs(id) on delete cascade,
  slot int not null default 0,
  material text not null default '',
  color_hex text not null default '',          -- RRGGBB em maiúsculas
  grams numeric(10,2) not null default 0 check (grams >= 0),
  filament_id uuid references public.filaments(id) on delete set null,
  unique (job_id, slot)
);
create index print_job_lines_pending_idx on public.print_job_lines (material, color_hex) where filament_id is null;

create table public.printer_color_links (
  material text not null,
  color_hex text not null,
  filament_id uuid not null references public.filaments(id) on delete cascade,
  primary key (material, color_hex)
);

alter table public.filament_moves add column print_line_id uuid unique references public.print_job_lines(id) on delete cascade;

-- ---------------------------------------------------------------------
-- Baixa de uma linha de impressão (idempotente: cria, atualiza ou remove o consumo)
-- ---------------------------------------------------------------------
create or replace function public.apply_print_line(p_line uuid)
returns void language plpgsql security invoker as $$
declare l record; v_g numeric; v_should boolean;
begin
  select pl.*, j.status, j.ignored, j.planned_g, j.used_g, j.ended_at, j.title, j.printer_name
    into l from public.print_job_lines pl join public.print_jobs j on j.id = pl.job_id where pl.id = p_line;
  if not found then return; end if;
  v_g := case when l.planned_g > 0 then round(l.grams * l.used_g / l.planned_g, 2) else l.grams end;
  v_should := l.filament_id is not null and not l.ignored and l.status in ('concluida','falhou') and v_g > 0
              and (select stock_source from public.printer_settings where id = 1) = 'impressoras';
  perform set_config('app.print_apply', 'on', true);
  if not v_should then
    delete from public.filament_moves where print_line_id = p_line;
  else
  insert into public.filament_moves (filament_id, kind, grams, print_line_id, occurred_on, notes)
  values (l.filament_id, 'consumo', -v_g, p_line, coalesce((l.ended_at at time zone 'America/Sao_Paulo')::date, current_date),
          left(format('Impressão%s: %s%s', case when l.status = 'falhou' then ' com falha' else '' end,
                      coalesce(nullif(l.title, ''), 'sem nome'), coalesce(' (' || l.printer_name || ')', '')), 200))
  on conflict (print_line_id) do update set filament_id = excluded.filament_id, grams = excluded.grams,
    occurred_on = excluded.occurred_on, notes = excluded.notes;
  end if;
  perform set_config('app.print_apply', 'off', true);
end $$;

-- p: [{ id, source, printer_id, printer_name, title, status, started_at, ended_at, planned_g, used_g,
--       cost_seconds, cover, lines: [{ slot, material, color_hex, grams }] }]
-- Impressão que já terminou e foi gravada não é alterada de novo.
create or replace function public.ingest_print_jobs(p jsonb)
returns jsonb language plpgsql security invoker as $$
declare j jsonb; ln jsonb; v_from timestamptz; v_new int := 0; v_ended boolean; v_id uuid; r record; v_pending int;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select count_from into v_from from public.printer_settings where id = 1;
  for j in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    if exists (select 1 from public.print_jobs where id = j->>'id' and status in ('concluida','falhou','outro')) then
      continue;
    end if;
    v_ended := j->>'status' in ('concluida','falhou');
    insert into public.print_jobs (id, source, printer_id, printer_name, title, status, started_at, ended_at,
                                   planned_g, used_g, cost_seconds, cover, ignored)
    values (j->>'id', coalesce(j->>'source','bambu'), j->>'printer_id', j->>'printer_name', j->>'title', j->>'status',
            nullif(j->>'started_at','')::timestamptz, nullif(j->>'ended_at','')::timestamptz,
            coalesce((j->>'planned_g')::numeric, 0), coalesce((j->>'used_g')::numeric, 0),
            nullif(j->>'cost_seconds','')::int, nullif(j->>'cover',''),
            v_from is null or coalesce(nullif(j->>'ended_at','')::timestamptz, nullif(j->>'started_at','')::timestamptz, now()) < v_from)
    on conflict (id) do update set status = excluded.status, ended_at = excluded.ended_at, planned_g = excluded.planned_g,
      used_g = excluded.used_g, title = excluded.title, cover = excluded.cover, ignored = excluded.ignored;
    if v_ended then v_new := v_new + 1; end if;
    for ln in select * from jsonb_array_elements(coalesce(j->'lines', '[]'::jsonb)) loop
      insert into public.print_job_lines (job_id, slot, material, color_hex, grams, filament_id)
      values (j->>'id', coalesce((ln->>'slot')::int, 0), coalesce(ln->>'material',''), upper(coalesce(ln->>'color_hex','')),
              coalesce((ln->>'grams')::numeric, 0),
              (select filament_id from public.printer_color_links
                where material = coalesce(ln->>'material','') and color_hex = upper(coalesce(ln->>'color_hex',''))))
      on conflict (job_id, slot) do update set material = excluded.material, color_hex = excluded.color_hex, grams = excluded.grams,
        filament_id = coalesce(public.print_job_lines.filament_id, excluded.filament_id);
    end loop;
    for r in select id from public.print_job_lines where job_id = j->>'id' loop
      perform public.apply_print_line(r.id);
    end loop;
  end loop;
  select count(*) into v_pending from public.print_job_lines pl join public.print_jobs pj on pj.id = pl.job_id
   where pl.filament_id is null and not pj.ignored and pj.status in ('concluida','falhou') and pl.grams > 0;
  update public.printer_settings set last_sync_at = now(), last_error = null where id = 1;
  return jsonb_build_object('ended', v_new, 'pending', v_pending);
end $$;

-- Escolher o filamento de uma cor da impressora (e lembrar para as próximas)
create or replace function public.set_print_line_filament(p_line uuid, p_filament uuid, p_remember boolean default true)
returns int language plpgsql security invoker as $$
declare l public.print_job_lines; r record; v_count int := 0;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  select * into l from public.print_job_lines where id = p_line;
  if not found then raise exception 'Linha de impressão não encontrada.'; end if;
  update public.print_job_lines set filament_id = p_filament where id = p_line;
  perform public.apply_print_line(p_line);
  v_count := 1;
  if p_remember and p_filament is not null and l.color_hex <> '' then
    insert into public.printer_color_links (material, color_hex, filament_id) values (l.material, l.color_hex, p_filament)
      on conflict (material, color_hex) do update set filament_id = excluded.filament_id;
    for r in select id from public.print_job_lines
              where material = l.material and color_hex = l.color_hex and filament_id is null and id <> p_line loop
      update public.print_job_lines set filament_id = p_filament where id = r.id;
      perform public.apply_print_line(r.id);
      v_count := v_count + 1;
    end loop;
  end if;
  return v_count;
end $$;

-- Ligar/desligar a baixa pelas impressoras (recalcula as impressões já gravadas)
create or replace function public.set_stock_source(p_source text, p_count_from timestamptz default null)
returns void language plpgsql security invoker as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_source not in ('pedidos','impressoras') then raise exception 'Opção inválida.'; end if;
  update public.printer_settings set stock_source = p_source,
    count_from = coalesce(p_count_from, count_from, now()) where id = 1;
  update public.print_jobs set ignored = coalesce(ended_at, started_at, now()) < (select count_from from public.printer_settings where id = 1)
   where status in ('concluida','falhou');
  for r in select id from public.print_job_lines loop perform public.apply_print_line(r.id); end loop;
end $$;

-- Com as impressoras ligadas, o pedido não baixa mais (só mostra estimativa)
create or replace function public.orders_consume_filaments()
returns trigger language plpgsql as $$
begin
  if old.status = 'aguardando' and new.status <> 'aguardando'
     and coalesce((select stock_source from public.printer_settings where id = 1), 'pedidos') = 'pedidos'
     and not exists (select 1 from public.filament_moves where order_id = new.id) then
    insert into public.filament_moves (filament_id, kind, grams, order_id, auto, notes)
    select pf.filament_id, 'consumo', -round(sum(i.quantity * pf.grams), 2), new.id, true, format('Pedido #%s', new.number)
      from public.order_items i
      join public.product_filaments pf on pf.product_id = i.product_id
     where i.order_id = new.id
     group by pf.filament_id
    having round(sum(i.quantity * pf.grams), 2) > 0;
  end if;
  return new;
end $$;

-- Lançamento gerado por impressão só muda pela impressão
create or replace function public.filament_moves_print_guard()
returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() = 1 and coalesce(current_setting('app.print_apply', true), 'off') <> 'on' and (case when tg_op = 'INSERT' then new.print_line_id else old.print_line_id end) is not null then
    raise exception 'Este consumo vem de uma impressão. Altere o filamento na tela Impressoras.';
  end if;
  return coalesce(new, old);
end $$;
create trigger filament_moves_print_guard before insert or update or delete on public.filament_moves
  for each row execute function public.filament_moves_print_guard();

-- ---------------------------------------------------------------------
-- Segurança: tudo só para o administrador
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['printer_settings','print_jobs','print_job_lines','printer_color_links'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_admin_all', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
revoke execute on function public.apply_print_line(uuid) from anon, public;
revoke execute on function public.ingest_print_jobs(jsonb) from anon, public;
revoke execute on function public.set_print_line_filament(uuid, uuid, boolean) from anon, public;
revoke execute on function public.set_stock_source(text, timestamptz) from anon, public;
grant execute on function public.apply_print_line(uuid) to authenticated;
grant execute on function public.ingest_print_jobs(jsonb) to authenticated;
grant execute on function public.set_print_line_filament(uuid, uuid, boolean) to authenticated;
grant execute on function public.set_stock_source(text, timestamptz) to authenticated;
