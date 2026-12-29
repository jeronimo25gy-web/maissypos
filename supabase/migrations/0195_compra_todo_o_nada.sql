-- 0195: confirmar o corregir una compra es una sola operación.
--
-- Antes la pantalla mandaba varios pasos sueltos (encabezado, detalle,
-- inventario, deuda). El 29-dic-2026 se cayó la señal entre dos de ellos: la
-- compra quedó confirmada, sin entrada a bodega y sin deuda. Ahora todo entra
-- junto o no entra nada, y repetir el envío no duplica.

alter table public.inventario_mov add column if not exists compra_id uuid;
create index if not exists inventario_mov_compra_idx on public.inventario_mov (compra_id) where compra_id is not null;

-- Igual que antes, pero la entrada queda amarrada a su compra y el saldo del
-- proveedor se bloquea mientras se suma (dos compras a la vez no se pisan).
create or replace function public.aplicar_efectos_compra(
  p_compra_id uuid, p_proveedor_id uuid, p_proveedor_nombre text, p_estado_final text,
  p_total numeric, p_fecha date, p_items jsonb, p_cuenta_pago_id uuid
) returns void language plpgsql security definer set search_path to 'public' as $$
declare
  v_empresa_id uuid;
  v_item jsonb;
  v_factura_id uuid;
begin
  select empresa_id into v_empresa_id from public.compras_encab where id = p_compra_id;
  if v_empresa_id is null or not (v_empresa_id = any (public.jwt_empresa_ids())) then
    raise exception 'Compra no encontrada';
  end if;
  if p_estado_final not in ('confirmada', 'pagada') then
    raise exception 'Estado invalido: %', p_estado_final;
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia, compra_id)
    values (v_empresa_id, v_item->>'sku', (v_item->>'cantidad')::numeric, p_fecha,
      'entrada', 'Compra a ' || p_proveedor_nombre, p_compra_id);
  end loop;

  if p_estado_final = 'confirmada' then
    select id into v_factura_id from public.facturas_proveedores
    where proveedor_id = p_proveedor_id and empresa_id = v_empresa_id and estado = 'pendiente'
    limit 1 for update;
    if v_factura_id is not null then
      update public.facturas_proveedores
      set total_pendiente = coalesce(total_pendiente, 0) + p_total, updated_at = now()
      where id = v_factura_id;
    else
      insert into public.facturas_proveedores (empresa_id, proveedor_id, total_pendiente, estado)
      values (v_empresa_id, p_proveedor_id, p_total, 'pendiente');
    end if;
  else
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    values (v_empresa_id, p_cuenta_pago_id, p_fecha, 'salida', p_total, 'Compra pagada a ' || p_proveedor_nombre, 'compra', p_compra_id);
  end if;
end;
$$;

-- Guardar una orden o confirmar una compra, con los cambios que el proveedor
-- repuso. Corre con los permisos de quien la llama (mismas reglas de siempre).
--   p_compra_id: lo pone la pantalla; si el envío se repite, es la misma compra.
--   p_items:   [{sku, cantidad, precio}]        solo con cantidad mayor a 0
--   p_costos:  [{sku, costo}]                   costo nuevo de cada producto
--   p_cambios: [{id, accion, valor, nombre}]    repuesto | descuento | perdida
-- Devuelve {estado: 'guardada' | 'ya_estaba', iguales, total}.
create or replace function public.registrar_compra(
  p_compra_id uuid, p_empresa_id uuid, p_proveedor_id uuid, p_fecha date, p_estado text,
  p_estado_pago text, p_cuenta_pago_id uuid, p_items jsonb,
  p_costos jsonb default '[]', p_cambios jsonb default '[]', p_usuario text default null
) returns jsonb language plpgsql security invoker set search_path to 'public' as $$
declare
  v_encab public.compras_encab;
  v_prov public.proveedores;
  v_total numeric; v_item jsonb; v_id uuid; v_ids uuid[] := '{}';
  v_nov public.novedades; v_accion text; v_valor numeric; v_iguales boolean;
begin
  if not (p_empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Empresa no permitida'; end if;
  if p_estado not in ('borrador', 'confirmada', 'pagada') then raise exception 'Estado inválido: %', p_estado; end if;
  select * into v_prov from public.proveedores where id = p_proveedor_id and empresa_id = p_empresa_id;
  if v_prov.id is null then raise exception 'Proveedor no encontrado'; end if;
  p_items := coalesce(p_items, '[]'); p_costos := coalesce(p_costos, '[]'); p_cambios := coalesce(p_cambios, '[]');

  if jsonb_array_length(p_items) = 0 then
    -- Solo trajo lo que debía reponer: no hay compra.
    if p_estado = 'borrador' or jsonb_array_length(p_cambios) = 0 then raise exception 'La compra no tiene productos'; end if;
    if exists (select 1 from jsonb_array_elements(p_cambios) x where x->>'accion' = 'descuento') then
      raise exception 'El descuento se aplica sobre una compra';
    end if;
  else
    if exists (select 1 from jsonb_array_elements(p_items) x
               where coalesce((x->>'cantidad')::numeric, 0) <= 0 or coalesce((x->>'precio')::numeric, -1) < 0
                  or not exists (select 1 from public.productos p where p.empresa_id = p_empresa_id and p.sku = x->>'sku')) then
      raise exception 'Revise los productos: hay una cantidad, un precio o una referencia que no es válida';
    end if;
    if (select count(*) <> count(distinct x->>'sku') from jsonb_array_elements(p_items) x) then
      raise exception 'Hay un producto repetido en la compra';
    end if;
    if p_estado = 'pagada' and p_cuenta_pago_id is null then raise exception 'Falta la cuenta de donde sale el pago'; end if;
    select sum((x->>'cantidad')::numeric * (x->>'precio')::numeric) into v_total from jsonb_array_elements(p_items) x;

    perform set_config('maissy.compra', 'completa', true);
    insert into public.compras_encab (id, empresa_id, proveedor_id, fecha, estado, estado_pago, cuenta_pago_id, total)
    values (p_compra_id, p_empresa_id, p_proveedor_id, p_fecha, 'borrador', p_estado_pago, p_cuenta_pago_id, v_total)
    on conflict (id) do nothing;
    select * into v_encab from public.compras_encab where id = p_compra_id and empresa_id = p_empresa_id for update;
    if v_encab.id is null then raise exception 'Compra no encontrada'; end if;
    if v_encab.estado = 'cancelada' then raise exception 'Esta orden fue cancelada. Haga una compra nueva.'; end if;

    if v_encab.estado in ('confirmada', 'pagada') then
      -- Ya había entrado (se repitió el envío, o la recibió otra persona).
      select not exists (
        (select sku, sum(cantidad) from public.compras where compra_id = p_compra_id and cantidad > 0 group by sku
         except select x->>'sku', (x->>'cantidad')::numeric from jsonb_array_elements(p_items) x)
        union all
        (select x->>'sku', (x->>'cantidad')::numeric from jsonb_array_elements(p_items) x
         except select sku, sum(cantidad) from public.compras where compra_id = p_compra_id and cantidad > 0 group by sku)
      ) and abs(v_encab.total - v_total) < 1 into v_iguales;
      return jsonb_build_object('estado', 'ya_estaba', 'iguales', v_iguales, 'total', v_encab.total, 'id', p_compra_id);
    end if;

    for v_item in select * from jsonb_array_elements(p_items) loop
      select id into v_id from public.compras where compra_id = p_compra_id and sku = v_item->>'sku' order by created_at limit 1;
      if v_id is null then
        insert into public.compras (empresa_id, fecha, proveedor_id, compra_id, sku, cantidad, precio_unitario, total, tipo_soporte, estado)
        values (p_empresa_id, p_fecha, p_proveedor_id, p_compra_id, v_item->>'sku', (v_item->>'cantidad')::numeric, (v_item->>'precio')::numeric,
          (v_item->>'cantidad')::numeric * (v_item->>'precio')::numeric, 'registro_manual', p_estado)
        returning id into v_id;
      else
        update public.compras set fecha = p_fecha, proveedor_id = p_proveedor_id, cantidad = (v_item->>'cantidad')::numeric,
          precio_unitario = (v_item->>'precio')::numeric, total = (v_item->>'cantidad')::numeric * (v_item->>'precio')::numeric, estado = p_estado
        where id = v_id;
      end if;
      v_ids := v_ids || v_id;
    end loop;
    -- Lo pedido que no llegó queda en 0.
    update public.compras set cantidad = 0, total = 0, estado = p_estado where compra_id = p_compra_id and not (id = any (v_ids));

    update public.compras_encab set proveedor_id = p_proveedor_id, fecha = p_fecha, estado = p_estado, estado_pago = p_estado_pago,
      cuenta_pago_id = p_cuenta_pago_id, total = v_total, updated_at = now() where id = p_compra_id;
    if not found then raise exception 'No se pudo guardar la compra'; end if;

    if p_estado = 'borrador' then return jsonb_build_object('estado', 'guardada', 'iguales', true, 'total', v_total, 'id', p_compra_id); end if;

    perform public.aplicar_efectos_compra(p_compra_id, p_proveedor_id, v_prov.nombre, p_estado, v_total, p_fecha, p_items, p_cuenta_pago_id);
    if v_prov.empresa_grupo_id is not null then perform public.sincronizar_venta_interna(p_compra_id); end if;
    update public.productos p set costo_compra = (x->>'costo')::numeric
      from jsonb_array_elements(p_costos) x where p.empresa_id = p_empresa_id and p.sku = x->>'sku' and (x->>'costo') is not null;
  end if;

  -- Cambios que el proveedor tenía por reponer. El que ya se resolvió se salta.
  for v_item in select * from jsonb_array_elements(p_cambios) loop
    v_accion := v_item->>'accion'; v_valor := coalesce((v_item->>'valor')::numeric, 0);
    if v_accion not in ('repuesto', 'descuento', 'perdida') then raise exception 'Acción inválida en un cambio por reponer'; end if;
    select * into v_nov from public.novedades where id = (v_item->>'id')::uuid and empresa_id = p_empresa_id
      and pendiente_reponer and repuesto_at is null for update;
    if v_nov.id is null then continue; end if;
    if v_accion = 'repuesto' then
      update public.novedades set repuesto_at = now(), repuesto_por = p_usuario, tipo = 'mano_a_mano', revisado = true where id = v_nov.id;
      insert into public.inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia)
      values (p_empresa_id, v_nov.sku, v_nov.cantidad, p_fecha, 'entrada', 'Cambio - repuesto por proveedor');
    else
      update public.novedades set tipo = case v_accion when 'descuento' then 'descuenta_proveedor' else 'perdida_negocio' end,
        pendiente_reponer = false, valor = v_valor, revisado = true,
        proveedor_id = case v_accion when 'descuento' then proveedor_id end where id = v_nov.id;
      if v_accion = 'descuento' then
        select id into v_id from public.facturas_proveedores where proveedor_id = p_proveedor_id and empresa_id = p_empresa_id and estado = 'pendiente' limit 1 for update;
        if v_id is not null then
          update public.facturas_proveedores set total_pendiente = coalesce(total_pendiente, 0) - v_valor, updated_at = now() where id = v_id;
        else
          -- No se le debía nada: queda a favor de la empresa.
          insert into public.facturas_proveedores (empresa_id, proveedor_id, total_pendiente, estado) values (p_empresa_id, p_proveedor_id, -v_valor, 'pendiente');
        end if;
      else
        insert into public.gastos_admin (empresa_id, fecha, categoria, descripcion, valor, registrado_por)
        values (p_empresa_id, p_fecha, 'Pérdida por calidad', coalesce(v_item->>'nombre', v_nov.sku) || ' (' || v_nov.sku || ') x' || trim_scale(v_nov.cantidad)
          || ' - ' || v_prov.nombre || ' no repuso' || coalesce(' - ' || nullif(v_nov.motivo, ''), ''), v_valor, p_usuario);
      end if;
    end if;
  end loop;

  return jsonb_build_object('estado', 'guardada', 'iguales', true, 'total', coalesce(v_total, 0), 'id', case when jsonb_array_length(p_items) > 0 then p_compra_id end);
end;
$$;

-- Corregir una compra confirmada (solo Gerencia). Recibe la cantidad final de
-- cada producto; la diferencia la calcula la base, así repetir no la duplica.
create or replace function public.corregir_compra(
  p_compra_id uuid, p_cantidades jsonb, p_motivo text, p_usuario text default null
) returns jsonb language plpgsql security invoker set search_path to 'public' as $$
declare
  v_encab public.compras_encab; v_prov text; v_item jsonb; v_lin public.compras; v_prod public.productos;
  v_antes numeric; v_despues numeric; v_precio numeric; v_dif numeric := 0; v_id uuid;
  v_ja jsonb := '[]'; v_jd jsonb := '[]';
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede corregir una compra'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba el motivo de la corrección'; end if;
  select * into v_encab from public.compras_encab where id = p_compra_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if v_encab.id is null then raise exception 'Compra no encontrada'; end if;
  if v_encab.estado not in ('confirmada', 'pagada') then raise exception 'Solo se corrige una compra confirmada'; end if;
  select nombre into v_prov from public.proveedores where id = v_encab.proveedor_id;
  v_prov := coalesce(v_prov, 'proveedor');

  for v_item in select * from jsonb_array_elements(p_cantidades) loop
    v_despues := (v_item->>'cantidad')::numeric;
    if v_despues is null or v_despues < 0 then raise exception 'Revise las cantidades'; end if;
    select * into v_prod from public.productos where empresa_id = v_encab.empresa_id and sku = v_item->>'sku' limit 1;
    if v_prod.id is null then raise exception 'Referencia no encontrada: %', v_item->>'sku'; end if;
    select * into v_lin from public.compras where compra_id = p_compra_id and sku = v_item->>'sku' order by cantidad desc nulls last limit 1;
    v_antes := coalesce(v_lin.cantidad, 0);
    if v_antes = v_despues then continue; end if;
    v_precio := coalesce(v_lin.precio_unitario, v_prod.costo_compra, 0);
    if v_lin.id is not null then
      update public.compras set cantidad = v_despues, total = v_despues * v_precio where id = v_lin.id;
    else
      insert into public.compras (empresa_id, fecha, proveedor_id, compra_id, sku, cantidad, precio_unitario, total, tipo_soporte, estado)
      values (v_encab.empresa_id, v_encab.fecha, v_encab.proveedor_id, p_compra_id, v_prod.sku, v_despues, v_precio, v_despues * v_precio, 'registro_manual', v_encab.estado);
    end if;
    insert into public.inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia, compra_id)
    values (v_encab.empresa_id, v_prod.sku, abs(v_despues - v_antes), v_encab.fecha, case when v_despues > v_antes then 'entrada' else 'salida' end, 'Corrección compra a ' || v_prov, p_compra_id);
    v_dif := v_dif + (v_despues - v_antes) * v_precio;
    v_ja := v_ja || jsonb_build_object('sku', v_prod.sku, 'nombre', v_prod.nombre, 'cantidad', v_antes);
    v_jd := v_jd || jsonb_build_object('sku', v_prod.sku, 'nombre', v_prod.nombre, 'cantidad', v_despues);
  end loop;
  if jsonb_array_length(v_ja) = 0 then return jsonb_build_object('estado', 'sin_cambios'); end if;

  update public.compras_encab set total = coalesce(total, 0) + v_dif, updated_at = now() where id = p_compra_id;
  if abs(v_dif) >= 1 then
    if v_encab.estado = 'pagada' or v_encab.estado_pago = 'pagado_momento' then
      if v_encab.cuenta_pago_id is not null then
        insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
        values (v_encab.empresa_id, v_encab.cuenta_pago_id, v_encab.fecha, case when v_dif > 0 then 'salida' else 'entrada' end, abs(v_dif), 'Corrección compra a ' || v_prov, 'compra', p_compra_id);
      end if;
    else
      select id into v_id from public.facturas_proveedores where empresa_id = v_encab.empresa_id and proveedor_id = v_encab.proveedor_id and estado = 'pendiente' limit 1 for update;
      if v_id is not null then
        update public.facturas_proveedores set total_pendiente = coalesce(total_pendiente, 0) + v_dif, updated_at = now() where id = v_id;
      elsif v_dif > 0 then
        insert into public.facturas_proveedores (empresa_id, proveedor_id, total_pendiente, estado) values (v_encab.empresa_id, v_encab.proveedor_id, v_dif, 'pendiente');
      end if;
    end if;
  end if;
  insert into public.correcciones (empresa_id, tipo, referencia_id, motivo, usuario, antes, despues)
  values (v_encab.empresa_id, 'compra', p_compra_id, trim(p_motivo), p_usuario, v_ja, v_jd);
  perform public.sincronizar_venta_interna(p_compra_id);
  return jsonb_build_object('estado', 'guardada', 'diferencia', v_dif);
end;
$$;

revoke all on function public.registrar_compra(uuid, uuid, uuid, date, text, text, uuid, jsonb, jsonb, jsonb, text) from public, anon;
revoke all on function public.corregir_compra(uuid, jsonb, text, text) from public, anon;
grant execute on function public.registrar_compra(uuid, uuid, uuid, date, text, text, uuid, jsonb, jsonb, jsonb, text) to authenticated;
grant execute on function public.corregir_compra(uuid, jsonb, text, text) to authenticated;
