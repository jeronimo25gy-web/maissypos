// Herramientas de solo lectura de Maissyto.
// Cada herramienta llama una funcion fija de la base (migracion 0163) con la
// sesion del usuario, asi que aplican las reglas de seguridad por empresa.
// Inventario, rotacion y clientes vienen de la migracion 0164.
// No hay ninguna herramienta que escriba ni que reciba SQL libre.

const FECHA = /^\d{4}-\d{2}-\d{2}$/

const propEmpresa = {
  empresa: {
    type: 'string',
    description: 'Nombre de la empresa a consultar. Si no se indica, se usa la empresa activa.',
  },
}
const propPeriodo = {
  desde: { type: 'string', description: 'Fecha inicial YYYY-MM-DD. Por defecto, el primer dia del mes actual.' },
  hasta: { type: 'string', description: 'Fecha final YYYY-MM-DD. Por defecto, hoy.' },
}

export const HERRAMIENTAS = [
  {
    name: 'ventas',
    description: 'Ventas de un periodo: lo liquidado en ruta (cifra principal), los tiquetes de Mi ruta y las ventas de mostrador, con totales por ruta, vendedor, forma de pago y dia.',
    input_schema: { type: 'object', properties: { ...propEmpresa, ...propPeriodo } },
  },
  {
    name: 'productos_vendidos',
    description: 'Productos mas vendidos de un periodo, en unidades y valor, sumando ruta y mostrador.',
    input_schema: {
      type: 'object',
      properties: { ...propEmpresa, ...propPeriodo, limite: { type: 'integer', description: 'Cuantos productos devolver (1 a 40). Por defecto 15.' } },
    },
  },
  {
    name: 'cartera',
    description: 'Cartera de fiados pendiente hoy: saldo total, antiguedad, por ruta, por vendedor, clientes con mayor saldo y abonos de los ultimos 30 dias.',
    input_schema: { type: 'object', properties: { ...propEmpresa } },
  },
  {
    name: 'gastos',
    description: 'Gastos administrativos (por categoria y los mayores) y gastos de ruta reportados en las liquidaciones, en un periodo.',
    input_schema: { type: 'object', properties: { ...propEmpresa, ...propPeriodo } },
  },
  {
    name: 'compras',
    description: 'Compras a proveedores de un periodo, abonos a proveedores y cuentas por pagar de hoy.',
    input_schema: { type: 'object', properties: { ...propEmpresa, ...propPeriodo } },
  },
  {
    name: 'caja',
    description: 'Saldo de hoy de cada cuenta (caja y bancos), transferencias por verificar y entradas y salidas del periodo por concepto.',
    input_schema: { type: 'object', properties: { ...propEmpresa, ...propPeriodo } },
  },
  {
    name: 'liquidaciones',
    description: 'Liquidaciones de ruta por despacho: vendido, efectivo entregado, transferencias, fiados, gastos y descuentos. Por defecto, los ultimos 7 dias.',
    input_schema: { type: 'object', properties: { ...propEmpresa, ...propPeriodo } },
  },
  {
    name: 'alertas',
    description: 'Alertas del negocio de los ultimos dias (descuadres, anulaciones, aprobaciones pendientes, cambios de precio), sin atender por tipo y las mas recientes.',
    input_schema: {
      type: 'object',
      properties: { ...propEmpresa, dias: { type: 'integer', description: 'Cuantos dias hacia atras (1 a 60). Por defecto 7.' } },
    },
  },
  {
    name: 'inventario',
    description: 'Existencias de este momento por producto, calculadas igual que la pantalla Inventario: en bodega, en ruta (despachado sin liquidar), venta diaria de los ultimos 14 dias, dias de cobertura, minimo y valor. Incluye los productos bajo el minimo y los negativos. Use esta herramienta para preguntas como "cuanto hay de X".',
    input_schema: {
      type: 'object',
      properties: { ...propEmpresa, buscar: { type: 'string', description: 'Parte del nombre o del codigo del producto. Sin buscar, devuelve todos.' } },
    },
  },
  {
    name: 'rotacion',
    description: 'Rotacion de productos en un periodo (por defecto, los ultimos 30 dias): los que mas y menos se venden, los que no se vendieron, dias de inventario y porcentaje de devolucion en ruta.',
    input_schema: {
      type: 'object',
      properties: {
        ...propEmpresa,
        desde: { type: 'string', description: 'Fecha inicial YYYY-MM-DD. Por defecto, hace 29 dias.' },
        hasta: { type: 'string', description: 'Fecha final YYYY-MM-DD. Por defecto, hoy.' },
        limite: { type: 'integer', description: 'Cuantos productos por lista (1 a 30). Por defecto 10.' },
      },
    },
  },
  {
    name: 'clientes',
    description: 'Clientes que mas compran en un periodo (tiquetes de Mi ruta y ventas de mostrador), con ruta, numero de compras, valor, ultima compra y saldo fiado. Con buscar, devuelve el detalle de un cliente: ruta, dias de visita, compras, productos que compra, saldo y ultimas visitas.',
    input_schema: {
      type: 'object',
      properties: {
        ...propEmpresa, ...propPeriodo,
        limite: { type: 'integer', description: 'Cuantos clientes devolver (1 a 40). Por defecto 15.' },
        buscar: { type: 'string', description: 'Parte del nombre o del codigo del cliente, para ver su detalle.' },
      },
    },
  },
  {
    name: 'conteo',
    description: 'Ultimo conteo fisico de inventario por producto: cuanto se conto, cuanto esperaba el sistema y la diferencia. Para la existencia de este momento use inventario.',
    input_schema: {
      type: 'object',
      properties: { ...propEmpresa, buscar: { type: 'string', description: 'Parte del nombre o del codigo del producto.' } },
    },
  },
]

const FUNCIONES = {
  ventas: 'maissyto_ventas',
  productos_vendidos: 'maissyto_productos_vendidos',
  cartera: 'maissyto_cartera',
  gastos: 'maissyto_gastos',
  compras: 'maissyto_compras',
  caja: 'maissyto_caja',
  liquidaciones: 'maissyto_liquidaciones',
  alertas: 'maissyto_alertas',
  conteo: 'maissyto_conteo',
  inventario: 'maissyto_inventario',
  rotacion: 'maissyto_rotacion',
  clientes: 'maissyto_clientes',
}

const normalizar = (s) => (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

function resolverEmpresa(nombre, empresas, empresaActiva) {
  if (!nombre) return empresaActiva
  const n = normalizar(nombre)
  const exacta = empresas.find((e) => normalizar(e.nombre) === n)
  if (exacta) return exacta.id
  const parecidas = empresas.filter((e) => normalizar(e.nombre).includes(n) || n.includes(normalizar(e.nombre)))
  return parecidas.length === 1 ? parecidas[0].id : null
}

// Ejecuta una herramienta. Devuelve { contenido, error } con el contenido en
// texto JSON para el tool_result.
export async function ejecutarHerramienta(supabaseUsuario, nombre, entrada, { empresas, empresaActiva }) {
  const fn = FUNCIONES[nombre]
  if (!fn) return { contenido: `Herramienta desconocida: ${nombre}`, error: true }

  const empresaId = resolverEmpresa(entrada?.empresa, empresas, empresaActiva)
  if (!empresaId) {
    return { contenido: `No se encontro la empresa "${entrada?.empresa}". Empresas disponibles: ${empresas.map((e) => e.nombre).join(', ')}.`, error: true }
  }

  const args = { p_empresa: empresaId }
  for (const campo of ['desde', 'hasta']) {
    const v = entrada?.[campo]
    if (v === undefined || v === null || v === '') continue
    if (!FECHA.test(v)) return { contenido: `La fecha "${v}" debe tener el formato YYYY-MM-DD.`, error: true }
    args[campo === 'desde' ? 'p_desde' : 'p_hasta'] = v
  }
  if (['productos_vendidos', 'rotacion', 'clientes'].includes(nombre) && Number.isInteger(entrada?.limite)) args.p_limite = entrada.limite
  if (nombre === 'alertas' && Number.isInteger(entrada?.dias)) args.p_dias = entrada.dias
  if (['conteo', 'inventario', 'clientes'].includes(nombre) && entrada?.buscar) args.p_buscar = String(entrada.buscar).slice(0, 60)

  // get: true manda la consulta por GET, que PostgREST corre en una
  // transaccion de solo lectura.
  const { data, error } = await supabaseUsuario.rpc(fn, args, { get: true })
  if (error) return { contenido: `No fue posible consultar: ${error.message}`, error: true }
  return { contenido: JSON.stringify(data), error: false }
}
