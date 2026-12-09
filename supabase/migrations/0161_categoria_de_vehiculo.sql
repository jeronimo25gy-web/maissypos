-- Categoría de gasto ligada a los vehículos: al registrar un gasto con ella se
-- escoge el carro y suma a su costo en Vehículos. Antes se adivinaba por el nombre.
alter table public.categorias_gasto add column if not exists de_vehiculo boolean not null default false;

update public.categorias_gasto set de_vehiculo = true
where nombre ~* '(gasolin|combustib|tanque|parqueader|llanta|lavad|repuest|peaje|taller|transporte|veh[ií]cul|carro)'
   or (nombre ~* '^mantenimiento$');
