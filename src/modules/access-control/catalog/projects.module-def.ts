import { defineModule } from '../define-module';

export const ProjectsModule = defineModule({
  code: 'projects',
  name: 'Proyectos',
  description: 'Planifica proyectos, áreas de trabajo y fechas de entrega.',
  scope: 'tenant',
  permissions: [
    { code: 'projects:access', type: 'module_access', name: 'Acceder a Proyectos' },
    { code: 'projects:portfolio', type: 'action', name: 'Abrir la pantalla Proyectos' },
    // Lo necesita también quien solo llega al proyecto desde una asignación o una novedad.
    { code: 'projects:read', type: 'action', name: 'Consultar los datos de un proyecto' },
    // Sin este permiso solo se ven los proyectos asignados (responsable y colaborador).
    { code: 'projects:read-all', type: 'action', name: 'Ver todos los proyectos' },
    { code: 'projects:create', type: 'action', name: 'Crear proyectos' },
    { code: 'projects:update', type: 'action', name: 'Editar proyectos' },
    { code: 'projects:archive', type: 'action', name: 'Archivar proyectos' },
  ],
});
