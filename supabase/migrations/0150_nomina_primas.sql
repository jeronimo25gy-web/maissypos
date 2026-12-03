-- Prima de servicios pagada a cada empleado por semestre. No es gasto en
-- Finanzas (ya se provisiona con cada pago de nómina): solo saca la plata de
-- la cuenta. Una por empleado y semestre (las anuladas no cuentan).
create table if not exists public.nomina_primas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  empleado_id uuid not null references public.empleados(id),
  anio smallint not null,
  semestre smallint not null check (semestre in (1, 2)),
  desde date not null,
  hasta date not null,
  dias smallint not null check (dias between 1 and 180),
  base_mensual numeric not null check (base_mensual >= 0),
  valor numeric not null check (valor > 0),
  cuenta_id uuid references public.cuentas(id),
  fecha date not null,
  registrado_por text,
  anulado boolean not null default false,
  anulado_por text,
  created_at timestamptz not null default now()
);
create unique index if not exists nomina_primas_una on public.nomina_primas (empleado_id, anio, semestre) where not anulado;
create index if not exists nomina_primas_empresa on public.nomina_primas (empresa_id, anio, semestre);

alter table public.nomina_primas enable row level security;
create policy empresa_select on public.nomina_primas for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy admin_insert on public.nomina_primas for insert with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy gerencia_update on public.nomina_primas for update using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia()) with check (empresa_id = any (public.jwt_empresa_ids()));
create policy solo_lectura_ins on public.nomina_primas as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.nomina_primas as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.nomina_primas as restrictive for select using (not (select public.cliente_suspendido()));

drop trigger if exists candado_mes on public.nomina_primas;
create trigger candado_mes before insert or update or delete on public.nomina_primas for each row execute function public._candado_mes();
