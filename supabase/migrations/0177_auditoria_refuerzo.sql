-- Refuerzo de la bitácora (revisión del 18 de diciembre).
-- 1. Lo que se AGREGA a una liquidación confirmada también exige motivo y queda anotado.
-- 2. Mientras una liquidación está reabierta, cada cambio queda anotado con su reapertura.
-- 3. El responsable sale de la sesión, no del nombre que mande la pantalla.
-- 4. La bitácora y las revisiones no se editan ni se borran (ni con la llave del servidor).
-- 5. Usuarios: solo Gerencia da o quita Gerencia; nadie cambia su propio nombre, rol o empresas.
-- 6. Revisar exige que lo revisado exista en esa empresa (no se marca por adelantado).
-- 7. Reabrir y cerrar reaperturas revisan el rol; una liquidación agrupada se cierra bien.
-- 8. Detalles: funciones auxiliares sin acceso directo, TRUNCATE revocado, cantidades no válidas.

alter table public.auditoria_registro drop constraint if exists auditoria_registro_accion_check;
alter table public.auditoria_registro add constraint auditoria_registro_accion_check check (accion in ('editar', 'borrar', 'agregar'));

-- Reapertura abierta de un despacho (también si va dentro de un grupo).
create or replace function public._reapertura_abierta(p_despacho uuid)
returns uuid language sql stable security definer set search_path to 'public' as $$
  select id from liquidaciones_reaperturas
   where p_despacho is not null and estado = 'abierta'
     and (despacho_id = p_despacho or p_despacho = any (coalesce(despacho_ids, '{}')))
   order by abierta_at desc nulls last limit 1
$$;

create or replace function public._auditar()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_old jsonb := case when TG_OP <> 'INSERT' then to_jsonb(OLD) end;
  v_new jsonb := case when TG_OP <> 'DELETE' then to_jsonb(NEW) end;
  v_fila jsonb := coalesce(to_jsonb(OLD), to_jsonb(NEW));
  v_campos text[] := string_to_array(coalesce(TG_ARGV[1], '*'), ',');
  v_ctx_campos text[] := string_to_array(coalesce(TG_ARGV[2], ''), ',');
  v_antes jsonb := '{}'; v_despues jsonb := '{}'; v_ctx jsonb := '{}';
  k text; v_motivo text; v_estado text; v_desp uuid; v_exigir boolean := false; v_regla boolean; v_empresa uuid; v_rea uuid;
  v_origen text := nullif(current_setting('maissy.origen', true), '');
begin
  v_empresa := (v_fila ->> 'empresa_id')::uuid;

  -- 1. ¿Es un cambio posterior al registro original?
  if TG_TABLE_NAME like 'liquidaciones%' or TG_TABLE_NAME = 'transferencias_ruta'
     or (TG_TABLE_NAME = 'movimientos_tesoreria' and v_fila ->> 'referencia_tipo' = 'liquidacion') then
    v_desp := case when TG_TABLE_NAME = 'movimientos_tesoreria' then (v_fila ->> 'referencia_id')::uuid else (v_fila ->> 'despacho_id')::uuid end;
    if v_desp is null then
      if TG_TABLE_NAME like 'liquidaciones%' then return null; end if;
    else
      v_rea := public._reapertura_abierta(v_desp);
      if v_rea is not null then
        -- Reabierta: se anota todo, ligado a la reapertura (que ya tiene su motivo).
        v_origen := coalesce(v_origen, 'reapertura:' || v_rea);
      else
        select estado into v_estado from despachos_encab where id = v_desp;
        if coalesce(v_estado, '') <> 'liquidado' then return null; end if;
        v_exigir := TG_TABLE_NAME like 'liquidaciones%';
        -- Pantallas viejas (estado en paralelo): lo que se agrega en el primer minuto del guardado es parte de él.
        if TG_OP = 'INSERT' and exists (select 1 from liquidaciones l where l.despacho_id = v_desp and l.created_at > now() - interval '60 seconds') then
          v_exigir := false;
        end if;
      end if;
    end if;
  elsif TG_TABLE_NAME = 'despachos_detalle' then
    select estado into v_estado from despachos_encab where id = (v_fila ->> 'despacho_id')::uuid;
    if coalesce(v_estado, 'borrador') in ('borrador', 'cancelado') then return null; end if;
    -- Agregar producto a una ruta que está en la calle es operación, no corrección.
    if v_estado = 'despachado' and v_origen is null and (TG_OP = 'INSERT' or (TG_OP = 'UPDATE'
       and (v_new ->> 'sku') = (v_old ->> 'sku')
       and coalesce((v_new ->> 'total')::numeric, 0) >= coalesce((v_old ->> 'total')::numeric, 0)
       and (v_new -> 'precio_unitario') is not distinct from (v_old -> 'precio_unitario'))) then return null; end if;
    v_exigir := v_estado in ('liquidado', 'por_aprobar');
  elsif TG_TABLE_NAME = 'despachos_encab' then
    v_estado := v_old ->> 'estado';
    if coalesce(v_estado, 'borrador') in ('borrador', 'cancelado') then return null; end if;
    -- El estado solo cuenta al salir de 'liquidado'; los totales, en lo confirmado.
    if v_estado <> 'liquidado' then v_campos := array_remove(v_campos, 'estado'); end if;
    if v_estado not in ('liquidado', 'por_aprobar') then v_campos := array_remove(array_remove(v_campos, 'total_und'), 'total_valor'); end if;
    v_exigir := v_estado in ('liquidado', 'por_aprobar');
    if coalesce(current_setting('maissy.reabrir', true), '') = 'si' then v_exigir := false; v_origen := coalesce(v_origen, 'reabrir'); end if;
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
  elsif TG_OP = 'DELETE' then
    v_antes := v_old; v_despues := null;
  else
    v_antes := null; v_despues := v_new;
  end if;
  foreach k in array v_ctx_campos loop
    if k <> '' then v_ctx := v_ctx || jsonb_build_object(k, v_fila -> k); end if;
  end loop;

  -- 3. Motivo: donde la empresa lo exige, sin motivo no se guarda.
  v_motivo := public._motivo_actual();
  -- La regla de la empresa (o el valor por defecto) manda; si la tabla no
  -- estuviera en el catálogo, se sigue exigiendo.
  if v_exigir then
    select coalesce(r.exigir_motivo, t.exigir_por_defecto) into v_regla
      from auditoria_tablas t left join auditoria_reglas r on r.tabla = t.tabla and r.empresa_id = v_empresa
     where t.tabla = TG_TABLE_NAME;
    v_exigir := coalesce(v_regla, true);
  end if;
  v_exigir := coalesce(v_exigir, false) and auth.uid() is not null;
  if v_exigir and length(coalesce(v_motivo, '')) < 10 then
    raise exception 'Escriba el motivo del cambio (mínimo 10 caracteres): queda registrado con su nombre.' using errcode = 'P0001';
  end if;

  -- 4. Anotar. Donde se exige motivo, si no se puede anotar no se guarda.
  begin
    insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id)
    values (v_empresa, coalesce(TG_ARGV[0], TG_TABLE_NAME), TG_TABLE_NAME, v_fila ->> 'id',
            case TG_OP when 'DELETE' then 'borrar' when 'INSERT' then 'agregar' else 'editar' end, v_ctx, v_antes, v_despues, v_motivo,
            v_origen, public._responsable_actual(), auth.uid());
  exception when others then
    if v_exigir then raise; end if;
    raise warning 'auditoria: no se pudo anotar el cambio en %: %', TG_TABLE_NAME, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public._auditar() from public, anon, authenticated;

-- Liquidación y despacho: también lo que se agrega. Encabezado: estado y totales.
do $$
declare t text;
begin
  foreach t in array array['despachos_detalle', 'liquidaciones', 'liquidaciones_detalle', 'liquidaciones_gastos', 'liquidaciones_fiados', 'liquidaciones_descuentos'] loop
    execute format('drop trigger if exists auditar on public.%I', t);
  end loop;
  create trigger auditar after insert or update or delete on public.despachos_detalle for each row execute function public._auditar('despacho', 'total,sku,precio_unitario', 'despacho_id,sku');
  create trigger auditar after insert or update or delete on public.liquidaciones for each row execute function public._auditar('liquidacion', 'despachado,devuelto,cambio,vendido_neto,efectivo_esperado,efectivo_real,sku', 'despacho_id,sku');
  create trigger auditar after insert or update or delete on public.liquidaciones_detalle for each row execute function public._auditar('liquidacion', 'efectivo,transferencias_bancarias,total_fiados,total_pagos_fiados,total_gastos,total_merc_enviada,total_merc_recibida,diferencia,cruce_proveedor', 'despacho_id');
  create trigger auditar after insert or update or delete on public.liquidaciones_gastos for each row execute function public._auditar('liquidacion', 'valor,concepto,categoria,de_empresa,sku,cantidad', 'despacho_id,concepto');
  create trigger auditar after insert or update or delete on public.liquidaciones_fiados for each row execute function public._auditar('liquidacion', 'valor,tipo', 'despacho_id,nombre_cliente');
  create trigger auditar after insert or update or delete on public.liquidaciones_descuentos for each row execute function public._auditar('liquidacion', 'valor,concepto,sku', 'despacho_id,concepto');
  drop trigger if exists auditar on public.despachos_encab;
  create trigger auditar after update or delete on public.despachos_encab for each row execute function public._auditar('despacho', 'fecha,ruta_id,vendedor_id,estado,total_und,total_valor', 'fecha,ruta_id,vendedor_id');
end $$;

drop function if exists public._reliquidando(uuid);

-- La bitácora y las revisiones solo crecen.
create or replace function public._solo_agregar()
returns trigger language plpgsql as $$
begin
  raise exception 'La auditoría no se edita ni se borra';
end $$;
drop trigger if exists solo_agregar on public.auditoria_registro;
create trigger solo_agregar before update or delete on public.auditoria_registro for each row execute function public._solo_agregar();
drop trigger if exists solo_agregar_truncate on public.auditoria_registro;
create trigger solo_agregar_truncate before truncate on public.auditoria_registro for each statement execute function public._solo_agregar();
drop trigger if exists solo_agregar on public.auditoria_revisiones;
create trigger solo_agregar before update or delete on public.auditoria_revisiones for each row execute function public._solo_agregar();
drop trigger if exists solo_agregar_truncate on public.auditoria_revisiones;
create trigger solo_agregar_truncate before truncate on public.auditoria_revisiones for each statement execute function public._solo_agregar();
revoke update, delete, truncate on public.auditoria_registro, public.auditoria_revisiones from service_role;

drop policy if exists suspendido_sin_lectura on public.auditoria_reglas;
create policy suspendido_sin_lectura on public.auditoria_reglas as restrictive for select using (not (select public.cliente_suspendido()));

-- Firma: quien anula, cierra o corrige es el usuario de la sesión.
create or replace function public._firmar()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare c text; v_quien text; v_new jsonb := to_jsonb(NEW); v_old jsonb := case when TG_OP = 'UPDATE' then to_jsonb(OLD) end; v_set jsonb := '{}';
begin
  if auth.uid() is null then return NEW; end if;
  foreach c in array TG_ARGV loop
    if v_new ->> c is not null and (v_old is null or (v_new -> c) is distinct from (v_old -> c)) then
      v_quien := coalesce(v_quien, public._responsable_actual());
      v_set := v_set || jsonb_build_object(c, v_quien);
    end if;
  end loop;
  if v_set <> '{}'::jsonb then NEW := jsonb_populate_record(NEW, v_set); end if;
  return NEW;
end $$;
revoke all on function public._firmar() from public, anon, authenticated;
do $$
declare r record;
begin
  for r in select * from (values
    ('ventas_encab', 'anulada_por'), ('gastos_admin', 'anulado_por'), ('cargos_empleado', 'anulado_por'),
    ('transferencias_ruta', 'cargada_por'), ('cartera_fiados', 'cerrado_por'), ('produccion_cochadas', 'anulada_por'),
    ('divergencias_inventario', 'revisado_por'), ('correcciones', 'usuario'), ('arqueos', 'usuario'),
    ('nomina_primas', 'anulado_por'), ('nomina_seguridad_social', 'anulado_por')
  ) as t(tabla, col) loop
    execute format('drop trigger if exists firmar on public.%I', r.tabla);
    execute format('create trigger firmar before insert or update on public.%I for each row execute function public._firmar(%L)', r.tabla, r.col);
  end loop;
end $$;

-- Usuarios: Gerencia solo la da o la quita Gerencia; nadie se edita a sí mismo.
create or replace function public._usuarios_guarda()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then return NEW; end if;
  if TG_OP = 'INSERT' then
    if NEW.rol = 'gerencia' and not public.jwt_es_gerencia() then raise exception 'Solo Gerencia crea usuarios de Gerencia'; end if;
    return NEW;
  end if;
  if NEW.rol is distinct from OLD.rol and 'gerencia' in (coalesce(NEW.rol, ''), coalesce(OLD.rol, '')) and not public.jwt_es_gerencia() then
    raise exception 'Solo Gerencia da o quita el rol de Gerencia';
  end if;
  if OLD.auth_user_id = auth.uid() and (NEW.rol is distinct from OLD.rol or NEW.empresas is distinct from OLD.empresas
     or NEW.nombre is distinct from OLD.nombre or NEW.usuario is distinct from OLD.usuario or NEW.activo is distinct from OLD.activo) then
    raise exception 'Su propio nombre, usuario, rol y empresas los cambia otra persona de Gerencia o Administración';
  end if;
  return NEW;
end $$;
revoke all on function public._usuarios_guarda() from public, anon, authenticated;
drop trigger if exists guarda on public.usuarios;
create trigger guarda before insert or update on public.usuarios for each row execute function public._usuarios_guarda();

-- Revisar: solo lo que existe en esa empresa.
create or replace function public.auditoria_revisar(p_empresa uuid, p_items jsonb, p_estado text, p_nota text default null)
returns int language plpgsql security definer set search_path to 'public' as $$
declare v_nombre text; v_n int := 0; v_i jsonb; v_clave text; v_tabla text; v_existe boolean;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia revisa la auditoría'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  if p_empresa is null or not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Empresa no válida'; end if;
  if p_estado not in ('revisado', 'pendiente') then raise exception 'Estado no válido'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'No hay nada para revisar'; end if;
  if jsonb_array_length(p_items) > 500 then raise exception 'Máximo 500 a la vez'; end if;
  select coalesce(nullif(trim(nombre), ''), usuario) into v_nombre from usuarios where auth_user_id = auth.uid() and activo;
  if v_nombre is null then raise exception 'Usuario no encontrado o inactivo'; end if;

  for v_i in select * from jsonb_array_elements(p_items) loop
    v_clave := trim(coalesce(v_i->>'clave', ''));
    if v_clave = '' or length(v_clave) > 200 or coalesce(v_i->>'fuente', '') not in ('registro', 'validacion') then raise exception 'Elemento no válido'; end if;
    if v_i->>'fuente' = 'registro' then
      if v_clave ~ '^b[0-9]{1,18}$' then
        v_existe := exists (select 1 from auditoria_registro where id = substr(v_clave, 2)::bigint and empresa_id = p_empresa);
      elsif v_clave ~ '^[crvgktpdafh][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_tabla := case left(v_clave, 1) when 'c' then 'correcciones' when 'r' then 'liquidaciones_reaperturas' when 'v' then 'ventas_encab'
          when 'g' then 'gastos_admin' when 'k' then 'cargos_empleado' when 't' then 'transferencias_ruta' when 'p' then 'productos_precios_historial'
          when 'd' then 'divergencias_inventario' when 'a' then 'arqueos' when 'f' then 'cartera_fiados' when 'h' then 'produccion_cochadas' end;
        execute format('select exists (select 1 from public.%I where id = $1 and empresa_id = $2)', v_tabla) into v_existe using substr(v_clave, 2)::uuid, p_empresa;
      else
        v_existe := false;
      end if;
      if not v_existe then raise exception 'Ese cambio no existe en esta empresa'; end if;
    end if;
    insert into auditoria_revisiones (empresa_id, fuente, clave, titulo, estado, nota, revisado_por)
    values (p_empresa, v_i->>'fuente', v_clave, left(v_i->>'titulo', 300), p_estado, left(nullif(trim(coalesce(p_nota, '')), ''), 500), v_nombre);
    if p_estado = 'revisado' and v_clave ~ '^r[0-9a-f-]{36}$' then
      update liquidaciones_reaperturas set revisada_por = v_nombre, revisada_at = now()
       where id = substr(v_clave, 2)::uuid and empresa_id = p_empresa and estado = 'cerrada' and revisada_at is null;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- Reaperturas: nombre de la sesión, rol revisado, grupo bien cerrado.
create or replace function public.solicitar_reapertura(p_ids uuid[], p_motivo text, p_usuario text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date; v_id uuid;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Sin permiso'; end if;
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo'; end if;
  if exists (select 1 from despachos_encab where id = any (p_ids) and estado <> 'liquidado') then raise exception 'La liquidación no está confirmada'; end if;
  if exists (select 1 from liquidaciones_reaperturas where (despacho_id = any (p_ids) or despacho_ids && p_ids) and estado in ('solicitada', 'aprobada', 'abierta')) then raise exception 'Ya hay una solicitud en curso para esta liquidación'; end if;
  insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, solicitado_por)
  values (v_empresa, p_ids[1], p_ids, v_fecha, left(trim(p_motivo), 500), 'solicitada', public._responsable_actual()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.responder_reapertura(p_id uuid, p_aprobar boolean, p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia aprueba'; end if;
  update liquidaciones_reaperturas set estado = case when p_aprobar then 'aprobada' else 'rechazada' end, respondido_por = public._responsable_actual(), respondido_at = now()
   where id = p_id and estado = 'solicitada' and empresa_id = any (public.jwt_empresa_ids());
  if not found then raise exception 'Esa solicitud ya no está pendiente'; end if;
end $$;

create or replace function public.revisar_reapertura(p_id uuid, p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia'; end if;
  update liquidaciones_reaperturas set revisada_por = public._responsable_actual(), revisada_at = now()
   where id = p_id and estado = 'cerrada' and revisada_at is null and empresa_id = any (public.jwt_empresa_ids());
end $$;

create or replace function public.reabrir_liquidacion(p_ids uuid[], p_motivo text, p_usuario text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date; v_id uuid; v_hoy date := (now() at time zone 'America/Bogota')::date; v_confirmada date;
  v_quien text := public._responsable_actual(); v_motivo text;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Sin permiso'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  if exists (select 1 from despachos_encab where id = any (p_ids) and estado <> 'liquidado') then raise exception 'La liquidación no está confirmada'; end if;
  select (max(created_at) at time zone 'America/Bogota')::date into v_confirmada from liquidaciones_detalle where despacho_id = any (p_ids);
  select id, motivo into v_id, v_motivo from liquidaciones_reaperturas where (despacho_id = any (p_ids) or despacho_ids && p_ids) and estado = 'aprobada' order by respondido_at desc limit 1;
  if v_id is not null then
    update liquidaciones_reaperturas set estado = 'abierta', abierta_por = v_quien, abierta_at = now(), antes = public._foto_liquidacion(p_ids) where id = v_id;
  elsif v_confirmada = v_hoy then
    v_motivo := left(coalesce(nullif(trim(p_motivo), ''), 'Corrección el mismo día de la confirmación'), 500);
    insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, mismo_dia, solicitado_por, abierta_por, abierta_at, antes)
    values (v_empresa, p_ids[1], p_ids, v_fecha, v_motivo, 'abierta', true, v_quien, v_quien, now(), public._foto_liquidacion(p_ids))
    returning id into v_id;
  elsif public.jwt_es_gerencia() then
    if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo'; end if;
    v_motivo := left(trim(p_motivo), 500);
    insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, solicitado_por, respondido_por, respondido_at, abierta_por, abierta_at, antes)
    values (v_empresa, p_ids[1], p_ids, v_fecha, v_motivo, 'abierta', v_quien, v_quien, now(), v_quien, now(), public._foto_liquidacion(p_ids))
    returning id into v_id;
  else
    raise exception 'Para reabrirla pida permiso a Gerencia';
  end if;
  perform set_config('maissy.reabrir', 'si', true);
  perform set_config('maissy.motivo', coalesce(v_motivo, ''), true);
  perform set_config('maissy.origen', 'reapertura:' || v_id, true);
  update despachos_encab set estado = 'despachado' where id = any (p_ids);
  perform set_config('maissy.reabrir', '', true);
  perform set_config('maissy.motivo', '', true);
  perform set_config('maissy.origen', '', true);
  return v_id;
end $$;

create or replace function public.cerrar_reapertura(p_ids uuid[], p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Sin permiso'; end if;
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  update liquidaciones_reaperturas set estado = 'cerrada', despues = public._foto_liquidacion(p_ids), cerrada_por = public._responsable_actual(), cerrada_at = now()
   where (despacho_id = any (p_ids) or despacho_ids && p_ids) and estado = 'abierta' and empresa_id = v_empresa;
end $$;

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
  if length(p_motivo) > 500 then raise exception 'El motivo es muy largo (máximo 500 caracteres)'; end if;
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
    if v_sku is null or v_antes is null or v_despues is null or v_despues < 0 or v_despues > 1000000 or v_antes < 0 or v_antes > 1000000 then raise exception 'Cambio no válido'; end if;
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

-- Auxiliares: solo para los disparadores y funciones de la base.
revoke all on function public._responsable_actual() from public, anon, authenticated;
revoke all on function public._motivo_actual() from public, anon, authenticated;
revoke all on function public._reapertura_abierta(uuid) from public, anon, authenticated;

-- TRUNCATE salta RLS y disparadores: nadie desde la app.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', t);
  end loop;
end $$;
