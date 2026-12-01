-- Liquidación confirmada = solo lectura. Reabrirla queda registrado:
--  · Gerencia la reabre hasta 3 días después de la fecha de la ruta, con motivo.
--  · Los demás perfiles piden permiso con motivo; Gerencia aprueba o rechaza.
--  · Se guarda cómo estaba al reabrir y cómo quedó al confirmar otra vez.
-- El candado está en la base: un despacho liquidado solo vuelve a pendiente
-- por reabrir_liquidacion().

create table if not exists public.liquidaciones_reaperturas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  despacho_id uuid not null references public.despachos_encab(id),
  despacho_ids uuid[] not null,
  fecha_ruta date not null,
  motivo text not null check (length(trim(motivo)) >= 5),
  estado text not null check (estado in ('solicitada', 'rechazada', 'aprobada', 'abierta', 'cerrada')),
  solicitado_por text,
  respondido_por text,
  respondido_at timestamptz,
  abierta_por text,
  abierta_at timestamptz,
  antes jsonb,
  despues jsonb,
  cerrada_por text,
  cerrada_at timestamptz,
  revisada_por text,
  revisada_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists liquidaciones_reaperturas_despacho on public.liquidaciones_reaperturas (despacho_id);
create index if not exists liquidaciones_reaperturas_empresa_estado on public.liquidaciones_reaperturas (empresa_id, estado);
alter table public.liquidaciones_reaperturas enable row level security;
create policy empresa_select on public.liquidaciones_reaperturas for select using (empresa_id = any (public.jwt_empresa_ids()));
create policy suspendido_sin_lectura on public.liquidaciones_reaperturas as restrictive for select using (not (select public.cliente_suspendido()));
-- Nadie escribe directo: solo por las funciones de abajo.

-- Cómo está la liquidación: plata, créditos y gastos.
create or replace function public._foto_liquidacion(p_ids uuid[])
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'efectivo', coalesce((select sum(efectivo) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'transferencias', coalesce((select sum(transferencias_bancarias) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'creditos', coalesce((select sum(total_fiados) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'pagos_creditos', coalesce((select sum(total_pagos_fiados) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'gastos', coalesce((select sum(total_gastos) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'cruce', coalesce((select sum(cruce_proveedor) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'diferencia', coalesce((select sum(diferencia) from liquidaciones_detalle where despacho_id = any (p_ids)), 0),
    'lista_creditos', coalesce((select jsonb_agg(jsonb_build_object('tipo', tipo, 'nombre', nombre_cliente, 'valor', valor) order by tipo, nombre_cliente)
                                from liquidaciones_fiados where despacho_id = any (p_ids)), '[]'::jsonb),
    'lista_gastos', coalesce((select jsonb_agg(jsonb_build_object('categoria', categoria, 'concepto', concepto, 'valor', valor) order by categoria)
                              from liquidaciones_gastos where despacho_id = any (p_ids)), '[]'::jsonb)
  )
$$;
revoke all on function public._foto_liquidacion(uuid[]) from public, anon, authenticated;

create or replace function public._despachos_de_liquidacion(p_ids uuid[], out v_empresa uuid, out v_fecha date)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if p_ids is null or array_length(p_ids, 1) is null then raise exception 'Falta la liquidación'; end if;
  select min(empresa_id::text)::uuid, min(fecha) into v_empresa, v_fecha from despachos_encab where id = any (p_ids);
  if v_empresa is null or not (v_empresa = any (public.jwt_empresa_ids())) then raise exception 'Liquidación no encontrada'; end if;
  if (select count(distinct empresa_id) from despachos_encab where id = any (p_ids)) > 1 then raise exception 'Liquidación no válida'; end if;
end $$;
revoke all on function public._despachos_de_liquidacion(uuid[]) from public, anon, authenticated;

-- Administración o auxiliar pide permiso para reabrir.
create or replace function public.solicitar_reapertura(p_ids uuid[], p_motivo text, p_usuario text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date; v_id uuid;
begin
  if coalesce(public.jwt_rol(), '') not in ('admin', 'auxiliar') then raise exception 'Sin permiso'; end if;
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo'; end if;
  if exists (select 1 from despachos_encab where id = any (p_ids) and estado <> 'liquidado') then raise exception 'La liquidación no está confirmada'; end if;
  if exists (select 1 from liquidaciones_reaperturas where despacho_id = p_ids[1] and estado in ('solicitada', 'aprobada', 'abierta')) then raise exception 'Ya hay una solicitud en curso para esta liquidación'; end if;
  insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, solicitado_por)
  values (v_empresa, p_ids[1], p_ids, v_fecha, trim(p_motivo), 'solicitada', p_usuario) returning id into v_id;
  return v_id;
end $$;

-- Gerencia aprueba o rechaza.
create or replace function public.responder_reapertura(p_id uuid, p_aprobar boolean, p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia aprueba'; end if;
  update liquidaciones_reaperturas set estado = case when p_aprobar then 'aprobada' else 'rechazada' end, respondido_por = p_usuario, respondido_at = now()
   where id = p_id and estado = 'solicitada' and empresa_id = any (public.jwt_empresa_ids());
  if not found then raise exception 'Esa solicitud ya no está pendiente'; end if;
end $$;

-- Reabrir: Gerencia hasta 3 días después; los demás, con permiso aprobado.
create or replace function public.reabrir_liquidacion(p_ids uuid[], p_motivo text, p_usuario text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date; v_id uuid; v_hoy date := (now() at time zone 'America/Bogota')::date;
begin
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  if exists (select 1 from despachos_encab where id = any (p_ids) and estado <> 'liquidado') then raise exception 'La liquidación no está confirmada'; end if;
  select id into v_id from liquidaciones_reaperturas where despacho_id = p_ids[1] and estado = 'aprobada' order by respondido_at desc limit 1;
  if v_id is not null then
    update liquidaciones_reaperturas set estado = 'abierta', abierta_por = p_usuario, abierta_at = now(), antes = public._foto_liquidacion(p_ids) where id = v_id;
  elsif public.jwt_es_gerencia() then
    if v_fecha < v_hoy - 3 then raise exception 'Pasaron más de 3 días: esta liquidación ya no se reabre'; end if;
    if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escriba el motivo'; end if;
    insert into liquidaciones_reaperturas (empresa_id, despacho_id, despacho_ids, fecha_ruta, motivo, estado, solicitado_por, respondido_por, respondido_at, abierta_por, abierta_at, antes)
    values (v_empresa, p_ids[1], p_ids, v_fecha, trim(p_motivo), 'abierta', p_usuario, p_usuario, now(), p_usuario, now(), public._foto_liquidacion(p_ids))
    returning id into v_id;
  else
    raise exception 'Para reabrirla pida permiso a Gerencia';
  end if;
  perform set_config('maissy.reabrir', 'si', true);
  update despachos_encab set estado = 'despachado' where id = any (p_ids);
  return v_id;
end $$;

-- Al confirmar otra vez: cómo quedó.
create or replace function public.cerrar_reapertura(p_ids uuid[], p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_fecha date;
begin
  select * into v_empresa, v_fecha from public._despachos_de_liquidacion(p_ids);
  update liquidaciones_reaperturas set estado = 'cerrada', despues = public._foto_liquidacion(p_ids), cerrada_por = p_usuario, cerrada_at = now()
   where despacho_id = p_ids[1] and estado = 'abierta';
end $$;

-- Gerencia marca revisada una corrección.
create or replace function public.revisar_reapertura(p_id uuid, p_usuario text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia'; end if;
  update liquidaciones_reaperturas set revisada_por = p_usuario, revisada_at = now()
   where id = p_id and estado = 'cerrada' and revisada_at is null and empresa_id = any (public.jwt_empresa_ids());
end $$;

revoke all on function public.solicitar_reapertura(uuid[], text, text) from public, anon;
revoke all on function public.responder_reapertura(uuid, boolean, text) from public, anon;
revoke all on function public.reabrir_liquidacion(uuid[], text, text) from public, anon;
revoke all on function public.cerrar_reapertura(uuid[], text) from public, anon;
revoke all on function public.revisar_reapertura(uuid, text) from public, anon;
grant execute on function public.solicitar_reapertura(uuid[], text, text) to authenticated;
grant execute on function public.responder_reapertura(uuid, boolean, text) to authenticated;
grant execute on function public.reabrir_liquidacion(uuid[], text, text) to authenticated;
grant execute on function public.cerrar_reapertura(uuid[], text) to authenticated;
grant execute on function public.revisar_reapertura(uuid, text) to authenticated;

-- Candado: un despacho liquidado no vuelve a pendiente por fuera de reabrir_liquidacion().
create or replace function public._candado_liquidado()
returns trigger language plpgsql as $$
begin
  if old.estado = 'liquidado' and new.estado is distinct from 'liquidado' and coalesce(current_setting('maissy.reabrir', true), '') <> 'si'
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'La liquidación está confirmada: para corregirla use Reabrir (queda registrado)';
  end if;
  return new;
end $$;
drop trigger if exists candado_liquidado on public.despachos_encab;
create trigger candado_liquidado before update of estado on public.despachos_encab for each row execute function public._candado_liquidado();

-- Cambiar de cliente un crédito (Cartera) actualiza el nombre en la liquidación:
-- faltaba el permiso de actualizar (las demás escrituras ya lo tenían).
drop policy if exists empresa_id_update on public.liquidaciones_fiados;
create policy empresa_id_update on public.liquidaciones_fiados for update using (empresa_id = any (public.jwt_empresa_ids())) with check (empresa_id = any (public.jwt_empresa_ids()));
