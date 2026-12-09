-- La bitácora de ajustes de inventario registra también los cargos a empleados.
alter table public.audit_ajustes_inventario drop constraint audit_ajustes_inventario_accion_check;
alter table public.audit_ajustes_inventario add constraint audit_ajustes_inventario_accion_check check (accion = any (array['creada', 'aprobada', 'rechazada', 'cargada', 'cargo_anulado']));
