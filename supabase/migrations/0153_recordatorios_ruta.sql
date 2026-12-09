-- Recordatorios del vendedor en Mi ruta.
-- Los anota el vendedor o se los deja la oficina (Rutas). Pueden ir ligados a un
-- cliente (salen en su tarjeta del rutero) y a un dia; sin fecha salen hasta que
-- se marquen como hechos.

create table if not exists public.recordatorios_ruta (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  vendedor_id uuid not null references public.vendedores(id) on delete cascade,
  cliente_id uuid references public.clientes(id) on delete set null,
  texto text not null check (length(btrim(texto)) > 0),
  fecha date,
  de_oficina boolean not null default false,
  creado_por text,
  hecho_at timestamptz,
  hecho_por text,
  created_at timestamptz not null default now()
);

create index if not exists recordatorios_ruta_pendientes on public.recordatorios_ruta (vendedor_id, fecha) where hecho_at is null;

alter table public.recordatorios_ruta enable row level security;
create policy empresa_select on public.recordatorios_ruta for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_insert on public.recordatorios_ruta for insert with check (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_update on public.recordatorios_ruta for update using (empresa_id = any (public.jwt_empresa_ids())) with check (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_delete on public.recordatorios_ruta for delete using (empresa_id = any (public.jwt_empresa_ids()) and (public.jwt_rol() <> 'vendedor' or not de_oficina));
create policy solo_lectura_ins on public.recordatorios_ruta as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.recordatorios_ruta as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_del on public.recordatorios_ruta as restrictive for delete using (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.recordatorios_ruta as restrictive for select using (not (select public.cliente_suspendido()));
