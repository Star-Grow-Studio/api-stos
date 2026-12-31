import { PermissionCode } from './catalog';
import { ScopeType } from './define-module';

export interface RoleDef {
  readonly code: string;
  readonly name: string;
  readonly scope: ScopeType;
  readonly description?: string;
  /** '*' = todos los permisos activos de su mismo scope */
  readonly permissions: '*' | readonly PermissionCode[];
}

/**
 * Los de plataforma son roles. Los de tenant son la plantilla de los grupos con los que arranca
 * cada empresa (`default-groups.ts`): cambiarlos aquí no altera los grupos que ya existen.
 */
export const ROLES = [
  // Plataforma
  { code: 'super_admin', name: 'Super administrador', scope: 'platform', permissions: '*' },
  {
    code: 'platform_support',
    name: 'Soporte de plataforma',
    scope: 'platform',
    permissions: ['platform:access', 'tenants:read', 'plans:read'],
  },
  // Tenant
  { code: 'tenant_admin', name: 'Administrador', scope: 'tenant', permissions: '*' },
  {
    code: 'team_lead',
    name: 'Líder de equipo',
    scope: 'tenant',
    description: 'Gestiona usuarios, proyectos y asignaciones operativas',
    permissions: [
      'users:read',
      'users:create',
      'users:update',
      'users:assign-role',
      'projects:access',
      'projects:portfolio',
      'projects:read',
      'projects:read-all',
      'projects:create',
      'projects:update',
      'projects:add-tasks',
      'projects:edit-tasks',
      'projects:manage-team',
      'assignments:access',
      'assignments:read',
      'assignments:read-all',
      'assignments:create',
      'assignments:edit',
      'assignments:reopen',
      'assignments:cancel',
      'assignments:plan',
      'assignments:update',
      'evidence:access',
      'evidence:read',
      'evidence:review',
      'requests:access',
      'requests:read',
      'requests:read-all',
      'requests:manage',
      'requests:assign',
      'requests:convert',
      'requests:configure-portal',
    ],
  },
  {
    code: 'employee',
    name: 'Usuario',
    scope: 'tenant',
    description: 'Ejecuta asignaciones y reporta evidencias en campo',
    permissions: [
      'projects:access',
      'projects:read',
      'assignments:access',
      'assignments:read',
      'assignments:update',
      'evidence:access',
      'evidence:read',
      'evidence:upload',
      'feedback:access',
      'feedback:read',
      'feedback:create',
      'requests:access',
      'requests:read',
    ],
  },
  {
    code: 'owner',
    name: 'Responsable del proyecto',
    scope: 'tenant',
    description: 'Consulta avance de proyectos, informes, evidencias y envía retroalimentación',
    permissions: [
      'projects:access',
      'projects:portfolio',
      'projects:read',
      'evidence:access',
      'evidence:read',
      'reports:access',
      'reports:read',
      'feedback:access',
      'feedback:read',
      'feedback:create',
      'requests:access',
      'requests:read',
    ],
  },
] as const satisfies readonly RoleDef[];
