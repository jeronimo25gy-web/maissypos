-- Aviso en el celular cuando Administración pide permiso para reabrir una
-- liquidación ya confirmada. Antes la solicitud solo se veía en la campanita y
-- en Liquidación: a Gerencia no le llegaba nada al celular y no se enteraba.
-- Se suma como un tipo más en "Avisos en el celular" (prendido por defecto y
-- prendido en los equipos que ya están registrados).

alter table public.avisos_dispositivos alter column tipos set default
  array['liquidada', 'por_aprobar', 'reaperturas', 'descuadre', 'venta_anulada', 'transferencias', 'gasto', 'mercancia', 'claves'];
update public.avisos_dispositivos set tipos = tipos || array['reaperturas'] where not ('reaperturas' = any (tipos));

create or replace function public._aviso_reapertura() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  if new.estado <> 'solicitada' then return null; end if;
  select de.fecha, r.nombre ruta, v.nombre vendedor into d
    from despachos_encab de left join rutas r on r.id = de.ruta_id left join vendedores v on v.id = de.vendedor_id
   where de.id = new.despacho_id;
  perform _avisar(new.empresa_id, 'reaperturas', 'Permiso para reabrir una liquidación',
    concat_ws(' · ',
      coalesce(nullif(new.solicitado_por, ''), 'Administración') || ' pide reabrir ' ||
        coalesce(regexp_replace(d.ruta, '^RUTA\s+', '', 'i'), d.vendedor, 'una liquidación') || coalesce(' del ' || to_char(d.fecha, 'DD/MM'), ''),
      nullif(trim(new.motivo), '')),
    '/liquidacion?despacho=' || new.despacho_id, 'reabrir-' || new.id);
  return null;
exception when others then
  raise warning 'aviso de permiso para reabrir: %', sqlerrm;
  return null;
end $$;
drop trigger if exists aviso_reapertura on public.liquidaciones_reaperturas;
create trigger aviso_reapertura after insert on public.liquidaciones_reaperturas for each row execute function public._aviso_reapertura();
revoke all on function public._aviso_reapertura() from public, anon, authenticated;
