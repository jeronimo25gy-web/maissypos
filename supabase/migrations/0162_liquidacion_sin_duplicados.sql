-- Una liquidación no puede quedar guardada dos veces (doble toque en Guardar):
-- un solo resumen por despacho y fecha, y un solo renglón por producto.
create unique index if not exists liquidaciones_detalle_unico on public.liquidaciones_detalle (despacho_id, fecha);
create unique index if not exists liquidaciones_unico_sku on public.liquidaciones (despacho_id, fecha, sku);
