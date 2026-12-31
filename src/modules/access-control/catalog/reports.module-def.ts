import { defineModule } from '../define-module';

export const ReportsModule = defineModule({
  code: 'reports',
  name: 'Informes',
  description: 'Tableros de avance y exportación para tus clientes.',
  scope: 'tenant',
  permissions: [
    { code: 'reports:access', type: 'module_access', name: 'Acceder a Informes' },
    { code: 'reports:read', type: 'action', name: 'Ver informes' },
    { code: 'reports:export', type: 'action', name: 'Generar informes' },
    { code: 'reports:delete', type: 'action', name: 'Eliminar informes' },
  ],
});
