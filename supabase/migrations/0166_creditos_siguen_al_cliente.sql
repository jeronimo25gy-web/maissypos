-- Quien atiende cobra: si un cliente pasa a otra ruta, sus créditos
-- pendientes pasan con él a la cartera de la ruta nueva. Los ya pagados o
-- anulados se quedan en la ruta donde se dieron.
create or replace function public._creditos_siguen_al_cliente()
returns trigger language plpgsql as $$
begin
  if new.ruta_id is not null and new.ruta_id is distinct from old.ruta_id then
    update public.cartera_fiados set ruta_id = new.ruta_id
     where cliente_id = new.id and empresa_id = new.empresa_id
       and estado = 'pendiente' and saldo > 0;
  end if;
  return new;
end $$;

drop trigger if exists creditos_siguen_al_cliente on public.clientes;
create trigger creditos_siguen_al_cliente after update of ruta_id on public.clientes
  for each row execute function public._creditos_siguen_al_cliente();
