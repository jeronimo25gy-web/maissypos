-- Editar una obligación (entidad, saldo inicial, cuota, tasa, fechas...) es
-- solo de Gerencia. Registrar pagos sigue igual: al pagar la última cuota la
-- obligación pasa a "pagada" y eso no se bloquea.
create or replace function public.obligacion_editar_solo_gerencia()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and not public.jwt_es_gerencia() and (
    new.tipo is distinct from old.tipo or new.entidad is distinct from old.entidad or new.descripcion is distinct from old.descripcion
    or new.saldo_inicial is distinct from old.saldo_inicial or new.tasa_mensual is distinct from old.tasa_mensual or new.cuota is distinct from old.cuota
    or new.plazo_meses is distinct from old.plazo_meses or new.fecha_inicio is distinct from old.fecha_inicio or new.dia_pago is distinct from old.dia_pago
    or new.empresa_id is distinct from old.empresa_id
  ) then
    raise exception 'Solo Gerencia puede editar una obligación';
  end if;
  return new;
end $$;

drop trigger if exists obligacion_editar_solo_gerencia on public.obligaciones_financieras;
create trigger obligacion_editar_solo_gerencia before update on public.obligaciones_financieras
  for each row execute function public.obligacion_editar_solo_gerencia();
