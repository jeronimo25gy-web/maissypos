-- Corregir despacho (Gerencia) sobre una ruta ya liquidada: lo que se sube o
-- se baja cambia lo que salió, lo vendido, lo que debía entregar el vendedor y
-- su diferencia.
--
-- Hasta hoy Corregir.js hacía update directo a liquidaciones y
-- liquidaciones_detalle, pero esas tablas no tienen permiso de UPDATE (solo
-- se escriben borrando e insertando al liquidar): la base respondía sin error
-- y sin cambiar nada. Se cambió el despacho y no la plata.
--
-- No se abre UPDATE a nadie: solo esta función, solo Gerencia, solo su empresa
-- y solo sobre despachos liquidados. Devuelve el ajuste de lo que debía
-- entregar (positivo = debe más).
create or replace function public.corregir_liquidacion_despacho(p_despacho uuid, p_cambios jsonb)
returns numeric language plpgsql security definer set search_path to 'public' as $$
declare
  v_desp record; v_c jsonb; v_sku text; v_dif numeric; v_l record; v_precio numeric;
  v_ajuste numeric := 0; v_n int;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia corrige una ruta liquidada'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  select id, empresa_id, fecha, vendedor_id, ruta_id, estado into v_desp from despachos_encab where id = p_despacho;
  if v_desp.id is null or not (v_desp.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Despacho no encontrado'; end if;
  if v_desp.estado <> 'liquidado' then raise exception 'El despacho no está liquidado'; end if;
  if jsonb_typeof(p_cambios) <> 'array' or jsonb_array_length(p_cambios) = 0 then raise exception 'No hay cambios'; end if;

  -- Primero valida todo; después escribe.
  for v_c in select * from jsonb_array_elements(p_cambios) loop
    v_sku := v_c->>'sku'; v_dif := (v_c->>'dif')::numeric;
    if v_sku is null or v_dif is null then raise exception 'Cambio no válido'; end if;
    select * into v_l from liquidaciones where despacho_id = p_despacho and sku = v_sku;
    if v_l.id is not null and v_l.vendido_neto + v_dif < 0 then
      raise exception '%: con esa cantidad lo vendido quedaría negativo. Corrija primero la devolución en la liquidación.', v_sku;
    end if;
    if v_l.id is null and v_dif < 0 then raise exception '%: no está en la liquidación', v_sku; end if;
  end loop;

  for v_c in select * from jsonb_array_elements(p_cambios) loop
    v_sku := v_c->>'sku'; v_dif := (v_c->>'dif')::numeric;
    if v_dif = 0 then continue; end if;
    select * into v_l from liquidaciones where despacho_id = p_despacho and sku = v_sku;
    -- Precio: el mismo con que se liquidó; si no hubo venta, el del despacho,
    -- el especial de la ruta o el de lista.
    v_precio := case when v_l.id is not null and v_l.vendido_neto > 0 then v_l.efectivo_esperado / v_l.vendido_neto end;
    if v_precio is null then
      v_precio := coalesce(
        (select precio_unitario from despachos_detalle where despacho_id = p_despacho and sku = v_sku and precio_unitario is not null limit 1),
        (select precio_especial from rutas_precios where ruta_id = v_desp.ruta_id and empresa_id = v_desp.empresa_id and sku = v_sku limit 1),
        (select precio_venta from productos where empresa_id = v_desp.empresa_id and sku = v_sku limit 1),
        0);
    end if;
    if v_l.id is not null then
      update liquidaciones set despachado = despachado + v_dif, vendido_neto = vendido_neto + v_dif,
             efectivo_esperado = round(efectivo_esperado + v_dif * v_precio, 2)
       where id = v_l.id;
    else
      insert into liquidaciones (empresa_id, fecha, despacho_id, vendedor_id, sku, despachado, devuelto, cambio, vendido_neto, efectivo_esperado, efectivo_real)
      values (v_desp.empresa_id, v_desp.fecha, p_despacho, v_desp.vendedor_id, v_sku, v_dif, 0, 0, v_dif, round(v_dif * v_precio, 2), 0);
    end if;
    v_ajuste := v_ajuste + v_dif * v_precio;
  end loop;

  update liquidaciones_detalle set diferencia = round(coalesce(diferencia, 0) - v_ajuste, 2) where despacho_id = p_despacho;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'No se encontró el cierre de la liquidación'; end if;
  return round(v_ajuste, 2);
end $$;

revoke all on function public.corregir_liquidacion_despacho(uuid, jsonb) from public, anon;
grant execute on function public.corregir_liquidacion_despacho(uuid, jsonb) to authenticated;
