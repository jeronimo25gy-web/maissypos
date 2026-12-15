-- Correcciones de Gerencia en el historial de Cambios.
alter table public.correcciones drop constraint if exists correcciones_tipo_check;
alter table public.correcciones add constraint correcciones_tipo_check
  check (tipo = any (array['despacho','compra','abono_proveedor','nomina_pago','cerrar_credito','cambio']));

create or replace function public.correccion_cambio_solo_gerencia()
returns trigger language plpgsql as $$
begin
  if new.tipo = 'cambio' and auth.uid() is not null and not public.jwt_es_gerencia() then
    raise exception 'Solo Gerencia puede corregir un cambio';
  end if;
  return new;
end $$;

drop trigger if exists correccion_cambio_solo_gerencia on public.correcciones;
create trigger correccion_cambio_solo_gerencia before insert on public.correcciones
  for each row execute function public.correccion_cambio_solo_gerencia();
