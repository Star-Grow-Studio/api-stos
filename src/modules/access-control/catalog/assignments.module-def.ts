import { defineModule } from '../define-module';

export const AssignmentsModule = defineModule({
  code: 'assignments',
  name: 'Asignaciones',
  description: 'Distribuye el trabajo por usuario con prioridades claras.',
  scope: 'tenant',
  permissions: [
    { code: 'assignments:access', type: 'module_access', name: 'Acceder a Asignaciones' },
    { code: 'assignments:read', type: 'action', name: 'Ver asignaciones' },
    // Sin este permiso solo se ven las propias.
    { code: 'assignments:read-all', type: 'action', name: 'Ver las asignaciones de todo el equipo' },
    { code: 'assignments:create', type: 'action', name: 'Crear asignaciones' },
    { code: 'assignments:update', type: 'action', name: 'Actualizar asignaciones' },
  ],
});
