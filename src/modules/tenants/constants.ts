export type TenantStatus = 'active' | 'suspended' | 'cancelled';

/** 3-63 caracteres, minúsculas, números y guiones; sin guion al inicio ni al final. */
export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export const TENANT_SECTORS = [
  'servicios',
  'retail',
  'logistica',
  'construccion',
  'salud',
  'educacion',
  'tecnologia',
  'otro',
] as const;

export const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'www',
  'platform',
  'login',
  'auth',
  'static',
  'assets',
  'support',
  'soporte',
  'docs',
  'status',
]);

export const STATUS_TRANSITIONS: Record<TenantStatus, readonly TenantStatus[]> = {
  active: ['suspended', 'cancelled'],
  suspended: ['active', 'cancelled'],
  cancelled: ['active'],
};
