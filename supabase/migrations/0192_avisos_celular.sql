-- Avisos al celular: cada persona de Gerencia activa los avisos en su celular y
-- escoge cuales recibe. La base detecta lo que pasa y llama a la funcion
-- `avisos`, que los entrega. Ningun paso del trabajo diario espera ni falla por
-- un aviso: la llamada sale despues de guardar y cualquier error se ignora.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create table if not exists public.avisos_config (
  id boolean primary key default true check (id),
  url text not null,
  secreto text not null,
  clave_publica text,
  clave_privada jsonb
);
alter table public.avisos_config enable row level security;
revoke all on public.avisos_config from anon, authenticated;
insert into public.avisos_config (url, secreto)
values ('https://xnocomgwmdtfgpirokle.supabase.co/functions/v1/avisos', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (id) do nothing;

create table if not exists public.avisos_dispositivos (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  nombre text,
  tipos text[] not null default array['liquidada', 'por_aprobar', 'descuadre', 'venta_anulada', 'transferencias'],
  ocultar_valores boolean not null default false,
  ultimo_envio timestamptz,
  ultimo_error text,
  created_at timestamptz not null default now()
);
create index if not exists avisos_dispositivos_usuario on public.avisos_dispositivos (auth_user_id);
alter table public.avisos_dispositivos enable row level security;
create policy avisos_propios_ver on public.avisos_dispositivos for select to authenticated using (auth_user_id = (select auth.uid()));
create policy avisos_propios_editar on public.avisos_dispositivos for update to authenticated using (auth_user_id = (select auth.uid())) with check (auth_user_id = (select auth.uid()));
create policy avisos_propios_borrar on public.avisos_dispositivos for delete to authenticated using (auth_user_id = (select auth.uid()));
revoke all on public.avisos_dispositivos from anon, authenticated;
grant select, delete on public.avisos_dispositivos to authenticated;
grant update (tipos, ocultar_valores) on public.avisos_dispositivos to authenticated;

-- Clave publica con la que el celular se registra (no es secreta).
create or replace function public.avisos_clave() returns text
language sql stable security definer set search_path = public as
$$ select clave_publica from avisos_config $$;

create or replace function public.avisos_activar(p_endpoint text, p_p256dh text, p_auth text, p_nombre text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not exists (select 1 from usuarios where auth_user_id = auth.uid() and activo and rol = 'gerencia') then
    raise exception 'Los avisos al celular son solo para Gerencia';
  end if;
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|[a-z0-9.-]+\.(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))/' or length(p_endpoint) > 1000 then
    raise exception 'Este navegador no permite avisos';
  end if;
  insert into avisos_dispositivos (auth_user_id, endpoint, p256dh, auth, nombre)
  values (auth.uid(), p_endpoint, left(p_p256dh, 200), left(p_auth, 100), left(p_nombre, 60))
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, nombre = excluded.nombre, ultimo_error = null,
    auth_user_id = excluded.auth_user_id,
    tipos = case when avisos_dispositivos.auth_user_id = excluded.auth_user_id then avisos_dispositivos.tipos else excluded.tipos end,
    ocultar_valores = case when avisos_dispositivos.auth_user_id = excluded.auth_user_id then avisos_dispositivos.ocultar_valores else false end
  returning id into v_id;
  return v_id;
end $$;

create or replace function public._avisos_llamar(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare c record;
begin
  select url, secreto into c from avisos_config;
  perform net.http_post(url := c.url, body := p, headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos', c.secreto), timeout_milliseconds := 15000);
end $$;

-- Lo reciben los usuarios activos de Gerencia que ven esa empresa y tienen
-- prendido ese tipo de aviso.
create or replace function public._avisar(p_empresa uuid, p_tipo text, p_titulo text, p_cuerpo text, p_ruta text, p_etiqueta text, p_corto text default null, p_salvo text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_ids jsonb; e record; v_nombre text;
begin
  select id, nombre, cliente_id into e from empresas where id = p_empresa;
  select jsonb_agg(d.id) into v_ids
    from avisos_dispositivos d join usuarios u on u.auth_user_id = d.auth_user_id
   where u.activo and u.rol = 'gerencia' and u.cliente_id = e.cliente_id
     and (u.empresas is null or p_empresa = any (jsonb_a_uuids(u.empresas)))
     and p_tipo = any (d.tipos) and (p_salvo is null or not (p_salvo = any (d.tipos)));
  if v_ids is null then return; end if;
  if (select count(*) from empresas where cliente_id = e.cliente_id and activo) > 1 then
    v_nombre := regexp_replace(e.nombre, '\s+SAS$', '', 'i') || ' · ';
  end if;
  perform _avisos_llamar(jsonb_build_object('dispositivos', v_ids, 'titulo', coalesce(v_nombre, '') || p_titulo, 'cuerpo', left(p_cuerpo, 220),
    'cuerpo_corto', p_corto, 'url', '/abrir?e=' || p_empresa || '&a=' || replace(replace(p_ruta, '?', '%3F'), '&', '%26'), 'etiqueta', p_etiqueta));
end $$;

create or replace function public._pesos(n numeric) returns text
language sql immutable set search_path = public as
$$ select '$' || replace(to_char(round(abs(coalesce(n, 0))), 'FM999,999,999,990'), ',', '.') $$;

-- Ruta liquidada: un solo aviso aunque se liquiden varios despachos juntos.
-- Menos de $50 (la moneda mas pequena) es redondeo: cuadra.
create or replace function public._aviso_liquidada() returns trigger
language plpgsql security definer set search_path = public as $$
declare g record; v_venta numeric; v_dif numeric; v_corregida boolean;
begin
  if not exists (select 1 from avisos_dispositivos where 'liquidada' = any (tipos)) then return null; end if;
  for g in
    select n.empresa_id, n.vendedor_id, n.fecha, array_agg(n.id order by n.created_at) ids,
           string_agg(distinct replace(initcap(lower(regexp_replace(coalesce(r.nombre, 'Ruta'), '^ruta\s+', '', 'i'))), ' De ', ' de '), ' + ') rutas
      from nuevas n join viejas v on v.id = n.id left join rutas r on r.id = n.ruta_id
     where n.estado = 'liquidado' and v.estado is distinct from 'liquidado'
     group by 1, 2, 3
  loop
    select coalesce((select sum(efectivo_esperado) from liquidaciones where despacho_id = any (g.ids)), 0)
         - coalesce((select sum(cantidad * valor_unitario) from obsequios where despacho_id = any (g.ids)), 0),
           coalesce((select sum(diferencia) from liquidaciones_detalle where despacho_id = any (g.ids)), 0)
      into v_venta, v_dif;
    v_corregida := exists (select 1 from liquidaciones_reaperturas where empresa_id = g.empresa_id and (despacho_id = any (g.ids) or despacho_ids && g.ids));
    perform _avisar(g.empresa_id, 'liquidada', g.rutas || case when v_corregida then ' corregida' else ' liquidada' end,
      'Vendió ' || _pesos(v_venta) || case when abs(v_dif) < 50 then ' · Cuadra' when v_dif < 0 then ' · Faltan ' || _pesos(v_dif) else ' · Sobran ' || _pesos(v_dif) end
        || case when g.fecha <> (now() at time zone 'America/Bogota')::date then ' · Ruta del ' || to_char(g.fecha, 'DD/MM') else '' end,
      '/liquidacion?despacho=' || g.ids[1], 'liq-' || g.ids[1]);
  end loop;
  return null;
exception when others then
  raise warning 'aviso de liquidacion: %', sqlerrm;
  return null;
end $$;
drop trigger if exists aviso_liquidada on public.despachos_encab;
create trigger aviso_liquidada after update on public.despachos_encab
  referencing old table as viejas new table as nuevas for each statement execute function public._aviso_liquidada();

-- Lo que ya genera una alerta en el sistema tambien llega al celular.
create or replace function public._aviso_alerta() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_tipo text; v_titulo text; v_ruta text; v_salvo text;
begin
  select t.tipo, t.titulo, t.ruta, t.salvo into v_tipo, v_titulo, v_ruta, v_salvo from (values
    ('liquidacion_por_aprobar', 'por_aprobar', 'Liquidación por aprobar', '/liquidacion' || coalesce('?despacho=' || new.referencia_id, ''), null),
    -- Quien ya recibe cada liquidacion ve ahi la diferencia: no se le avisa dos veces.
    ('descuadre_caja', 'descuadre', 'Descuadre de caja', '/liquidacion' || coalesce('?despacho=' || new.referencia_id, ''), 'liquidada'),
    ('descuadre_conteo', 'descuadre', 'Diferencias en el conteo', '/ajustes-inventario', null),
    ('venta_anulada', 'venta_anulada', 'Venta anulada', '/rutas', null),
    ('cambio_precio_compra', 'precio_compra', 'Cambio de precio de compra', '/compras', null),
    ('vehiculo_critico', 'vehiculos', 'Novedad crítica de vehículo', '/vehiculos', null),
    ('vehiculo_novedad', 'vehiculos', 'Novedad de vehículo', '/vehiculos', null)
  ) t(alerta, tipo, titulo, ruta, salvo) where t.alerta = new.tipo;
  if v_tipo is not null then
    perform _avisar(new.empresa_id, v_tipo, v_titulo, new.mensaje, v_ruta, 'alerta-' || new.id, null, v_salvo);
  end if;
  return null;
exception when others then
  raise warning 'aviso de alerta: %', sqlerrm;
  return null;
end $$;
drop trigger if exists aviso_celular on public.alertas_admin;
create trigger aviso_celular after insert on public.alertas_admin for each row execute function public._aviso_alerta();

-- Cada manana de operacion (8:00, sin domingos ni festivos): transferencias que
-- ya pasaron su fecha limite sin verificar, en un solo aviso por empresa.
create or replace function public._avisos_diario() returns void
language plpgsql security definer set search_path = public as $$
declare x record;
begin
  for x in select empresa_id, count(*) n, sum(valor) v from transferencias_ruta
            where estado = 'por_verificar' and fecha_limite <= (now() at time zone 'America/Bogota')::date group by 1
  loop
    perform _avisar(x.empresa_id, 'transferencias', case when x.n = 1 then 'Transferencia sin verificar' else 'Transferencias sin verificar' end,
      x.n || case when x.n = 1 then ' pasó su fecha límite: ' else ' pasaron su fecha límite: ' end || _pesos(x.v), '/cartera?vista=transferencias', 'transferencias-' || x.empresa_id);
  end loop;
end $$;

-- Aviso de prueba al propio celular.
create or replace function public.avisos_probar(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from avisos_dispositivos where id = p_id and auth_user_id = auth.uid()) then raise exception 'Este celular no tiene los avisos activos'; end if;
  perform _avisos_llamar(jsonb_build_object('dispositivos', jsonb_build_array(p_id), 'titulo', 'MaissyPOS', 'cuerpo', 'Los avisos quedaron activos en este celular.',
    'cuerpo_corto', 'Los avisos quedaron activos en este celular.', 'url', '/ejecutivo', 'etiqueta', 'prueba'));
end $$;

revoke all on function public._avisos_llamar(jsonb), public._avisar(uuid, text, text, text, text, text, text, text), public._aviso_liquidada(), public._aviso_alerta(), public._avisos_diario() from public, anon, authenticated;
grant execute on function public._avisos_diario() to service_role;
revoke all on function public.avisos_clave(), public.avisos_activar(text, text, text, text), public.avisos_probar(uuid) from public, anon;
grant execute on function public.avisos_clave(), public.avisos_activar(text, text, text, text), public.avisos_probar(uuid) to authenticated;

select cron.schedule('avisos-diario', '0 13 * * 1-6', $$select public._avisos_llamar('{"accion":"diario"}'::jsonb)$$);
