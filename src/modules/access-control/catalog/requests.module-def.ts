import { defineModule } from '../define-module';

export const RequestsModule = defineModule({
  code: 'requests',
  name: 'Novedades y solicitudes',
  description: 'Canal interno y portal público para recibir y convertir solicitudes.',
  scope: 'tenant',
  permissions: [
    { code: 'requests:access', type: 'module_access', name: 'Acceder a Novedades' },
    { code: 'requests:read', type: 'action', name: 'Ver solicitudes' },
    // Sin este permiso ni el de gestionar solo se ven las que tiene a cargo.
    { code: 'requests:read-all', type: 'action', name: 'Ver las solicitudes de todo el equipo' },
    { code: 'requests:manage', type: 'action', name: 'Cambiar el estado, responder y dejar notas' },
    { code: 'requests:assign', type: 'action', name: 'Asignar un responsable' },
    { code: 'requests:convert', type: 'action', name: 'Convertir solicitud en asignación' },
    { code: 'requests:configure-portal', type: 'action', name: 'Configurar el portal público' },
  ],
});
