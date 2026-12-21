// Nombre en pantalla de cada movimiento de tesorería según su referencia_tipo.
// Lo usan Caja (hoja del día) y Finanzas (movimientos del mes).
export const TIPO_MOVIMIENTO = {
  gasto: 'Gasto', abono_proveedor: 'Pago a proveedor', nomina: 'Nómina', obligacion_pago: 'Obligación financiera', seguridad_social: 'Seguridad social', prestamo_empleado: 'Préstamo a empleado',
  interempresa: 'Entre empresas', base_despacho: 'Base de ruta', traslado: 'Traslado', ajuste: 'Ajuste', arqueo: 'Arqueo', retiro_socios: 'Retiro de socio',
  liquidacion: 'Liquidación de ruta', transferencia_ruta: 'Transferencia de ruta', venta: 'Venta de mostrador', abono_cartera: 'Abono de cartera',
  anulacion_venta: 'Venta anulada', obligacion: 'Desembolso de obligación', compra: 'Compra de contado', incapacidad: 'Incapacidad cobrada', devolucion_cliente: 'Devolución a cliente',
}
export const tipoMovimiento = (t) => TIPO_MOVIMIENTO[t] || 'Otro movimiento'
