import { defineModule } from '../define-module';

export const UsersModule = defineModule({
  code: 'users',
  name: 'Acceso y grupos',
  scope: 'tenant',            // núcleo: sin permiso :access
  permissions: [
    { code: 'users:read',        type: 'action', name: 'Ver usuarios e invitaciones' },
    { code: 'users:create',      type: 'action', name: 'Invitar usuarios' },
    { code: 'users:update',      type: 'action', name: 'Desactivar y reactivar usuarios' },
    { code: 'users:assign-role', type: 'action', name: 'Agregar o quitar personas de grupos' },
    // Solo un administrador puede dárselo a un grupo.
    { code: 'users:manage-groups', type: 'action', name: 'Crear y configurar grupos' },
  ],
});