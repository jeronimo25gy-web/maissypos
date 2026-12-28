-- Funciones internas que no verifican quién las llama: solo las usan otras
-- funciones del sistema (abonar_proveedor, cruzar_liquidacion_proveedor,
-- ubicacion_cliente_desde_ruta), que sí validan rol y empresa. Se les quita el
-- acceso directo desde afuera, con o sin sesión.
revoke execute on function public._aplicar_pago_proveedor(uuid, uuid, numeric) from public, anon, authenticated;
revoke execute on function public.marcar_proveedor_pagado(uuid, uuid, numeric, text, date) from public, anon, authenticated;
revoke execute on function public.ubicacion_cliente_recalcular(uuid) from public, anon, authenticated;
