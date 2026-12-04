import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AllowPendingPasswordChange, AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { AccessService } from './access.service';

interface ProfileRow {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  mustChangePassword: boolean;
}

interface RoleRow {
  code: string;
  name: string;
  tenantId?: string;
  tenantName?: string;
  tenantSlug?: string;
}

@Controller('me')
export class MeController {
  constructor(
    private readonly access: AccessService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Perfil del usuario autenticado y su rol en el contexto activo.
   * Se permite con cambio de contraseña pendiente para que el cliente pueda
   * mostrar quién es el usuario en la pantalla de cambio obligatorio.
   */
  @AuthOnly()
  @AllowPendingPasswordChange()
  @Get()
  async me(@CurrentUser() user: AuthUser) {
    const [profile] = (await this.dataSource.query(
      `SELECT id, email, first_name AS "firstName", last_name AS "lastName",
              must_change_password AS "mustChangePassword"
         FROM users WHERE id = $1 AND status = 'active'`,
      [user.userId],
    )) as ProfileRow[];
    if (!profile) throw new UnauthorizedException();

    const role = await this.roleInContext(user);

    return {
      ...profile,
      ctx: user.ctx,
      role: role ? { code: role.code, name: role.name } : null,
      tenant:
        role?.tenantId != null
          ? { id: role.tenantId, name: role.tenantName, slug: role.tenantSlug }
          : null,
    };
  }

  @AuthOnly()
  @Get('access')
  async myAccess(@CurrentUser() user: AuthUser) {
    const a = await this.access.getAccess(user);
    return {
      ctx: user.ctx,
      tenantId: user.tenantId,
      permissions: a?.permissions ?? [],
      modules: a?.modules ?? [],
    };
  }

  private async roleInContext(user: AuthUser): Promise<RoleRow | null> {
    if (user.ctx === 'platform') {
      const [row] = (await this.dataSource.query(
        `SELECT r.code, r.name
           FROM platform_admins pa JOIN roles r ON r.id = pa.role_id
          WHERE pa.user_id = $1`,
        [user.userId],
      )) as RoleRow[];
      return row ?? null;
    }

    if (user.ctx === 'tenant' && user.tenantId) {
      const [row] = (await this.dataSource.query(
        `SELECT r.code, r.name, t.id AS "tenantId", t.name AS "tenantName", t.slug AS "tenantSlug"
           FROM tenant_users tu
           JOIN roles r   ON r.id = tu.role_id
           JOIN tenants t ON t.id = tu.tenant_id
          WHERE tu.user_id = $1 AND tu.tenant_id = $2`,
        [user.userId, user.tenantId],
      )) as RoleRow[];
      return row ?? null;
    }

    return null;
  }
}
