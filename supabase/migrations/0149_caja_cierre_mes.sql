-- Caja: el arqueo guarda el conteo por billetes y monedas.
alter table public.arqueos add column if not exists conteo jsonb;

-- Cierre de mes: con el mes cerrado no se registra, cambia ni borra plata con
-- fecha de ese mes (movimientos de cuentas, gastos, arqueos y pagos a
-- proveedores). Solo Gerencia cierra y reabre.
create table if not exists public.cierres_mes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  cerrado_por text,
  resumen jsonb,
  created_at timestamptz not null default now(),
  unique (empresa_id, mes)
);

alter table public.cierres_mes enable row level security;
create policy empresa_select on public.cierres_mes for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy gerencia_insert on public.cierres_mes for insert with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia());
create policy gerencia_delete on public.cierres_mes for delete using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia());
create policy solo_lectura_ins on public.cierres_mes as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.cierres_mes as restrictive for select using (not (select public.cliente_suspendido()));

create or replace function public._candado_mes()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if coalesce(current_setting('maissy.cierre', true), '') = 'abrir' then return coalesce(new, old); end if;
  if tg_op in ('UPDATE', 'DELETE') and old.fecha is not null and exists (
    select 1 from public.cierres_mes where empresa_id = old.empresa_id and mes = to_char(old.fecha, 'YYYY-MM')) then
    raise exception 'El mes % está cerrado. Gerencia lo puede reabrir en Caja, Cierre de mes.', to_char(old.fecha, 'YYYY-MM');
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.fecha is not null and exists (
    select 1 from public.cierres_mes where empresa_id = new.empresa_id and mes = to_char(new.fecha, 'YYYY-MM')) then
    raise exception 'El mes % está cerrado. Gerencia lo puede reabrir en Caja, Cierre de mes.', to_char(new.fecha, 'YYYY-MM');
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists candado_mes on public.movimientos_tesoreria;
create trigger candado_mes before insert or update or delete on public.movimientos_tesoreria for each row execute function public._candado_mes();
drop trigger if exists candado_mes on public.gastos_admin;
create trigger candado_mes before insert or update or delete on public.gastos_admin for each row execute function public._candado_mes();
drop trigger if exists candado_mes on public.arqueos;
create trigger candado_mes before insert or update or delete on public.arqueos for each row execute function public._candado_mes();
drop trigger if exists candado_mes on public.abonos_proveedores;
create trigger candado_mes before insert or update or delete on public.abonos_proveedores for each row execute function public._candado_mes();
