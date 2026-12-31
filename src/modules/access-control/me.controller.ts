import { Body, Controller, Get, Patch, Put, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AllowPendingPasswordChange, AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { AccessService } from './access.service';
import { groupNamesSql, groupsJsonSql, isAdminSql } from './groups.sql';
import { PreferencesDto, UpdateProfileDto } from './me.dto';
import { mergePreferences, sanitizePreferences, type UserPreferences } from './preferences';

interface ProfileRow {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  mustChangePassword: boolean;
  phone: string | null;
  jobTitle: string | null;
  specialty: string | null;
  location: string | null;
  avatarUrl: string | null;
  createdAt: Date;
}

interface RoleRow {
  code: string;
  name: string;
  tenantId?: string;
  tenantName?: string;
  tenantSlug?: string;
  tenantLogoUrl?: string | null;
  joinedAt?: Date;
  groups?: { id: string; name: string; isAdmin: boolean }[];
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
              must_change_password AS "mustChangePassword", phone, job_title AS "jobTitle",
              specialty, location, avatar_url AS "avatarUrl", created_at AS "createdAt"
         FROM users WHERE id = $1 AND status = 'active'`,
      [user.userId],
    )) as ProfileRow[];
    if (!profile) throw new UnauthorizedException();

    const role = await this.roleInContext(user);

    return {
      ...profile,
      ctx: user.ctx,
      // En una empresa resume los grupos: su código solo distingue al administrador.
      role: role ? { code: role.code, name: role.name } : null,
      groups: role?.groups ?? [],
      tenant:
        role?.tenantId != null
          ? { id: role.tenantId, name: role.tenantName, slug: role.tenantSlug, logoUrl: role.tenantLogoUrl }
          : null,
      joinedAt: role?.joinedAt ?? profile.createdAt,
    };
  }

  /** Cada quien edita sus propios datos; el correo y el rol no se cambian aquí. */
  @AuthOnly()
  @Patch()
  async update(@Body() dto: UpdateProfileDto, @CurrentUser() user: AuthUser) {
    await this.dataSource.query(
      `UPDATE users
          SET first_name = $2, last_name = $3, phone = $4, job_title = $5, specialty = $6, location = $7,
              avatar_url = CASE WHEN $8::text IS NULL THEN avatar_url ELSE nullif($8, '') END,
              updated_at = now()
        WHERE id = $1`,
      [
        user.userId,
        dto.firstName,
        dto.lastName,
        dto.phone || null,
        dto.jobTitle || null,
        dto.specialty || null,
        dto.location || null,
        dto.avatarUrl ?? null,
      ],
    );
    return this.me(user);
  }

  @AuthOnly()
  @Get('preferences')
  async preferences(@CurrentUser() user: AuthUser) {
    const [row] = await this.dataSource.query(`SELECT preferences FROM users WHERE id = $1`, [user.userId]);
    return mergePreferences(row?.preferences);
  }

  @AuthOnly()
  @Put('preferences')
  async savePreferences(@Body() dto: PreferencesDto, @CurrentUser() user: AuthUser) {
    const preferences = sanitizePreferences(dto as unknown as Partial<UserPreferences>);
    await this.dataSource.query(`UPDATE users SET preferences = $2 WHERE id = $1`, [
      user.userId,
      JSON.stringify(preferences),
    ]);
    return preferences;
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
        `SELECT CASE WHEN ${isAdminSql('tu.id')} THEN 'tenant_admin' ELSE 'member' END AS code,
                COALESCE(${groupNamesSql('tu.id')}, 'Sin grupo') AS name, ${groupsJsonSql('tu.id')} AS groups,
                t.id AS "tenantId", t.name AS "tenantName", t.slug AS "tenantSlug",
                ts.logo_url AS "tenantLogoUrl", tu.created_at AS "joinedAt"
           FROM tenant_users tu
           JOIN tenants t ON t.id = tu.tenant_id
           LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id
          WHERE tu.user_id = $1 AND tu.tenant_id = $2`,
        [user.userId, user.tenantId],
      )) as RoleRow[];
      return row ?? null;
    }

    return null;
  }
}
