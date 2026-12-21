-- Cada pago de una obligación guarda el mes de la cuota que paga. Una cuota de
-- noviembre pagada el 2 de diciembre es de noviembre: la de diciembre sigue
-- pendiente y los intereses son gasto de noviembre. Los abonos a capital no
-- llevan mes de cuota.
alter table public.obligaciones_pagos add column if not exists periodo text check (periodo ~ '^\d{4}-\d{2}$');

update public.obligaciones_pagos set periodo = to_char(fecha, 'YYYY-MM')
where periodo is null and notas is distinct from 'Abono a capital';

-- Cooperativa Yarumal: las dos cuotas pagadas el 2-dic son las de noviembre
-- (confirmado por el usuario el 21-dic). Respaldo previo en respaldo_arranque
-- (ids 5906 y 5907).
update public.obligaciones_pagos set periodo = '2026-11'
where id in ('36874071-d4b0-408e-9a8a-7274657b07f3', '7df9fd3d-3e9d-460a-8af7-a7e1291ae899');
