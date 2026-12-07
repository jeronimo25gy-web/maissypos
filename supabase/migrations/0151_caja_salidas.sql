-- Caja, único lugar desde donde sale la plata.

-- Pago de seguridad social (PILA): salud, pensión, ARL, caja y parafiscales.
-- No es gasto en Finanzas: los aportes ya entran a la nómina como provisión y
-- las deducciones del empleado ya están en el salario devengado. Aquí solo
-- sale la plata de la cuenta (movimientos_tesoreria.referencia_tipo
-- 'seguridad_social').
create table if not exists public.nomina_seguridad_social (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  periodo text not null check (periodo ~ '^\d{4}-\d{2}$'),
  fecha date not null,
  valor numeric not null check (valor > 0),
  cuenta_id uuid references public.cuentas(id),
  planilla text,
  notas text,
  registrado_por text,
  anulado boolean not null default false,
  anulado_por text,
  created_at timestamptz not null default now()
);
create index if not exists nomina_seguridad_social_empresa_periodo on public.nomina_seguridad_social (empresa_id, periodo);

alter table public.nomina_seguridad_social enable row level security;
create policy empresa_select on public.nomina_seguridad_social for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy admin_insert on public.nomina_seguridad_social for insert with check (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy gerencia_update on public.nomina_seguridad_social for update using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia()) with check (empresa_id = any (public.jwt_empresa_ids()));
create policy solo_lectura_ins on public.nomina_seguridad_social as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.nomina_seguridad_social as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.nomina_seguridad_social as restrictive for select using (not (select public.cliente_suspendido()));

drop trigger if exists candado_mes on public.nomina_seguridad_social;
create trigger candado_mes before insert or update or delete on public.nomina_seguridad_social for each row execute function public._candado_mes();

-- Renombrar una categoría de gastos: los gastos y los programados guardan el
-- nombre, así que cambian con ella (también en meses cerrados: no cambia
-- ningún valor, solo el nombre).
create or replace function public.renombrar_categoria_gasto(p_id uuid, p_nombre text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_cat record; v_nombre text := btrim(coalesce(p_nombre, ''));
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Solo administración cambia categorías'; end if;
  select * into v_cat from public.categorias_gasto where id = p_id;
  if v_cat.id is null or not (v_cat.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Categoría no encontrada'; end if;
  if v_nombre = '' then raise exception 'Escriba el nombre'; end if;
  if v_nombre = v_cat.nombre then return; end if;
  if exists (select 1 from public.categorias_gasto where empresa_id = v_cat.empresa_id and tipo = v_cat.tipo and id <> p_id and lower(nombre) = lower(v_nombre)) then
    raise exception 'Ya existe una categoría con ese nombre';
  end if;
  update public.categorias_gasto set nombre = v_nombre where id = p_id;
  if v_cat.tipo = 'admin' then
    perform set_config('maissy.cierre', 'abrir', true);
    update public.gastos_admin set categoria = v_nombre where empresa_id = v_cat.empresa_id and categoria = v_cat.nombre;
    update public.gastos_programados set categoria = v_nombre where empresa_id = v_cat.empresa_id and categoria = v_cat.nombre;
    perform set_config('maissy.cierre', '', true);
  end if;
end $$;
revoke all on function public.renombrar_categoria_gasto(uuid, text) from public, anon;
grant execute on function public.renombrar_categoria_gasto(uuid, text) to authenticated;
