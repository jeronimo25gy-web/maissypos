-- 0200: un solo abono para varios créditos del mismo cliente.
--
-- El valor cubre primero los créditos más antiguos; el último puede quedar con
-- saldo. Entra completo o no entra, y repetir el envío (mismo p_id) no lo
-- duplica. Cada crédito guarda su abono y su entrada con las funciones de
-- siempre (abonar_cartera / abonar_cartera_por_verificar): el historial, el
-- estado de cuenta y la verificación de transferencias siguen igual.
create or replace function public.abonar_creditos(
  p_id uuid, p_ids uuid[], p_valor numeric, p_cuenta_id uuid, p_fecha date, p_nota text, p_usuario text, p_por_verificar boolean default false
) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  f record; v_empresa uuid; v_prev jsonb; v_total numeric := 0; v_queda numeric := round(p_valor, 2); v_abona numeric; v_nota text; v_det jsonb := '[]';
  v_n integer := 0; v_clientes integer; v_empresas integer; v_res jsonb;
begin
  if public.jwt_rol() not in ('admin', 'auxiliar') then raise exception 'No tiene permiso para registrar abonos'; end if;
  if coalesce(p_valor, 0) <= 0 then raise exception 'El abono debe ser mayor a 0'; end if;

  select count(distinct empresa_id), count(distinct coalesce(cliente_id::text, '')) filter (where cliente_id is not null), min(empresa_id::text)::uuid
    into v_empresas, v_clientes, v_empresa from cartera_fiados where id = any (p_ids);
  if v_empresas is distinct from 1 or not (v_empresa = any (public.jwt_empresa_ids())) then raise exception 'Créditos no encontrados'; end if;
  if v_clientes > 1 then raise exception 'Los créditos son de clientes distintos'; end if;

  insert into operaciones (id, empresa_id, tipo, usuario) values (p_id, v_empresa, 'abono_creditos', p_usuario) on conflict (id) do nothing;
  if not found then
    select resultado into v_prev from operaciones where id = p_id and empresa_id = v_empresa and tipo = 'abono_creditos';
    if v_prev is null then raise exception 'Operación no permitida'; end if;
    return v_prev || '{"estado":"ya_estaba"}';
  end if;

  -- Se bloquean primero, para repartir sobre los saldos de este momento.
  perform 1 from cartera_fiados where id = any (p_ids) order by id for update;
  select coalesce(sum(saldo), 0) into v_total from cartera_fiados where id = any (p_ids) and estado = 'pendiente' and saldo > 0;
  if v_queda > v_total + 0.5 then
    raise exception 'El abono (%) es mayor que lo que debe hoy (%)', _pesos(v_queda), _pesos(v_total);
  end if;
  v_queda := least(v_queda, v_total);

  -- Con más de un crédito, la nota dice de qué abono hizo parte.
  select count(*) into v_n from (
    select coalesce(sum(saldo) over (order by fecha_fiado, created_at, id rows between unbounded preceding and 1 preceding), 0) antes
      from cartera_fiados where id = any (p_ids) and estado = 'pendiente' and saldo > 0) x where x.antes < v_queda;
  v_nota := concat_ws(' · ', nullif(trim(p_nota), ''), case when v_n > 1 then 'Parte de un abono de ' || _pesos(p_valor) end);

  for f in select id, saldo from cartera_fiados where id = any (p_ids) and estado = 'pendiente' and saldo > 0 order by fecha_fiado, created_at, id loop
    exit when v_queda <= 0;
    v_abona := least(f.saldo, v_queda);
    if p_por_verificar then
      perform abonar_cartera_por_verificar(f.id, v_abona, p_cuenta_id, p_fecha, v_nota, p_usuario);
    else
      perform abonar_cartera(f.id, v_abona, p_cuenta_id, p_fecha, v_nota, p_usuario);
    end if;
    v_queda := v_queda - v_abona;
    v_det := v_det || jsonb_build_object('id', f.id, 'valor', v_abona);
  end loop;

  v_res := jsonb_build_object('estado', 'guardado', 'abonos', v_det, 'saldo', v_total - least(p_valor, v_total));
  update operaciones set resultado = v_res where id = p_id;
  return v_res;
end $$;
revoke all on function public.abonar_creditos(uuid, uuid[], numeric, uuid, date, text, text, boolean) from public, anon;
grant execute on function public.abonar_creditos(uuid, uuid[], numeric, uuid, date, text, text, boolean) to authenticated;
