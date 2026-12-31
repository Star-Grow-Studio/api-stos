import { AnalyticsModule } from './analytics.module-def';
import { AssignmentsModule } from './assignments.module-def';
import { EmployeesModule } from './employees.module-def';
import { EvidenceModule } from './evidence.module-def';
import { FeedbackModule } from './feedback.module-def';
import { PlatformModule } from './platform.module-def';
import { ProjectsModule } from './projects.module-def';
import { ReportsModule } from './reports.module-def';
import { RequestsModule } from './requests.module-def';
import { SettingsModule } from './settings.module-def';
import { UsersModule } from './users.module-def';
import { AnyModuleDef } from '../define-module';

/** En este orden se muestran las pantallas al configurar un grupo. */
export const CATALOG = [
  PlatformModule,
  ProjectsModule,
  AssignmentsModule,
  EvidenceModule,
  RequestsModule,
  ReportsModule,
  EmployeesModule,
  UsersModule,
  SettingsModule,
  FeedbackModule,
  AnalyticsModule,
] as const;

// Unión de todos los códigos de permiso, derivada del catálogo
export type PermissionCode = (typeof CATALOG)[number]['permissions'][number]['code'];
// Unión de todos los códigos de módulo
export type ModuleCode = (typeof CATALOG)[number]['code'];

/** Módulos que pueden incluirse en un plan: de tenant y con permiso :access. */
export const PLAN_ASSIGNABLE_MODULE_CODES: readonly string[] = (CATALOG as readonly AnyModuleDef[])
  .filter((m) => m.scope === 'tenant' && m.permissions.some((p) => p.type === 'module_access'))
  .map((m) => m.code);
