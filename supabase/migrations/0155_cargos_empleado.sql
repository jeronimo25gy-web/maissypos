-- Cargos a un empleado: lo que la empresa no asume y se le descuenta en nómina.
-- Primer origen: faltantes de inventario (Ajustes de inventario > Cargar a un
-- empleado). Al costo. El cargo queda "cargado" y sale como descuento en cada
-- quincena hasta que se paga una nómina con él ("descontado"); si se anula ese
-- pago vuelve a "cargado". Gerencia puede anularlo mientras no se haya descontado.
-- En Finanzas, lo cargado resta de la pérdida por diferencias de inventario.

create table if not exists public.cargos_empleado (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  empleado_id uuid not null references public.empleados(id),
  origen text not null default 'faltante_inventario',
  divergencia_id uuid references public.divergencias_inventario(id),
  sku text,
  cantidad numeric,
  costo_unitario numeric,
  valor numeric not null check (valor > 0),
  fecha date not null default ((now() at time zone 'America/Bogota')::date),
  concepto text not null,
  estado text not null default 'cargado' check (estado in ('cargado', 'descontado', 'anulado')),
  nomina_pago_id uuid,
  creado_por text,
  anulado_por text,
  motivo_anulacion text,
  created_at timestamptz not null default now()
);
create index if not exists cargos_empleado_pendientes on public.cargos_empleado (empresa_id, empleado_id) where estado = 'cargado';
create index if not exists cargos_empleado_divergencia on public.cargos_empleado (divergencia_id);

alter table public.cargos_empleado enable row level security;
create policy empresa_select on public.cargos_empleado for select using (empresa_id = any (public.jwt_empresa_ids()) and coalesce(public.jwt_rol(), '') <> 'vendedor');
-- Se crean y anulan por las funciones; nómina solo los marca descontados.
create policy admin_update on public.cargos_empleado for update using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin') with check (empresa_id = any (public.jwt_empresa_ids()));
create policy solo_lectura_upd on public.cargos_empleado as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.cargos_empleado as restrictive for select using (not (select public.cliente_suspendido()));

-- Aprueba el faltante tal como se contó y le carga al empleado las unidades
-- indicadas (todas o parte), al costo del producto.
create or replace function public.aprobar_y_cargar_faltante(p_divergencia_id uuid, p_empleado_id uuid, p_cantidad numeric, p_usuario text)
returns uuid language plpgsql security definer set search_path = public as $$
declare d record; e record; v_costo numeric; v_nombre text; v_id uuid; v_faltante numeric;
begin
  if not public.jwt_puede_aprobar_inventario() then raise exception 'No tienes permiso para aprobar ajustes de inventario'; end if;
  select * into d from divergencias_inventario where id = p_divergencia_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found then raise exception 'Ajuste no encontrado'; end if;
  if d.estado <> 'pendiente' then raise exception 'Este ajuste ya fue resuelto'; end if;
  v_faltante := d.cantidad_sistema - d.cantidad_fisica;
  if v_faltante <= 0 then raise exception 'Solo se puede cargar un faltante'; end if;
  if p_cantidad is null or p_cantidad <= 0 or p_cantidad > v_faltante then raise exception 'La cantidad a cargar debe estar entre 0 y %', v_faltante; end if;
  select * into e from empleados where id = p_empleado_id and empresa_id = d.empresa_id and activo;
  if not found then raise exception 'Empleado no encontrado o inactivo'; end if;
  select nombre, coalesce(nullif(costo_compra, 0), nullif((d.desglose ->> 'costo')::numeric, 0)) into v_nombre, v_costo
    from productos where sku = d.sku and empresa_id = d.empresa_id;
  v_costo := coalesce(v_costo, nullif((d.desglose ->> 'costo')::numeric, 0));
  if v_costo is null then raise exception 'El producto no tiene costo; póngalo en Maestros antes de cargarlo'; end if;

  perform public.aprobar_divergencia_inventario(p_divergencia_id, d.cantidad_fisica,
    'Faltante de ' || p_cantidad || ' cargado a ' || e.nombre, p_usuario);

  insert into cargos_empleado (empresa_id, empleado_id, origen, divergencia_id, sku, cantidad, costo_unitario, valor, concepto, creado_por)
  values (d.empresa_id, e.id, 'faltante_inventario', d.id, d.sku, p_cantidad, v_costo, round(p_cantidad * v_costo),
    'Faltante de inventario: ' || p_cantidad || ' ' || coalesce(v_nombre, d.sku) || ' (conteo del ' || to_char(d.fecha, 'DD/MM') || ')', p_usuario)
  returning id into v_id;

  insert into audit_ajustes_inventario (empresa_id, divergencia_id, accion, usuario, detalle)
  values (d.empresa_id, d.id, 'cargada', p_usuario, 'Faltante de ' || p_cantidad || ' cargado a ' || e.nombre || ' por ' || round(p_cantidad * v_costo) || ' al costo');
  return v_id;
end $$;
grant execute on function public.aprobar_y_cargar_faltante(uuid, uuid, numeric, text) to authenticated;

create or replace function public.anular_cargo_empleado(p_cargo_id uuid, p_motivo text, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare c record;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se anula'; end if;
  select * into c from cargos_empleado where id = p_cargo_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found then raise exception 'Cargo no encontrado'; end if;
  if c.estado <> 'cargado' then raise exception 'Solo se anula un cargo que no se ha descontado en nómina'; end if;
  update cargos_empleado set estado = 'anulado', anulado_por = p_usuario, motivo_anulacion = trim(p_motivo) where id = c.id;
  if c.divergencia_id is not null then
    insert into audit_ajustes_inventario (empresa_id, divergencia_id, accion, usuario, detalle)
    values (c.empresa_id, c.divergencia_id, 'cargo_anulado', p_usuario, 'Se anuló el cargo de ' || c.valor || '. Motivo: ' || trim(p_motivo));
  end if;
end $$;
grant execute on function public.anular_cargo_empleado(uuid, text, text) to authenticated;

-- Anular un pago de nómina devuelve sus cargos a "cargado" (como las transferencias).
create or replace function public.anular_pago_nomina(p_pago_id uuid, p_motivo text, p_usuario text)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare pg record; v_hoy date := (now() at time zone 'America/Bogota')::date; v_nombre text; t jsonb;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se anula'; end if;
  select * into pg from public.nomina_pagos where id = p_pago_id for update;
  if pg.id is null or not (pg.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Pago no encontrado'; end if;
  select nombre into v_nombre from public.empleados where id = pg.empleado_id;

  if coalesce(pg.incapacidad_recobro, 0) > 0 then
    if jsonb_typeof(pg.detalle -> 'tramos') is distinct from 'array' then
      raise exception 'Este pago tiene incapacidad por cobrar a la EPS o ARL y no se puede anular desde aquí';
    end if;
    for t in select * from jsonb_array_elements(pg.detalle -> 'tramos') loop
      update public.nomina_incapacidades set valor_recobro = greatest(coalesce(valor_recobro, 0) - coalesce((t ->> 'recobro')::numeric, 0), 0)
      where id = (t ->> 'id')::uuid;
    end loop;
  end if;

  update public.nomina_prestamos set estado = 'activo'
  where id in (select prestamo_id from public.nomina_prestamos_abonos where nomina_pago_id = pg.id) and estado = 'pagado';
  delete from public.nomina_prestamos_abonos where nomina_pago_id = pg.id;

  update public.nomina_a_favor set estado = 'pendiente', nomina_pago_id = null where nomina_pago_id = pg.id;
  update public.transferencias_ruta set estado = 'cargada', nomina_pago_id = null where nomina_pago_id = pg.id;
  update public.cargos_empleado set estado = 'cargado', nomina_pago_id = null where nomina_pago_id = pg.id and estado = 'descontado';
  update public.nomina_aplazados set nomina_pago_id = null where nomina_pago_id = pg.id;

  if pg.cuenta_id is not null and exists (select 1 from public.movimientos_tesoreria where referencia_tipo = 'nomina' and referencia_id = pg.id) then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    values (pg.empresa_id, pg.cuenta_id, v_hoy, 'entrada', pg.neto_a_pagar, 'Anulación: nómina de ' || coalesce(v_nombre, 'empleado'), 'nomina', pg.id);
  end if;

  insert into public.correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (pg.empresa_id, 'nomina_pago', pg.id, trim(p_motivo), to_jsonb(pg), '{"anulado": true}'::jsonb, p_usuario);
  delete from public.nomina_pagos where id = pg.id;
end $function$;
