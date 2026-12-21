-- Cierre de mes con revisión previa.
-- 1. Cada partida del mes se marca Revisado, Repetido o Mal clasificado, con
--    responsable tomado de la sesión (no del navegador).
-- 2. El flujo del mes (revisión, por aprobar) y la diferencia entre empresas
--    aceptada por Gerencia quedan en la base.
-- 3. Cerrar y reabrir solo por funciones: cerrar exige que el mes esté enviado
--    a Gerencia; reabrir exige motivo y queda en Auditoría.
-- 4. El candado del mes se amplía a compras, cartera y nómina.

-- Marcas de revisión por partida.
create table if not exists public.cierres_mes_revision (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  clave text not null,
  estado text not null check (estado in ('revisado', 'repetido', 'mal_clasificado')),
  nota text,
  responsable text,
  auth_user_id uuid,
  updated_at timestamptz not null default now(),
  unique (empresa_id, mes, clave)
);
create index if not exists cierres_mes_revision_mes on public.cierres_mes_revision (empresa_id, mes);

-- Flujo del mes mientras no está cerrado.
create table if not exists public.cierres_mes_flujo (
  empresa_id uuid not null references public.empresas(id),
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  estado text not null default 'revision' check (estado in ('revision', 'por_aprobar')),
  motivo_grupo text, motivo_grupo_por text, motivo_grupo_at timestamptz,
  enviado_por text, enviado_at timestamptz,
  devuelto_motivo text, devuelto_por text, devuelto_at timestamptz,
  primary key (empresa_id, mes)
);

alter table public.cierres_mes_revision enable row level security;
alter table public.cierres_mes_flujo enable row level security;
create policy empresa_select on public.cierres_mes_revision for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_insert on public.cierres_mes_revision for insert with check (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_update on public.cierres_mes_revision for update using (empresa_id = any (public.jwt_empresa_ids())) with check (empresa_id = any (public.jwt_empresa_ids()));
create policy empresa_delete on public.cierres_mes_revision for delete using (empresa_id = any (public.jwt_empresa_ids()));
create policy solo_lectura_ins on public.cierres_mes_revision as restrictive for insert with check (not (select public.cliente_bloqueado()));
create policy suspendido_sin_lectura on public.cierres_mes_revision as restrictive for select using (not (select public.cliente_suspendido()));
create policy empresa_select on public.cierres_mes_flujo for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy suspendido_sin_lectura on public.cierres_mes_flujo as restrictive for select using (not (select public.cliente_suspendido()));

-- Las marcas llevan el responsable de la sesión y no cambian con el mes
-- enviado a Gerencia o cerrado.
create or replace function public._cierre_revision_guarda()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_emp uuid := coalesce(new.empresa_id, old.empresa_id); v_mes text := coalesce(new.mes, old.mes);
begin
  if exists (select 1 from cierres_mes where empresa_id = v_emp and mes = v_mes) then
    raise exception 'El mes % está cerrado: la revisión no se cambia.', v_mes;
  end if;
  if exists (select 1 from cierres_mes_flujo where empresa_id = v_emp and mes = v_mes and estado = 'por_aprobar') then
    raise exception 'El mes % está en aprobación de Gerencia: la revisión no se cambia hasta que lo devuelva.', v_mes;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.estado <> 'revisado' and length(trim(coalesce(new.nota, ''))) < 6 then
    raise exception 'Repetido o Mal clasificado necesita una nota.';
  end if;
  new.responsable := public._responsable_actual();
  new.auth_user_id := auth.uid();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists guarda on public.cierres_mes_revision;
create trigger guarda before insert or update or delete on public.cierres_mes_revision for each row execute function public._cierre_revision_guarda();

-- Acciones del flujo. Todas verifican que la empresa sea del usuario.
create or replace function public._cierre_validar(p_empresa uuid, p_mes text, p_gerencia boolean)
returns void language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Sin acceso a esta empresa'; end if;
  if p_gerencia and not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede hacer esto'; end if;
  if p_mes !~ '^\d{4}-\d{2}$' then raise exception 'Mes inválido'; end if;
end $$;

create or replace function public.cierre_aceptar_diferencia(p_empresa uuid, p_mes text, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform public._cierre_validar(p_empresa, p_mes, true);
  if exists (select 1 from cierres_mes where empresa_id = p_empresa and mes = p_mes) then raise exception 'El mes está cerrado'; end if;
  if p_motivo is not null and length(trim(p_motivo)) < 10 then raise exception 'Escriba el motivo de la diferencia (mínimo 10 caracteres).'; end if;
  insert into cierres_mes_flujo (empresa_id, mes) values (p_empresa, p_mes) on conflict do nothing;
  update cierres_mes_flujo set motivo_grupo = nullif(trim(p_motivo), ''),
    motivo_grupo_por = case when p_motivo is null then null else public._responsable_actual() end,
    motivo_grupo_at = case when p_motivo is null then null else now() end
  where empresa_id = p_empresa and mes = p_mes;
  insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id)
  values (p_empresa, 'caja', 'cierres_mes_flujo', p_mes, 'editar', jsonb_build_object('mes', p_mes),
    null, jsonb_build_object('diferencia_entre_empresas', case when p_motivo is null then 'quitada' else 'aceptada' end),
    p_motivo, 'cierre_mes', public._responsable_actual(), auth.uid());
end $$;

create or replace function public.cierre_enviar(p_empresa uuid, p_mes text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform public._cierre_validar(p_empresa, p_mes, false);
  if exists (select 1 from cierres_mes where empresa_id = p_empresa and mes = p_mes) then raise exception 'El mes ya está cerrado'; end if;
  insert into cierres_mes_flujo (empresa_id, mes) values (p_empresa, p_mes) on conflict do nothing;
  update cierres_mes_flujo set estado = 'por_aprobar', enviado_por = public._responsable_actual(), enviado_at = now()
  where empresa_id = p_empresa and mes = p_mes;
end $$;

create or replace function public.cierre_devolver(p_empresa uuid, p_mes text, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform public._cierre_validar(p_empresa, p_mes, true);
  if length(trim(coalesce(p_motivo, ''))) < 10 then raise exception 'Escriba qué falta revisar (mínimo 10 caracteres).'; end if;
  update cierres_mes_flujo set estado = 'revision', devuelto_motivo = trim(p_motivo), devuelto_por = public._responsable_actual(), devuelto_at = now()
  where empresa_id = p_empresa and mes = p_mes and estado = 'por_aprobar';
  if not found then raise exception 'El mes no está en aprobación'; end if;
end $$;

create or replace function public.cierre_cerrar(p_empresa uuid, p_mes text, p_resumen jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_flujo cierres_mes_flujo;
begin
  perform public._cierre_validar(p_empresa, p_mes, true);
  select * into v_flujo from cierres_mes_flujo where empresa_id = p_empresa and mes = p_mes;
  if coalesce(v_flujo.estado, '') <> 'por_aprobar' then raise exception 'El mes no se ha enviado a Gerencia'; end if;
  insert into cierres_mes (empresa_id, mes, cerrado_por, resumen)
  values (p_empresa, p_mes, public._responsable_actual(), coalesce(p_resumen, '{}'::jsonb) || jsonb_build_object('flujo', to_jsonb(v_flujo) - 'empresa_id' - 'mes'));
  delete from cierres_mes_flujo where empresa_id = p_empresa and mes = p_mes;
  insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id)
  values (p_empresa, 'caja', 'cierres_mes', p_mes, 'agregar', jsonb_build_object('mes', p_mes), null,
    jsonb_build_object('cerrado', true), null, 'cierre_mes', public._responsable_actual(), auth.uid());
end $$;

create or replace function public.cierre_reabrir(p_empresa uuid, p_mes text, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_cierre cierres_mes;
begin
  perform public._cierre_validar(p_empresa, p_mes, true);
  if length(trim(coalesce(p_motivo, ''))) < 10 then raise exception 'Escriba el motivo para reabrir (mínimo 10 caracteres).'; end if;
  select * into v_cierre from cierres_mes where empresa_id = p_empresa and mes = p_mes;
  if v_cierre.id is null then raise exception 'El mes no está cerrado'; end if;
  delete from cierres_mes where id = v_cierre.id;
  -- Vuelve a revisión con lo que se había aceptado.
  insert into cierres_mes_flujo (empresa_id, mes, motivo_grupo, motivo_grupo_por, motivo_grupo_at)
  values (p_empresa, p_mes, v_cierre.resumen -> 'flujo' ->> 'motivo_grupo', v_cierre.resumen -> 'flujo' ->> 'motivo_grupo_por',
    (v_cierre.resumen -> 'flujo' ->> 'motivo_grupo_at')::timestamptz)
  on conflict (empresa_id, mes) do update set estado = 'revision';
  insert into auditoria_registro (empresa_id, modulo, tabla, registro_id, accion, contexto, antes, despues, motivo, origen, responsable, auth_user_id)
  values (p_empresa, 'caja', 'cierres_mes', p_mes, 'borrar', jsonb_build_object('mes', p_mes),
    to_jsonb(v_cierre), null, trim(p_motivo), 'reabrir_mes', public._responsable_actual(), auth.uid());
end $$;

revoke all on function public.cierre_aceptar_diferencia(uuid, text, text), public.cierre_enviar(uuid, text), public.cierre_devolver(uuid, text, text),
  public.cierre_cerrar(uuid, text, jsonb), public.cierre_reabrir(uuid, text, text) from public, anon;
grant execute on function public.cierre_aceptar_diferencia(uuid, text, text), public.cierre_enviar(uuid, text), public.cierre_devolver(uuid, text, text),
  public.cierre_cerrar(uuid, text, jsonb), public.cierre_reabrir(uuid, text, text) to authenticated;

-- Cerrar y reabrir ya no se hacen directo sobre la tabla: solo por las
-- funciones, para que reabrir siempre lleve motivo.
drop policy if exists gerencia_insert on public.cierres_mes;
drop policy if exists gerencia_delete on public.cierres_mes;

-- Candado ampliado. Recibe la columna de fecha y, opcionalmente, las columnas
-- que no se pueden cambiar; los demás cambios (saldo, estado de pago) siguen
-- permitidos, porque un pago de diciembre baja el saldo de un crédito de
-- noviembre sin tocar noviembre.
create or replace function public._candado_mes_por()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_col text := tg_argv[0];
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_cambia boolean := tg_nargs <= 1;
  i int; v_f text;
begin
  if coalesce(current_setting('maissy.cierre', true), '') = 'abrir' then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' and not v_cambia then
    for i in 1 .. tg_nargs - 1 loop
      if (v_new -> tg_argv[i]) is distinct from (v_old -> tg_argv[i]) then v_cambia := true; end if;
    end loop;
    if not v_cambia then return new; end if;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    v_f := left(v_old ->> v_col, 7);
    if v_f is not null and exists (select 1 from cierres_mes where empresa_id = (v_old ->> 'empresa_id')::uuid and mes = v_f) then
      raise exception 'El mes % está cerrado. Gerencia lo puede reabrir en Caja, Cierre de mes.', v_f;
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_f := left(v_new ->> v_col, 7);
    if v_f is not null and exists (select 1 from cierres_mes where empresa_id = (v_new ->> 'empresa_id')::uuid and mes = v_f) then
      raise exception 'El mes % está cerrado. Gerencia lo puede reabrir en Caja, Cierre de mes.', v_f;
    end if;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists candado_mes on public.compras_encab;
create trigger candado_mes before insert or update or delete on public.compras_encab for each row
  execute function public._candado_mes_por('fecha', 'fecha', 'total', 'proveedor_id', 'estado');
drop trigger if exists candado_mes on public.compras;
create trigger candado_mes before insert or update or delete on public.compras for each row
  execute function public._candado_mes_por('fecha', 'fecha', 'total', 'cantidad', 'precio_unitario', 'sku', 'proveedor_id');
drop trigger if exists candado_mes on public.cartera_fiados;
create trigger candado_mes before insert or update or delete on public.cartera_fiados for each row
  execute function public._candado_mes_por('fecha_fiado', 'fecha_fiado', 'valor_original', 'cliente_id', 'nombre_cliente');
drop trigger if exists candado_mes on public.abonos_cartera;
create trigger candado_mes before insert or update or delete on public.abonos_cartera for each row
  execute function public._candado_mes_por('fecha');
drop trigger if exists candado_mes on public.nomina_pagos;
create trigger candado_mes before insert or update or delete on public.nomina_pagos for each row
  execute function public._candado_mes_por('fecha_pago');
