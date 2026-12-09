-- Nueva clasificación de categorías de gasto: gasto administrativo de
-- operación (aseo, papelería, cafetería). En Costos cuenta como gasto fijo de
-- la empresa; en Finanzas, como gasto administrativo.
alter table public.categorias_gasto drop constraint categorias_gasto_tipo_costo_check;
alter table public.categorias_gasto add constraint categorias_gasto_tipo_costo_check
  check (tipo_costo is null or tipo_costo = any (array['costo_fijo', 'administrativo', 'cif', 'distribucion', 'financiero']));
