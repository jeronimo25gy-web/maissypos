-- Avisos nuevos en el celular: gasto grande (el valor lo pone cada persona),
-- contrasena olvidada y mercancia entre vendedores. Reemplazan las alertas
-- internas por WhatsApp, que se dejan de enviar.
alter table public.avisos_dispositivos add column if not exists gasto_desde numeric not null default 500000 check (gasto_desde >= 0);
alter table public.avisos_dispositivos alter column tipos set default array['liquidada', 'por_aprobar', 'descuadre', 'venta_anulada', 'transferencias', 'gasto', 'mercancia', 'claves'];
grant update (gasto_desde) on public.avisos_dispositivos to authenticated;
update public.avisos_dispositivos set tipos = tipos || array(select t from unnest(array['gasto', 'mercancia', 'claves']) t where t <> all (tipos));

drop function if exists public._avisar(uuid, text, text, text, text, text, text, text);
create function public._avisar(p_empresa uuid, p_tipo text, p_titulo text, p_cuerpo text, p_ruta text, p_etiqueta text, p_corto text default null, p_salvo text default null, p_gasto numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_ids jsonb; e record; v_nombre text;
begin
  select id, nombre, cliente_id into e from empresas where id = p_empresa;
  select jsonb_agg(d.id) into v_ids
    from avisos_dispositivos d join usuarios u on u.auth_user_id = d.auth_user_id
   where u.activo and u.rol = 'gerencia' and u.cliente_id = e.cliente_id
     and (u.empresas is null or p_empresa = any (jsonb_a_uuids(u.empresas)))
     and p_tipo = any (d.tipos) and (p_salvo is null or not (p_salvo = any (d.tipos)))
     and (p_gasto is null or p_gasto >= d.gasto_desde);
  if v_ids is null then return; end if;
  if (select count(*) from empresas where cliente_id = e.cliente_id and activo) > 1 then
    v_nombre := regexp_replace(e.nombre, '\s+SAS$', '', 'i') || ' · ';
  end if;
  perform _avisos_llamar(jsonb_build_object('dispositivos', v_ids, 'titulo', coalesce(v_nombre, '') || p_titulo, 'cuerpo', left(p_cuerpo, 220),
    'cuerpo_corto', p_corto, 'url', '/abrir?e=' || p_empresa || '&a=' || replace(replace(p_ruta, '?', '%3F'), '&', '%26'), 'etiqueta', p_etiqueta));
end $$;

-- Gasto pagado desde una cuenta. Los que no salen de una cuenta (perdidas por
-- calidad, cruces) no son plata que salio.
create or replace function public._aviso_gasto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.cuenta_id is null or coalesce(new.anulado, false) then return null; end if;
  perform _avisar(new.empresa_id, 'gasto', 'Gasto registrado',
    concat_ws(' · ', _pesos(new.valor), new.categoria || coalesce(': ' || nullif(trim(new.descripcion), ''), ''), 'Sale de ' || (select nombre from cuentas where id = new.cuenta_id),
      'Registró ' || nullif(new.registrado_por, ''), case when new.fecha <> (now() at time zone 'America/Bogota')::date then 'Fecha ' || to_char(new.fecha, 'DD/MM') end),
    '/caja?cuenta=' || new.cuenta_id, 'gasto-' || new.id, null, null, new.valor);
  return null;
exception when others then
  raise warning 'aviso de gasto: %', sqlerrm;
  return null;
end $$;
create trigger aviso_gasto after insert on public.gastos_admin for each row execute function public._aviso_gasto();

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
    ('transferencia_pendiente', 'mercancia', 'Mercancía por confirmar', '/transferencias', null),
    ('transferencia_rechazada', 'mercancia', 'Mercancía rechazada', '/transferencias', null),
    ('clave_olvidada', 'claves', 'Contraseña olvidada', '/configuracion?vista=usuarios', null),
    ('cambio_precio_compra', 'precio_compra', 'Cambio de precio de compra', '/compras', null),
    ('vehiculo_critico', 'vehiculos', 'Novedad crítica de vehículo', '/vehiculos', null),
    ('vehiculo_novedad', 'vehiculos', 'Novedad de vehículo', '/vehiculos', null)
  ) t(alerta, tipo, titulo, ruta, salvo) where t.alerta = new.tipo;
  if v_tipo is null then return null; end if;
  -- La contrasena olvidada se anota en cada empresa del usuario: un solo aviso por cliente.
  if new.tipo = 'clave_olvidada' and exists (
    select 1 from alertas_admin a join empresas ea on ea.id = a.empresa_id join empresas en on en.id = new.empresa_id
     where a.tipo = new.tipo and a.mensaje = new.mensaje and ea.cliente_id = en.cliente_id and a.id < new.id and a.created_at > now() - interval '1 minute') then return null; end if;
  perform _avisar(new.empresa_id, v_tipo, v_titulo, new.mensaje, v_ruta, 'alerta-' || new.id, null, v_salvo);
  return null;
exception when others then
  raise warning 'aviso de alerta: %', sqlerrm;
  return null;
end $$;

-- Gerencia de otro cliente que olvido su contrasena: antes salia por WhatsApp a
-- los duenos de MaissyPOS; ahora a sus celulares.
create or replace function public._aviso_plataforma() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ids jsonb;
begin
  if new.tipo <> 'clave_olvidada' then return null; end if;
  select jsonb_agg(d.id) into v_ids from avisos_dispositivos d join usuarios u on u.auth_user_id = d.auth_user_id
   where u.activo and u.rol = 'gerencia' and u.cliente_id = 'b2f90bf8-5554-44d1-843f-293a6bd574da' and 'claves' = any (d.tipos);
  if v_ids is not null then
    perform _avisos_llamar(jsonb_build_object('dispositivos', v_ids, 'titulo', 'Plataforma · Contraseña olvidada', 'cuerpo', left(new.mensaje, 220), 'url', '/abrir', 'etiqueta', 'plataforma-' || new.id));
  end if;
  return null;
exception when others then
  raise warning 'aviso de plataforma: %', sqlerrm;
  return null;
end $$;
create trigger aviso_celular after insert on public.plataforma_avisos for each row execute function public._aviso_plataforma();

revoke all on function public._avisar(uuid, text, text, text, text, text, text, text, numeric), public._aviso_gasto(), public._aviso_alerta(), public._aviso_plataforma() from public, anon, authenticated;
