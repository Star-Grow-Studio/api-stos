import { defineModule } from '../define-module';

export const AnalyticsModule = defineModule({
  code: 'analytics',
  name: 'Analítica',
  description: 'Indicadores avanzados de productividad y tendencias.',
  scope: 'tenant',
  permissions: [
    { code: 'analytics:access', type: 'module_access', name: 'Acceder a Analítica' },
    { code: 'analytics:read', type: 'action', name: 'Ver métricas de analítica' },
  ],
});
