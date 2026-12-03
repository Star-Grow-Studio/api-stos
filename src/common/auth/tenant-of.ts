import { ForbiddenException } from '@nestjs/common';
import { AuthUser } from './auth-user';

export function tenantOf(u: AuthUser): string {
  if (u.ctx !== 'tenant' || !u.tenantId) throw new ForbiddenException('Requiere contexto de tenant');
  return u.tenantId;
}