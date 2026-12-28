alter table public.ventas_encab add column if not exists sin_existencias text;
comment on column public.ventas_encab.sin_existencias is 'Lo que no había en bodega al registrar la venta y el motivo de quien la autorizó. Uso interno: no sale en el comprobante.';
