-- Maissyto: asistente de consultas de MaissyPOS (solo lectura).
--
-- Maissyto no escribe SQL libre. Solo puede llamar estas funciones fijas, que:
--   * son STABLE: Postgres no les permite insertar, actualizar ni borrar;
--   * son SECURITY INVOKER: corren con la sesion de quien pregunta, asi que
--     las politicas RLS por empresa siguen aplicando;
--   * revisan que quien pregunta sea gerencia y tenga acceso a la empresa;
--   * se llaman por GET desde el servidor, y PostgREST abre una transaccion
--     de solo lectura para cada GET.
-- No tocan usuarios, sesiones, claves, nomina ni datos de empleados.
--
-- La tabla maissyto_consultas lleva el conteo de preguntas por dia y el costo.
-- Solo la escribe el servidor de la app (service_role); Maissyto no la ve.

-- ============ Registro de uso (tope diario y costo) ============
create table if not exists public.maissyto_consultas (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null references public.usuarios(id),
  empresa_id uuid references public.empresas(id),
  fecha date not null default ((now() at time zone 'America/Bogota')::date),
  rondas smallint not null default 1,
  tokens_entrada integer not null default 0,
  tokens_cache integer not null default 0,
  tokens_salida integer not null default 0,
  costo_usd numeric(10,5) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists maissyto_consultas_usuario_fecha on public.maissyto_consultas (usuario_id, fecha);
alter table public.maissyto_consultas enable row level security;
-- Sin politicas: ni anon ni authenticated la leen o escriben; solo service_role.
revoke all on public.maissyto_consultas from anon, authenticated;

-- ============ Guardia comun ============
create or replace function public.maissyto_guardia(p_empresa uuid)
returns void
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if not public.jwt_es_gerencia() then
    raise exception 'Maissyto es solo para gerencia' using errcode = '42501';
  end if;
  if p_empresa is null or not (p_empresa = any (public.jwt_empresa_ids())) then
    raise exception 'Sin acceso a esta empresa' using errcode = '42501';
  end if;
end;
$$;

-- ============ 1. Ventas ============
create or replace function public.maissyto_ventas(p_empresa uuid, p_desde date default null, p_hasta date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, date_trunc('month', (now() at time zone 'America/Bogota'))::date) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h
  ),
  liq as (
    select l.fecha, l.efectivo_esperado valor, ve.nombre vendedor, r.nombre ruta
    from liquidaciones l
    cross join p
    left join vendedores ve on ve.id = l.vendedor_id
    left join despachos_encab de on de.id = l.despacho_id
    left join rutas r on r.id = de.ruta_id
    where l.empresa_id = p_empresa and l.fecha between p.d and p.h
  ),
  vr as (
    select v.fecha, v.total, v.estado, v.forma_pago, r.nombre ruta, ve.nombre vendedor
    from ventas_ruta v
    cross join p
    left join rutas r on r.id = v.ruta_id
    left join vendedores ve on ve.id = v.vendedor_id
    where v.empresa_id = p_empresa and v.fecha between p.d and p.h
  ),
  vm as (
    select e.fecha, e.total, e.estado, e.forma_pago
    from ventas_encab e cross join p
    where e.empresa_id = p_empresa and e.fecha between p.d and p.h
  ),
  dias as (
    select fecha from liq union select fecha from vm where estado <> 'anulada'
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'ruta_liquidado', jsonb_build_object(
      'nota', 'Valor vendido en ruta segun las liquidaciones; incluye lo vendido sin tiquete. Es la cifra principal de ventas en ruta.',
      'total', (select coalesce(sum(valor), 0) from liq),
      'por_ruta', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(ruta, 'Sin ruta') k, sum(valor) t from liq group by 1) x),
      'por_vendedor', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(vendedor, 'Sin vendedor') k, sum(valor) t from liq group by 1) x)
    ),
    'ruta_tiquetes', jsonb_build_object(
      'nota', 'Ventas registradas con tiquete en Mi ruta; no todos los vendedores la usan todavia.',
      'total', (select coalesce(sum(total), 0) from vr where estado = 'activa'),
      'tiquetes', (select count(*) from vr where estado = 'activa'),
      'anulados', (select count(*) from vr where estado = 'anulada'),
      'por_forma_pago', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(forma_pago, 'sin dato') k, sum(total) t from vr where estado = 'activa' group by 1) x)
    ),
    'mostrador', jsonb_build_object(
      'total', (select coalesce(sum(total), 0) from vm where estado <> 'anulada'),
      'ventas', (select count(*) from vm where estado <> 'anulada'),
      'anuladas', (select count(*) from vm where estado = 'anulada'),
      'por_forma_pago', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(forma_pago, 'sin dato') k, sum(total) t from vm where estado <> 'anulada' group by 1) x)
    ),
    'por_dia', case when (select h - d from p) <= 62 then (
      select coalesce(jsonb_object_agg(dd.fecha, jsonb_build_object(
        'ruta_liquidado', (select coalesce(sum(valor), 0) from liq where liq.fecha = dd.fecha),
        'mostrador', (select coalesce(sum(total), 0) from vm where vm.fecha = dd.fecha and vm.estado <> 'anulada')
      ) order by dd.fecha), '{}')
      from dias dd
    ) else null end
  );
$$;

-- ============ 2. Productos vendidos ============
create or replace function public.maissyto_productos_vendidos(p_empresa uuid, p_desde date default null, p_hasta date default null, p_limite integer default 15)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, date_trunc('month', (now() at time zone 'America/Bogota'))::date) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h,
           least(greatest(coalesce(p_limite, 15), 1), 40) lim
  ),
  items as (
    select l.sku, sum(l.vendido_neto) cant_ruta, sum(l.efectivo_esperado) valor_ruta, 0::numeric cant_mostrador, 0::numeric valor_mostrador
    from liquidaciones l cross join p
    where l.empresa_id = p_empresa and l.fecha between p.d and p.h
    group by l.sku
    union all
    select d.sku, 0, 0, sum(d.cantidad), sum(d.subtotal)
    from ventas_detalle d
    join ventas_encab e on e.id = d.venta_id
    cross join p
    where e.empresa_id = p_empresa and e.estado <> 'anulada' and e.fecha between p.d and p.h
    group by d.sku
  ),
  tot as (
    select i.sku, max(pr.nombre) nombre,
           sum(cant_ruta) cant_ruta, sum(valor_ruta) valor_ruta,
           sum(cant_mostrador) cant_mostrador, sum(valor_mostrador) valor_mostrador,
           sum(valor_ruta + valor_mostrador) valor_total
    from items i
    left join productos pr on pr.empresa_id = p_empresa and pr.sku = i.sku
    group by i.sku
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'productos_con_ventas', (select count(*) from tot where valor_total > 0),
    'top', (select coalesce(jsonb_agg(jsonb_build_object(
              'sku', sku, 'nombre', nombre,
              'unidades_ruta', cant_ruta, 'valor_ruta', valor_ruta,
              'unidades_mostrador', cant_mostrador, 'valor_mostrador', valor_mostrador,
              'valor_total', valor_total) order by valor_total desc), '[]')
            from (select * from tot order by valor_total desc limit (select lim from p)) x)
  );
$$;

-- ============ 3. Cartera (fiados) ============
create or replace function public.maissyto_cartera(p_empresa uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with hoy as (select (now() at time zone 'America/Bogota')::date h),
  pend as (
    select c.nombre_cliente, c.saldo, c.fecha_fiado, (select h from hoy) - c.fecha_fiado dias,
           r.nombre ruta, ve.nombre vendedor
    from cartera_fiados c
    left join rutas r on r.id = c.ruta_id
    left join vendedores ve on ve.id = c.vendedor_id
    where c.empresa_id = p_empresa and c.estado = 'pendiente' and c.saldo > 0
  )
  select jsonb_build_object(
    'fecha', (select h from hoy),
    'saldo_total', (select coalesce(sum(saldo), 0) from pend),
    'fiados_pendientes', (select count(*) from pend),
    'por_antiguedad', jsonb_build_object(
      '0_a_7_dias', (select coalesce(sum(saldo), 0) from pend where dias <= 7),
      '8_a_15_dias', (select coalesce(sum(saldo), 0) from pend where dias between 8 and 15),
      '16_a_30_dias', (select coalesce(sum(saldo), 0) from pend where dias between 16 and 30),
      'mas_de_30_dias', (select coalesce(sum(saldo), 0) from pend where dias > 30)
    ),
    'por_ruta', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(ruta, 'Sin ruta') k, sum(saldo) t from pend group by 1) x),
    'por_vendedor', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(vendedor, 'Sin vendedor') k, sum(saldo) t from pend group by 1) x),
    'clientes_mayor_saldo', (select coalesce(jsonb_agg(jsonb_build_object('cliente', cliente, 'saldo', saldo, 'fiado_mas_antiguo', desde) order by saldo desc), '[]')
       from (select nombre_cliente cliente, sum(saldo) saldo, min(fecha_fiado) desde from pend group by 1 order by 2 desc limit 15) x),
    'abonos_ultimos_30_dias', (select coalesce(sum(valor), 0) from abonos_cartera a where a.empresa_id = p_empresa and a.fecha > (select h from hoy) - 30)
  );
$$;

-- ============ 4. Gastos ============
create or replace function public.maissyto_gastos(p_empresa uuid, p_desde date default null, p_hasta date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, date_trunc('month', (now() at time zone 'America/Bogota'))::date) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h
  ),
  ga as (
    select g.fecha, g.categoria, g.descripcion, g.valor
    from gastos_admin g cross join p
    where g.empresa_id = p_empresa and not coalesce(g.anulado, false) and g.fecha between p.d and p.h
  ),
  gr as (
    select g.fecha, coalesce(g.categoria, g.concepto) categoria, g.valor
    from liquidaciones_gastos g cross join p
    where g.empresa_id = p_empresa and g.fecha between p.d and p.h
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'administrativos', jsonb_build_object(
      'total', (select coalesce(sum(valor), 0) from ga),
      'por_categoria', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(categoria, 'Sin categoria') k, sum(valor) t from ga group by 1) x),
      'mayores', (select coalesce(jsonb_agg(jsonb_build_object('fecha', fecha, 'categoria', categoria, 'descripcion', left(descripcion, 80), 'valor', valor) order by valor desc), '[]')
                  from (select * from ga order by valor desc limit 10) x)
    ),
    'de_ruta', jsonb_build_object(
      'nota', 'Gastos que los vendedores reportan en la liquidacion (combustible, peajes, etc.).',
      'total', (select coalesce(sum(valor), 0) from gr),
      'por_categoria', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(categoria, 'Sin categoria') k, sum(valor) t from gr group by 1) x)
    )
  );
$$;

-- ============ 5. Compras y cuentas por pagar ============
create or replace function public.maissyto_compras(p_empresa uuid, p_desde date default null, p_hasta date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, date_trunc('month', (now() at time zone 'America/Bogota'))::date) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h
  ),
  co as (
    select c.fecha, c.total, c.estado, c.estado_pago, pv.nombre proveedor
    from compras_encab c cross join p
    left join proveedores pv on pv.id = c.proveedor_id
    where c.empresa_id = p_empresa and c.estado <> 'cancelada' and c.fecha between p.d and p.h
  ),
  cxp as (
    select pv.nombre proveedor, f.total_pendiente
    from facturas_proveedores f
    left join proveedores pv on pv.id = f.proveedor_id
    where f.empresa_id = p_empresa and f.estado = 'pendiente' and f.total_pendiente > 0
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'compras_total', (select coalesce(sum(total), 0) from co),
    'compras_cantidad', (select count(*) from co),
    'compras_por_proveedor', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(proveedor, 'Sin proveedor') k, sum(total) t from co group by 1) x),
    'compras_por_estado_pago', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(estado_pago, 'sin dato') k, sum(total) t from co group by 1) x),
    'abonos_a_proveedores_en_periodo', (select coalesce(sum(a.valor), 0) from abonos_proveedores a cross join p where a.empresa_id = p_empresa and a.fecha between p.d and p.h),
    'cuentas_por_pagar_hoy', jsonb_build_object(
      'total', (select coalesce(sum(total_pendiente), 0) from cxp),
      'por_proveedor', (select coalesce(jsonb_object_agg(k, t), '{}') from (select coalesce(proveedor, 'Sin proveedor') k, sum(total_pendiente) t from cxp group by 1) x)
    )
  );
$$;

-- ============ 6. Caja y bancos ============
create or replace function public.maissyto_caja(p_empresa uuid, p_desde date default null, p_hasta date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, date_trunc('month', (now() at time zone 'America/Bogota'))::date) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h
  ),
  saldos as (
    select c.nombre, c.tipo,
           coalesce(c.saldo_inicial, 0) + coalesce(sum(case when m.tipo = 'entrada' then m.monto else -m.monto end), 0) saldo
    from cuentas c
    left join movimientos_tesoreria m on m.cuenta_id = c.id and m.empresa_id = p_empresa
    where c.empresa_id = p_empresa and c.estado = true
    group by c.id, c.nombre, c.tipo, c.saldo_inicial
  ),
  mov as (
    select m.tipo, coalesce(m.referencia_tipo, 'otro') ref, m.monto
    from movimientos_tesoreria m cross join p
    where m.empresa_id = p_empresa and m.fecha between p.d and p.h
  )
  select jsonb_build_object(
    'saldos_hoy', (select coalesce(jsonb_agg(jsonb_build_object('cuenta', nombre, 'tipo', tipo, 'saldo', saldo) order by tipo, nombre), '[]') from saldos),
    'saldo_total_hoy', (select coalesce(sum(saldo), 0) from saldos),
    'transferencias_por_verificar', (select jsonb_build_object('cantidad', count(*), 'valor', coalesce(sum(valor), 0))
                                     from transferencias_ruta t where t.empresa_id = p_empresa and t.estado = 'por_verificar'),
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'entradas_por_concepto', (select coalesce(jsonb_object_agg(ref, t), '{}') from (select ref, sum(monto) t from mov where tipo = 'entrada' group by 1) x),
    'salidas_por_concepto', (select coalesce(jsonb_object_agg(ref, t), '{}') from (select ref, sum(monto) t from mov where tipo = 'salida' group by 1) x)
  );
$$;

-- ============ 7. Liquidaciones de ruta ============
create or replace function public.maissyto_liquidaciones(p_empresa uuid, p_desde date default null, p_hasta date default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, (now() at time zone 'America/Bogota')::date - 6) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h
  ),
  des as (
    select l.despacho_id, max(l.fecha) fecha, max(ve.nombre) vendedor, max(r.nombre) ruta,
           sum(l.vendido_neto) unidades, sum(l.efectivo_esperado) vendido, max(l.efectivo_real) efectivo_entregado
    from liquidaciones l cross join p
    left join vendedores ve on ve.id = l.vendedor_id
    left join despachos_encab de on de.id = l.despacho_id
    left join rutas r on r.id = de.ruta_id
    where l.empresa_id = p_empresa and l.fecha between p.d and p.h
    group by l.despacho_id
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'nota', 'No calcule descuadres con estas cifras: el cuadre incluye bases, descuentos y otros conceptos. Los descuadres oficiales estan en las alertas.',
    'liquidaciones', (select coalesce(jsonb_agg(jsonb_build_object(
        'fecha', d.fecha, 'ruta', d.ruta, 'vendedor', d.vendedor, 'unidades', d.unidades, 'vendido', d.vendido,
        'efectivo_entregado', d.efectivo_entregado,
        'transferencias', (select coalesce(sum(valor), 0) from transferencias_ruta t where t.despacho_id = d.despacho_id),
        'fiados', (select coalesce(sum(valor), 0) from liquidaciones_fiados f where f.despacho_id = d.despacho_id),
        'gastos', (select coalesce(sum(valor), 0) from liquidaciones_gastos g where g.despacho_id = d.despacho_id),
        'descuentos', (select coalesce(sum(valor), 0) from liquidaciones_descuentos x where x.despacho_id = d.despacho_id)
      ) order by d.fecha desc, d.ruta), '[]') from (select * from des order by fecha desc limit 40) d),
    'total_vendido', (select coalesce(sum(vendido), 0) from des),
    'cantidad', (select count(*) from des)
  );
$$;

-- ============ 8. Alertas ============
create or replace function public.maissyto_alertas(p_empresa uuid, p_dias integer default 7)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with a as (
    select tipo, mensaje, leida, created_at
    from alertas_admin
    where empresa_id = p_empresa
      and tipo <> 'clave_olvidada'
      and created_at >= now() - make_interval(days => least(greatest(coalesce(p_dias, 7), 1), 60))
  )
  select jsonb_build_object(
    'dias', least(greatest(coalesce(p_dias, 7), 1), 60),
    'sin_atender_por_tipo', (select coalesce(jsonb_object_agg(tipo, n), '{}') from (select tipo, count(*) n from a where not leida group by 1) x),
    'recientes', (select coalesce(jsonb_agg(jsonb_build_object('tipo', tipo, 'mensaje', left(mensaje, 200), 'atendida', leida,
                    'fecha', to_char(created_at at time zone 'America/Bogota', 'YYYY-MM-DD HH24:MI')) order by created_at desc), '[]')
                  from (select * from a order by created_at desc limit 15) x)
  );
$$;

-- ============ 9. Inventario (ultimo conteo fisico) ============
create or replace function public.maissyto_conteo(p_empresa uuid, p_buscar text default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with ult as (
    select distinct on (c.sku) c.sku, c.fecha, c.cantidad_fisica, c.cantidad_sistema, c.diferencia
    from conteo_fisico c
    where c.empresa_id = p_empresa
    order by c.sku, c.fecha desc, c.created_at desc
  )
  select jsonb_build_object(
    'nota', 'Ultimo conteo fisico por producto. La existencia de este momento (con despachos y compras posteriores) esta en la pantalla Inventario.',
    'productos', (select coalesce(jsonb_agg(jsonb_build_object(
        'sku', pr.sku, 'nombre', pr.nombre, 'stock_minimo', pr.stock_minimo,
        'fecha_conteo', u.fecha, 'contado', u.cantidad_fisica, 'segun_sistema', u.cantidad_sistema, 'diferencia', u.diferencia
      ) order by pr.nombre), '[]')
      from (select * from productos pr
            where pr.empresa_id = p_empresa and pr.estado = true
              and (p_buscar is null or pr.nombre ilike '%' || p_buscar || '%' or pr.sku ilike '%' || p_buscar || '%')
            order by pr.nombre limit 40) pr
      left join ult u on u.sku = pr.sku)
  );
$$;

-- ============ Permisos ============
-- Solo usuarios con sesion (authenticated); nunca anon.
do $$
declare f text;
begin
  foreach f in array array[
    'maissyto_guardia(uuid)',
    'maissyto_ventas(uuid, date, date)',
    'maissyto_productos_vendidos(uuid, date, date, integer)',
    'maissyto_cartera(uuid)',
    'maissyto_gastos(uuid, date, date)',
    'maissyto_compras(uuid, date, date)',
    'maissyto_caja(uuid, date, date)',
    'maissyto_liquidaciones(uuid, date, date)',
    'maissyto_alertas(uuid, integer)',
    'maissyto_conteo(uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
