-- Aprobar, rechazar, corregir o cargar una diferencia de conteo fallaba con
-- "invalid input syntax for type uuid": el trigger de firma (0177) escribía el
-- nombre del usuario en divergencias_inventario.revisado_por, que es uuid.
-- Ahora la firma respeta el tipo de la columna: en una uuid va el id del usuario
-- de la sesión; en las de texto sigue yendo el nombre.
create or replace function public._firmar()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare c text; v_quien text; v_new jsonb := to_jsonb(NEW); v_old jsonb := case when TG_OP = 'UPDATE' then to_jsonb(OLD) end; v_set jsonb := '{}';
begin
  if auth.uid() is null then return NEW; end if;
  foreach c in array TG_ARGV loop
    if v_new ->> c is not null and (v_old is null or (v_new -> c) is distinct from (v_old -> c)) then
      if (select atttypid from pg_catalog.pg_attribute where attrelid = TG_RELID and attname = c and not attisdropped) = 'uuid'::regtype then
        v_set := v_set || jsonb_build_object(c, (select id from public.usuarios where auth_user_id = auth.uid() limit 1));
      else
        v_quien := coalesce(v_quien, public._responsable_actual());
        v_set := v_set || jsonb_build_object(c, v_quien);
      end if;
    end if;
  end loop;
  if v_set <> '{}'::jsonb then NEW := jsonb_populate_record(NEW, v_set); end if;
  return NEW;
end $$;
revoke all on function public._firmar() from public, anon, authenticated;
