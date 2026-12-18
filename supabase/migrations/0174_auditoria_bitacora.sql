-- Auditoría · Bitácora (fase 1).
-- Regla de Gerencia (17-dic-2026): todo cambio hecho después del registro
-- original debe tener motivo y registrar quién lo hace.
--
-- · Un disparador (después de guardar, así anota el valor final) en cada tabla
--   de dinero e inventario anota los cambios y borrados posteriores: quién (de
--   la sesión, nunca de lo que mande la pantalla), cuándo, cómo estaba y cómo
--   quedó. De un borrado se guarda la fila completa: nada desaparece sin rastro.
-- · El motivo llega de la pantalla en la cabecera x-motivo-b64 (base64, UTF-8)
--   o, dentro de una función de la base, en la variable maissy.motivo.
-- · Dónde se exige el motivo: auditoria_tablas trae el valor por defecto y
--   auditoria_reglas el de cada empresa. Se empieza exigiéndolo en Despacho y
--   Liquidación de rutas ya cerradas; las demás tablas solo registran hasta
--   que su pantalla pida el motivo.
-- · Lo normal de la operación no se registra: el despacho en borrador, agregar
--   producto a una ruta que está en la calle, la liquidación mientras está
--   abierta o se vuelve a guardar tras reabrirla (eso ya queda en
--   liquidaciones_reaperturas con motivo y foto de antes y después).
-- · Si anotar falla, la operación sigue y queda el aviso en el log; solo la
--   falta de motivo donde ya se exige la detiene.
-- · La bitácora solo se agrega: nadie la edita ni la borra.
-- · Corregir despacho pasa a una sola función (todo o nada) que además
--   verifica que el despacho no cambió mientras se corregía: un reintento ya
--   no puede ajustar la liquidación dos veces.
-- · Índices únicos para que la base no acepte renglones repetidos en el
--   despacho ni en la liquidación (hoy no hay ninguno repetido).

create table if not exists public.auditoria_registro (
  id bigint generated always as identity primary key,
  empresa_id uuid,
  modulo text not null,
  tabla text not null,
  registro_id text,
  accion text not null check (accion in ('editar', 'borrar')),
  contexto jsonb,
  antes jsonb,
  despues jsonb,
  motivo text,
  origen text,
  responsable text not null,
  auth_user_id uuid,
  transaccion bigint not null default txid_current(),
  created_at timestamptz not null default now()
);
create index if not exists auditoria_registro_empresa_fecha on public.auditoria_registro (empresa_id, created_at desc);
alter table public.auditoria_registro enable row level security;
drop policy if exists gerencia_select on public.auditoria_registro;
create policy gerencia_select on public.auditoria_registro for select
  using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia());
drop policy if exists suspendido_sin_lectura on public.auditoria_registro;
create policy suspendido_sin_lectura on public.auditoria_registro as restrictive for select using (not (select public.cliente_suspendido()));

-- Catálogo (igual para todas las empresas; solo se cambia por migración).
create table if not exists public.auditoria_tablas (
  tabla text primary key,
  modulo text not null,
  exigir_por_defecto boolean not null default false
);
alter table public.auditoria_tablas enable row level security;
drop policy if exists lectura on public.auditoria_tablas;
create policy lectura on public.auditoria_tablas for select using (public.jwt_es_gerencia());

-- Lo que decide cada empresa.
create table if not exists public.auditoria_reglas (
  empresa_id uuid not null,
  tabla text not null references public.auditoria_tablas (tabla),
  exigir_motivo boolean not null,
  actualizado_por text,
  updated_at timestamptz not null default now(),
  primary key (empresa_id, tabla)
);
alter table public.auditoria_reglas enable row level security;
drop policy if exists gerencia_select on public.auditoria_reglas;
create policy gerencia_select on public.auditoria_reglas for select
  using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia());

-- Solo lectura desde la app: escribir es cosa de los disparadores y funciones.
revoke all on public.auditoria_registro, public.auditoria_tablas, public.auditoria_reglas, public.auditoria_revisiones from anon, authenticated;
grant select on public.auditoria_registro, public.auditoria_tablas, public.auditoria_reglas, public.auditoria_revisiones to authenticated;

-- Motivo del cambio: variable de la función que corrige o cabecera de la pantalla.
create or replace function public._motivo_actual()
returns text language plpgsql stable set search_path to 'public' as $$
declare v text; h text;
begin
  v := nullif(trim(coalesce(current_setting('maissy.motivo', true), '')), '');
  if v is not null then return left(v, 500); end if;
  begin
    h := current_setting('request.headers', true)::json ->> 'x-motivo-b64';
    if h is not null and h <> '' then v := nullif(trim(convert_from(decode(h, 'base64'), 'UTF8')), ''); end if;
  exception when others then v := null;
  end;
  return left(v, 500);
end $$;

-- Quién: el usuario de la sesión; sin sesión, un proceso del sistema.
create or replace function public._responsable_actual()
returns text language sql stable security definer set search_path to 'public' as $$
  select coalesce(
    (select coalesce(nullif(trim(nombre), ''), usuario) from usuarios where auth_user_id = auth.uid() limit 1),
    case when auth.uid() is not null then 'Usuario sin perfil' else 'Sistema' end)
$$;
revoke all on function public._responsable_actual() from public, anon;
revoke all on function public._motivo_actual() from public, anon;

-- ¿Se está volviendo a guardar una liquidación reabierta? (ya auditada aparte)
create or replace function public._reliquidando(p_despacho uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select p_despacho is not null and exists (
    select 1 from liquidaciones_reaperturas
     where (despacho_id = p_despacho or p_despacho = any (coalesce(despacho_ids, '{}')))
       and estado = 'abierta')
$$;
revoke all on function public._reliquidando(uuid) from public, anon;

-- Disparador: TG_ARGV[0] = módulo, [1] = campos que cuentan ('*' = todos),
-- [2] = campos de contexto (para saber de qué registro se trata).
create or replace function public._auditar()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := case when TG_OP = 'UPDATE' then to_jsonb(NEW) else null end;
  v_campos text[] := string_to_array(coalesce(TG_ARGV[1], '*'), ',');
  v_ctx_campos text[] := string_to_array(coalesce(TG_ARGV[2], ''), ',');
  v_antes jsonb := '{}'; v_despues jsonb := '{}'; v_ctx jsonb := '{}';
  k text; v_motivo text; v_estado text; v_desp uuid; v_exigir boolean := false; v_empresa uuid;
begin
  v_empresa := (v_old ->> 'empresa_id')::uuid;

  -- 1. ¿Es un cambio posterior al registro original?
  if TG_TABLE_NAME like 'liquidaciones%' then
    v_desp := (v_old ->> 'despacho_id')::uuid;
    select estado into v_estado from despachos_encab where id = v_desp;
    if coalesce(v_estado, '') <> 'liquidado' or public._reliquidando(v_desp) then return null; end if;
    v_exigir := true;
  elsif TG_TABLE_NAME = 'despachos_detalle' then
    select estado into v_estado from despachos_encab where id = (v_old ->> 'despacho_id')::uuid;
    if coalesce(v_estado, 'borrador') in ('borrador', 'cancelado') then return null; end if;
    -- Agregar producto a una ruta que está en la calle es operación, no corrección.
    if TG_OP = 'UPDATE' and v_estado = 'despachado' and (v_new ->> 'sku') = (v_old ->> 'sku')
       and coalesce((v_new ->> 'total')::numeric, 0) >= coalesce((v_old ->> 'total')::numeric, 0)
       and (v_new -> 'precio_unitario') is not distinct from (v_old -> 'precio_unitario')
       and nullif(current_setting('maissy.origen', true), '') is null then return null; end if;
    v_exigir := v_estado in ('liquidado', 'por_aprobar');
  elsif TG_TABLE_NAME = 'despachos_encab' then
    v_estado := v_old ->> 'estado';
    if coalesce(v_estado, 'borrador') in ('borrador', 'cancelado') then return null; end if;
    v_exigir := v_estado in ('liquidado', 'por_aprobar');
  elsif TG_TABLE_NAME = 'transferencias_ruta' or (TG_TABLE_NAME = 'movimientos_tesoreria' and v_old ->> 'referencia_tipo' = 'liquidacion') then
    v_desp := case when TG_TABLE_NAME = 'transferencias_ruta' then (v_old ->> 'despacho_id')::uuid else (v_old ->> 'referencia_id')::uuid end;
    if v_desp is not null then
      select estado into v_estado from despachos_encab where id = v_desp;
      if coalesce(v_estado, '') <> 'liquidado' or public._reliquidando(v_desp) then return null; end if;
    end if;
  end if;

  -- 2. Qué cambió (solo los campos que cuentan).
  if TG_OP = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      if (v_campos = array['*'] or k = any (v_campos)) and k not in ('created_at', 'updated_at')
         and (v_new -> k) is distinct from (v_old -> k) then
        v_antes := v_antes || jsonb_build_object(k, v_old -> k);
        v_despues := v_despues || jsonb_build_object(k, v_new -> k);
      end if;
    end loop;
    if v_antes = '{}'::jsonb then return null; end if;
  else
    v_antes := v_old; v_despues := null;
  end if;
  foreach k in array v_ctx_campos loop
    if k <> '' then v_ctx := v_ctx || jsonb_build_object(k, v_old -> k); end if;
  end loop;

  -- 3. Motivo: donde la empresa lo exige, sin motivo no se guarda.
  v_motivo := public._motivo_actual();
  if v_exigir then
    select coalesce(r.exigir_motivo, t.exigir_por_defecto) into v_exigir
      from auditoria_tablas t left join auditoria_reglas r on r.tabla = t.tabla and r.empresa_id = v_empresa
     where t.tabla = TG_TABLE_NAME;
  end if;
  if coalesce(v_exigir, false) and auth.uid() is not null and length(coalesce(v_motivo, '')) < 10 then
    raise exception 'Escriba el motivo del cambio (mínimo 10 caracteres): queda registrado con su nombre.' using errcode = 'P0001';
  end if;

  -- 4. Anotar. Si esto falla, la operación sigue.
  begin
    insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id)
    values (v_empresa, coalesce(TG_ARGV[0], TG_TABLE_NAME), TG_TABLE_NAME, v_old ->> 'id',
            case when TG_OP = 'DELETE' then 'borrar' else 'editar' end, v_ctx, v_antes, v_despues, v_motivo,
            nullif(current_setting('maissy.origen', true), ''), public._responsable_actual(), auth.uid());
  exception when others then
    raise warning 'auditoria: no se pudo anotar el cambio en %: %', TG_TABLE_NAME, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public._auditar() from public, anon, authenticated;

-- Tablas, campos que cuentan, contexto y si se exige motivo por defecto.
do $$
declare r record;
begin
  for r in select * from (values
    ('despachos_detalle', 'despacho', 'total,sku,precio_unitario', 'despacho_id,sku', true),
    ('despachos_encab', 'despacho', 'fecha,ruta_id,vendedor_id', 'fecha,ruta_id,vendedor_id', true),
    ('liquidaciones', 'liquidacion', 'despachado,devuelto,cambio,vendido_neto,efectivo_esperado,efectivo_real,sku', 'despacho_id,sku', true),
    ('liquidaciones_detalle', 'liquidacion', 'efectivo,transferencias_bancarias,total_fiados,total_pagos_fiados,total_gastos,total_merc_enviada,total_merc_recibida,diferencia,cruce_proveedor', 'despacho_id', true),
    ('liquidaciones_gastos', 'liquidacion', 'valor,concepto,categoria,de_empresa,sku,cantidad', 'despacho_id,concepto', true),
    ('liquidaciones_fiados', 'liquidacion', 'valor,tipo', 'despacho_id,nombre_cliente', true),
    ('liquidaciones_descuentos', 'liquidacion', 'valor,concepto,sku', 'despacho_id,concepto', true),
    ('transferencias_ruta', 'transferencias', 'valor,fecha,referencia,vendedor_id,banco', 'despacho_id,vendedor_id,fecha', false),
    ('cartera_fiados', 'cartera', 'valor_original,nombre_cliente,cliente_id,ruta_id,vendedor_id,fecha_fiado,fecha_pago', 'nombre_cliente', false),
    ('abonos_cartera', 'cartera', '*', 'cartera_fiado_id,fecha', false),
    ('abonos_proveedores', 'compras', '*', 'proveedor_id,fecha', false),
    ('compras', 'compras', 'cantidad,precio_unitario,total,sku,fecha,proveedor_id', 'compra_id,sku,proveedor_id', false),
    ('compras_encab', 'compras', 'proveedor_id,fecha', 'proveedor_id', false),
    ('movimientos_tesoreria', 'caja', 'monto,fecha,cuenta_id,tipo', 'concepto,cuenta_id,referencia_tipo', false),
    ('gastos_admin', 'caja', '*', 'categoria,descripcion', false),
    ('ventas_encab', 'mostrador', 'estado,total,forma_pago,cuenta_id,cliente_id,cliente_nombre,fecha', 'numero,cliente_nombre', false),
    ('ventas_detalle', 'mostrador', '*', 'venta_id,sku', false),
    ('inventario_mov', 'inventario', '*', 'sku,referencia', false),
    ('nomina_pagos', 'nomina', 'salario_base,total_descuentos,comision,neto_a_pagar,total_bonificaciones,auxilio_transporte,horas_extra,incapacidad,total_a_favor,cuenta_id,fecha_pago', 'empleado_id,periodo,quincena', false),
    ('productos', 'maestros', 'precio_venta,precio_empleado,precio_operario,costo_compra,nombre,estado', 'sku,nombre', false)
  ) as t(tabla, modulo, campos, ctx, exigir) loop
    insert into auditoria_tablas (tabla, modulo, exigir_por_defecto) values (r.tabla, r.modulo, r.exigir)
      on conflict (tabla) do update set modulo = excluded.modulo, exigir_por_defecto = excluded.exigir_por_defecto;
    execute format('drop trigger if exists auditar on public.%I', r.tabla);
    execute format('create trigger auditar after update or delete on public.%I for each row execute function public._auditar(%L, %L, %L)',
      r.tabla, r.modulo, r.campos, r.ctx);
  end loop;
end $$;

-- Gerencia de cada empresa enciende o apaga la exigencia del motivo; el cambio
-- de la regla también queda en la bitácora, con su motivo.
create or replace function public.auditoria_exigir_motivo(p_empresa uuid, p_tabla text, p_exigir boolean, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_antes boolean;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  if not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Empresa no válida'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 10 then raise exception 'Escriba el motivo (mínimo 10 caracteres)'; end if;
  select coalesce(r.exigir_motivo, t.exigir_por_defecto) into v_antes
    from auditoria_tablas t left join auditoria_reglas r on r.tabla = t.tabla and r.empresa_id = p_empresa where t.tabla = p_tabla;
  if not found then raise exception 'Tabla no auditada'; end if;
  insert into auditoria_reglas (empresa_id, tabla, exigir_motivo, actualizado_por, updated_at)
  values (p_empresa, p_tabla, p_exigir, public._responsable_actual(), now())
  on conflict (empresa_id, tabla) do update set exigir_motivo = excluded.exigir_motivo, actualizado_por = excluded.actualizado_por, updated_at = now();
  insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, responsable, auth_user_id)
  values (p_empresa, 'auditoria', 'auditoria_reglas', p_tabla, 'editar', jsonb_build_object('tabla', p_tabla),
          jsonb_build_object('exigir_motivo', v_antes), jsonb_build_object('exigir_motivo', p_exigir), trim(p_motivo), public._responsable_actual(), auth.uid());
end $$;
revoke all on function public.auditoria_exigir_motivo(uuid, text, boolean, text) from public, anon;
grant execute on function public.auditoria_exigir_motivo(uuid, text, boolean, text) to authenticated;

-- Corregir despacho en una sola operación: el despacho, sus totales, la
-- liquidación si ya estaba cerrada y la corrección con su motivo. O queda todo
-- o no queda nada. Cada cambio trae la cantidad que se vio en pantalla
-- ("antes"): si el despacho ya no tiene esa cantidad (otro lo cambió, o es un
-- reintento de algo que ya se guardó) no se aplica nada.
drop function if exists public.corregir_liquidacion_despacho(uuid, jsonb);
create or replace function public.corregir_despacho(p_despacho uuid, p_cambios jsonb, p_motivo text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_desp record; v_c jsonb; v_sku text; v_antes numeric; v_despues numeric; v_dif numeric;
  v_linea record; v_l record; v_precio numeric; v_ajuste numeric := 0; v_n int; v_liq boolean;
  v_corr uuid := gen_random_uuid(); v_a jsonb := '[]'; v_d jsonb := '[]'; v_nombre text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia corrige un despacho que ya salió'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 10 then raise exception 'Escriba el motivo de la corrección (mínimo 10 caracteres)'; end if;
  select id, empresa_id, fecha, vendedor_id, ruta_id, estado into v_desp from despachos_encab where id = p_despacho for update;
  if v_desp.id is null or not (v_desp.empresa_id = any (public.jwt_empresa_ids())) then raise exception 'Despacho no encontrado'; end if;
  if v_desp.estado in ('borrador', 'cancelado') then raise exception 'Este despacho no ha salido: se modifica desde Despacho'; end if;
  if jsonb_typeof(p_cambios) <> 'array' or jsonb_array_length(p_cambios) = 0 or jsonb_array_length(p_cambios) > 300 then raise exception 'No hay cambios'; end if;
  v_liq := v_desp.estado = 'liquidado';
  perform set_config('maissy.motivo', trim(p_motivo), true);
  perform set_config('maissy.origen', 'correccion:' || v_corr, true);

  -- Primero se revisa todo; si algo no cuadra no se toca nada.
  for v_c in select * from jsonb_array_elements(p_cambios) loop
    v_sku := v_c ->> 'sku'; v_antes := (v_c ->> 'antes')::numeric; v_despues := (v_c ->> 'despues')::numeric;
    if v_sku is null or v_antes is null or v_despues is null or v_despues < 0 then raise exception 'Cambio no válido'; end if;
    if (select count(*) from jsonb_array_elements(p_cambios) x where x ->> 'sku' = v_sku) > 1 then raise exception '% viene repetido', v_sku; end if;
    if not exists (select 1 from productos where empresa_id = v_desp.empresa_id and sku = v_sku) then raise exception 'El producto % no existe', v_sku; end if;
    if coalesce((select sum(total) from despachos_detalle where despacho_id = p_despacho and sku = v_sku), 0) <> v_antes then
      raise exception 'El despacho cambió mientras lo corregía (o esta corrección ya se guardó). Ciérrelo y vuelva a abrirlo.';
    end if;
    if v_liq then
      select * into v_l from liquidaciones where despacho_id = p_despacho and sku = v_sku;
      if v_l.id is not null and v_l.vendido_neto + (v_despues - v_antes) < 0 then
        raise exception '%: con esa cantidad lo vendido quedaría negativo. Corrija primero la devolución en la liquidación.', v_sku;
      end if;
      if v_l.id is null and v_despues < v_antes then raise exception '%: no está en la liquidación', v_sku; end if;
    end if;
  end loop;
  if v_liq and not exists (select 1 from liquidaciones_detalle where despacho_id = p_despacho) then
    raise exception 'No se encontró el cierre de esta liquidación (si se liquidó junto con otra ruta, corrija la ruta principal)';
  end if;

  for v_c in select * from jsonb_array_elements(p_cambios) loop
    v_sku := v_c ->> 'sku'; v_antes := (v_c ->> 'antes')::numeric; v_despues := (v_c ->> 'despues')::numeric;
    v_dif := v_despues - v_antes;
    if v_dif = 0 then continue; end if;
    select nombre into v_nombre from productos where empresa_id = v_desp.empresa_id and sku = v_sku limit 1;
    select * into v_linea from despachos_detalle where despacho_id = p_despacho and sku = v_sku;
    if v_linea.id is not null then
      update despachos_detalle set total = v_despues,
             lote_viejo_x = least(coalesce(lote_viejo_x, 0), v_despues),
             lote_nuevo_y = v_despues - least(coalesce(lote_viejo_x, 0), v_despues)
       where id = v_linea.id;
    else
      insert into despachos_detalle (empresa_id, despacho_id, sku, total, lote_viejo_x, lote_nuevo_y, precio_unitario)
      values (v_desp.empresa_id, p_despacho, v_sku, v_despues, 0, v_despues, coalesce(
        (select precio_especial from rutas_precios where ruta_id = v_desp.ruta_id and empresa_id = v_desp.empresa_id and sku = v_sku limit 1),
        (select precio_venta from productos where empresa_id = v_desp.empresa_id and sku = v_sku limit 1), 0));
    end if;

    if v_liq then
      select * into v_l from liquidaciones where despacho_id = p_despacho and sku = v_sku;
      v_precio := case when v_l.id is not null and v_l.vendido_neto > 0 then v_l.efectivo_esperado / v_l.vendido_neto end;
      if v_precio is null then
        v_precio := coalesce(
          (select precio_unitario from despachos_detalle where despacho_id = p_despacho and sku = v_sku and precio_unitario is not null limit 1),
          (select precio_especial from rutas_precios where ruta_id = v_desp.ruta_id and empresa_id = v_desp.empresa_id and sku = v_sku limit 1),
          (select precio_venta from productos where empresa_id = v_desp.empresa_id and sku = v_sku limit 1),
          0);
      end if;
      if v_l.id is not null then
        update liquidaciones set despachado = despachado + v_dif, vendido_neto = vendido_neto + v_dif,
               efectivo_esperado = round(efectivo_esperado + v_dif * v_precio, 2)
         where id = v_l.id;
      else
        insert into liquidaciones (empresa_id, fecha, despacho_id, vendedor_id, sku, despachado, devuelto, cambio, vendido_neto, efectivo_esperado, efectivo_real)
        values (v_desp.empresa_id, v_desp.fecha, p_despacho, v_desp.vendedor_id, v_sku, v_dif, 0, 0, v_dif, round(v_dif * v_precio, 2), 0);
      end if;
      v_ajuste := v_ajuste + v_dif * v_precio;
    end if;
    v_a := v_a || jsonb_build_array(jsonb_build_object('sku', v_sku, 'nombre', coalesce(v_nombre, v_sku), 'cantidad', v_antes));
    v_d := v_d || jsonb_build_array(jsonb_build_object('sku', v_sku, 'nombre', coalesce(v_nombre, v_sku), 'cantidad', v_despues));
  end loop;
  if jsonb_array_length(v_d) = 0 then raise exception 'No hay cambios'; end if;

  if v_liq then
    update liquidaciones_detalle set diferencia = round(coalesce(diferencia, 0) - v_ajuste, 2) where despacho_id = p_despacho;
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'El cierre de esta liquidación no es único; no se aplicó nada'; end if;
  end if;

  update despachos_encab set
    total_und = (select coalesce(sum(total), 0) from despachos_detalle where despacho_id = p_despacho),
    total_valor = (select coalesce(sum(total * coalesce(precio_unitario, 0)), 0) from despachos_detalle where despacho_id = p_despacho)
   where id = p_despacho;

  insert into correcciones (id, empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (v_corr, v_desp.empresa_id, 'despacho', p_despacho, trim(p_motivo), v_a, v_d, public._responsable_actual());

  -- El motivo vale solo para esta corrección, no para lo que venga después.
  perform set_config('maissy.motivo', '', true);
  perform set_config('maissy.origen', '', true);
  return jsonb_build_object('ajuste', round(v_ajuste, 2), 'correccion', v_corr, 'liquidado', v_liq);
end $$;
revoke all on function public.corregir_despacho(uuid, jsonb, text) from public, anon;
grant execute on function public.corregir_despacho(uuid, jsonb, text) to authenticated;

-- La base no acepta renglones repetidos del mismo producto en un despacho ni
-- en su liquidación, ni dos cierres de la misma liquidación.
create unique index if not exists despachos_detalle_un_sku on public.despachos_detalle (despacho_id, sku);
create unique index if not exists liquidaciones_un_sku on public.liquidaciones (despacho_id, sku);
create unique index if not exists liquidaciones_detalle_un_cierre on public.liquidaciones_detalle (despacho_id);
