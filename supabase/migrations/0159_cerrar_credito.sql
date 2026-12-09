-- Cerrar un crédito de Cartera sin abono del cliente:
--  * vendedor: se le cobra al vendedor (todo o parte) en su nómina con
--    cargos_empleado (origen 'cartera'). Si queda en cero, estado cobrado_vendedor.
--  * pagado: ya se pagó y nunca se registró (solo Gerencia). Sin movimiento de plata.
--  * perdida: no se va a cobrar (solo Gerencia). Gasto "Cartera incobrable".
-- Si el cliente paga después de cobrárselo al vendedor, cliente_pago_cobrado
-- reabre el crédito y le devuelve al vendedor en nómina lo que ya se le descontó.

alter table public.cartera_fiados add column if not exists cierre_motivo text;
alter table public.cartera_fiados add column if not exists cerrado_por text;
alter table public.cartera_fiados add column if not exists gasto_admin_id uuid references public.gastos_admin(id) on delete set null;

alter table public.cargos_empleado add column if not exists cartera_id uuid references public.cartera_fiados(id);
create index if not exists cargos_empleado_cartera on public.cargos_empleado (cartera_id);

alter table public.nomina_a_favor drop constraint nomina_a_favor_origen_check;
alter table public.nomina_a_favor add constraint nomina_a_favor_origen_check check (origen = any (array['propina', 'sobrante', 'devolucion']));

insert into public.categorias_gasto (empresa_id, nombre, tipo, estado, tipo_costo)
select e.id, 'Cartera incobrable', 'admin', true, 'financiero' from public.empresas e
where not exists (select 1 from public.categorias_gasto c where c.empresa_id = e.id and c.tipo = 'admin' and c.nombre = 'Cartera incobrable');

create or replace function public.cerrar_credito(p_fiado_id uuid, p_modo text, p_empleado_id uuid, p_valor numeric, p_motivo text, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare f record; e record; v_gasto uuid; v_hoy date := (now() at time zone 'America/Bogota')::date; v_cliente text;
begin
  select * into f from cartera_fiados where id = p_fiado_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found then raise exception 'Crédito no encontrado'; end if;
  if f.estado <> 'pendiente' or coalesce(f.saldo, 0) <= 0 then raise exception 'Este crédito ya no tiene saldo pendiente'; end if;
  v_cliente := coalesce((select nombre from clientes where id = f.cliente_id), f.nombre_cliente, 'cliente');

  if p_modo = 'vendedor' then
    if not (public.jwt_es_gerencia() or coalesce(public.jwt_rol(), '') in ('admin', 'auxiliar')) then raise exception 'Sin permiso'; end if;
    if p_valor is null or p_valor <= 0 or p_valor > f.saldo then raise exception 'El valor a cobrar va de 1 a %', f.saldo; end if;
    select * into e from empleados where id = p_empleado_id and empresa_id = f.empresa_id and activo;
    if not found then raise exception 'Empleado no encontrado o inactivo'; end if;
    insert into cargos_empleado (empresa_id, empleado_id, origen, cartera_id, valor, concepto, creado_por)
    values (f.empresa_id, e.id, 'cartera', f.id, p_valor,
      'Crédito vencido de ' || v_cliente || ' (' || to_char(f.fecha_fiado, 'DD/MM') || ')' || case when nullif(trim(p_motivo), '') is not null then ' · ' || trim(p_motivo) else '' end, p_usuario);
    update cartera_fiados set saldo = saldo - p_valor,
      estado = case when saldo - p_valor <= 0 then 'cobrado_vendedor' else estado end,
      fecha_pagado = case when saldo - p_valor <= 0 then now() else fecha_pagado end,
      cierre_motivo = 'Cobrado a ' || e.nombre || coalesce(' · ' || nullif(trim(p_motivo), ''), ''), cerrado_por = p_usuario
    where id = f.id;

  elsif p_modo in ('pagado', 'perdida') then
    if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia'; end if;
    if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba el motivo'; end if;
    if p_modo = 'perdida' then
      insert into gastos_admin (empresa_id, fecha, categoria, descripcion, valor, registrado_por, ruta_id)
      values (f.empresa_id, v_hoy, 'Cartera incobrable', 'Crédito de ' || v_cliente || ' del ' || to_char(f.fecha_fiado, 'DD/MM/YYYY') || ' · ' || trim(p_motivo), f.saldo, p_usuario, f.ruta_id)
      returning id into v_gasto;
    end if;
    update cartera_fiados set saldo = 0, estado = case when p_modo = 'pagado' then 'pagado' else 'perdida' end, fecha_pagado = now(),
      cierre_motivo = case when p_modo = 'pagado' then 'Pagado sin registrar · ' else 'Pérdida · ' end || trim(p_motivo), cerrado_por = p_usuario, gasto_admin_id = v_gasto
    where id = f.id;
  else
    raise exception 'Modo no válido';
  end if;

  insert into correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (f.empresa_id, 'cerrar_credito', f.id, coalesce(nullif(trim(p_motivo), ''), p_modo), to_jsonb(f),
    (select to_jsonb(x) from cartera_fiados x where x.id = f.id), p_usuario);
end $$;
grant execute on function public.cerrar_credito(uuid, text, uuid, numeric, text, text) to authenticated;

-- El cliente pagó un crédito que ya se le había cobrado al vendedor: el crédito
-- vuelve a quedar por cobrar (para registrar el abono como siempre). Si el cargo
-- no se ha descontado, se anula; si ya se descontó, se le devuelve en nómina.
create or replace function public.cliente_pago_cobrado(p_cargo_id uuid, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare c record; f record;
begin
  if not (public.jwt_es_gerencia() or coalesce(public.jwt_rol(), '') in ('admin', 'auxiliar')) then raise exception 'Sin permiso'; end if;
  select * into c from cargos_empleado where id = p_cargo_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found or c.cartera_id is null then raise exception 'Cobro no encontrado'; end if;
  if c.estado = 'anulado' then raise exception 'Este cobro ya se anuló'; end if;
  select * into f from cartera_fiados where id = c.cartera_id for update;
  if c.estado = 'cargado' then
    update cargos_empleado set estado = 'anulado', anulado_por = p_usuario, motivo_anulacion = 'El cliente pagó' where id = c.id;
  else
    insert into nomina_a_favor (empresa_id, empleado_id, fecha, valor, origen, concepto, estado, registrado_por)
    values (c.empresa_id, c.empleado_id, (now() at time zone 'America/Bogota')::date, c.valor, 'devolucion',
      'Devolución: el cliente pagó ' || replace(c.concepto, 'Crédito vencido de ', 'el crédito de '), 'pendiente', p_usuario);
    update cargos_empleado set estado = 'anulado', anulado_por = p_usuario, motivo_anulacion = 'El cliente pagó; se devuelve en nómina' where id = c.id;
  end if;
  update cartera_fiados set saldo = saldo + c.valor, estado = 'pendiente', fecha_pagado = null,
    cierre_motivo = 'Se reabrió: el cliente pagó lo cobrado al vendedor', cerrado_por = p_usuario
  where id = f.id;
end $$;
grant execute on function public.cliente_pago_cobrado(uuid, text) to authenticated;

-- Anular un cobro al vendedor (Gerencia, antes de descontarlo) devuelve el saldo al crédito.
create or replace function public.anular_cargo_empleado(p_cargo_id uuid, p_motivo text, p_usuario text)
returns void language plpgsql security definer set search_path = public as $$
declare c record;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Escriba por qué se anula'; end if;
  select * into c from cargos_empleado where id = p_cargo_id and empresa_id = any (public.jwt_empresa_ids()) for update;
  if not found then raise exception 'Cargo no encontrado'; end if;
  if c.estado <> 'cargado' then raise exception 'Solo se anula un cargo que no se ha descontado en nómina'; end if;
  update cargos_empleado set estado = 'anulado', anulado_por = p_usuario, motivo_anulacion = trim(p_motivo) where id = c.id;
  if c.divergencia_id is not null then
    insert into audit_ajustes_inventario (empresa_id, divergencia_id, accion, usuario, detalle)
    values (c.empresa_id, c.divergencia_id, 'cargo_anulado', p_usuario, 'Se anuló el cargo de ' || c.valor || '. Motivo: ' || trim(p_motivo));
  end if;
  if c.cartera_id is not null then
    update cartera_fiados set saldo = saldo + c.valor, estado = 'pendiente', fecha_pagado = null,
      cierre_motivo = 'Se anuló el cobro al vendedor · ' || trim(p_motivo), cerrado_por = p_usuario
    where id = c.cartera_id;
  end if;
end $$;
