import { defineModule } from '../define-module';

export const EmployeesModule = defineModule({
  code: 'employees',
  name: 'Colaboradores',
  description: 'Gestiona perfiles, equipos y disponibilidad de las personas.',
  scope: 'tenant',
  permissions: [
    { code: 'employees:access', type: 'module_access', name: 'Acceder a Colaboradores' },
    { code: 'employees:read', type: 'action', name: 'Ver colaboradores' },
    { code: 'employees:manage', type: 'action', name: 'Administrar colaboradores' },
  ],
});
