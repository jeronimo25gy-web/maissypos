-- Gerencia corrige un ajuste de inventario ya resuelto (aprobado o rechazado),
-- por ejemplo uno aprobado por error. Solo se mueve la diferencia contra lo que
-- ya había quedado: el inventario no se toca a mano y queda la bitácora con
-- quién, cuándo y por qué. Si ese faltante está cargado a un empleado, primero
-- hay que anular el cargo.

alter table public.audit_ajustes_inventario drop constraint if exists audit_ajustes_inventario_accion_check;
alter table public.audit_ajustes_inventario add constraint audit_ajustes_inventario_accion_check
  check (accion = any (array['creada', 'aprobada', 'rechazada', 'cargada', 'cargo_anulado', 'corregida']));

create or replace function public.corregir_divergencia_inventario(p_divergencia_id uuid, p_cantidad_real numeric, p_motivo text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  d record;
  v_quien text := public._responsable_actual();
  v_antes numeric;
  v_ajuste numeric;
begin
  if not public.jwt_es_gerencia() then
    raise exception 'Solo Gerencia corrige un ajuste ya resuelto';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Escriba el motivo de la corrección';
  end if;
  if p_cantidad_real is null or p_cantidad_real < 0 then
    raise exception 'La cantidad real no puede ser negativa';
  end if;

  select * into d from public.divergencias_inventario
  where id = p_divergencia_id and empresa_id = any (public.jwt_empresa_ids())
  for update;
  if not found then raise exception 'Ajuste no encontrado'; end if;
  if d.estado not in ('aprobado', 'rechazado') then
    raise exception 'Este ajuste todavía está por aprobar';
  end if;
  if exists (select 1 from public.cargos_empleado where divergencia_id = d.id and estado <> 'anulado') then
    raise exception 'Este faltante está cargado a un empleado: anule primero el cargo';
  end if;

  -- Lo que quedó en bodega con la decisión anterior: aprobado = lo contado (o
  -- lo corregido); rechazado = lo que esperaba el sistema.
  v_antes := case when d.estado = 'aprobado' then coalesce(d.cantidad_corregida, d.cantidad_fisica) else d.cantidad_sistema end;
  v_ajuste := p_cantidad_real - v_antes;
  if v_ajuste = 0 and d.estado = 'aprobado' then
    raise exception 'Esa ya es la cantidad que quedó';
  end if;

  perform set_config('maissy.motivo', trim(p_motivo), true);
  if v_ajuste <> 0 then
    insert into public.inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia)
    values (d.empresa_id, d.sku, abs(v_ajuste), current_date,
      case when v_ajuste > 0 then 'entrada' else 'salida' end,
      'Ajuste por conteo del ' || d.fecha || ', corregido por ' || coalesce(v_quien, 'Gerencia'));
  end if;

  update public.divergencias_inventario set
    estado = 'aprobado',
    cantidad_corregida = p_cantidad_real,
    motivo_ajuste = trim(p_motivo)
  where id = d.id;

  insert into public.audit_ajustes_inventario (empresa_id, divergencia_id, accion, usuario, detalle)
  values (d.empresa_id, d.id, 'corregida', coalesce(v_quien, 'Gerencia'),
    'Había quedado en ' || v_antes || (case when d.estado = 'rechazado' then ' (rechazado)' else '' end) ||
    ', se corrigió a ' || p_cantidad_real || '. Motivo: ' || trim(p_motivo) || '. Ajuste de inventario: ' ||
    case when v_ajuste = 0 then 'ninguno' else (case when v_ajuste > 0 then 'entrada' else 'salida' end || ' de ' || abs(v_ajuste)) end);
  perform set_config('maissy.motivo', '', true);
end;
$$;

revoke all on function public.corregir_divergencia_inventario(uuid, numeric, text) from public, anon;
grant execute on function public.corregir_divergencia_inventario(uuid, numeric, text) to authenticated;
