-- El efectivo del mostrador es un solo montón: puede traer ventas de la empresa
-- que fabrica (empleados, productos que no revende Distri). El cierre lo cuenta
-- todo y separa esa parte, que ya está en la caja de esa empresa.
alter table public.cierres_mostrador add column if not exists otras numeric not null default 0;
comment on column public.cierres_mostrador.otras is 'Parte del esperado que es de otra empresa del grupo vendida en el mismo mostrador.';

create or replace function public._otras_mostrador(p_empresa uuid, p_fecha date)
returns numeric language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(case when m.tipo = 'entrada' then m.monto else -m.monto end), 0)
  from public.movimientos_tesoreria m
  join public.ventas_encab v on v.id = m.referencia_id and v.compra_origen_id is null
  join public.cuentas c on c.id = m.cuenta_id and c.tipo = 'efectivo'
  where m.fecha = p_fecha and v.empresa_id <> p_empresa and m.empresa_id = v.empresa_id
    and v.empresa_id in (select a.empresa_id from public.productos d join public.productos a on a.id = d.producto_espejo_id where d.empresa_id = p_empresa)
$$;
revoke all on function public._otras_mostrador(uuid, date) from public, anon, authenticated;

create or replace function public.cerrar_mostrador(p_empresa uuid, p_fecha date, p_conteo jsonb)
returns public.cierres_mostrador language plpgsql security definer set search_path to 'public' as $$
declare v_cuenta uuid; v_esp numeric; v_otras numeric; v_con numeric := 0; v public.cierres_mostrador; d record; v_ant public.cierres_mostrador;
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
  v_otras := public._otras_mostrador(p_empresa, p_fecha);
  v_esp := public._esperado_mostrador(p_empresa, v_cuenta, p_fecha) + v_otras;
  select * into v_ant from public.cierres_mostrador where empresa_id = p_empresa and fecha = p_fecha for update;
  if v_ant.recibido_at is not null then raise exception 'Ese cierre ya fue recibido y no se puede volver a contar'; end if;
  insert into public.cierres_mostrador (empresa_id, cuenta_id, fecha, esperado, otras, contado, diferencia, conteo, usuario)
  values (p_empresa, v_cuenta, p_fecha, v_esp, v_otras, v_con, v_con - v_esp, coalesce(p_conteo, '{}'), public._responsable_actual())
  on conflict (empresa_id, fecha) do update set
    conteos_previos = cierres_mostrador.conteos_previos || jsonb_build_object('contado', cierres_mostrador.contado, 'esperado', cierres_mostrador.esperado, 'motivo', cierres_mostrador.motivo, 'usuario', cierres_mostrador.usuario, 'hora', cierres_mostrador.updated_at),
    esperado = excluded.esperado, otras = excluded.otras, contado = excluded.contado, diferencia = excluded.diferencia, conteo = excluded.conteo, motivo = null, usuario = excluded.usuario, updated_at = now()
  returning * into v;
  return v;
end $$;

create or replace function public.recibir_cierre_mostrador(p_id uuid, p_valor numeric, p_cuenta uuid, p_nota text default null)
returns public.cierres_mostrador language plpgsql security definer set search_path to 'public' as $$
declare v public.cierres_mostrador; v_otras numeric; v_propio numeric; v_entra numeric; v_dif numeric; v_quien text := public._responsable_actual(); v_hoy date := (now() at time zone 'America/Bogota')::date; v_origen text; v_destino text; v_texto text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia confirma el recibo del efectivo'; end if;
  select * into v from public.cierres_mostrador where id = p_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if v.id is null then raise exception 'El cierre no existe'; end if;
  if v.recibido_at is not null then raise exception 'Ese cierre ya fue recibido'; end if;
  if p_valor is null or p_valor < 0 then raise exception 'Escriba el valor recibido'; end if;
  v_otras := public._otras_mostrador(v.empresa_id, v.fecha);
  v_propio := public._esperado_mostrador(v.empresa_id, v.cuenta_id, v.fecha);
  if v_propio + v_otras <> v.esperado then raise exception 'Hay movimientos posteriores al cierre: vuelva a contar antes de confirmar el recibo'; end if;
  if p_valor <> v.contado and length(trim(coalesce(p_nota, ''))) < 5 then raise exception 'Lo recibido es distinto a lo contado: escriba una nota'; end if;
  if p_valor < v_otras then raise exception 'Lo recibido no alcanza a cubrir las ventas de la otra empresa en el mostrador'; end if;
  select nombre into v_origen from public.cuentas where id = v.cuenta_id;
  select nombre into v_destino from public.cuentas where id = p_cuenta and empresa_id = v.empresa_id and tipo = 'efectivo' and id <> v.cuenta_id and estado;
  if v_destino is null then raise exception 'Escoja la caja que recibe el efectivo'; end if;
  v_entra := p_valor - v_otras;
  v_dif := v_entra - v_propio;
  v_texto := concat_ws(' · ', nullif(trim(v.motivo), ''), nullif(trim(p_nota), ''));
  if v_entra > 0 then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id) values
      (v.empresa_id, v.cuenta_id, v_hoy, 'salida', v_entra, 'Traslado a ' || v_destino || ' · cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || ' · ' || v_quien, 'traslado', v.id),
      (v.empresa_id, p_cuenta, v_hoy, 'entrada', v_entra, 'Traslado de ' || v_origen || ' · cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || ' · ' || v_quien, 'traslado', v.id);
  end if;
  if v_dif <> 0 then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    values (v.empresa_id, v.cuenta_id, v_hoy, case when v_dif > 0 then 'entrada' else 'salida' end, abs(v_dif),
      case when v_dif > 0 then 'Sobrante' else 'Faltante' end || ' del cierre del ' || to_char(v.fecha, 'DD/MM/YYYY') || coalesce(': ' || nullif(v_texto, ''), ''), 'arqueo', v.id);
  end if;
  insert into public.arqueos (empresa_id, cuenta_id, fecha, saldo_sistema, saldo_contado, diferencia, decision, motivo, usuario, conteo)
  values (v.empresa_id, v.cuenta_id, v.fecha, v_propio, v_entra, v_dif, case when v_dif = 0 then 'cuadra' else 'ajuste' end, nullif(v_texto, ''), v.usuario, v.conteo);
  update public.cierres_mostrador set valor_recibido = p_valor, nota_recibido = nullif(trim(p_nota), ''), recibido_por = v_quien, recibido_at = now(), updated_at = now()
  where id = v.id returning * into v;
  return v;
end $$;
