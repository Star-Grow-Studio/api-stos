import { defineModule } from '../define-module';

export const RequestsModule = defineModule({
  code: 'requests',
  name: 'Novedades y solicitudes',
  description: 'Canal interno y portal público para recibir y convertir solicitudes.',
  scope: 'tenant',
  permissions: [
    { code: 'requests:access', type: 'module_access', name: 'Acceder a Novedades' },
    { code: 'requests:read', type: 'action', name: 'Ver solicitudes' },
    { code: 'requests:manage', type: 'action', name: 'Gestionar solicitudes' },
    { code: 'requests:convert', type: 'action', name: 'Convertir solicitud en asignación' },
  ],
});
