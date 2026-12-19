-- Cambios por reponer (Distri): el proveedor puede reponer por partes. Ej.
-- 15 Chocolo Abuelo por reponer; Arepas El Abuelo trae 4 hoy y las otras
-- después.
--
-- Al reponer una parte, el cambio se divide: lo repuesto queda en una fila
-- propia (repuesto_at, repuesto_por y repuesto_de = el cambio original) y el
-- cambio original baja su cantidad a lo que falta. Así Pérdida, Descontar,
-- Compras y los contadores de pendientes siguen leyendo la cantidad de la fila
-- pendiente sin cambiar nada más.
--
-- La función hace todo en una sola operación: divide (o marca completo si se
-- repone todo) y suma lo repuesto al inventario. Corre con la sesión de quien
-- registra (security invoker), así que aplican las reglas por empresa de
-- siempre.

alter table public.novedades
  add column if not exists repuesto_de uuid references public.novedades(id) on delete set null;

create index if not exists novedades_repuesto_de on public.novedades (repuesto_de) where repuesto_de is not null;

create or replace function public.reponer_cambio(p_novedad uuid, p_cantidad numeric, p_registrado_por text)
returns numeric language plpgsql security invoker set search_path to 'public' as $$
declare
  n record; v_resta numeric; v_valor_parte numeric;
begin
  select * into n from novedades where id = p_novedad for update;
  if n.id is null or not (n.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Cambio no encontrado'; end if;
  if not coalesce(n.pendiente_reponer, false) or n.repuesto_at is not null then raise exception 'Este cambio ya no está por reponer'; end if;
  if p_cantidad is null or p_cantidad <= 0 then raise exception 'Escriba cuántas unidades repuso el proveedor'; end if;
  if p_cantidad > n.cantidad then raise exception 'Solo quedan % und por reponer', trim(to_char(n.cantidad, 'FM999990.###')); end if;

  v_resta := n.cantidad - p_cantidad;

  if v_resta = 0 then
    update novedades set repuesto_at = now(), repuesto_por = p_registrado_por, revisado = true
    where id = n.id;
  else
    v_valor_parte := case when n.valor is null then null else round(n.valor * p_cantidad / n.cantidad) end;
    insert into novedades (empresa_id, fecha, vendedor_id, sku, cantidad, tipo, motivo, valor, autorizado_por, momento,
      proveedor_id, quien_registra, revisado, pendiente_reponer, repuesto_at, repuesto_por, cliente_id, nombre_cliente,
      precio, fecha_lote, destino, de_liquidacion, repuesto_de)
    values (n.empresa_id, n.fecha, n.vendedor_id, n.sku, p_cantidad, n.tipo, n.motivo, v_valor_parte, n.autorizado_por, n.momento,
      n.proveedor_id, n.quien_registra, true, true, now(), p_registrado_por, n.cliente_id, n.nombre_cliente,
      n.precio, n.fecha_lote, n.destino, n.de_liquidacion, n.id);
    update novedades set cantidad = v_resta, valor = case when n.valor is null then null else n.valor - v_valor_parte end
    where id = n.id;
  end if;

  -- La unidad buena que trajo el proveedor entra a bodega (la mala ya había
  -- salido: apartada en bodega o cambiada al cliente en ruta).
  insert into inventario_mov (empresa_id, sku, cantidad, fecha, tipo_movimiento, referencia)
  values (n.empresa_id, n.sku, p_cantidad, (now() at time zone 'America/Bogota')::date, 'entrada', 'Cambio - repuesto por proveedor');

  return v_resta;
end;
$$;

revoke all on function public.reponer_cambio(uuid, numeric, text) from public, anon;
grant execute on function public.reponer_cambio(uuid, numeric, text) to authenticated;

-- Los cambios que ya estaban repuestos completos no cambian.
