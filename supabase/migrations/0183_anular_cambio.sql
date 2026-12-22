-- Gerencia anula un cambio registrado por error (por ejemplo, dos veces).
-- Corregir solo dejaba cantidades mayores que 0. Todo en una sola operación:
--  - vuelve a bodega lo que el cambio había sacado (con la fecha del cambio);
--  - se le vuelve a deber al proveedor lo que se le había descontado;
--  - se anula el gasto de pérdida que generó;
--  - si el proveedor es otra empresa del grupo, se deshace allá la nota crédito.
-- La fila queda en el historial como anulada, en 0, con quién, cuándo y por qué.
alter table public.novedades
  add column if not exists anulado boolean not null default false,
  add column if not exists anulado_por text,
  add column if not exists anulado_at timestamptz;

create or replace function public.anular_cambio(p_novedad uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  n record; m record; g record; a record; f record;
  v_quien text := public._responsable_actual();
  v_fabrica boolean; v_prod text; v_prov text; v_inv numeric := 0; v_deuda numeric := 0; v_gasto numeric := 0;
  v_otra numeric := 0; v_nota text; v_resta numeric; v_avisos text[] := '{}'; v_resumen text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular un cambio'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo de la anulación'; end if;

  select * into n from novedades where id = p_novedad and empresa_id = any (public.jwt_empresa_ids()) for update;
  if n.id is null then raise exception 'Cambio no encontrado'; end if;
  if n.anulado then raise exception 'Este cambio ya está anulado'; end if;
  if n.tipo not in ('mano_a_mano', 'descuenta_proveedor', 'perdida_negocio') then raise exception 'Este registro no se anula desde Cambios'; end if;
  if n.origen_id is not null then raise exception 'Este cambio lo registró la otra empresa: se anula desde allá'; end if;
  if n.repuesto_at is not null then raise exception 'El proveedor ya lo repuso: no se puede anular'; end if;
  if not coalesce(n.revisado, false) then raise exception 'Este cambio está por revisar: clasifíquelo primero'; end if;
  if coalesce(n.de_liquidacion, false) or n.motivo = 'Reportado en liquidacion del kiosco' then
    raise exception 'Este cambio viene de una liquidación: corríjalo en la liquidación de esa ruta';
  end if;

  select not coalesce(cambios_incluye_proveedor, true) into v_fabrica from empresas where id = n.empresa_id;
  select nombre into v_prod from productos where empresa_id = n.empresa_id and sku = n.sku limit 1;
  select nombre into v_prov from proveedores where id = n.proveedor_id;
  perform set_config('maissy.motivo', trim(p_motivo), true);

  -- 1. Bodega: solo lo que este cambio sacó. En ruta, un cambio que nunca bajó
  -- de bodega (quedó por reponer y después se descontó) no tiene salida.
  if v_fabrica then
    if n.tipo = 'mano_a_mano' then v_inv := n.cantidad; end if;
  elsif n.tipo <> 'mano_a_mano' or (coalesce(n.pendiente_reponer, false) and n.momento = 'en_bodega') then
    v_inv := n.cantidad;
  end if;
  if v_inv > 0 and coalesce(n.momento, '') <> 'en_bodega' and not exists (
    select 1 from inventario_mov where empresa_id = n.empresa_id and sku = n.sku and fecha = n.fecha and tipo_movimiento = 'salida'
      and (referencia like 'Cambio - %' or referencia = 'Corrección de cambio')) then
    v_inv := 0;
  end if;
  if v_inv > 0 then
    insert into inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia)
    values (n.empresa_id, n.sku, v_inv, n.fecha, 'entrada', 'Cambio anulado');
  end if;

  -- 2. Proveedor: se le vuelve a deber lo descontado.
  if n.tipo = 'descuenta_proveedor' and n.proveedor_id is not null and coalesce(n.valor, 0) > 0 then
    v_deuda := n.valor;
    perform public._sumar_deuda_proveedor(n.empresa_id, n.proveedor_id, v_deuda);
  end if;

  -- 3. Gasto de pérdida: el que se registró más cerca de este cambio.
  if n.tipo = 'perdida_negocio' and not v_fabrica and coalesce(n.valor, 0) > 0 then
    select * into g from gastos_admin
     where empresa_id = n.empresa_id and categoria = 'Pérdida por calidad' and valor = n.valor and not coalesce(anulado, false)
       and position('(' || n.sku || ') x' || trim_scale(n.cantidad)::text in descripcion) > 0
     order by abs(extract(epoch from (created_at - n.created_at))) limit 1 for update;
    if g.id is null then
      v_avisos := v_avisos || 'No se encontró el gasto de pérdida: revíselo en Gastos'::text;
    else
      update gastos_admin set anulado = true, anulado_por = v_quien, anulado_motivo = trim(p_motivo) where id = g.id;
      v_gasto := g.valor;
    end if;
  end if;

  -- 4. Otra empresa del grupo: se borra la nota crédito y vuelve el saldo.
  select * into m from novedades where origen_id = n.id for update;
  if m.id is not null then
    v_resta := coalesce(m.valor, 0);
    v_nota := 'Cambio descontado por %: ' || coalesce(v_prod, n.sku) || ' x' || trim(to_char(m.cantidad, 'FM999990.###'));
    for a in select * from abonos_cartera where empresa_id = m.empresa_id and created_at = m.created_at and registrado_por = 'Sistema'
               and cuenta_id is null and nota like v_nota for update loop
      exit when v_resta <= 0.5;
      continue when a.valor > v_resta + 0.5;
      select * into f from cartera_fiados where id = a.cartera_fiado_id for update;
      if f.estado not in ('pendiente', 'pagado') then raise exception 'El crédito en la otra empresa está cerrado: arréglelo primero en su Cartera'; end if;
      update cartera_fiados set saldo = coalesce(saldo, 0) + a.valor, estado = 'pendiente', fecha_pagado = null where id = f.id;
      delete from abonos_cartera where id = a.id;
      v_resta := v_resta - a.valor; v_otra := v_otra + a.valor;
    end loop;
    if v_resta > 0.5 and m.cliente_id is not null then
      v_avisos := v_avisos || ('En la otra empresa no se encontró nota crédito por $' || trim(to_char(v_resta, 'FM999G999G990')) || ': revise su Cartera');
    end if;
    update novedades set anulado = true, anulado_por = v_quien, anulado_at = now(), cantidad = 0, valor = null where id = m.id;
  end if;

  -- 5. La fila queda en 0: no suma en ningún reporte ni en el estado de cuenta.
  v_resumen := case n.tipo when 'mano_a_mano' then 'Mano a mano' when 'descuenta_proveedor' then 'Descuenta al proveedor' else 'Pérdida del negocio' end
    || case when n.pendiente_reponer then ' · pendiente por reponer' else '' end
    || ' · ' || trim_scale(n.cantidad)::text || ' und' || coalesce(' · ' || v_prov, '')
    || case when coalesce(n.valor, 0) > 0 then ' · $' || replace(trim(to_char(n.valor, 'FM999G999G990')), ',', '.') else '' end;
  update novedades set anulado = true, anulado_por = v_quien, anulado_at = now(), cantidad = 0, valor = null, pendiente_reponer = false where id = n.id;

  insert into correcciones (empresa_id, tipo, referencia_id, motivo, usuario, antes, despues)
  values (n.empresa_id, 'cambio', n.id, trim(p_motivo), v_quien,
    jsonb_build_object('producto', coalesce(v_prod, n.sku), 'resumen', v_resumen, 'tipo', n.tipo, 'cantidad', n.cantidad,
      'pendiente_reponer', coalesce(n.pendiente_reponer, false), 'proveedor_id', n.proveedor_id, 'valor', n.valor),
    jsonb_build_object('producto', coalesce(v_prod, n.sku), 'resumen', 'Anulado', 'anulado', true, 'cantidad', 0));
  perform set_config('maissy.motivo', '', true);

  return jsonb_build_object('inventario', v_inv, 'proveedor', v_deuda, 'gasto', v_gasto, 'otra_empresa', v_otra, 'avisos', to_jsonb(v_avisos));
end $$;
revoke all on function public.anular_cambio(uuid, text) from public, anon;
grant execute on function public.anular_cambio(uuid, text) to authenticated;
