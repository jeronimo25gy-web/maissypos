-- Liquidación: el mismo día en que se confirmó se corrige sin motivo ni
-- permiso (admin o auxiliar); el candado empieza al día siguiente. La
-- corrección igual queda en el historial (cómo estaba y cómo quedó), pero no
-- sale en la campanita como "corregida sin revisar".

alter table public.liquidaciones_reaperturas add column if not exists mismo_dia boolean not null default false;

create or replace function public.reabrir_liquidacion(p_ids uuid[], p_motivo text, p_usuario text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date; v_id uuid; v_hoy date := (now() at time zone 'America/Bogota')::date; v_confirmada date;
begin
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  if exists (select 1 from despachos_encab where id = any (p_ids) and estado <> 'liquidado') then raise exception 'La liquidación no está confirmada'; end if;
  select (max(created_at) at time zone 'America/Bogota')::date into v_confirmada from liquidaciones_detalle where despacho_id = any (p_ids);
  select id into v_id from liquidaciones_reaperturas where despacho_id = p_ids[1] and estado = 'aprobada' order by respondido_at desc limit 1;
  if v_id is not null then
    update liquidaciones_reaperturas set estado = 'abierta', abierta_por = p_usuario, abierta_at = now(), antes = public._foto_liquidacion(p_ids) where id = v_id;
  elsif v_confirmada = v_hoy and coalesce(public.jwt_rol(), '') in ('admin', 'auxiliar') then
    insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, mismo_dia, solicitado_por, abierta_por, abierta_at, antes)
    values (v_empresa, p_ids[1], p_ids, v_fecha, coalesce(nullif(trim(p_motivo), ''), 'Corrección el mismo día de la confirmación'), 'abierta', true, p_usuario, p_usuario, now(), public._foto_liquidacion(p_ids))
    returning id into v_id;
  elsif public.jwt_es_gerencia() then
    if v_fecha < v_hoy - 3 then raise exception 'Pasaron más de 3 días: esta liquidación ya no se reabre'; end if;
    if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo'; end if;
    insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, solicitado_por, respondido_por, respondido_at, abierta_por, abierta_at, antes)
    values (v_empresa, p_ids[1], p_ids, v_fecha, trim(p_motivo), 'abierta', p_usuario, p_usuario, now(), p_usuario, now(), public._foto_liquidacion(p_ids))
    returning id into v_id;
  else
    raise exception 'Para reabrirla pida permiso a Gerencia';
  end if;
  perform set_config('maissy.reabrir', 'si', true);
  update despachos_encab set estado = 'despachado' where id = any (p_ids);
  return v_id;
end $$;

