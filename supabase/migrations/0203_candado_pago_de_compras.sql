-- El candado del mes frenaba pagar en enero una compra a crédito de diciembre:
-- al quedar pagada, la compra cambia de estado. Ese cambio (confirmada a pagada,
-- o al revés al anular el pago) no toca el resultado del mes y ahora pasa.
-- Fecha, total, proveedor, borrar, agregar o cancelar siguen bloqueados.
drop trigger if exists candado_mes on public.compras_encab;
create trigger candado_mes before insert or delete or update on public.compras_encab for each row
  execute function public._candado_mes_por('fecha', 'fecha', 'total', 'proveedor_id');
drop trigger if exists candado_mes_estado on public.compras_encab;
create trigger candado_mes_estado before update on public.compras_encab for each row
  when (old.estado is distinct from new.estado
    and not (coalesce(old.estado, '') in ('confirmada', 'pagada') and coalesce(new.estado, '') in ('confirmada', 'pagada')))
  execute function public._candado_mes();
