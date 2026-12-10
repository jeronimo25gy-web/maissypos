-- Maissyto: consultas de inventario, rotacion de productos y clientes.
--
-- Mismo modelo de seguridad que la migracion 0163: funciones fijas, STABLE
-- (Postgres no les deja escribir), SECURITY INVOKER (corren con la sesion de
-- quien pregunta y respetan RLS), con la guardia de gerencia y empresa, y
-- llamadas por GET (transaccion de solo lectura). No hay SQL libre.
-- De los clientes no se entregan telefono, direccion, NIT ni ubicacion.

-- ============ Existencias en bodega (uso interno) ============
-- Copia en SQL de calcularStockPorSku (lib/inventario-helpers.js): base del
-- ultimo conteo (lo que el sistema esperaba al contar) y encima los
-- movimientos posteriores al conteo: devoluciones de liquidacion, entradas y
-- salidas de inventario (compras, ajustes, correcciones) y despachos no
-- cancelados. En empresas de produccion o mostrador, un producto sin conteo
-- arranca en 0. Si se cambia la regla en el helper, hay que cambiarla aqui.
create or replace function public.maissyto_existencias(p_empresa uuid)
returns table (sku text, bodega numeric, fecha_conteo date, sin_conteo boolean)
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with conteo as (
    select distinct on (k.sku) k.sku, k.fecha, k.created_at creado, coalesce(k.cantidad_sistema, k.cantidad_fisica) base
    from conteo_fisico k
    where k.empresa_id = p_empresa
    order by k.sku, k.fecha desc, k.created_at desc, k.id
  ),
  base as (
    select pr.sku, coalesce(c.fecha, date '1900-01-01') fecha, c.creado, coalesce(c.base, 0) base, c.sku is null sin_conteo
    from productos pr
    left join conteo c on c.sku = pr.sku
    where pr.empresa_id = p_empresa and pr.estado is true
      and (c.sku is not null or exists (
        select 1 from empresas e where e.id = p_empresa and e.modelos && array['produccion', 'mostrador']::text[]))
  ),
  mov as (
    select l.sku, l.fecha, l.created_at creado, l.devuelto cant
    from liquidaciones l
    where l.empresa_id = p_empresa and l.devuelto > 0
    union all
    select m.sku, m.fecha, m.created_at, case when m.tipo_movimiento = 'entrada' then m.cantidad else -m.cantidad end
    from inventario_mov m
    where m.empresa_id = p_empresa and m.tipo_movimiento in ('entrada', 'salida')
    union all
    select d.sku, e.fecha, d.created_at, -d.total
    from despachos_detalle d
    join despachos_encab e on e.id = d.despacho_id
    where d.empresa_id = p_empresa and e.estado <> 'cancelado'
  )
  select b.sku,
         b.base + coalesce(sum(m.cant) filter (where m.fecha > b.fecha
           or (m.fecha = b.fecha and (b.creado is null or m.creado is null or m.creado > b.creado))), 0),
         case when b.sin_conteo then null else b.fecha end,
         b.sin_conteo
  from base b
  left join mov m on m.sku = b.sku
  group by b.sku, b.fecha, b.base, b.sin_conteo;
$$;

-- ============ Unidades vendidas por producto (uso interno) ============
-- Ruta: vendido neto de las liquidaciones. Mostrador: ventas no anuladas, con
-- los combos abiertos en lo que llevan (igual que salidasInventario).
create or replace function public.maissyto_unidades_vendidas(p_empresa uuid, p_desde date, p_hasta date)
returns table (sku text, unidades_ruta numeric, unidades_mostrador numeric, valor numeric, ultima_venta date)
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with comp as (
    select pc.sku combo_sku, pp.sku comp_sku, cc.cantidad
    from combo_componentes cc
    join productos pc on pc.id = cc.combo_id
    join productos pp on pp.id = cc.producto_id
    where cc.empresa_id = p_empresa
  ),
  lineas as (
    select l.sku, l.vendido_neto ruta, 0::numeric mostrador, l.efectivo_esperado valor,
           case when l.vendido_neto > 0 then l.fecha end fecha
    from liquidaciones l
    where l.empresa_id = p_empresa and l.fecha between p_desde and p_hasta
    union all
    select coalesce(c.comp_sku, d.sku), 0, d.cantidad * coalesce(c.cantidad, 1),
           case when c.comp_sku is null then d.subtotal else 0 end, e.fecha
    from ventas_detalle d
    join ventas_encab e on e.id = d.venta_id
    left join comp c on c.combo_sku = d.sku
    where e.empresa_id = p_empresa and e.estado <> 'anulada' and e.fecha between p_desde and p_hasta
  )
  select sku, sum(ruta), sum(mostrador), sum(valor), max(fecha)
  from lineas
  group by sku;
$$;

-- ============ 10. Inventario ============
-- Lo mismo que muestra la pantalla Inventario: existencia en bodega, unidades
-- en ruta (despachos sin liquidar), venta diaria de los ultimos 14 dias,
-- cobertura en dias, minimo y valor al ultimo costo de compra.
create or replace function public.maissyto_inventario(p_empresa uuid, p_buscar text default null)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with hoy as (select (now() at time zone 'America/Bogota')::date h),
  ex as (select * from public.maissyto_existencias(p_empresa)),
  vend as (select * from public.maissyto_unidades_vendidas(p_empresa, (select h - 13 from hoy), (select h from hoy))),
  consumo as (
    select m.sku, sum(m.cantidad) cant
    from inventario_mov m
    where m.empresa_id = p_empresa and m.tipo_movimiento = 'salida'
      and m.fecha between (select h - 13 from hoy) and (select h from hoy)
    group by m.sku
  ),
  en_ruta as (
    select d.sku, sum(d.total) cant
    from despachos_detalle d
    join despachos_encab e on e.id = d.despacho_id
    where d.empresa_id = p_empresa and e.estado in ('despachado', 'por_aprobar')
    group by d.sku
  ),
  ult_compra as (
    select distinct on (c.sku) c.sku, c.precio_unitario
    from compras c
    where c.empresa_id = p_empresa and c.fecha >= (select h - 60 from hoy)
    order by c.sku, c.fecha desc
  ),
  filas as (
    select pr.sku, pr.nombre, pr.tipo,
           (pr.sku like 'BOL-%' or pr.categoria = 'Insumos de reparto') bolsa,
           ex.bodega, ex.fecha_conteo, ex.sin_conteo,
           coalesce(r.cant, 0) en_ruta,
           case when pr.tipo = 'materia_prima' then coalesce(co.cant, 0) / 14.0
                else (coalesce(v.unidades_ruta, 0) + coalesce(v.unidades_mostrador, 0)) / 14.0 end diaria,
           coalesce(pr.stock_minimo, 0) minimo,
           coalesce(nullif(uc.precio_unitario, 0), pr.costo_compra, 0) costo
    from productos pr
    left join ex on ex.sku = pr.sku
    left join vend v on v.sku = pr.sku
    left join consumo co on co.sku = pr.sku
    left join en_ruta r on r.sku = pr.sku
    left join ult_compra uc on uc.sku = pr.sku
    where pr.empresa_id = p_empresa and pr.estado is true and pr.tipo is distinct from 'combo'
      and not (pr.tipo = 'terminado' and pr.nombre ilike '%kilo de masa%')
  ),
  f as (
    select *, case when diaria > 0 and bodega is not null then round(bodega / diaria, 1) end cobertura,
           case when bodega > 0 then bodega * costo else 0 end valor
    from filas
  )
  select jsonb_build_object(
    'fecha', (select h from hoy),
    'nota', 'Existencias calculadas como en la pantalla Inventario: ultimo conteo mas los movimientos posteriores. bodega = existencia en bodega; en_ruta = unidades despachadas aun sin liquidar; diaria = venta diaria promedio de los ultimos 14 dias (en materias primas, consumo diario); cobertura = dias que alcanza la bodega a ese ritmo. bodega null = producto sin conteo. Una bodega negativa es una diferencia por revisar, no una existencia real.',
    'valor_inventario', (select round(coalesce(sum(valor), 0)) from f where not bolsa and tipo is distinct from 'materia_prima'),
    'valor_materias_primas', (select round(coalesce(sum(valor), 0)) from f where tipo = 'materia_prima' and not bolsa),
    'bajo_el_minimo', (select coalesce(jsonb_agg(nombre order by nombre), '[]') from f where bodega >= 0 and bodega < minimo),
    'negativos', (select coalesce(jsonb_agg(jsonb_build_object('producto', nombre, 'bodega', bodega) order by bodega), '[]') from f where bodega < 0),
    'con_existencia_sin_ventas_14_dias', (select coalesce(jsonb_agg(nombre order by nombre), '[]') from f where bodega > 0 and diaria = 0 and tipo is distinct from 'materia_prima' and not bolsa),
    'sin_conteo', (select coalesce(jsonb_agg(nombre order by nombre), '[]') from f where bodega is null),
    'productos', (select coalesce(jsonb_agg(jsonb_build_object(
        'sku', sku, 'producto', nombre,
        'tipo', case when bolsa then 'bolsa de reparto' when tipo = 'materia_prima' then 'materia prima' else 'producto' end,
        'bodega', bodega, 'en_ruta', en_ruta, 'diaria', round(diaria, 1), 'cobertura_dias', cobertura,
        'minimo', minimo, 'valor', round(valor), 'contado_el', fecha_conteo
      ) order by bolsa, tipo is not distinct from 'materia_prima', nombre), '[]')
      from f
      where p_buscar is null or nombre ilike '%' || p_buscar || '%' or sku ilike '%' || p_buscar || '%')
  );
$$;

-- ============ 11. Rotacion de productos ============
-- Cuanto se vendio de cada producto en un periodo (por defecto, los ultimos
-- 30 dias) frente a lo que hay en bodega: los que mas y menos rotan, los que
-- no se vendieron y el porcentaje de devolucion en ruta.
create or replace function public.maissyto_rotacion(p_empresa uuid, p_desde date default null, p_hasta date default null, p_limite integer default 10)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select public.maissyto_guardia(p_empresa);
  with p as (
    select coalesce(p_desde, coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) - 29) d,
           coalesce(p_hasta, (now() at time zone 'America/Bogota')::date) h,
           least(greatest(coalesce(p_limite, 10), 1), 30) lim
  ),
  ex as (select * from public.maissyto_existencias(p_empresa)),
  vend as (select * from public.maissyto_unidades_vendidas(p_empresa, (select d from p), (select h from p))),
  dev as (
    select l.sku, sum(l.despachado) despachado, sum(l.devuelto) devuelto
    from liquidaciones l
    where l.empresa_id = p_empresa and l.fecha between (select d from p) and (select h from p)
    group by l.sku
  ),
  ult as (
    select sku, max(f) ultima from (
      select l.sku, l.fecha f from liquidaciones l where l.empresa_id = p_empresa and l.vendido_neto > 0
      union all
      select d.sku, e.fecha from ventas_detalle d join ventas_encab e on e.id = d.venta_id
      where e.empresa_id = p_empresa and e.estado <> 'anulada'
    ) x group by sku
  ),
  filas as (
    select pr.sku, pr.nombre,
           coalesce(v.unidades_ruta, 0) + coalesce(v.unidades_mostrador, 0) unidades,
           coalesce(v.valor, 0) valor,
           (coalesce(v.unidades_ruta, 0) + coalesce(v.unidades_mostrador, 0)) / ((select h - d from p) + 1)::numeric diaria,
           ex.bodega, u.ultima,
           case when dv.despachado > 0 then round(100 * dv.devuelto / dv.despachado) end devolucion_pct
    from productos pr
    left join vend v on v.sku = pr.sku
    left join ex on ex.sku = pr.sku
    left join dev dv on dv.sku = pr.sku
    left join ult u on u.sku = pr.sku
    where pr.empresa_id = p_empresa and pr.estado is true
      and pr.tipo is distinct from 'combo' and pr.tipo is distinct from 'materia_prima'
      and pr.sku not like 'BOL-%' and pr.categoria is distinct from 'Insumos de reparto'
  ),
  f as (
    select *, case when diaria > 0 and bodega is not null then round(bodega / diaria, 1) end dias_inventario
    from filas
  ),
  fila_json as (
    select sku, unidades, valor, dias_inventario, jsonb_build_object(
      'producto', nombre, 'unidades', unidades, 'valor', round(valor), 'diaria', round(diaria, 1),
      'bodega', bodega, 'dias_de_inventario', dias_inventario, 'devolucion_ruta_pct', devolucion_pct,
      'ultima_venta', ultima) j
    from f
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h, 'dias', h - d + 1) from p),
    'nota', 'Unidades = vendido neto en ruta (liquidaciones) mas mostrador. diaria = unidades por dia del periodo. dias_de_inventario = dias que alcanza la bodega actual a ese ritmo (alto = rota lento). devolucion_ruta_pct = porcentaje de lo despachado que volvio en las liquidaciones del periodo.',
    'productos_activos', (select count(*) from f),
    'mas_rotan', (select coalesce(jsonb_agg(j order by unidades desc), '[]')
                  from (select * from fila_json where unidades > 0 order by unidades desc limit (select lim from p)) x),
    'menos_rotan', (select coalesce(jsonb_agg(j order by unidades, valor), '[]')
                    from (select * from fila_json where unidades > 0 order by unidades, valor limit (select lim from p)) x),
    'sin_ventas_en_el_periodo', (select coalesce(jsonb_agg(j order by j->>'producto'), '[]') from fila_json where unidades <= 0),
    'mas_dias_de_inventario', (select coalesce(jsonb_agg(j order by dias_inventario desc), '[]')
                               from (select * from fila_json where dias_inventario is not null order by dias_inventario desc limit 5) x)
  );
$$;

-- ============ 12. Clientes ============
-- Compras por cliente: tiquetes de Mi ruta y ventas de mostrador (sin ventas
-- a empleados). En ruta solo se conoce el cliente cuando hay tiquete, y no
-- todos los vendedores usan Mi ruta: por eso se entrega la cobertura.
-- Con p_buscar devuelve el detalle de los clientes que coinciden.
-- Las ventas sin cliente registrado se agrupan por el nombre escrito y salen
-- con cliente_registrado = false (por ejemplo, "Venta en la calle").
create or replace function public.maissyto_clientes(p_empresa uuid, p_desde date default null, p_hasta date default null, p_limite integer default 15, p_buscar text default null)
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
           least(greatest(coalesce(p_limite, 15), 1), 40) lim,
           nullif(trim(p_buscar), '') q
  ),
  cli as (
    select c.id, c.nombre, c.codigo, c.tipo_negocio, c.barrio, c.ruta_id, c.cupo_credito, c.dias_credito, c.estado
    from clientes c
    where c.empresa_id = p_empresa and c.es_ejemplo is not true
  ),
  compras_todas as (
    select coalesce(v.cliente_id::text, 'n:' || lower(trim(v.nombre_cliente))) k, v.cliente_id, v.nombre_cliente nombre,
           v.id venta, 'ruta' origen, v.fecha, v.total, v.ruta_id
    from ventas_ruta v
    where v.empresa_id = p_empresa and v.estado = 'activa'
      and (v.cliente_id is not null or nullif(trim(v.nombre_cliente), '') is not null)
    union all
    select coalesce(e.cliente_id::text, 'n:' || lower(trim(e.cliente_nombre))), e.cliente_id, e.cliente_nombre,
           e.id, 'mostrador', e.fecha, e.total, null
    from ventas_encab e
    where e.empresa_id = p_empresa and e.estado <> 'anulada'
      and e.es_empleado is not true and e.empleado_id is null
      and (e.cliente_id is not null or nullif(trim(e.cliente_nombre), '') is not null)
  ),
  compras as (select ct.* from compras_todas ct, p where ct.fecha between p.d and p.h),
  saldo as (
    select coalesce(f.cliente_id::text, 'n:' || lower(trim(f.nombre_cliente))) k, sum(f.saldo) saldo
    from cartera_fiados f
    where f.empresa_id = p_empresa and f.estado = 'pendiente' and f.saldo > 0
    group by 1
  ),
  por_cliente as (
    select c.k,
           coalesce(max(cl.nombre), max(c.nombre)) cliente,
           coalesce(max(rc.nombre), max(rv.nombre)) ruta,
           max(cl.tipo_negocio) tipo_negocio,
           count(*) compras, sum(c.total) valor, max(c.fecha) ultima_compra,
           bool_or(c.origen = 'ruta') en_ruta, bool_or(c.origen = 'mostrador') en_mostrador,
           bool_or(c.cliente_id is not null) registrado
    from compras c
    left join cli cl on cl.id = c.cliente_id
    left join rutas rc on rc.id = cl.ruta_id
    left join rutas rv on rv.id = c.ruta_id
    group by c.k
  ),
  cob as (
    select (select coalesce(sum(total), 0) from compras where origen = 'ruta') tiquetes,
           (select coalesce(sum(l.efectivo_esperado), 0) from liquidaciones l, p where l.empresa_id = p_empresa and l.fecha between p.d and p.h) liquidado
  ),
  buscados as (
    select cli.* from cli, p
    where p.q is not null and (cli.nombre ilike '%' || p.q || '%' or cli.codigo ilike '%' || p.q || '%')
    order by cli.estado desc, cli.nombre limit 5
  ),
  prod_cliente as (
    select x.cliente_id, x.sku, max(x.nombre) nombre, sum(x.cantidad) cantidad, sum(x.subtotal) valor
    from (
      select v.cliente_id, d.sku, d.nombre, d.cantidad, d.subtotal
      from ventas_ruta_detalle d join compras v on v.venta = d.venta_id and v.origen = 'ruta'
      where v.cliente_id in (select id from buscados)
      union all
      select v.cliente_id, d.sku, pr.nombre, d.cantidad, d.subtotal
      from ventas_detalle d join compras v on v.venta = d.venta_id and v.origen = 'mostrador'
      left join productos pr on pr.empresa_id = p_empresa and pr.sku = d.sku
      where v.cliente_id in (select id from buscados)
    ) x group by 1, 2
  )
  select jsonb_build_object(
    'periodo', (select jsonb_build_object('desde', d, 'hasta', h) from p),
    'cobertura_ruta', (select jsonb_build_object(
        'tiquetes_mi_ruta', tiquetes, 'liquidado_ruta', liquidado,
        'porcentaje', case when liquidado > 0 then round(100 * tiquetes / liquidado) end,
        'nota', 'En ruta solo se sabe que compro cada cliente cuando el vendedor hizo tiquete en Mi ruta. Este porcentaje es la parte de lo liquidado en ruta que tiene cliente; las cifras por cliente de ruta son parciales.') from cob),
    'clientes_activos_registrados', (select count(*) from cli where estado),
    'clientes_con_compras_en_el_periodo', (select count(*) from por_cliente),
    'mas_compran', (select coalesce(jsonb_agg(jsonb_build_object(
        'cliente', x.cliente, 'ruta', x.ruta, 'tipo_negocio', x.tipo_negocio, 'compras', x.compras,
        'valor', round(x.valor), 'ultima_compra', x.ultima_compra, 'saldo_fiado', round(coalesce(s.saldo, 0)),
        'canal', case when x.en_ruta and x.en_mostrador then 'ruta y mostrador' when x.en_ruta then 'ruta' else 'mostrador' end,
        'cliente_registrado', x.registrado
      ) order by x.valor desc), '[]')
      from (select * from por_cliente order by valor desc limit (select lim from p)) x
      left join saldo s on s.k = x.k),
    'clientes_buscados', case when (select q from p) is null then null else (
      select coalesce(jsonb_agg(jsonb_build_object(
        'cliente', b.nombre, 'codigo', b.codigo, 'activo', b.estado, 'tipo_negocio', b.tipo_negocio, 'barrio', b.barrio,
        'ruta', (select r.nombre from rutas r where r.id = b.ruta_id),
        'dias_de_visita', (select jsonb_agg(x.dia order by x.n)
                           from (select distinct (rt.dia_semana + 6) % 7 n,
                                        (array['domingo','lunes','martes','miercoles','jueves','viernes','sabado'])[rt.dia_semana % 7 + 1] dia
                                 from rutero rt where rt.cliente_id = b.id and rt.empresa_id = p_empresa) x),
        'cupo_credito', b.cupo_credito, 'dias_credito', b.dias_credito,
        'compras_en_el_periodo', (select count(*) from compras c where c.cliente_id = b.id),
        'valor_en_el_periodo', (select round(coalesce(sum(c.total), 0)) from compras c where c.cliente_id = b.id),
        'ultima_compra', (select max(ct.fecha) from compras_todas ct where ct.cliente_id = b.id),
        'saldo_fiado', (select round(coalesce(sum(f.saldo), 0)) from cartera_fiados f
                        where f.empresa_id = p_empresa and f.cliente_id = b.id and f.estado = 'pendiente' and f.saldo > 0),
        'productos_que_compra', (select coalesce(jsonb_agg(jsonb_build_object('producto', coalesce(pc.nombre, pc.sku), 'cantidad', pc.cantidad, 'valor', round(pc.valor)) order by pc.valor desc), '[]')
                                 from (select * from prod_cliente pc where pc.cliente_id = b.id order by valor desc limit 8) pc),
        'ultimas_visitas', (select coalesce(jsonb_agg(jsonb_build_object('fecha', vi.fecha, 'resultado', vi.resultado) order by vi.fecha desc), '[]')
                            from (select vi.fecha, vi.resultado from visitas_ruta vi
                                  where vi.empresa_id = p_empresa and vi.cliente_id = b.id order by vi.fecha desc, vi.created_at desc limit 5) vi)
      ) order by b.nombre), '[]') from buscados b) end
  );
$$;

-- ============ Permisos ============
do $$
declare f text;
begin
  foreach f in array array[
    'maissyto_existencias(uuid)',
    'maissyto_unidades_vendidas(uuid, date, date)',
    'maissyto_inventario(uuid, text)',
    'maissyto_rotacion(uuid, date, date, integer)',
    'maissyto_clientes(uuid, date, date, integer, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
