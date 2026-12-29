-- 0196: candado. Aplicar DESPUÉS de publicar la pantalla que usa registrar_compra.
-- La base no acepta que una compra pase a confirmada o pagada por fuera de
-- registrar_compra. Un celular con la versión anterior abierta recibe el aviso
-- y la orden queda abierta, sin perder nada.
create or replace function public._compra_completa() returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.estado in ('confirmada', 'pagada')
     and (tg_op = 'INSERT' or old.estado not in ('confirmada', 'pagada'))
     and coalesce(current_setting('maissy.compra', true), '') <> 'completa' then
    raise exception 'La compra no se confirmó. Cierre MaissyPOS, ábralo de nuevo y confírmela otra vez.';
  end if;
  return new;
end;
$$;
drop trigger if exists compra_completa on public.compras_encab;
create trigger compra_completa before insert or update of estado on public.compras_encab
  for each row execute function public._compra_completa();
