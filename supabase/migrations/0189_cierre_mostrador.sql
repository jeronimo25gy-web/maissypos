-- Mostrador de una sola empresa y cierre diario de caja.
-- 1) precio_mostrador: precio de venta en el punto físico cuando es distinto al
--    de ruta (las arepas que Distri le compra a Arepas Maissy). Con precio de
--    mostrador, el producto se vende en el mostrador por esta empresa y no por
--    la que lo fabrica.
-- 2) cierres_mostrador: conteo diario del efectivo. Quien atiende cuenta sin ver
--    lo esperado; Gerencia confirma lo recibido y pasa a la caja general.
alter table public.productos add column if not exists precio_mostrador numeric check (precio_mostrador is null or precio_mostrador > 0);
comment on column public.productos.precio_mostrador is 'Precio en el mostrador cuando es distinto al de ruta. Vacío: usa precio_venta.';
alter table public.empresas add column if not exists cierre_mostrador_desde date;
comment on column public.empresas.cierre_mostrador_desde is 'Desde qué día se exige el cierre diario del mostrador. Vacío: no se exige.';

create table if not exists public.cierres_mostrador (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  cuenta_id uuid not null references public.cuentas(id),
  fecha date not null,
  esperado numeric not null,
  contado numeric not null,
  diferencia numeric not null,
  conteo jsonb not null,
  conteos_previos jsonb not null default '[]',
  motivo text,
  usuario text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  valor_recibido numeric,
  nota_recibido text,
  recibido_por text,
  recibido_at timestamptz,
  unique (empresa_id, fecha)
);
alter table public.cierres_mostrador enable row level security;
create policy empresa_select on public.cierres_mostrador for select using (empresa_id = any (jwt_empresa_ids()));
create policy suspendido_sin_lectura on public.cierres_mostrador as restrictive for select using (not (select cliente_suspendido()));
-- Sin políticas de escritura: solo se escribe por las funciones de abajo.
revoke insert, update, delete on public.cierres_mostrador from anon, authenticated;

-- Efectivo que debió entrar al mostrador en un día. No cuenta lo que mueve el
-- propio recibo del cierre.
create or replace function public._esperado_mostrador(p_empresa uuid, p_cuenta uuid, p_fecha date)
returns numeric language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(case when m.tipo = 'entrada' then m.monto else -m.monto end), 0)
  from public.movimientos_tesoreria m
  where m.empresa_id = p_empresa and m.cuenta_id = p_cuenta and m.fecha = p_fecha
    and not exists (select 1 from public.cierres_mostrador c where c.id = m.referencia_id)
$$;
revoke all on function public._esperado_mostrador(uuid, uuid, date) from public, anon, authenticated;

create or replace function public.cerrar_mostrador(p_empresa uuid, p_fecha date, p_conteo jsonb)
returns public.cierres_mostrador language plpgsql security definer set search_path to 'public' as $$
declare v_cuenta uuid; v_esp numeric; v_con numeric := 0; v public.cierres_mostrador; d record; v_ant public.cierres_mostrador;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Su usuario no puede cerrar el mostrador'; end if;
  if not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Empresa no válida'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if p_fecha > (now() at time zone 'America/Bogota')::date then raise exception 'La fecha del cierre no puede ser futura'; end if;
  select id into v_cuenta from public.cuentas where empresa_id = p_empresa and tipo = 'efectivo' and mostrador and estado limit 1;
  if v_cuenta is null then raise exception 'La empresa no tiene una caja de efectivo de mostrador'; end if;
  for d in select key, value from jsonb_each_text(coalesce(p_conteo, '{}')) loop
    if d.key not in ('100000','50000','20000','10000','5000','2000','1000','500','200','100','50') or d.value !~ '^[0-9]{1,6}$' then raise exception 'Conteo no válido'; end if;
    v_con := v_con + d.key::numeric * d.value::numeric;
  end loop;
  v_esp := public._esperado_mostrador(p_empresa, v_cuenta, p_fecha);
  select * into v_ant from public.cierres_mostrador where empresa_id = p_empresa and fecha = p_fecha for update;
  if v_ant.recibido_at is not null then raise exception 'Ese cierre ya fue recibido y no se puede volver a contar'; end if;
  insert into public.cierres_mostrador (empresa_id, cuenta_id, fecha, esperado, contado, diferencia, conteo, usuario)
  values (p_empresa, v_cuenta, p_fecha, v_esp, v_con, v_con - v_esp, coalesce(p_conteo, '{}'), public._responsable_actual())
  on conflict (empresa_id, fecha) do update set
    conteos_previos = cierres_mostrador.conteos_previos || jsonb_build_object('contado', cierres_mostrador.contado, 'esperado', cierres_mostrador.esperado, 'motivo', cierres_mostrador.motivo, 'usuario', cierres_mostrador.usuario, 'hora', cierres_mostrador.updated_at),
    esperado = excluded.esperado, contado = excluded.contado, diferencia = excluded.diferencia, conteo = excluded.conteo, motivo = null, usuario = excluded.usuario, updated_at = now()
  returning * into v;
  return v;
end $$;

create or replace function public.explicar_cierre_mostrador(p_id uuid, p_motivo text)
returns public.cierres_mostrador language plpgsql security definer set search_path to 'public' as $$
declare v public.cierres_mostrador;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Su usuario no puede cerrar el mostrador'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo de la diferencia'; end if;
  update public.cierres_mostrador set motivo = trim(p_motivo), updated_at = now()
  where id = p_id and empresa_id = any (public.jwt_empresa_ids()) and recibido_at is null returning * into v;
  if v.id is null then raise exception 'El cierre no existe o ya fue recibido'; end if;
  return v;
end $$;

-- Gerencia confirma lo que recibió: pasa a la caja general y el mostrador queda
-- en cero por ese día. Lo que falte o sobre queda como ajuste de arqueo.
create or replace function public.recibir_cierre_mostrador(p_id uuid, p_valor numeric, p_cuenta uuid, p_nota text default null)
returns public.cierres_mostrador language plpgsql security definer set search_path to 'public' as $$
declare v public.cierres_mostrador; v_esp numeric; v_dif numeric; v_quien text := public._responsable_actual(); v_hoy date := (now() at time zone 'America/Bogota')::date; v_origen text; v_destino text; v_texto text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia confirma el recibo del efectivo'; end if;
  select * into v from public.cierres_mostrador where id = p_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if v.id is null then raise exception 'El cierre no existe'; end if;
  if v.recibido_at is not null then raise exception 'Ese cierre ya fue recibido'; end if;
  if p_valor is null or p_valor < 0 then raise exception 'Escriba el valor recibido'; end if;
  v_esp := public._esperado_mostrador(v.empresa_id, v.cuenta_id, v.fecha);
  if v_esp <> v.esperado then raise exception 'Hay movimientos posteriores al cierre: vuelva a contar antes de confirmar el recibo'; end if;
  if p_valor <> v.contado and length(trim(coalesce(p_nota, ''))) < 5 then raise exception 'Lo recibido es distinto a lo contado: escriba una nota'; end if;
  select nombre into v_origen from public.cuentas where id = v.cuenta_id;
  select nombre into v_destino from public.cuentas where id = p_cuenta and empresa_id = v.empresa_id and tipo = 'efectivo' and id <> v.cuenta_id and estado;
  if v_destino is null then raise exception 'Escoja la caja que recibe el efectivo'; end if;
  v_dif := p_valor - v_esp;
  v_texto := concat_ws(' · ', nullif(trim(v.motivo), ''), nullif(trim(p_nota), ''));
  if p_valor > 0 then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id) values
      (v.empresa_id, v.cuenta_id, v_hoy, 'salida', p_valor, 'Traslado a ' || v_destino || ' · cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || ' · ' || v_quien, 'traslado', v.id),
      (v.empresa_id, p_cuenta, v_hoy, 'entrada', p_valor, 'Traslado de ' || v_origen || ' · cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || ' · ' || v_quien, 'traslado', v.id);
  end if;
  if v_dif <> 0 then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    values (v.empresa_id, v.cuenta_id, v_hoy, case when v_dif > 0 then 'entrada' else 'salida' end, abs(v_dif),
      case when v_dif > 0 then 'Sobrante' else 'Faltante' end || ' del cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || coalesce(': ' || nullif(v_texto, ''), ''), 'arqueo', v.id);
  end if;
  insert into public.arqueos (empresa_id, cuenta_id, fecha, saldo_sistema, saldo_contado, diferencia, decision, motivo, usuario, conteo)
  values (v.empresa_id, v.cuenta_id, v.fecha, v_esp, p_valor, v_dif, case when v_dif = 0 then 'cuadra' else 'ajuste' end, nullif(v_texto, ''), v.usuario, v.conteo);
  update public.cierres_mostrador set valor_recibido = p_valor, nota_recibido = nullif(trim(p_nota), ''), recibido_por = v_quien, recibido_at = now(), updated_at = now()
  where id = v.id returning * into v;
  return v;
end $$;
revoke all on function public.cerrar_mostrador(uuid, date, jsonb), public.explicar_cierre_mostrador(uuid, text), public.recibir_cierre_mostrador(uuid, numeric, uuid, text) from public, anon;
grant execute on function public.cerrar_mostrador(uuid, date, jsonb), public.explicar_cierre_mostrador(uuid, text), public.recibir_cierre_mostrador(uuid, numeric, uuid, text) to authenticated;

-- El precio de mostrador también queda en el historial de precios.
alter table public.productos_precios_historial drop constraint if exists productos_precios_historial_campo_check;
alter table public.productos_precios_historial add constraint productos_precios_historial_campo_check check (campo in ('precio_venta', 'costo_compra', 'precio_empleado', 'precio_mostrador'));
create or replace function public.registrar_cambio_precio()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare quien text;
begin
  select nombre into quien from usuarios where auth_user_id = auth.uid() limit 1;
  if new.precio_venta is distinct from old.precio_venta then
    insert into productos_precios_historial (empresa_id, producto_id, campo, antes, despues, usuario) values (new.empresa_id, new.id, 'precio_venta', old.precio_venta, new.precio_venta, quien);
  end if;
  if new.costo_compra is distinct from old.costo_compra then
    insert into productos_precios_historial (empresa_id, producto_id, campo, antes, despues, usuario) values (new.empresa_id, new.id, 'costo_compra', old.costo_compra, new.costo_compra, quien);
  end if;
  if new.precio_empleado is distinct from old.precio_empleado then
    insert into productos_precios_historial (empresa_id, producto_id, campo, antes, despues, usuario) values (new.empresa_id, new.id, 'precio_empleado', old.precio_empleado, new.precio_empleado, quien);
  end if;
  if new.precio_mostrador is distinct from old.precio_mostrador then
    insert into productos_precios_historial (empresa_id, producto_id, campo, antes, despues, usuario) values (new.empresa_id, new.id, 'precio_mostrador', old.precio_mostrador, new.precio_mostrador, quien);
  end if;
  return new;
end $$;
drop trigger if exists productos_cambio_precio on public.productos;
create trigger productos_cambio_precio after update of precio_venta, costo_compra, precio_empleado, precio_mostrador on public.productos for each row execute function public.registrar_cambio_precio();
