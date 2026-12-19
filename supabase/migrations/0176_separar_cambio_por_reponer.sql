-- Descontar y Pérdida en Por reponer también van por partes. Ej. de 15
-- Chocolo Abuelo, Arepas El Abuelo descuenta 4 de la cuenta y las otras 11
-- siguen por reponer. Antes Descontar y Pérdida tomaban el cambio completo,
-- así que descontar 4 dejaba resueltas las 15.
--
-- separar_cambio aparta las unidades que se van a resolver en una fila propia
-- (repuesto_de = el cambio original, sigue pendiente un instante) y baja la
-- cantidad del original. Devuelve la fila a resolver: la misma si son todas.
-- Luego la pantalla la pasa a Descuenta al proveedor o a Pérdida como siempre.

create or replace function public.separar_cambio(p_novedad uuid, p_cantidad numeric)
returns uuid language plpgsql security invoker set search_path to 'public' as $$
declare
  n record; v_valor_parte numeric; v_nueva uuid;
begin
  select * into n from novedades where id = p_novedad for update;
  if n.id is null or not (n.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Cambio no encontrado'; end if;
  if not coalesce(n.pendiente_reponer, false) or n.repuesto_at is not null then raise exception 'Este cambio ya no está por reponer'; end if;
  if p_cantidad is null or p_cantidad <= 0 then raise exception 'Escriba cuántas unidades'; end if;
  if p_cantidad > n.cantidad then raise exception 'Solo quedan % und por reponer', trim(to_char(n.cantidad, 'FM999990.###')); end if;
  if p_cantidad = n.cantidad then return n.id; end if;

  v_valor_parte := case when n.valor is null then null else round(n.valor * p_cantidad / n.cantidad) end;
  insert into novedades (empresa_id, fecha, vendedor_id, sku, cantidad, tipo, motivo, valor, autorizado_por, momento,
    proveedor_id, quien_registra, revisado, pendiente_reponer, cliente_id, nombre_cliente,
    precio, fecha_lote, destino, de_liquidacion, repuesto_de)
  values (n.empresa_id, n.fecha, n.vendedor_id, n.sku, p_cantidad, n.tipo, n.motivo, v_valor_parte, n.autorizado_por, n.momento,
    n.proveedor_id, n.quien_registra, true, true, n.cliente_id, n.nombre_cliente,
    n.precio, n.fecha_lote, n.destino, n.de_liquidacion, n.id)
  returning id into v_nueva;
  update novedades set cantidad = n.cantidad - p_cantidad, valor = case when n.valor is null then null else n.valor - v_valor_parte end
  where id = n.id;
  return v_nueva;
end;
$$;

revoke all on function public.separar_cambio(uuid, numeric) from public, anon;
grant execute on function public.separar_cambio(uuid, numeric) to authenticated;
