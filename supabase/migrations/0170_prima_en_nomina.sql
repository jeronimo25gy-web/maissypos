-- La prima se puede pagar dentro de la nómina de la quincena: el abono queda
-- ligado al pago de nómina y, si ese pago se anula, el abono también.
alter table public.nomina_primas add column if not exists nomina_pago_id uuid references public.nomina_pagos(id) on delete set null;

CREATE OR REPLACE FUNCTION public.anular_pago_nomina(p_pago_id uuid, p_motivo text, p_usuario text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pg record; v_hoy date := (now() at time zone 'America/Bogota')::date; v_nombre text; t jsonb;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se anula'; end if;
  select * into pg from public.nomina_pagos where id = p_pago_id for update;
  if pg.id is null or not (pg.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Pago no encontrado'; end if;
  select nombre into v_nombre from public.empleados where id = pg.empleado_id;
  if coalesce(pg.incapacidad_recobro, 0) > 0 then
    if jsonb_typeof(pg.detalle -> 'tramos') is distinct from 'array' then
      raise exception 'Este pago tiene incapacidad por cobrar a la EPS o ARL y no se puede anular desde aquí';
    end if;
    for t in select * from jsonb_array_elements(pg.detalle -> 'tramos') loop
      update public.nomina_incapacidades set valor_recobro = greatest(coalesce(valor_recobro, 0) - coalesce((t ->> 'recobro')::numeric, 0), 0)
      where id = (t ->> 'id')::uuid;
    end loop;
  end if;
  update public.nomina_prestamos set estado = 'activo'
  where id in (select prestamo_id from public.nomina_prestamos_abonos where nomina_pago_id = pg.id) and estado = 'pagado';
  delete from public.nomina_prestamos_abonos where nomina_pago_id = pg.id;
  update public.nomina_a_favor set estado = 'pendiente', nomina_pago_id = null where nomina_pago_id = pg.id;
  update public.transferencias_ruta set estado = 'cargada', nomina_pago_id = null where nomina_pago_id = pg.id;
  update public.cargos_empleado set estado = 'cargado', nomina_pago_id = null where nomina_pago_id = pg.id and estado = 'descontado';
  update public.nomina_aplazados set nomina_pago_id = null where nomina_pago_id = pg.id;
  update public.nomina_primas set anulado = true, anulado_por = p_usuario where nomina_pago_id = pg.id and not anulado;
  if pg.cuenta_id is not null and exists (select 1 from public.movimientos_tesoreria where referencia_tipo = 'nomina' and referencia_id = pg.id) then
    insert into public.movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    values (pg.empresa_id, pg.cuenta_id, v_hoy, 'entrada', pg.neto_a_pagar, 'Anulación: nómina de ' || coalesce(v_nombre, 'empleado'), 'nomina', pg.id);
  end if;
  insert into public.correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (pg.empresa_id, 'nomina_pago', pg.id, trim(p_motivo), to_jsonb(pg), '{"anulado": true}'::jsonb, p_usuario);
  delete from public.nomina_pagos where id = pg.id;
end $function$;
