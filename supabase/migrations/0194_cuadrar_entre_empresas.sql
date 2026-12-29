-- Entre empresas: las compras de empleados de una quincena se descuentan de lo
-- que la empresa que cobra le debe a la otra por producto. No mueve plata:
-- baja lo que se debe en Compras y, en la otra empresa, sus créditos por cobrar.
-- Si Gerencia anula ese abono, las compras vuelven a quedar pendientes.

alter table public.deudas_entre_empresas add column if not exists abono_proveedor_id uuid references public.abonos_proveedores(id) on delete set null;
create index if not exists deudas_entre_empresas_abono on public.deudas_entre_empresas (abono_proveedor_id) where abono_proveedor_id is not null;
-- Misma columna que propone la 0179.
alter table public.abonos_cartera add column if not exists abono_proveedor_id uuid references public.abonos_proveedores(id) on delete set null;
create index if not exists abonos_cartera_abono_proveedor on public.abonos_cartera (abono_proveedor_id) where abono_proveedor_id is not null;

create or replace function public.cuadrar_deudas_grupo(p_ids uuid[], p_neto numeric, p_periodo text)
returns numeric language plpgsql security definer set search_path to 'public' as $$
declare
  v_n int; v_ok int; v_a uuid; v_b uuid; v_neto numeric; v_cobra uuid; v_debe uuid; v_prov uuid; v_pend numeric;
  v_abono uuid; v_resta numeric; v_cli uuid; f record; v_resto numeric; v_v numeric; v_usuario text;
  v_nom_cobra text; v_nom_debe text; v_hoy date := (now() at time zone 'America/Bogota')::date;
begin
  if public.jwt_rol() <> 'admin' then raise exception 'Solo un administrador cuadra las cuentas entre empresas'; end if;
  select nombre into v_usuario from usuarios where auth_user_id = auth.uid();

  perform 1 from deudas_entre_empresas where id = any (p_ids) for update;
  select count(*), count(*) filter (where estado = 'pendiente') into v_n, v_ok from deudas_entre_empresas where id = any (p_ids);
  if v_n = 0 or v_n <> cardinality(p_ids) or v_ok <> v_n then raise exception 'Esas compras cambiaron: actualice la página y revise de nuevo'; end if;
  select least(acreedora_id, deudora_id), greatest(acreedora_id, deudora_id) into v_a, v_b from deudas_entre_empresas where id = p_ids[1];
  if exists (select 1 from deudas_entre_empresas where id = any (p_ids) and (least(acreedora_id, deudora_id), greatest(acreedora_id, deudora_id)) <> (v_a, v_b)) then
    raise exception 'Solo se cuadra con una empresa a la vez';
  end if;
  if not (v_a = any (public.jwt_empresa_ids()) and v_b = any (public.jwt_empresa_ids())) then raise exception 'No tiene acceso a las dos empresas'; end if;

  select sum(case when acreedora_id = v_a then valor else -valor end) into v_neto from deudas_entre_empresas where id = any (p_ids);
  v_cobra := case when v_neto >= 0 then v_a else v_b end;
  v_debe := case when v_neto >= 0 then v_b else v_a end;
  v_neto := abs(v_neto);
  if v_neto <= 0.5 then raise exception 'No queda nada por descontar'; end if;
  if abs(v_neto - coalesce(p_neto, 0)) > 0.5 then raise exception 'El valor cambió: actualice la página y revise de nuevo'; end if;
  select nombre into v_nom_cobra from empresas where id = v_cobra;
  select nombre into v_nom_debe from empresas where id = v_debe;

  select p.id, sum(fp.total_pendiente) into v_prov, v_pend
  from proveedores p join facturas_proveedores fp on fp.proveedor_id = p.id and fp.empresa_id = v_cobra and fp.estado = 'pendiente'
  where p.empresa_id = v_cobra and p.empresa_grupo_id = v_debe group by p.id order by 2 desc limit 1;
  if v_prov is null or coalesce(v_pend, 0) < v_neto - 0.5 then raise exception 'Lo que % le debe a % por producto no alcanza para descontarlo', v_nom_cobra, v_nom_debe; end if;

  insert into abonos_proveedores (empresa_id, proveedor_id, fecha, valor, nota, registrado_por)
  values (v_cobra, v_prov, v_hoy, v_neto, left('Descuento de compras de empleados, ' || coalesce(p_periodo, ''), 500), coalesce(v_usuario, 'Sistema'))
  returning id into v_abono;
  v_resta := public._aplicar_pago_proveedor(v_cobra, v_prov, v_neto);

  -- En la otra empresa bajan los créditos de esta, del más viejo al más nuevo.
  select id into v_cli from clientes where empresa_id = v_debe and empresa_grupo_id = v_cobra order by created_at limit 1;
  v_resto := v_neto;
  if v_cli is not null then
    for f in select * from cartera_fiados where empresa_id = v_debe and cliente_id = v_cli and estado = 'pendiente' and saldo > 0
             order by fecha_fiado, created_at for update loop
      exit when v_resto <= 0.5;
      v_v := least(f.saldo, v_resto);
      insert into abonos_cartera (empresa_id, cartera_fiado_id, fecha, valor, nota, registrado_por, abono_proveedor_id)
      values (v_debe, f.id, v_hoy, v_v, left('Compras de sus empleados en ' || v_nom_cobra || ', ' || coalesce(p_periodo, ''), 500), coalesce(v_usuario, 'Sistema'), v_abono);
      if f.saldo - v_v <= 0.5 then update cartera_fiados set saldo = 0, estado = 'pagado', fecha_pagado = now() where id = f.id;
      else update cartera_fiados set saldo = f.saldo - v_v where id = f.id; end if;
      v_resto := v_resto - v_v;
    end loop;
  end if;

  update deudas_entre_empresas set estado = 'pagada', pagada_at = now(), pagada_por = v_usuario, abono_proveedor_id = v_abono,
    nota_pago = 'Descontado de lo que ' || v_nom_cobra || ' le debía a ' || v_nom_debe where id = any (p_ids);
  return v_resta;
end $$;
revoke all on function public.cuadrar_deudas_grupo(uuid[], numeric, text) from public, anon;
grant execute on function public.cuadrar_deudas_grupo(uuid[], numeric, text) to authenticated;

-- Al anular el abono (solo Gerencia, desde Compras) se deshace todo el cuadre.
create or replace function public._deshacer_cuadre_grupo() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare r record;
begin
  if not exists (select 1 from deudas_entre_empresas where abono_proveedor_id = old.id) then return old; end if;
  for r in select id, cartera_fiado_id, valor from abonos_cartera where abono_proveedor_id = old.id loop
    update cartera_fiados set saldo = saldo + r.valor, estado = 'pendiente', fecha_pagado = null where id = r.cartera_fiado_id and estado <> 'anulado';
    delete from abonos_cartera where id = r.id;
  end loop;
  update deudas_entre_empresas set estado = 'pendiente', pagada_at = null, pagada_por = null, nota_pago = null, abono_proveedor_id = null where abono_proveedor_id = old.id;
  return old;
end $$;
revoke all on function public._deshacer_cuadre_grupo() from public, anon, authenticated;
drop trigger if exists deshacer_cuadre_grupo on public.abonos_proveedores;
create trigger deshacer_cuadre_grupo before delete on public.abonos_proveedores for each row execute function public._deshacer_cuadre_grupo();
