import {
  ForbiddenException,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { EntityManager, IsNull, Not, Repository } from 'typeorm';
import {
  AuthUser,
  JwtPayload,
  SessionContext,
} from '../../common/auth/auth-user';
import { UsersService } from '../users/users.service';
import { TenantsService } from '../tenants/tenants.service';
import { clientContext } from '../../common/client-context';
import { RefreshTokenEntity } from './entities/refresh-token.entity';
import { TwoFactorService } from './two-factor.service';
import { LoginDto, SelectContextDto } from './dto';

export type ContextOption =
  | { type: 'platform' }
  | { type: 'tenant'; tenantId: string; name: string; slug: string };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash!: string;

  constructor(
    private readonly users: UsersService,
    private readonly tenants: TenantsService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @InjectRepository(RefreshTokenEntity)
    private readonly sessions: Repository<RefreshTokenEntity>,
    private readonly twoFactor: TwoFactorService,
  ) {}

  async onModuleInit() {
    // Para gastar el mismo tiempo cuando el email no existe (evita enumerar usuarios por tiempos)
    this.dummyHash = await argon2.hash('dummy-password');
  }

  async login(dto: LoginDto) {
    const user = await this.users.findByEmail(dto.email);
    const valid = await argon2.verify(
      user?.passwordHash ?? this.dummyHash,
      dto.password,
    );
    if (!user || !valid || user.status !== 'active') {
      throw new UnauthorizedException('Credenciales inválidas');
    }
    if (await this.twoFactor.isEnabled(user.id)) {
      return { twoFactorChallenge: await this.twoFactor.challenge(user.id) };
    }
    return this.openSession(user);
  }

  async loginWithCode(challenge: string, code: string) {
    return this.openSessionForUserId(await this.twoFactor.verify(challenge, code));
  }

  listSessions(user: AuthUser) {
    return this.sessions.query(
      `SELECT id, user_agent AS "userAgent", ip, created_at AS "lastActiveAt", id = $2 AS current
         FROM refresh_tokens
        WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        ORDER BY (id = $2) DESC, created_at DESC LIMIT 50`,
      [user.userId, user.sessionId],
    );
  }

  async revokeOwnSession(user: AuthUser, id: string): Promise<boolean> {
    const result = await this.sessions.update(
      { id, userId: user.userId, revokedAt: IsNull() },
      { revokedAt: new Date(), closedByUser: true },
    );
    return !!result.affected;
  }

  async revokeOtherSessions(user: AuthUser): Promise<void> {
    await this.sessions.update(
      { userId: user.userId, id: Not(user.sessionId), revokedAt: IsNull() },
      { revokedAt: new Date(), closedByUser: true },
    );
  }

  async selectContext(user: AuthUser, dto: SelectContextDto) {
    if (dto.type === 'platform') {
      if (!(await this.users.isPlatformAdmin(user.userId)))
        throw new ForbiddenException();
    } else if (
      !(await this.tenants.hasActiveMembership(user.userId, dto.tenantId!))
    ) {
      throw new ForbiddenException();
    }

    await this.revokeSession(user.sessionId);
    const tenantId = dto.type === 'tenant' ? dto.tenantId! : null;
    return this.issueSession(
      user.userId,
      dto.type,
      tenantId,
      user.mustChangePassword,
    );
  }

  async refresh(rawToken: string) {
    const row = await this.sessions.findOne({
      where: { tokenHash: sha256(rawToken) },
    });
    if (!row || row.expiresAt < new Date()) throw new UnauthorizedException();

    // Cerrada a propósito desde otro dispositivo: se rechaza sin tumbar las demás.
    if (row.closedByUser) throw new UnauthorizedException();

    // Revocación atómica: si dos peticiones usan el mismo token, solo una gana
    const res = await this.sessions.update(
      { id: row.id, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (!res.affected) {
      // Token ya usado: posible robo. Se cierran todas las sesiones del usuario.
      await this.sessions.update(
        { userId: row.userId, revokedAt: IsNull() },
        { revokedAt: new Date() },
      );
      throw new UnauthorizedException();
    }

    // Revalidar que el usuario y su contexto siguen vigentes
    const user = await this.users.findById(row.userId);
    if (!user || user.status !== 'active') throw new UnauthorizedException();
    if (
      row.context === 'platform' &&
      !(await this.users.isPlatformAdmin(user.id))
    ) {
      throw new UnauthorizedException();
    }
    if (
      row.context === 'tenant' &&
      !(await this.tenants.hasActiveMembership(user.id, row.tenantId!))
    ) {
      throw new UnauthorizedException();
    }

    return this.issueSession(
      user.id,
      row.context,
      row.tenantId,
      user.mustChangePassword,
    );
  }

  async logout(sessionId: string) {
    await this.revokeSession(sessionId);
  }

  // ---------- internos ----------

  private revokeSession(id: string) {
    return this.sessions.update(
      { id, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  /** Cierra todas las sesiones del usuario (cambio o reseteo de contraseña). */
  async revokeAllSessions(userId: string, tx?: EntityManager) {
    const repo = tx ? tx.getRepository(RefreshTokenEntity) : this.sessions;
    await repo.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  async issueSession(
    userId: string,
    context: SessionContext,
    tenantId: string | null,
    mustChangePassword: boolean,
  ) {
    const raw = randomBytes(48).toString('base64url');
    const days = this.config.getOrThrow<number>('REFRESH_TTL_DAYS');

    const session = await this.sessions.save(
      this.sessions.create({
        userId,
        tenantId,
        context,
        tokenHash: sha256(raw),
        expiresAt: new Date(Date.now() + days * 86_400_000),
        userAgent: clientContext.getStore()?.userAgent?.slice(0, 300) ?? null,
        ip: clientContext.getStore()?.ip?.slice(0, 64) ?? null,
      }),
    );

    const payload: JwtPayload = {
      sub: userId,
      ctx: context,
      tid: tenantId ?? undefined,
      sid: session.id,
      mcp: mustChangePassword || undefined,
    };
    return {
      accessToken: await this.jwt.signAsync(payload),
      refreshToken: raw,
    };
  }

  /** Abre sesión: un solo contexto se selecciona solo; con varios queda en 'none'. */
  async openSession(user: { id: string; mustChangePassword: boolean }) {
    const contexts = await this.listContexts(user.id);
    if (!contexts.length)
      throw new ForbiddenException('El usuario no tiene accesos activos');

    const mcp = user.mustChangePassword;
    const active = contexts.length === 1 ? contexts[0] : null;
    const tokens = active
      ? await this.issueSession(
          user.id,
          active.type,
          active.type === 'tenant' ? active.tenantId : null,
          mcp,
        )
      : await this.issueSession(user.id, 'none', null, mcp);
    return { ...tokens, mustChangePassword: mcp, contexts, active };
  }

  async openSessionForUserId(userId: string) {
    const user = await this.users.findById(userId);
    if (!user || user.status !== 'active') throw new UnauthorizedException();
    return this.openSession(user);
  }
  
  async listContexts(userId: string): Promise<ContextOption[]> {
    const [isAdmin, memberships] = await Promise.all([
      this.users.isPlatformAdmin(userId),
      this.tenants.listActiveMemberships(userId),
    ]);
    return [
      ...(isAdmin ? [{ type: 'platform' } as const] : []),
      ...memberships.map((m) => ({ type: 'tenant', ...m }) as const),
    ];
  }
}
