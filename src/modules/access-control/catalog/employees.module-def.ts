import { defineModule } from '../define-module';

export const EmployeesModule = defineModule({
  code: 'employees',
  name: 'Usuarios y permisos',
  description: 'Gestiona perfiles, equipos y disponibilidad de las personas.',
  scope: 'tenant',
  permissions: [
    { code: 'employees:access', type: 'module_access', name: 'Acceder a Usuarios y permisos' },
    { code: 'employees:read', type: 'action', name: 'Ver datos de contacto y carga de trabajo' },
    { code: 'employees:manage', type: 'action', name: 'Editar cargo, teléfono y proyectos' },
  ],
});
