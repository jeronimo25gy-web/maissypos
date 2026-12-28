alter table public.empresas add column if not exists controla_existencias boolean not null default true;
comment on column public.empresas.controla_existencias is 'Si la empresa lleva su inventario al día en el sistema: muestra lo disponible y detiene ventas sin existencias. Se cambia en Configuración › Parámetros.';
-- Arepas Maissy no registra producción desde el 12 nov 2026: su saldo solo resta ventas.
update public.empresas set controla_existencias = false where id = 'aef04001-a941-4ad3-bd22-397a76ffc17d';
