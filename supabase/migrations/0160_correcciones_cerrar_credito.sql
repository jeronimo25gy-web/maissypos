-- El historial de correcciones acepta los cierres de crédito de Cartera.
alter table public.correcciones drop constraint correcciones_tipo_check;
alter table public.correcciones add constraint correcciones_tipo_check check (tipo = any (array['despacho', 'compra', 'abono_proveedor', 'nomina_pago', 'cerrar_credito']));
