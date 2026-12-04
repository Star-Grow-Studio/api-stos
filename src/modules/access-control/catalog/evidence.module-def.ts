import { defineModule } from '../define-module';

export const EvidenceModule = defineModule({
  code: 'evidence',
  name: 'Evidencias',
  description: 'Adjunta fotos y documentos como prueba del avance en campo.',
  scope: 'tenant',
  permissions: [
    { code: 'evidence:access', type: 'module_access', name: 'Acceder a Evidencias' },
    { code: 'evidence:read', type: 'action', name: 'Ver evidencias' },
    { code: 'evidence:upload', type: 'action', name: 'Subir evidencias' },
    { code: 'evidence:review', type: 'action', name: 'Aprobar o revisar evidencias' },
  ],
});
