-- Quien atiende al cliente es quien cobra: un crédito ligado a un cliente queda en
-- la cartera de la ruta del cliente, aunque se lo haya fiado otra ruta o el punto
-- de venta. vendedor_id y despacho_id siguen diciendo quién lo fió y en qué despacho.
create or replace function public._credito_ruta_del_cliente()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_ruta uuid;
begin
  if new.cliente_id is not null then
    select ruta_id into v_ruta from clientes where id = new.cliente_id and empresa_id = new.empresa_id;
    if v_ruta is not null then new.ruta_id := v_ruta; end if;
  end if;
  return new;
end $$;

drop trigger if exists credito_ruta_del_cliente on public.cartera_fiados;
create trigger credito_ruta_del_cliente before insert or update of cliente_id on public.cartera_fiados
  for each row execute function public._credito_ruta_del_cliente();
