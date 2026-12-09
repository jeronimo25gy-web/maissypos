-- Corregir el valor de una planilla de seguridad social ya registrada (solo
-- Gerencia, con motivo). Cambia la planilla y la salida de la cuenta, y deja
-- el antes y el después en correcciones.
create or replace function public.corregir_seguridad_social(p_id uuid, p_valor numeric, p_motivo text, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare s record;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede corregir'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se corrige'; end if;
  if p_valor is null or p_valor <= 0 then raise exception 'Escriba el valor real de la planilla'; end if;
  select * into s from nomina_seguridad_social where id = p_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found or s.anulado then raise exception 'Planilla no encontrada'; end if;
  if s.valor = p_valor then raise exception 'El valor es el mismo'; end if;
  update nomina_seguridad_social set valor = p_valor where id = s.id;
  update movimientos_tesoreria set monto = p_valor where referencia_tipo = 'seguridad_social' and referencia_id = s.id and tipo = 'salida';
  insert into correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (s.empresa_id, 'seguridad_social', s.id, trim(p_motivo), jsonb_build_object('valor', s.valor), jsonb_build_object('valor', p_valor), p_usuario);
end $$;
grant execute on function public.corregir_seguridad_social(uuid, numeric, text, text) to authenticated;
