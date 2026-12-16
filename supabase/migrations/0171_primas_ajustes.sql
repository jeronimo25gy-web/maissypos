-- Base mensual y días de prima corregidos a mano, guardados por empleado y
-- semestre. Así lo que se corrige en Nómina › Primas no se pierde al cambiar de
-- pestaña y la liquidación usa los mismos valores. Si un campo queda vacío se usa
-- el cálculo (o el del último abono).

create table if not exists public.nomina_primas_ajustes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  empleado_id uuid not null references public.empleados(id) on delete cascade,
  anio int not null,
  semestre int not null check (semestre in (1, 2)),
  base_mensual numeric check (base_mensual >= 0),
  dias int check (dias between 0 and 180),
  usuario text,
  updated_at timestamptz not null default now(),
  unique (empresa_id, empleado_id, anio, semestre)
);

alter table public.nomina_primas_ajustes enable row level security;
create policy empresa_select on public.nomina_primas_ajustes for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy admin_insert on public.nomina_primas_ajustes for insert with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy admin_update on public.nomina_primas_ajustes for update using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin') with check (empresa_id = any (public.jwt_empresa_ids()));
create policy admin_delete on public.nomina_primas_ajustes for delete using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy solo_lectura_ins on public.nomina_primas_ajustes as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.nomina_primas_ajustes as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_del on public.nomina_primas_ajustes as restrictive for delete using (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.nomina_primas_ajustes as restrictive for select using (not (select public.cliente_suspendido()));
