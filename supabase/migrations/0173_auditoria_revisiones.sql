-- Auditoría › Por revisar e Historial.
-- Cada cambio o hallazgo que Gerencia revisa queda aquí con quién, cuándo y
-- una nota opcional; deja de salir en "Por revisar" y pasa al Historial.
-- Solo se agrega: el estado vigente de cada clave es su última fila
-- (devolver a "por revisar" es otra fila, no un borrado).
-- Revisar una reapertura de liquidación también la marca revisada en
-- Liquidación (misma revisión, un solo lugar).

create table if not exists public.auditoria_revisiones (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  fuente text not null check (fuente in ('registro', 'validacion')),
  clave text not null,
  titulo text,
  estado text not null check (estado in ('revisado', 'pendiente')),
  nota text,
  revisado_por text not null,
  created_at timestamptz not null default now()
);
create index if not exists auditoria_revisiones_clave on public.auditoria_revisiones (empresa_id, clave, created_at desc);
alter table public.auditoria_revisiones enable row level security;
create policy gerencia_select on public.auditoria_revisiones for select
  using (empresa_id = any (public.jwt_empresa_ids()) and public.jwt_es_gerencia());
create policy suspendido_sin_lectura on public.auditoria_revisiones as restrictive for select using (not (select public.cliente_suspendido()));
-- Nadie escribe directo: solo auditoria_revisar().

create or replace function public.auditoria_revisar(p_empresa uuid, p_items jsonb, p_estado text, p_nota text default null)
returns int language plpgsql security definer set search_path to 'public' as $$
declare v_nombre text; v_n int := 0; v_i jsonb; v_clave text;
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia revisa la auditoría'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en solo lectura'; end if;
  if p_empresa is null or not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Empresa no válida'; end if;
  if p_estado not in ('revisado', 'pendiente') then raise exception 'Estado no válido'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'No hay nada para revisar'; end if;
  if jsonb_array_length(p_items) > 500 then raise exception 'Máximo 500 a la vez'; end if;
  -- El responsable sale de la sesión, no de lo que mande la pantalla.
  select coalesce(nullif(trim(nombre), ''), usuario) into v_nombre from usuarios where auth_user_id = auth.uid() and activo;
  if v_nombre is null then raise exception 'Usuario no encontrado o inactivo'; end if;

  for v_i in select * from jsonb_array_elements(p_items) loop
    v_clave := trim(coalesce(v_i->>'clave', ''));
    if v_clave = '' or coalesce(v_i->>'fuente', '') not in ('registro', 'validacion') then raise exception 'Elemento no válido'; end if;
    insert into auditoria_revisiones (empresa_id, fuente, clave, titulo, estado, nota, revisado_por)
    values (p_empresa, v_i->>'fuente', v_clave, left(v_i->>'titulo', 300), p_estado, nullif(trim(coalesce(p_nota, '')), ''), v_nombre);
    -- Reapertura de liquidación (clave 'r' + id): queda revisada también allá.
    if p_estado = 'revisado' and v_clave ~ '^r[0-9a-f-]{36}$' then
      update liquidaciones_reaperturas set revisada_por = v_nombre, revisada_at = now()
       where id = substr(v_clave, 2)::uuid and empresa_id = p_empresa and estado = 'cerrada' and revisada_at is null;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

revoke all on function public.auditoria_revisar(uuid, jsonb, text, text) from public, anon;
grant execute on function public.auditoria_revisar(uuid, jsonb, text, text) to authenticated;
