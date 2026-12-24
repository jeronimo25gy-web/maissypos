-- Cargar a un empleado un faltante del que después apareció una parte, también
-- cuando el ajuste ya estaba aprobado (24 dic: faltaban 5 Chocolo Abuelo, 2
-- habían salido en una ruta sin registrar; al corregir ese despacho las 2 se
-- descontaban otra vez y ya no había cómo cargar solo las 3 restantes).
-- En una sola operación: lo que apareció deja de contar como faltante y vuelve
-- al inventario, y el resto (o parte) se carga al empleado al costo.
-- Por aprobar: quien aprueba inventario. Ya aprobado: solo Gerencia y con motivo.

create or replace function public.cargar_faltante_inventario(
  p_divergencia_id uuid, p_empleado_id uuid, p_cantidad numeric,
  p_aparecieron numeric default 0, p_motivo text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  d record;
  e record;
  v_quien text := coalesce(public._responsable_actual(), 'Gerencia');
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_aparecieron numeric := coalesce(p_aparecieron, 0);
  v_quedo numeric;
  v_real numeric;
  v_faltante numeric;
  v_costo numeric;
  v_nombre text;
  v_id uuid;
begin
  select * into d from public.divergencias_inventario
  where id = p_divergencia_id and empresa_id = any (public.jwt_empresa_ids())
  for update;
  if not found then raise exception 'Ajuste no encontrado'; end if;

  if d.estado = 'pendiente' then
    if not public.jwt_puede_aprobar_inventario() then raise exception 'No tiene permiso para aprobar ajustes de inventario'; end if;
    v_quedo := d.cantidad_fisica;
  elsif d.estado = 'aprobado' then
    if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia carga un faltante ya aprobado'; end if;
    if v_motivo is null then raise exception 'Escriba el motivo del cargo'; end if;
    if exists (select 1 from public.cargos_empleado where divergencia_id = d.id and estado <> 'anulado') then
      raise exception 'Este faltante ya está cargado a un empleado: anule primero el cargo';
    end if;
    v_quedo := coalesce(d.cantidad_corregida, d.cantidad_fisica);
  else
    raise exception 'Este ajuste fue rechazado: corríjalo primero';
  end if;

  if v_aparecieron < 0 then raise exception 'Las unidades que aparecieron no pueden ser negativas'; end if;
  if v_aparecieron > 0 and v_motivo is null then raise exception 'Escriba dónde aparecieron las unidades'; end if;
  v_real := v_quedo + v_aparecieron;
  v_faltante := d.cantidad_sistema - v_real;
  if v_faltante <= 0 then raise exception 'No queda faltante para cargar'; end if;
  if p_cantidad is null or p_cantidad <= 0 or p_cantidad > v_faltante then
    raise exception 'La cantidad a cargar debe estar entre 0 y %', v_faltante;
  end if;

  select * into e from public.empleados where id = p_empleado_id and empresa_id = d.empresa_id and activo;
  if not found then raise exception 'Empleado no encontrado o inactivo'; end if;
  select nombre, nullif(costo_compra, 0) into v_nombre, v_costo
    from public.productos where sku = d.sku and empresa_id = d.empresa_id;
  v_costo := coalesce(v_costo, nullif((d.desglose ->> 'costo')::numeric, 0));
  if v_costo is null then raise exception 'El producto no tiene costo; póngalo en Maestros antes de cargarlo'; end if;

  if d.estado = 'pendiente' then
    perform public.aprobar_divergencia_inventario(d.id, v_real,
      concat_ws('. ', 'Faltante de ' || p_cantidad || ' cargado a ' || e.nombre,
        case when v_aparecieron > 0 then 'Aparecieron ' || v_aparecieron end, v_motivo), v_quien);
  elsif v_aparecieron > 0 then
    perform public.corregir_divergencia_inventario(d.id, v_real, 'Aparecieron ' || v_aparecieron || '. ' || v_motivo);
  end if;

  insert into public.cargos_empleado (empresa_id, empleado_id, origen, divergencia_id, sku, cantidad, costo_unitario, valor, concepto, creado_por)
  values (d.empresa_id, e.id, 'faltante_inventario', d.id, d.sku, p_cantidad, v_costo, round(p_cantidad * v_costo),
    'Faltante de inventario: ' || p_cantidad || ' ' || coalesce(v_nombre, d.sku) || ' (conteo del ' || to_char(d.fecha, 'DD/MM') || ')', v_quien)
  returning id into v_id;

  insert into public.audit_ajustes_inventario (empresa_id, divergencia_id, accion, usuario, detalle)
  values (d.empresa_id, d.id, 'cargada', v_quien,
    'Faltante de ' || p_cantidad || ' cargado a ' || e.nombre || ' por ' || round(p_cantidad * v_costo) || ' al costo' ||
    case when v_motivo is not null then '. Motivo: ' || v_motivo else '' end);
  return v_id;
end;
$$;

revoke all on function public.cargar_faltante_inventario(uuid, uuid, numeric, numeric, text) from public, anon;
grant execute on function public.cargar_faltante_inventario(uuid, uuid, numeric, numeric, text) to authenticated;
