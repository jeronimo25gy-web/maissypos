-- 1) Cesantías, intereses y vacaciones pagados al empleado. Igual que la prima:
--    no es gasto en Finanzas (ya se provisiona con cada nómina), solo saca la
--    plata de la cuenta. El pago y la salida de caja se guardan juntos.
-- 2) Arqueo "en revisión": guarda lo contado y la diferencia sin mover el saldo,
--    para poder buscar la causa antes de ajustar la cuenta.
create table if not exists public.nomina_prestaciones (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  empleado_id uuid not null references public.empleados(id),
  fecha date not null,
  cuenta_id uuid not null references public.cuentas(id),
  cesantias numeric not null default 0 check (cesantias >= 0),
  intereses numeric not null default 0 check (intereses >= 0),
  ces_desde date,
  ces_hasta date,
  ces_base numeric,
  vacaciones numeric not null default 0 check (vacaciones >= 0),
  vac_desde date,
  vac_hasta date,
  vac_base numeric,
  valor numeric generated always as (cesantias + intereses + vacaciones) stored,
  motivo text not null,
  soporte_url text,
  registrado_por text,
  created_at timestamptz not null default now(),
  anulado boolean not null default false,
  anulado_por text,
  anulado_motivo text,
  anulado_at timestamptz,
  check (cesantias + intereses + vacaciones > 0),
  check (cesantias + intereses = 0 or (ces_desde is not null and ces_hasta >= ces_desde)),
  check (vacaciones = 0 or (vac_desde is not null and vac_hasta >= vac_desde))
);
create index if not exists nomina_prestaciones_empleado on public.nomina_prestaciones (empresa_id, empleado_id, fecha desc);

alter table public.nomina_prestaciones enable row level security;
create policy empresa_select on public.nomina_prestaciones for select using (empresa_id = any (public.jwt_empresa_ids()) and coalesce(public.jwt_rol(), '') <> 'vendedor');
create policy suspendido_sin_lectura on public.nomina_prestaciones as restrictive for select using (not (select public.cliente_suspendido()));
-- Solo se escribe por las funciones de abajo.
revoke insert, update, delete on public.nomina_prestaciones from anon, authenticated;

create trigger candado_mes before insert or delete on public.nomina_prestaciones for each row execute function public._candado_mes();
create trigger firmar before insert or update on public.nomina_prestaciones for each row execute function public._firmar('registrado_por', 'anulado_por');

create or replace function public.pagar_prestaciones(p_empleado uuid, p_cuenta uuid, p_fecha date, p_datos jsonb, p_motivo text, p_soporte text default null)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare e record; v_id uuid; v_ces numeric := round(coalesce((p_datos ->> 'cesantias')::numeric, 0)); v_int numeric := round(coalesce((p_datos ->> 'intereses')::numeric, 0));
  v_vac numeric := round(coalesce((p_datos ->> 'vacaciones')::numeric, 0)); v_txt text;
begin
  if coalesce(public.jwt_rol(), '') <> 'admin' then raise exception 'Su usuario no puede pagar prestaciones'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  select id, nombre, empresa_id into e from public.empleados where id = p_empleado;
  if e.id is null or not (e.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Empleado no válido'; end if;
  if not exists (select 1 from public.cuentas where id = p_cuenta and empresa_id = e.empresa_id and estado) then raise exception 'Cuenta no válida'; end if;
  if p_fecha is null or p_fecha > (now() at time zone 'America/Bogota')::date then raise exception 'La fecha de pago no puede ser futura'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba el motivo del pago'; end if;
  if least(v_ces, v_int, v_vac) < 0 or v_ces + v_int + v_vac <= 0 then raise exception 'Escriba el valor pagado'; end if;
  insert into public.nomina_prestaciones (empresa_id, empleado_id, fecha, cuenta_id, cesantias, intereses, ces_desde, ces_hasta, ces_base, vacaciones, vac_desde, vac_hasta, vac_base, motivo, soporte_url, registrado_por)
  values (e.empresa_id, e.id, p_fecha, p_cuenta, v_ces, v_int,
    case when v_ces + v_int > 0 then (p_datos ->> 'ces_desde')::date end, case when v_ces + v_int > 0 then (p_datos ->> 'ces_hasta')::date end, case when v_ces + v_int > 0 then (p_datos ->> 'ces_base')::numeric end,
    v_vac, case when v_vac > 0 then (p_datos ->> 'vac_desde')::date end, case when v_vac > 0 then (p_datos ->> 'vac_hasta')::date end, case when v_vac > 0 then (p_datos ->> 'vac_base')::numeric end,
    trim(p_motivo), nullif(p_soporte, ''), public._responsable_actual())
  returning id into v_id;
  v_txt := concat_ws(', ', case when v_ces > 0 then 'cesantías' end, case when v_int > 0 then 'intereses de cesantías' end, case when v_vac > 0 then 'vacaciones' end);
  insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  values (e.empresa_id, p_cuenta, p_fecha, 'salida', v_ces + v_int + v_vac, upper(left(v_txt, 1)) || substr(v_txt, 2) || ' - ' || e.nombre, 'nomina', v_id);
  return v_id;
end $$;

create or replace function public.anular_prestaciones(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare x record; v_nombre text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if length(coalesce(trim(p_motivo), '')) < 10 then raise exception 'Escriba el motivo de la anulación (mínimo 10 caracteres)'; end if;
  select * into x from public.nomina_prestaciones where id = p_id for update;
  if x.id is null or not (x.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Pago no encontrado'; end if;
  if x.anulado then raise exception 'Ese pago ya está anulado'; end if;
  select nombre into v_nombre from public.empleados where id = x.empleado_id;
  update public.nomina_prestaciones set anulado = true, anulado_por = public._responsable_actual(), anulado_motivo = trim(p_motivo), anulado_at = now() where id = p_id;
  insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  values (x.empresa_id, x.cuenta_id, (now() at time zone 'America/Bogota')::date, 'entrada', x.valor, 'Anulación: prestaciones de ' || coalesce(v_nombre, 'empleado'), 'nomina', x.id);
end $$;

revoke all on function public.pagar_prestaciones(uuid, uuid, date, jsonb, text, text) from public, anon;
revoke all on function public.anular_prestaciones(uuid, text) from public, anon;
grant execute on function public.pagar_prestaciones(uuid, uuid, date, jsonb, text, text) to authenticated;
grant execute on function public.anular_prestaciones(uuid, text) to authenticated;

alter table public.arqueos drop constraint if exists arqueos_decision_check;
alter table public.arqueos add constraint arqueos_decision_check check (decision in ('cuadra', 'cargo', 'ajuste', 'revision'));
