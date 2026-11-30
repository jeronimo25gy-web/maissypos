-- Combos: un producto que se vende por un solo valor y por dentro lleva otros
-- productos (Combos Navideños Maissy: caja + morcilla + chorizo + ...). Al
-- venderlo se descuenta del inventario cada producto que lleva; el combo no
-- tiene existencias propias. Su costo es la suma del costo de lo que lleva.

alter table public.productos drop constraint if exists productos_tipo_check;
alter table public.productos add constraint productos_tipo_check check (tipo = any (array['terminado', 'materia_prima', 'combo']));

create table if not exists public.combo_componentes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  combo_id uuid not null references public.productos(id) on delete cascade,
  producto_id uuid not null references public.productos(id),
  cantidad numeric not null check (cantidad > 0),
  created_at timestamptz not null default now(),
  unique (combo_id, producto_id),
  check (combo_id <> producto_id)
);
create index if not exists combo_componentes_empresa on public.combo_componentes (empresa_id);

alter table public.combo_componentes enable row level security;
create policy empresa_select on public.combo_componentes for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy admin_insert on public.combo_componentes for insert with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy admin_update on public.combo_componentes for update using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin') with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy admin_delete on public.combo_componentes for delete using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy solo_lectura_ins on public.combo_componentes as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.combo_componentes as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_del on public.combo_componentes as restrictive for delete using (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.combo_componentes as restrictive for select using (not (select public.cliente_suspendido()));
