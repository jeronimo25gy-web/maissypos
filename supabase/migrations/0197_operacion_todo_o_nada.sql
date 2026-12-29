-- 0197: una operación (venta, domicilio, devolución, cambio, cochada…) se
-- guarda completa o no se guarda, y repetir el envío no la duplica.
--
-- La pantalla arma los mismos renglones de siempre y los manda juntos con un
-- id propio. Corre con los permisos de quien la llama: las reglas de cada
-- tabla (empresa, rol, mes cerrado, firma, bitácora) aplican igual.

create table if not exists public.operaciones (
  id uuid primary key,
  empresa_id uuid not null,
  tipo text not null,
  resultado jsonb not null default '{}',
  usuario text,
  created_at timestamptz not null default now()
);
create index if not exists operaciones_empresa_idx on public.operaciones (empresa_id, created_at desc);
alter table public.operaciones enable row level security;
drop policy if exists operaciones_ver on public.operaciones;
create policy operaciones_ver on public.operaciones for select using (empresa_id = any (public.jwt_empresa_ids()));
drop policy if exists operaciones_crear on public.operaciones;
create policy operaciones_crear on public.operaciones for insert with check (empresa_id = any (public.jwt_empresa_ids()));
drop policy if exists operaciones_resultado on public.operaciones;
create policy operaciones_resultado on public.operaciones for update
  using (empresa_id = any (public.jwt_empresa_ids()) and created_at = now()) with check (empresa_id = any (public.jwt_empresa_ids()));
revoke all on public.operaciones from anon;

-- Al anular una venta descontada por nómina se quita el cargo al empleado. La
-- regla de la tabla no deja borrarlo desde la pantalla (y no avisaba).
create or replace function public._quitar_consumo_venta(p_venta uuid) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if not exists (select 1 from ventas_encab where id = p_venta and estado = 'anulada' and empresa_id = any (public.jwt_empresa_ids())) then
    raise exception 'La venta no está anulada';
  end if;
  delete from consumos_empleado where venta_id = p_venta;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public._quitar_consumo_venta(uuid) from public, anon;
grant execute on function public._quitar_consumo_venta(uuid) to authenticated;

-- p_pasos, en orden:
--   {op:'crear',   tabla, filas:[{…}], como:'v1'}     como: guarda numero e id de la primera fila
--   {op:'cambiar', tabla, donde:{…}, valores:{…}, minimo:1, aviso:'…'}
--   {op:'quitar',  tabla, donde:{…}, minimo:0}
--   {op:'saldo_proveedor', empresa_id, proveedor_id, suma, crear:true, tope_cero, exigir_saldo}
--   {op:'separar_cambio', novedad, cantidad, como:'n'}   {op:'reponer_cambio', novedad, cantidad, usuario}
--   {op:'nota_credito', cartera_id, valor, fecha, nota, usuario}
--   {op:'quitar_consumo', venta_id}
-- En los textos, {{v1}} es el número de esa venta con 8 cifras y {{v1.id}} su id.
-- Si un paso no alcanza su mínimo de filas, se deshace toda la operación.
create or replace function public.guardar_operacion(
  p_id uuid, p_empresa_id uuid, p_tipo text, p_pasos jsonb, p_usuario text default null
) returns jsonb language plpgsql security invoker set search_path to 'public' as $$
declare
  c_tablas constant text[] := array['ventas_encab','ventas_detalle','inventario_mov','lotes_salida','cartera_fiados','consumos_empleado',
    'transferencias_ruta','movimientos_tesoreria','clientes','domicilios','domicilios_detalle','novedades','gastos_admin','correcciones',
    'produccion_lotes','produccion_detalle','produccion_muestras_peso','produccion_cochadas','produccion_dias','rutero'];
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
