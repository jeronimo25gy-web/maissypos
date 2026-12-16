-- Gerencia devuelve a por verificar una transferencia marcada "Llegó" por error.
alter table public.correcciones drop constraint if exists correcciones_tipo_check;
alter table public.correcciones add constraint correcciones_tipo_check
  check (tipo = any (array['despacho','compra','abono_proveedor','nomina_pago','cerrar_credito','cambio','transferencia']));

create or replace function public.correccion_cambio_solo_gerencia()
returns trigger language plpgsql as $$
begin
  if new.tipo in ('cambio', 'transferencia') and auth.uid() is not null and not public.jwt_es_gerencia() then
    raise exception 'Solo Gerencia puede hacer esta corrección';
  end if;
  return new;
end $$;
