import { defineModule } from '../define-module';

export const SettingsModule = defineModule({
  code: 'settings',
  name: 'Configuración',
  scope: 'tenant',            // núcleo
  permissions: [
    { code: 'settings:read',   type: 'action', name: 'Ver la configuración de la empresa' },
    { code: 'settings:update', type: 'action', name: 'Editar la configuración de la empresa' },
  ],
});