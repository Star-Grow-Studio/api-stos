import { defineModule } from '../define-module';

export const FeedbackModule = defineModule({
  code: 'feedback',
  name: 'Retroalimentación',
  description: 'Cierra el ciclo con comentarios sobre el trabajo entregado.',
  scope: 'tenant',
  permissions: [
    { code: 'feedback:access', type: 'module_access', name: 'Acceder a Retroalimentación' },
    { code: 'feedback:read', type: 'action', name: 'Ver retroalimentación' },
    { code: 'feedback:create', type: 'action', name: 'Publicar retroalimentación' },
  ],
});
