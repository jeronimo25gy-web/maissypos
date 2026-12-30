'use client'
import { supabase } from './supabase'
import { cargarPendientes } from './pendientes'

// Tareas por rol: cada pendiente (lib/pendientes.js) pertenece a un tipo, y
// cada tipo le llega a los roles que Gerencia defina (tabla tareas_roles).
// Sin configuración se usan los roles por defecto de cada tipo.
export const TIPOS_TAREA = [
  { id: 'liquidaciones', nombre: 'Liquidaciones por aprobar', prefijos: ['aprobar'], roles: ['admin', 'auxiliar'] },
  { id: 'creditos', nombre: 'Créditos vencidos', prefijos: ['vencidos'], roles: ['gerencia', 'admin'] },
  { id: 'proveedores', nombre: 'Pagos a proveedores', prefijos: ['pagos-v', 'pagos-s', 'pagos-g'], roles: ['gerencia', 'admin'] },
  { id: 'transferencias', nombre: 'Transferencias por verificar', prefijos: ['transf-v', 'transf-h'], roles: ['admin', 'auxiliar'] },
  { id: 'vehiculos', nombre: 'Vehículos, documentos y licencias', prefijos: ['doc', 'cond', 'mant', 'novveh'], roles: ['gerencia', 'admin'] },
  { id: 'inventario', nombre: 'Inventario, conteos y ajustes', prefijos: ['ajustes', 'conteo', 'stock', 'lotes'], roles: ['gerencia', 'admin'] },
  { id: 'operacion', nombre: 'Despachos, domicilios y cambios', prefijos: ['domis', 'sacar', 'sindespacho', 'reponer', 'cambios'], roles: ['admin', 'auxiliar'] },
  { id: 'caja', nombre: 'Arqueos de caja y bancos', prefijos: ['arqueo', 'recibir-mostrador'], roles: ['gerencia', 'admin'] },
  { id: 'mostrador', nombre: 'Cierre del día del mostrador', prefijos: ['cierre-mostrador'], roles: ['gerencia', 'admin', 'auxiliar'] },
  { id: 'reaperturas', nombre: 'Liquidaciones reabiertas', prefijos: ['reabrir', 'corregidas'], roles: ['gerencia'] },
  { id: 'auditoria', nombre: 'Auditoría por revisar', prefijos: ['auditoria'], roles: ['gerencia'], fijo: true }, // el módulo es solo de Gerencia
  { id: 'avisos', nombre: 'Avisos del sistema', prefijos: ['alerta'], roles: ['gerencia', 'admin'] },
]
export const ROLES_TAREA = [['gerencia', 'Gerencia'], ['admin', 'Administrador'], ['auxiliar', 'Auxiliar']]

export const tipoDeTarea = (clave) => {
  const pre = String(clave || '').split('-')
  return TIPOS_TAREA.find(t => t.prefijos.some(p => clave === p || clave.startsWith(p + '-') || pre[0] === p)) || TIPOS_TAREA.find(t => t.id === 'avisos')
}

export async function cargarRepartoTareas() {
  const [{ data }, { data: gente }] = await Promise.all([
    supabase.from('tareas_roles').select('tipo, roles'),
    supabase.from('usuarios').select('rol, activo').in('rol', ['gerencia', 'admin', 'auxiliar']),
  ])
  const guardado = Object.fromEntries((data || []).map(x => [x.tipo, x.roles]))
  const conGente = new Set((gente || []).filter(u => u.activo !== false).map(u => u.rol))
  return Object.fromEntries(TIPOS_TAREA.map(t => {
    const roles = guardado[t.id] || t.roles
    // Si nadie activo tiene los roles asignados, la tarea le llega a Gerencia:
    // un pendiente sin dueño no se ve en ninguna parte.
    return [t.id, conGente.has('gerencia') && !roles.some(r => conGente.has(r)) ? [...roles, 'gerencia'] : roles]
  }))
}

export const rolDeUsuario = (u) => u?.gerencia ? 'gerencia' : u?.rol

// Las tareas que le tocan al usuario según su rol.
export function filtrarTareas(pendientes, usuario, reparto) {
  const rol = rolDeUsuario(usuario)
  if (!reparto || !rol) return pendientes || []
  return (pendientes || []).filter(p => p.propiaId || (reparto[tipoDeTarea(p.clave).id] || []).includes(rol))
}

// Lo que le toca a este usuario en una empresa. Es la única fuente de la
// campanita, las insignias del menú, el Inicio y los avisos dentro de cada
// módulo: si un número sale en uno, sale en todos.
export async function cargarMisTareas(empresaId, usuario) {
  const [items, reparto] = await Promise.all([cargarPendientes([empresaId], { completo: true }), cargarRepartoTareas().catch(() => null)])
  return filtrarTareas(items, usuario, reparto)
}
