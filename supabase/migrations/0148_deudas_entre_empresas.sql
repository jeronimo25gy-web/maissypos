-- Deudas entre empresas del grupo que no son venta de producto (esa sigue en
-- Cartera): lo que los empleados de una empresa compran en la otra y se les
-- descuenta en su nómina, pagos hechos por cuenta de la otra, etc. Cada una con
-- su concepto. Las compras de empleados se cargan solas.

create table if not exists public.deudas_entre_empresas (
  id uuid primary key default gen_random_uuid(),
  acreedora_id uuid not null references public.empresas(id),
  deudora_id uuid not null references public.empresas(id),
  fecha date not null,
  tipo text not null default 'otro' check (tipo in ('consumo_empleado', 'pago_por_cuenta', 'otro')),
  concepto text not null,
  valor numeric not null check (valor > 0),
  estado text not null default 'pendiente' check (estado in ('pendiente', 'pagada', 'anulada')),
  consumo_id uuid unique,
  venta_id uuid,
  registrado_por text,
  pagada_at timestamptz,
  pagada_por text,
  nota_pago text,
  created_at timestamptz not null default now(),
  check (acreedora_id <> deudora_id)
);
create index if not exists deudas_entre_empresas_acreedora on public.deudas_entre_empresas (acreedora_id, estado);
create index if not exists deudas_entre_empresas_deudora on public.deudas_entre_empresas (deudora_id, estado);

alter table public.deudas_entre_empresas enable row level security;
create policy empresa_select on public.deudas_entre_empresas for select using (acreedora_id = any (public.jwt_empresa_ids()) or deudora_id = any (public.jwt_empresa_ids()));
create policy admin_insert on public.deudas_entre_empresas for insert with check (acreedora_id = any (public.jwt_empresa_ids()) and deudora_id = any (public.jwt_empresa_ids()) and public.jwt_rol() = 'admin');
create policy admin_update on public.deudas_entre_empresas for update using ((acreedora_id = any (public.jwt_empresa_ids()) or deudora_id = any (public.jwt_empresa_ids())) and public.jwt_rol() = 'admin') with check (acreedora_id = any (public.jwt_empresa_ids()) or deudora_id = any (public.jwt_empresa_ids()));
create policy solo_lectura_ins on public.deudas_entre_empresas as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy solo_lectura_upd on public.deudas_entre_empresas as restrictive for update using (not (select public.cliente_bloqueado())) with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.deudas_entre_empresas as restrictive for select using (not (select public.cliente_suspendido()));

-- Compra de un empleado en la otra empresa, descontada en su nómina: la
-- empresa del empleado le debe a la que vendió.
create or replace function public._deuda_por_consumo()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_venta record; v_emp record;
begin
  if tg_op = 'DELETE' then
    update deudas_entre_empresas set estado = 'anulada' where consumo_id = old.id and estado = 'pendiente';
    return old;
  end if;
  select v.empresa_id, v.numero, e.nombre empresa into v_venta from ventas_encab v join empresas e on e.id = v.empresa_id where v.id = new.venta_id;
  if v_venta.empresa_id is null or v_venta.empresa_id = new.empresa_id then return new; end if;
  select nombre into v_emp from empleados where id = new.empleado_id;
  insert into deudas_entre_empresas (acreedora_id, deudora_id, fecha, tipo, concepto, valor, consumo_id, venta_id)
  values (v_venta.empresa_id, new.empresa_id, new.fecha, 'consumo_empleado',
    'Compra de ' || coalesce(v_emp.nombre, 'un empleado') || ' en ' || v_venta.empresa || ' (CV-' || lpad(coalesce(v_venta.numero, 0)::text, 8, '0') || '), descontada en su nómina',
    new.valor, new.id, new.venta_id)
  on conflict (consumo_id) do nothing;
  return new;
end $$;
drop trigger if exists deuda_por_consumo on public.consumos_empleado;
create trigger deuda_por_consumo after insert or delete on public.consumos_empleado for each row execute function public._deuda_por_consumo();

-- Lo que ya había desde el arranque.
insert into public.deudas_entre_empresas (acreedora_id, deudora_id, fecha, tipo, concepto, valor, consumo_id, venta_id, registrado_por)
select v.empresa_id, c.empresa_id, c.fecha, 'consumo_empleado',
  'Compra de ' || coalesce(e.nombre, 'un empleado') || ' en ' || emp.nombre || ' (CV-' || lpad(coalesce(v.numero, 0)::text, 8, '0') || '), descontada en su nómina',
  c.valor, c.id, c.venta_id, 'Carga inicial'
from public.consumos_empleado c
join public.ventas_encab v on v.id = c.venta_id
join public.empresas emp on emp.id = v.empresa_id
left join public.empleados e on e.id = c.empleado_id
where v.empresa_id <> c.empresa_id and v.estado <> 'anulada' and c.valor > 0
on conflict (consumo_id) do nothing;

-- Concepto con el producto y la cantidad (una venta puede tener varias líneas).
create or replace function public._deuda_por_consumo()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_venta record; v_emp text; v_prod text;
begin
  if tg_op = 'DELETE' then
    update deudas_entre_empresas set estado = 'anulada' where consumo_id = old.id and estado = 'pendiente';
    return old;
  end if;
  select v.empresa_id, v.numero, e.nombre empresa into v_venta from ventas_encab v join empresas e on e.id = v.empresa_id where v.id = new.venta_id;
  if v_venta.empresa_id is null or v_venta.empresa_id = new.empresa_id then return new; end if;
  select nombre into v_emp from empleados where id = new.empleado_id;
  select nombre into v_prod from productos where empresa_id = v_venta.empresa_id and sku = new.sku limit 1;
  insert into deudas_entre_empresas (acreedora_id, deudora_id, fecha, tipo, concepto, valor, consumo_id, venta_id)
  values (v_venta.empresa_id, new.empresa_id, new.fecha, 'consumo_empleado',
    coalesce(v_emp, 'Un empleado') || ' compró ' || coalesce(v_prod, new.sku, 'producto') || ' x' || trim(to_char(new.cantidad, 'FM999990.###')) || ' en ' || v_venta.empresa
      || ' (CV-' || lpad(coalesce(v_venta.numero, 0)::text, 8, '0') || '), descontado en su nómina',
    new.valor, new.id, new.venta_id)
  on conflict (consumo_id) do nothing;
  return new;
end $$;

update public.deudas_entre_empresas d set concepto = coalesce(e.nombre, 'Un empleado') || ' compró ' || coalesce(p.nombre, c.sku, 'producto') || ' x' || trim(to_char(c.cantidad, 'FM999990.###')) || ' en ' || emp.nombre
  || ' (CV-' || lpad(coalesce(v.numero, 0)::text, 8, '0') || '), descontado en su nómina'
from public.consumos_empleado c join public.ventas_encab v on v.id = c.venta_id join public.empresas emp on emp.id = v.empresa_id
left join public.empleados e on e.id = c.empleado_id left join public.productos p on p.empresa_id = v.empresa_id and p.sku = c.sku
where d.consumo_id = c.id;
