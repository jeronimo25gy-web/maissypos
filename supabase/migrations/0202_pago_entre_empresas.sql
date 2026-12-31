-- 0202: el pago de una quincena entre empresas mueve la plata.
--
-- "Ya se pagó" solo cerraba las deudas: el saldo de la cuenta no cambiaba.
-- Ahora la empresa que lo registra escoge de qué cuenta suya sale (si debe) o a
-- cuál entra (si le deben). En la otra empresa no se crea nada.
-- El movimiento es 'interempresa': no cuenta como gasto ni como venta.

-- Une las deudas de un mismo pago con sus movimientos (referencia_id) y con su
-- envío (operaciones.id).
alter table public.deudas_entre_empresas add column if not exists pago_id uuid;
create index if not exists deudas_entre_empresas_pago on public.deudas_entre_empresas (pago_id) where pago_id is not null;

alter table public.correcciones drop constraint if exists correcciones_tipo_check;
alter table public.correcciones add constraint correcciones_tipo_check
  check (tipo in ('despacho', 'compra', 'abono_proveedor', 'nomina_pago', 'cerrar_credito', 'cambio', 'transferencia', 'seguridad_social', 'pago_grupo'));

-- p_neto: a favor de p_empresa positivo (entra), en contra negativo (sale).
-- p_cuentas = [{"cuenta_id": "…", "monto": 0}], cuentas de p_empresa.
create or replace function public.pagar_deudas_grupo(
  p_id uuid, p_empresa uuid, p_ids uuid[], p_neto numeric, p_cuentas jsonb, p_fecha date, p_periodo text, p_nota text default null
) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_prev jsonb; v_n int; v_ok int; v_otras int; v_otra uuid; v_neto numeric; v_nom_otra text; v_res jsonb;
  v_usuario text := public._responsable_actual(); v_nota text := nullif(trim(p_nota), '');
begin
  if coalesce(public.jwt_rol(), '') <> 'admin' then raise exception 'Solo un administrador cuadra las cuentas entre empresas'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if p_empresa is null or not (p_empresa = any (public.jwt_empresa_ids())) then raise exception 'Empresa no permitida'; end if;
  if p_fecha is null or p_fecha > (now() at time zone 'America/Bogota')::date then raise exception 'La fecha del pago no puede ser futura'; end if;

  insert into operaciones (id, empresa_id, tipo, usuario) values (p_id, p_empresa, 'pago_grupo', v_usuario) on conflict (id) do nothing;
  if not found then
    select resultado into v_prev from operaciones where id = p_id and empresa_id = p_empresa and tipo = 'pago_grupo';
    if v_prev is null then raise exception 'Operación no permitida'; end if;
    return v_prev || '{"estado":"ya_estaba"}';
  end if;

  perform 1 from deudas_entre_empresas where id = any (p_ids) order by id for update;
  select count(*), count(*) filter (where estado = 'pendiente' and p_empresa in (acreedora_id, deudora_id)),
         count(distinct case when acreedora_id = p_empresa then deudora_id else acreedora_id end),
         min((case when acreedora_id = p_empresa then deudora_id else acreedora_id end)::text)::uuid,
         round(sum(case when acreedora_id = p_empresa then valor else -valor end), 2)
    into v_n, v_ok, v_otras, v_otra, v_neto from deudas_entre_empresas where id = any (p_ids);
  if v_n = 0 or v_n <> cardinality(p_ids) or v_ok <> v_n then raise exception 'Esas compras cambiaron: actualice la página y revise de nuevo'; end if;
  if v_otras <> 1 then raise exception 'Solo se cuadra con una empresa a la vez'; end if;
  if p_neto is null or abs(v_neto - p_neto) > 0.5 then raise exception 'El valor cambió: actualice la página y revise de nuevo'; end if;

  -- Si las dos partes quedan iguales no hay plata que mover.
  if abs(v_neto) > 0.5 then
    if jsonb_typeof(p_cuentas) is distinct from 'array' or jsonb_array_length(p_cuentas) = 0 then
      raise exception '%', case when v_neto > 0 then 'Escoja a qué cuenta entró la plata' else 'Escoja de qué cuenta salió la plata' end;
    end if;
    perform public._validar_cuentas_pago(p_empresa, p_cuentas, abs(v_neto));
    select nombre into v_nom_otra from empresas where id = v_otra;
    insert into movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
    select p_empresa, (x->>'cuenta_id')::uuid, p_fecha, case when v_neto > 0 then 'entrada' else 'salida' end, (x->>'monto')::numeric,
      left(case when v_neto > 0 then 'Pago de ' else 'Pago a ' end || v_nom_otra || ': cuenta entre empresas del ' || coalesce(p_periodo, '') || coalesce(' · ' || v_nota, ''), 500),
      'interempresa', p_id
      from jsonb_array_elements(p_cuentas) x;
  end if;

  update deudas_entre_empresas set estado = 'pagada', pagada_at = (p_fecha + time '12:00') at time zone 'America/Bogota', pagada_por = v_usuario,
    nota_pago = v_nota, pago_id = p_id where id = any (p_ids);
  v_res := jsonb_build_object('estado', 'guardada', 'neto', v_neto, 'deudas', v_n);
  update operaciones set resultado = v_res where id = p_id;
  return v_res;
end $$;
revoke all on function public.pagar_deudas_grupo(uuid, uuid, uuid[], numeric, jsonb, date, text, text) from public, anon;
grant execute on function public.pagar_deudas_grupo(uuid, uuid, uuid[], numeric, jsonb, date, text, text) to authenticated;

-- Anular el pago: la plata vuelve a cada cuenta con un movimiento de hoy (el
-- original no se borra) y las deudas quedan otra vez pendientes.
create or replace function public.anular_pago_grupo(p_pago uuid, p_motivo text) returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_empresa uuid; v_antes jsonb; v_total numeric; v_concepto text; v_n int; v_usuario text := public._responsable_actual();
begin
  if not public.jwt_es_gerencia() then raise exception 'Solo Gerencia puede anular'; end if;
  if public.cliente_bloqueado() then raise exception 'La cuenta está en modo de solo lectura'; end if;
  if length(coalesce(trim(p_motivo), '')) < 10 then raise exception 'Escriba el motivo de la anulación (mínimo 10 caracteres)'; end if;
  select empresa_id into v_empresa from operaciones where id = p_pago and tipo = 'pago_grupo';
  if v_empresa is null or not (v_empresa = any (public.jwt_empresa_ids())) then raise exception 'Pago no encontrado'; end if;
  perform 1 from deudas_entre_empresas where pago_id = p_pago order by id for update;
  select count(*), abs(sum(case when acreedora_id = v_empresa then valor else -valor end)) into v_n, v_total from deudas_entre_empresas where pago_id = p_pago and estado = 'pagada';
  if v_n = 0 then raise exception 'Ese pago ya está anulado'; end if;

  select jsonb_agg(jsonb_build_object('cuenta_id', cuenta_id, 'monto', monto) order by monto desc), min(concepto) into v_antes, v_concepto
    from movimientos_tesoreria where empresa_id = v_empresa and referencia_tipo = 'interempresa' and referencia_id = p_pago;
  insert into movimientos_tesoreria (empresa_id, cuenta_id, fecha, tipo, monto, concepto, referencia_tipo, referencia_id)
  select v_empresa, cuenta_id, (now() at time zone 'America/Bogota')::date, case when neto > 0 then 'salida' else 'entrada' end, abs(neto),
    left('Anulación: ' || coalesce(v_concepto, 'pago entre empresas'), 500), 'interempresa', p_pago
    from (select cuenta_id, sum(case when tipo = 'entrada' then monto else -monto end) neto from movimientos_tesoreria
           where empresa_id = v_empresa and referencia_tipo = 'interempresa' and referencia_id = p_pago group by cuenta_id) m
   where neto <> 0;
  update deudas_entre_empresas set estado = 'pendiente', pagada_at = null, pagada_por = null, nota_pago = null, pago_id = null where pago_id = p_pago;
  insert into correcciones (empresa_id, tipo, referencia_id, motivo, antes, despues, usuario)
  values (v_empresa, 'pago_grupo', p_pago, trim(p_motivo),
    jsonb_build_object('concepto', v_concepto, 'valor', v_total, 'cuenta', public._texto_cuentas(v_antes), 'estado', 'pagada'),
    jsonb_build_object('valor', 0, 'estado', 'pendiente'), v_usuario);
end $$;
revoke all on function public.anular_pago_grupo(uuid, text) from public, anon;
grant execute on function public.anular_pago_grupo(uuid, text) to authenticated;
