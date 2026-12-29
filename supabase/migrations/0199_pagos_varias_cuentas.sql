-- 0199: un solo pago puede salir de varias cuentas.
--
-- Cada cuenta deja su salida en movimientos_tesoreria con la misma referencia.
-- El registro (gasto, planilla, nómina, prima…) guarda en cuenta_id la primera;
-- lo que manda para anular, corregir y mostrar son los movimientos.
--   - guardar_operacion: tablas de nómina, obligaciones y pagos mensuales, y los
--     pasos salidas, abono_proveedor y prestaciones.
--   - Anular un pago de nómina, unas prestaciones o un gasto devuelve a cada
--     cuenta lo que salió de ella (antes, todo a una sola).
--   - Corregir la seguridad social con varias cuentas pide cuánto sale de cada
--     una (antes ponía el valor completo en todas).
--   - El aviso de gasto nombra todas las cuentas.
-- Los pagos a proveedor quedan como un abono por cuenta: cada uno se anula solo.

-- p_cuentas = [{"cuenta_id": "…", "monto": 0}]: de esta empresa, sin repetir,
-- sin valores en cero y sumando exactamente el total.
create or replace function public._validar_cuentas_pago(p_empresa uuid, p_cuentas jsonb, p_total numeric) returns void
language plpgsql stable security invoker set search_path to 'public' as $$
declare v_n integer; v_distintas integer; v_malas integer; v_suma numeric;
begin
  if jsonb_typeof(p_cuentas) is distinct from 'array' or jsonb_array_length(p_cuentas) = 0 then raise exception 'Escoja de qué cuenta sale la plata'; end if;
  select count(*), count(distinct x->>'cuenta_id'), count(*) filter (where coalesce((x->>'monto')::numeric, 0) <= 0 or c.id is null), sum((x->>'monto')::numeric)
    into v_n, v_distintas, v_malas, v_suma
    from jsonb_array_elements(p_cuentas) x left join public.cuentas c on c.id = (x->>'cuenta_id')::uuid and c.empresa_id = p_empresa;
  if v_malas > 0 then raise exception 'Escoja la cuenta y escriba el valor que sale de cada una'; end if;
  if v_distintas < v_n then raise exception 'Hay una cuenta repetida'; end if;
  if v_suma is distinct from p_total then raise exception 'Lo que sale de las cuentas no suma el valor del pago'; end if;
end $$;
revoke all on function public._validar_cuentas_pago(uuid, jsonb, numeric) from public, anon;
grant execute on function public._validar_cuentas_pago(uuid, jsonb, numeric) to authenticated;

-- Devuelve a cada cuenta lo que salió de ella por un registro. La salida
-- original no se borra: queda la entrada de la anulación con fecha de hoy.
create or replace function public._devolver_salidas(p_empresa uuid, p_tipo text, p_referencia uuid, p_concepto text) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  select p_empresa, cuenta_id, (now() at time zone 'America/Bogota')::date, 'entrada', sum(case when tipo = 'salida' then monto else -monto end), p_concepto, p_tipo, p_referencia
    from public.movimientos_tesoreria
   where empresa_id = p_empresa and referencia_tipo = p_tipo and referencia_id = p_referencia
   group by cuenta_id having sum(case when tipo = 'salida' then monto else -monto end) > 0;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public._devolver_salidas(uuid, text, uuid, text) from public, anon, authenticated;

-- "Caja General $1.942.519 y Katherin $210.000" (con una sola, solo el nombre).
create or replace function public._texto_cuentas(p_cuentas jsonb) returns text
language sql stable security definer set search_path to 'public' as $$
  select case when count(*) <= 1 then min(c.nombre)
    else string_agg(c.nombre || ' ' || public._pesos((x->>'monto')::numeric), ' y ' order by (x->>'monto')::numeric desc, c.nombre) end
  from jsonb_array_elements(coalesce(p_cuentas, '[]')) x join public.cuentas c on c.id = (x->>'cuenta_id')::uuid
$$;
revoke all on function public._texto_cuentas(jsonb) from public, anon, authenticated;

create or replace function public._salidas_de(p_tipo text, p_referencia uuid) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('cuenta_id', cuenta_id, 'monto', monto) order by monto desc), '[]')
  from public.movimientos_tesoreria where referencia_tipo = p_tipo and referencia_id = p_referencia and tipo = 'salida'
$$;
revoke all on function public._salidas_de(text, uuid) from public, anon, authenticated;

-- ── Seguridad social ─────────────────────────────────────────────────────
-- Faltaba este tipo: la corrección de una planilla nunca alcanzaba a guardarse.
alter table public.correcciones drop constraint if exists correcciones_tipo_check;
alter table public.correcciones add constraint correcciones_tipo_check
  check (tipo in ('despacho', 'compra', 'abono_proveedor', 'nomina_pago', 'cerrar_credito', 'cambio', 'transferencia', 'seguridad_social'));

drop function if exists public.corregir_seguridad_social(uuid, numeric, text, text);
create function public.corregir_seguridad_social(p_id uuid, p_valor numeric, p_motivo text, p_usuario text, p_cuentas jsonb default null) returns void
language plpgsql security definer set search_path to 'public' as $$
declare s record; v_antes jsonb; v_despues jsonb; v_concepto text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede corregir'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se corrige'; end if;
  if p_valor is null or p_valor <= 0 then raise exception 'Escriba el valor real de la planilla'; end if;
  select * into s from nomina_seguridad_social where id = p_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found or s.anulado then raise exception 'Planilla no encontrada'; end if;
  v_antes := public._salidas_de('seguridad_social', s.id);
  if p_cuentas is null then
    if jsonb_array_length(v_antes) > 1 then raise exception 'Esta planilla salió de varias cuentas. Actualice la pantalla y escriba cuánto salió de cada una.'; end if;
    v_despues := case when jsonb_array_length(v_antes) = 1 then jsonb_build_array(jsonb_build_object('cuenta_id', v_antes->0->>'cuenta_id', 'monto', p_valor)) else '[]'::jsonb end;
  else
    perform public._validar_cuentas_pago(s.empresa_id, p_cuentas, p_valor);
    v_despues := p_cuentas;
  end if;
  if s.valor = p_valor and jsonb_array_length(v_antes) = jsonb_array_length(v_despues) and not exists (
    select 1 from jsonb_array_elements(v_despues) d where not exists (
      select 1 from jsonb_array_elements(v_antes) a where a->>'cuenta_id' = d->>'cuenta_id' and (a->>'monto')::numeric = (d->>'monto')::numeric)) then
    raise exception 'No hay cambios: el valor y las cuentas son los mismos';
  end if;

  perform set_config('maissy.motivo', trim(p_motivo), true);
  select concepto into v_concepto from movimientos_tesoreria where referencia_tipo = 'seguridad_social' and referencia_id = s.id and tipo = 'salida' order by created_at limit 1;
  update nomina_seguridad_social set valor = p_valor, cuenta_id = coalesce((v_despues->0->>'cuenta_id')::uuid, cuenta_id) where id = s.id;
  -- Queda una salida por cuenta: se quita la que ya no va y la que esté repetida.
  delete from movimientos_tesoreria m where m.referencia_tipo = 'seguridad_social' and m.referencia_id = s.id and m.tipo = 'salida'
    and (not exists (select 1 from jsonb_array_elements(v_despues) d where (d->>'cuenta_id')::uuid = m.cuenta_id)
      or exists (select 1 from movimientos_tesoreria o where o.referencia_tipo = 'seguridad_social' and o.referencia_id = s.id and o.tipo = 'salida'
        and o.cuenta_id = m.cuenta_id and (o.created_at, o.id) < (m.created_at, m.id)));
  update movimientos_tesoreria m set monto = (d->>'monto')::numeric from jsonb_array_elements(v_despues) d
    where m.referencia_tipo = 'seguridad_social' and m.referencia_id = s.id and m.tipo = 'salida' and m.cuenta_id = (d->>'cuenta_id')::uuid and m.monto <> (d->>'monto')::numeric;
  insert into movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  select s.empresa_id, (d->>'cuenta_id')::uuid, s.fecha, 'salida', (d->>'monto')::numeric, coalesce(v_concepto, 'Seguridad social de ' || s.periodo), 'seguridad_social', s.id
    from jsonb_array_elements(v_despues) d
   where not exists (select 1 from movimientos_tesoreria m where m.referencia_tipo = 'seguridad_social' and m.referencia_id = s.id and m.tipo = 'salida' and m.cuenta_id = (d->>'cuenta_id')::uuid);
  insert into correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (s.empresa_id, 'seguridad_social', s.id, trim(p_motivo), jsonb_build_object('valor', s.valor, 'cuenta', public._texto_cuentas(v_antes)),
    jsonb_build_object('valor', p_valor, 'cuenta', public._texto_cuentas(v_despues)), p_usuario);
  perform set_config('maissy.motivo', '', true);
end $$;
revoke all on function public.corregir_seguridad_social(uuid, numeric, text, text, jsonb) from public, anon;
grant execute on function public.corregir_seguridad_social(uuid, numeric, text, text, jsonb) to authenticated;

-- ── Nómina ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.anular_pago_nomina(p_pago_id uuid, p_motivo text, p_usuario text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pg record; v_nombre text; t jsonb;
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
  update public.nomina_primas set anulado = true, anulado_por = p_usuario where nomina_pago_id = pg.id and not anulado;
  perform public._devolver_salidas(pg.empresa_id, 'nomina', pg.id, 'Anulación: nómina de ' || coalesce(v_nombre, 'empleado'));
  insert into public.correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (pg.empresa_id, 'nomina_pago', pg.id, trim(p_motivo), to_jsonb(pg), '{"anulado": true}'::jsonb, p_usuario);
  delete from public.nomina_pagos where id = pg.id;
end $function$;
revoke all on function public.anular_pago_nomina(uuid, text, text) from public, anon;
grant execute on function public.anular_pago_nomina(uuid, text, text) to authenticated;

-- ── Prestaciones ─────────────────────────────────────────────────────────
drop function if exists public.pagar_prestaciones(uuid, uuid, date, jsonb, text, text);
create or replace function public.pagar_prestaciones(p_empleado uuid, p_cuenta uuid, p_fecha date, p_datos jsonb, p_motivo text, p_soporte text default null, p_cuentas jsonb DEFAULT NULL::jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $function$
declare e record; v_id uuid; v_ces numeric := round(coalesce((p_datos ->> 'cesantias')::numeric, 0)); v_int numeric := round(coalesce((p_datos ->> 'intereses')::numeric, 0));
  v_vac numeric := round(coalesce((p_datos ->> 'vacaciones')::numeric, 0)); v_txt text;
  v_cuentas jsonb := coalesce(p_cuentas, jsonb_build_array(jsonb_build_object('cuenta_id', p_cuenta, 'monto', v_ces + v_int + v_vac)));
begin
  if coalesce(public.jwt_rol(), '') <> 'admin' then raise exception 'Su usuario no puede pagar prestaciones'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  select id, nombre, empresa_id into e from public.empleados where id = p_empleado;
  if e.id is null or not (e.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Empleado no válido'; end if;
  if exists (select 1 from jsonb_array_elements(v_cuentas) x where not exists (select 1 from public.cuentas where id = (x->>'cuenta_id')::uuid and empresa_id = e.empresa_id and estado)) then raise exception 'Cuenta no válida'; end if;
  if p_fecha is null or p_fecha > (now() at time zone 'America/Bogota')::date then raise exception 'La fecha de pago no puede ser futura'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba el motivo del pago'; end if;
  if least(v_ces, v_int, v_vac) < 0 or v_ces + v_int + v_vac <= 0 then raise exception 'Escriba el valor pagado'; end if;
  perform public._validar_cuentas_pago(e.empresa_id, v_cuentas, v_ces + v_int + v_vac);
  insert into public.nomina_prestaciones (empresa_id, empleado_id, fecha, cuenta_id, cesantias, intereses, ces_desde, ces_hasta, ces_base, vacaciones, vac_desde, vac_hasta, vac_base, motivo, soporte_url, registrado_por)
  values (e.empresa_id, e.id, p_fecha, (v_cuentas->0->>'cuenta_id')::uuid, v_ces, v_int,
    case when v_ces + v_int > 0 then (p_datos ->> 'ces_desde')::date end, case when v_ces + v_int > 0 then (p_datos ->> 'ces_hasta')::date end, case when v_ces + v_int > 0 then (p_datos ->> 'ces_base')::numeric end,
    v_vac, case when v_vac > 0 then (p_datos ->> 'vac_desde')::date end, case when v_vac > 0 then (p_datos ->> 'vac_hasta')::date end, case when v_vac > 0 then (p_datos ->> 'vac_base')::numeric end,
    trim(p_motivo), nullif(p_soporte, ''), public._responsable_actual())
  returning id into v_id;
  v_txt := concat_ws(', ', case when v_ces > 0 then 'cesantías' end, case when v_int > 0 then 'intereses de cesantías' end, case when v_vac > 0 then 'vacaciones' end);
  insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  select e.empresa_id, (x->>'cuenta_id')::uuid, p_fecha, 'salida', (x->>'monto')::numeric, upper(left(v_txt, 1)) || substr(v_txt, 2) || ' - ' || e.nombre, 'nomina', v_id
    from jsonb_array_elements(v_cuentas) x;
  return v_id;
end $function$;
revoke all on function public.pagar_prestaciones(uuid, uuid, date, jsonb, text, text, jsonb) from public, anon;
grant execute on function public.pagar_prestaciones(uuid, uuid, date, jsonb, text, text, jsonb) to authenticated;

create or replace function public.anular_prestaciones(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare x record; v_nombre text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if length(coalesce(trim(p_motivo), '')) < 10 then raise exception 'Escriba el motivo de la anulación (mínimo 10 caracteres)'; end if;
  select * into x from public.nomina_prestaciones where id = p_id for update;
  if x.id is null or not (x.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Pago no encontrado'; end if;
  if x.anulado then raise exception 'Ese pago ya está anulado'; end if;
  select nombre into v_nombre from public.empleados where id = x.empleado_id;
  update public.nomina_prestaciones set anulado = true, anulado_por = public._responsable_actual(), anulado_motivo = trim(p_motivo), anulado_at = now() where id = p_id;
  perform public._devolver_salidas(x.empresa_id, 'nomina', x.id, 'Anulación: prestaciones de ' || coalesce(v_nombre, 'empleado'));
end $function$;

-- ── Gastos ───────────────────────────────────────────────────────────────
-- Antes eran dos envíos (marcar anulado y devolver la plata): si el segundo
-- fallaba, el gasto quedaba anulado sin que la plata volviera.
create or replace function public.anular_gasto(p_id uuid, p_motivo text, p_usuario text) returns void
language plpgsql security definer set search_path to 'public' as $$
declare g record;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se anula'; end if;
  select * into g from public.gastos_admin where id = p_id for update;
  if g.id is null or not (g.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Gasto no encontrado'; end if;
  if g.anulado then raise exception 'Ese gasto ya está anulado'; end if;
  perform set_config('maissy.motivo', trim(p_motivo), true);
  update public.gastos_admin set anulado = true, anulado_por = p_usuario, anulado_motivo = trim(p_motivo) where id = g.id;
  perform public._devolver_salidas(g.empresa_id, 'gasto', g.id, 'Anulación de gasto: ' || g.categoria || coalesce(' - ' || nullif(trim(g.descripcion), ''), ''));
  perform set_config('maissy.motivo', '', true);
end $$;
revoke all on function public.anular_gasto(uuid, text, text) from public, anon;
grant execute on function public.anular_gasto(uuid, text, text) to authenticated;

-- El aviso sale al terminar el guardado, cuando ya están todas las salidas.
create or replace function public._aviso_gasto() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.cuenta_id is null or coalesce(new.anulado, false) then return null; end if;
  perform _avisar(new.empresa_id, 'gasto', 'Gasto registrado',
    concat_ws(' · ', _pesos(new.valor), new.categoria || coalesce(': ' || nullif(trim(new.descripcion), ''), ''),
      'Sale de ' || coalesce(_texto_cuentas(_salidas_de('gasto', new.id)), (select nombre from cuentas where id = new.cuenta_id)),
      'Registró ' || nullif(new.registrado_por, ''), case when new.fecha <> (now() at time zone 'America/Bogota')::date then 'Fecha ' || to_char(new.fecha, 'DD/MM') end),
    '/caja?cuenta=' || new.cuenta_id, 'gasto-' || new.id, null, null, new.valor);
  return null;
exception when others then
  raise warning 'aviso de gasto: %', sqlerrm;
  return null;
end $$;
drop trigger if exists aviso_gasto on public.gastos_admin;
create constraint trigger aviso_gasto after insert on public.gastos_admin deferrable initially deferred for each row execute function public._aviso_gasto();

-- ── guardar_operacion: la misma de 0198 con las tablas y los pasos nuevos ─
-- p_pasos, en orden:
--   {op:'crear',   tabla, filas:[{…}], como:'v1'}     como: guarda numero e id de la primera fila
--   {op:'cambiar', tabla, donde:{…}, valores:{…}, minimo:1, aviso:'…'}
--   {op:'quitar',  tabla, donde:{…}, minimo:0}
--   {op:'saldo_proveedor', empresa_id, proveedor_id, suma, crear:true, tope_cero, exigir_saldo}
--   {op:'separar_cambio', novedad, cantidad, como:'n'}   {op:'reponer_cambio', novedad, cantidad, usuario}
--   {op:'nota_credito', cartera_id, valor, fecha, nota, usuario}
--   {op:'quitar_consumo', venta_id}
--   {op:'abono_credito', cartera_id, empresa_id, valor}   valor negativo: devuelve un abono anterior
--   {op:'ajustar_credito', cartera_id, empresa_id, valor_original}   el saldo se mueve con la diferencia
--   {op:'cruce', despacho_id, proveedor_id, valor, fecha, nota, usuario}   {op:'deshacer_cruce', despacho_id}
--   {op:'confirmar_liquidacion', ids, empresa_id, estados:{id: estado que tenía}}   en una sola actualización: el aviso sale una vez
--   {op:'cerrar_reapertura', ids, usuario}   {op:'corregir_despacho', despacho_id, cambios, motivo}
--   {op:'salidas', empresa_id, cuentas:[{cuenta_id, monto}], total, fecha, concepto, referencia_tipo, referencia_id}   una salida por cuenta; deben sumar el total
--   {op:'abono_proveedor', proveedor_id, cuenta_id, valor, fecha, nota, usuario, compra_ids, pagado_por, cuenta_destino, como:'a'}   uno por cuenta
--   {op:'prestaciones', empleado_id, cuentas, fecha, datos, motivo, soporte}
-- En los textos, {{v1}} es el número de esa venta con 8 cifras y {{v1.id}} su id.
-- Si un paso no alcanza su mínimo de filas, se deshace toda la operación.
create or replace function public.guardar_operacion(
  p_id uuid, p_empresa_id uuid, p_tipo text, p_pasos jsonb, p_usuario text default null
) returns jsonb language plpgsql security invoker set search_path to 'public' as $$
declare
  c_tablas constant text[] := array['ventas_encab','ventas_detalle','inventario_mov','lotes_salida','cartera_fiados','consumos_empleado',
    'transferencias_ruta','movimientos_tesoreria','clientes','domicilios','domicilios_detalle','novedades','gastos_admin','correcciones',
    'produccion_lotes','produccion_detalle','produccion_muestras_peso','produccion_cochadas','produccion_dias','rutero',
    'liquidaciones','liquidaciones_detalle','liquidaciones_fiados','liquidaciones_gastos','liquidaciones_descuentos','liquidaciones_borrador',
    'obsequios','transferencias_mercancia','despachos_encab','despachos_detalle','configuracion','nomina_a_favor','alertas_admin',
    'nomina_pagos','nomina_primas','nomina_prestamos','nomina_prestamos_abonos','nomina_incapacidades','nomina_aplazados','cargos_empleado','nomina_seguridad_social',
    'obligaciones_pagos','obligaciones_financieras','gastos_programados'];
  v_paso jsonb; v_res jsonb := '{}'; v_tabla text; v_cols text; v_sets text; v_cond text; v_n integer; v_fila jsonb; v_id uuid; v_saldo numeric; v_k text; v_prev jsonb;
begin
  if not (p_empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Empresa no permitida'; end if;
  if jsonb_typeof(p_pasos) is distinct from 'array' or jsonb_array_length(p_pasos) = 0 then raise exception 'La operación está vacía'; end if;

  insert into public.operaciones (id, empresa_id, tipo, usuario) values (p_id, p_empresa_id, p_tipo, p_usuario) on conflict (id) do nothing;
  if not found then
    select resultado into v_prev from public.operaciones where id = p_id and empresa_id = p_empresa_id;
    if v_prev is null then raise exception 'Operación no permitida'; end if;
    return jsonb_build_object('estado', 'ya_estaba', 'resultado', v_prev);
  end if;

  for v_paso in select * from jsonb_array_elements(p_pasos) loop
    for v_k in select jsonb_object_keys(v_res) loop
      v_paso := replace(replace(v_paso::text, '{{' || v_k || '}}', lpad(coalesce(v_res -> v_k ->> 'numero', ''), 8, '0')),
        '{{' || v_k || '.id}}', coalesce(v_res -> v_k ->> 'id', ''))::jsonb;
    end loop;
    v_n := null;

    if v_paso->>'op' in ('crear', 'cambiar', 'quitar') then
      v_tabla := v_paso->>'tabla';
      if v_tabla is null or not (v_tabla = any (c_tablas)) then raise exception 'Tabla no permitida: %', v_tabla; end if;
    end if;
    if v_paso->>'op' in ('cambiar', 'quitar') then
      if coalesce(v_paso->'donde', '{}') = '{}' then raise exception 'Falta la condición'; end if;
      select string_agg(format('t.%1$I is not distinct from d.%1$I', k), ' and ') into v_cond from jsonb_object_keys(v_paso->'donde') k;
    end if;

    case v_paso->>'op'
    when 'crear' then
      if jsonb_array_length(v_paso->'filas') = 0 then continue; end if;
      select string_agg(distinct format('%I', k), ', ') into v_cols from jsonb_array_elements(v_paso->'filas') f, jsonb_object_keys(f) k;
      -- Solo se lee lo creado cuando hace falta su número: hay roles que pueden
      -- registrar en una tabla y no verla.
      if v_paso ? 'como' then
        execute format('with n as (insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) returning *)
          select (select to_jsonb(n) from n limit 1), (select count(*) from n)', v_tabla, v_cols) into v_fila, v_n using v_paso->'filas';
        v_res := v_res || jsonb_build_object(v_paso->>'como', jsonb_build_object('id', v_fila->'id', 'numero', v_fila->'numero'));
      else
        execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1)', v_tabla, v_cols) using v_paso->'filas';
        get diagnostics v_n = row_count;
      end if;
      if v_n <> jsonb_array_length(v_paso->'filas') then raise exception 'No se guardaron todos los renglones'; end if;
    when 'cambiar' then
      select string_agg(format('%1$I = v.%1$I', k), ', ') into v_sets from jsonb_object_keys(v_paso->'valores') k;
      execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) v, jsonb_populate_record(null::public.%1$I, $2) d where %3$s', v_tabla, v_sets, v_cond)
        using v_paso->'valores', v_paso->'donde';
      get diagnostics v_n = row_count;
    when 'quitar' then
      execute format('delete from public.%1$I t using jsonb_populate_record(null::public.%1$I, $1) d where %2$s', v_tabla, v_cond) using v_paso->'donde';
      get diagnostics v_n = row_count;
    when 'saldo_proveedor' then
      select id, coalesce(total_pendiente, 0) into v_id, v_saldo from public.facturas_proveedores
        where empresa_id = (v_paso->>'empresa_id')::uuid and proveedor_id = (v_paso->>'proveedor_id')::uuid and estado = 'pendiente' limit 1 for update;
      if (v_paso->>'exigir_saldo')::boolean and coalesce(v_saldo, 0) + (v_paso->>'suma')::numeric < 0 then
        raise exception 'Lo que se le debe al proveedor cambió y ya no alcanza para este descuento. Actualice la pantalla y revise.';
      end if;
      if v_id is not null then
        update public.facturas_proveedores set updated_at = now(),
          total_pendiente = case when (v_paso->>'tope_cero')::boolean then greatest(0, v_saldo + (v_paso->>'suma')::numeric) else v_saldo + (v_paso->>'suma')::numeric end
        where id = v_id;
      elsif coalesce((v_paso->>'crear')::boolean, true) then
        insert into public.facturas_proveedores (empresa_id, proveedor_id, total_pendiente, estado)
        values ((v_paso->>'empresa_id')::uuid, (v_paso->>'proveedor_id')::uuid, (v_paso->>'suma')::numeric, 'pendiente');
      end if;
    when 'separar_cambio' then
      v_id := public.separar_cambio((v_paso->>'novedad')::uuid, (v_paso->>'cantidad')::numeric);
      v_res := v_res || jsonb_build_object(v_paso->>'como', jsonb_build_object('id', v_id));
    when 'reponer_cambio' then
      perform public.reponer_cambio((v_paso->>'novedad')::uuid, (v_paso->>'cantidad')::numeric, v_paso->>'usuario');
    when 'nota_credito' then
      perform public.nota_credito_cartera((v_paso->>'cartera_id')::uuid, (v_paso->>'valor')::numeric, (v_paso->>'fecha')::date, v_paso->>'nota', v_paso->>'usuario');
    when 'quitar_consumo' then
      perform public._quitar_consumo_venta((v_paso->>'venta_id')::uuid);
    when 'abono_credito' then
      v_saldo := (v_paso->>'valor')::numeric;
      if v_saldo < 0 then
        update public.cartera_fiados set saldo = least(valor_original, coalesce(saldo, 0) - v_saldo), estado = 'pendiente', fecha_pagado = null
        where id = (v_paso->>'cartera_id')::uuid and empresa_id = (v_paso->>'empresa_id')::uuid;
      else
        update public.cartera_fiados set saldo = greatest(0, coalesce(saldo, 0) - v_saldo),
          estado = case when coalesce(saldo, 0) - v_saldo <= 0 then 'pagado' else 'pendiente' end,
          fecha_pagado = case when coalesce(saldo, 0) - v_saldo <= 0 then now() end
        where id = (v_paso->>'cartera_id')::uuid and empresa_id = (v_paso->>'empresa_id')::uuid;
      end if;
      get diagnostics v_n = row_count;
    when 'ajustar_credito' then
      update public.cartera_fiados set saldo = greatest(0, coalesce(saldo, 0) + (v_paso->>'valor_original')::numeric - valor_original), valor_original = (v_paso->>'valor_original')::numeric
      where id = (v_paso->>'cartera_id')::uuid and empresa_id = (v_paso->>'empresa_id')::uuid;
      get diagnostics v_n = row_count;
    when 'cruce' then
      perform public.cruzar_liquidacion_proveedor((v_paso->>'despacho_id')::uuid, (v_paso->>'proveedor_id')::uuid, (v_paso->>'valor')::numeric, (v_paso->>'fecha')::date, v_paso->>'nota', v_paso->>'usuario');
    when 'deshacer_cruce' then
      perform public.deshacer_cruce_liquidacion((v_paso->>'despacho_id')::uuid);
    when 'corregir_despacho' then
      perform public.corregir_despacho((v_paso->>'despacho_id')::uuid, v_paso->'cambios', v_paso->>'motivo');
    when 'confirmar_liquidacion' then
      update public.despachos_encab set estado = 'liquidado'
      where id in (select k::uuid from jsonb_array_elements_text(v_paso->'ids') k) and empresa_id = (v_paso->>'empresa_id')::uuid
        and estado = coalesce(v_paso->'estados'->>(id::text), estado);
      get diagnostics v_n = row_count;
      if v_n <> jsonb_array_length(v_paso->'ids') then
        raise exception 'Esta ruta cambió mientras se guardaba (otra persona la confirmó o el vendedor la envió de nuevo). Ábrala otra vez y revise.';
      end if;
    when 'cerrar_reapertura' then
      perform public.cerrar_reapertura(array(select jsonb_array_elements_text(v_paso->'ids'))::uuid[], v_paso->>'usuario');
    when 'salidas' then
      perform public._validar_cuentas_pago((v_paso->>'empresa_id')::uuid, v_paso->'cuentas', (v_paso->>'total')::numeric);
      insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
      select (v_paso->>'empresa_id')::uuid, (x->>'cuenta_id')::uuid, (v_paso->>'fecha')::date, 'salida', (x->>'monto')::numeric, v_paso->>'concepto', v_paso->>'referencia_tipo', (v_paso->>'referencia_id')::uuid
        from jsonb_array_elements(v_paso->'cuentas') x;
    when 'abono_proveedor' then
      -- cuenta_destino solo cuando el proveedor es otra empresa del grupo (0179).
      if v_paso->>'cuenta_destino' is not null then
        v_saldo := public.abonar_proveedor(p_proveedor_id => (v_paso->>'proveedor_id')::uuid, p_valor => (v_paso->>'valor')::numeric, p_cuenta_id => (v_paso->>'cuenta_id')::uuid,
          p_fecha => (v_paso->>'fecha')::date, p_nota => v_paso->>'nota', p_usuario => v_paso->>'usuario',
          p_compra_ids => (select array_agg(k::uuid) from jsonb_array_elements_text(coalesce(nullif(v_paso->'compra_ids', 'null'), '[]')) k),
          p_pagado_por => (v_paso->>'pagado_por')::uuid, p_cuenta_destino => (v_paso->>'cuenta_destino')::uuid);
      else
        v_saldo := public.abonar_proveedor(p_proveedor_id => (v_paso->>'proveedor_id')::uuid, p_valor => (v_paso->>'valor')::numeric, p_cuenta_id => (v_paso->>'cuenta_id')::uuid,
          p_fecha => (v_paso->>'fecha')::date, p_nota => v_paso->>'nota', p_usuario => v_paso->>'usuario',
          p_compra_ids => (select array_agg(k::uuid) from jsonb_array_elements_text(coalesce(nullif(v_paso->'compra_ids', 'null'), '[]')) k),
          p_pagado_por => (v_paso->>'pagado_por')::uuid);
      end if;
      if v_paso ? 'como' then v_res := v_res || jsonb_build_object(v_paso->>'como', jsonb_build_object('saldo', v_saldo)); end if;
    when 'prestaciones' then
      perform public.pagar_prestaciones((v_paso->>'empleado_id')::uuid, null, (v_paso->>'fecha')::date, v_paso->'datos', v_paso->>'motivo', v_paso->>'soporte', v_paso->'cuentas');
    else raise exception 'Paso desconocido: %', v_paso->>'op';
    end case;

    if v_n is not null and v_n < coalesce((v_paso->>'minimo')::integer, 0) then
      raise exception '%', coalesce(v_paso->>'aviso', 'Los datos cambiaron mientras se guardaba. Actualice la pantalla y revise.');
    end if;
  end loop;

  update public.operaciones set resultado = v_res where id = p_id;
  return jsonb_build_object('estado', 'guardada', 'resultado', v_res);
end;
$$;
revoke all on function public.guardar_operacion(uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function public.guardar_operacion(uuid, uuid, text, jsonb, text) to authenticated;
