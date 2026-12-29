-- 0198: la liquidación de rutas y el despacho también se guardan completos o no
-- se guardan. Es la misma función de 0197 con las tablas y los pasos que faltaban.
-- Los saldos de cartera se mueven en la base (sumando o restando), no con lo que
-- la pantalla había leído antes.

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
    'obsequios','transferencias_mercancia','despachos_encab','despachos_detalle','configuracion','nomina_a_favor','alertas_admin'];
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
