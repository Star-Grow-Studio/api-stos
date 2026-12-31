import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus,
  Injectable, Logger, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { isUniqueViolation } from '../../common/db-utils';
import { assertPasswordPolicy, checkPasswordPolicy } from '../../common/security/password-policy';
import { AccessService } from '../access-control/access.service';
import { invitationGroupNamesSql } from '../access-control/groups.sql';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { InviteUserDto } from './dto';
import { Db, MembershipPolicyService } from './membership-policy.service';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const GROUP_IDS_OF = (invitation: string) =>
  `ARRAY(SELECT ig.group_id FROM invitation_groups ig WHERE ig.invitation_id = ${invitation})`;
const GROUP_IDS = GROUP_IDS_OF('invitations.id');
const invalid = () =>
  new BadRequestException({ message: 'Invitación inválida o vencida', code: 'INVALID_INVITATION' });

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Las más recientes; la pantalla avisa si hay más. */
const TRACKING_LIMIT = 500;

/** Proyecto al que se incorporará la persona cuando acepte, y su cargo en el equipo. */
export interface InvitationProject { id: string; role: string }

interface PendingInvitation {
  id: string; tenantId: string; email: string; groupIds: string[];
  tenantName: string; groupNames: string; userExists: boolean; expiresAt: Date;
}

/** Nombre sin mayúsculas, tildes ni espacios de más, para reconocer a la misma persona. */
const sameName = (sql: string) =>
  `translate(regexp_replace(lower(trim(${sql})), '\\s+', ' ', 'g'), 'áéíóúü', 'aeiouu')`;

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);
  private readonly ttlDays: number;
  private readonly appUrl: string;
  private readonly apiUrl: string | null;

  constructor(
    private readonly dataSource: DataSource,
    private readonly policy: MembershipPolicyService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    config: ConfigService,
  ) {
    this.ttlDays = config.getOrThrow<number>('INVITATION_TTL_DAYS');
    this.appUrl = config.getOrThrow<string>('APP_URL').replace(/\/+$/, '');
    // Render publica la suya en RENDER_EXTERNAL_URL.
    const apiUrl =
      config.get<string>('API_URL') ||
      config.get<string>('RENDER_EXTERNAL_URL') ||
      (config.get('NODE_ENV') === 'production' ? null : `http://localhost:${config.get('PORT')}`);
    this.apiUrl = apiUrl?.replace(/\/+$/, '').replace(/\/api$/, '') ?? null;
  }

  // ---------- núcleo (lo usan también el alta de tenants y el panel de plataforma) ----------

  async create(
    tx: EntityManager,
    input: { tenantId: string; email: string; groupIds: string[]; invitedBy: string; replacePending?: boolean },
  ) {
    const email = input.email.trim();
    await this.policy.lockActiveTenant(tx, input.tenantId);

    const [member] = await tx.query(
      `SELECT tu.status FROM tenant_users tu JOIN users u ON u.id = tu.user_id
        WHERE tu.tenant_id = $1 AND u.email = $2`,
      [input.tenantId, email],
    );
    if (member) {
      throw new ConflictException({
        message: member.status === 'active'
          ? 'Ese usuario ya pertenece al tenant'
          : 'Ese usuario ya pertenece al tenant pero está inactivo: reactívalo',
        code: 'ALREADY_MEMBER',
      });
    }

    // Las vencidas dejan libre el cupo único; con replacePending también se reemplaza la vigente
    await tx.query(
      `UPDATE invitations SET revoked_at = now()
        WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL
          AND ($3::boolean OR expires_at <= now())`,
      [input.tenantId, email, input.replacePending === true],
    );
    const [pending] = await tx.query(
      `SELECT id FROM invitations
        WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [input.tenantId, email],
    );
    if (pending) {
      throw new ConflictException({
        message: 'Ya hay una invitación pendiente para ese correo',
        code: 'INVITATION_PENDING',
        invitationId: pending.id,
      });
    }

    await this.policy.assertSeatAvailable(tx, input.tenantId, true);

    const token = randomBytes(32).toString('base64url'); // 43 caracteres, 256 bits
    const [row] = await tx.query(
      `INSERT INTO invitations (tenant_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day' * $5::int)
       RETURNING id, expires_at AS "expiresAt"`,
      [input.tenantId, email, sha256(token), input.invitedBy, this.ttlDays],
    );
    await tx.query(
      `INSERT INTO invitation_groups (invitation_id, group_id)
       SELECT $1, id FROM permission_groups WHERE tenant_id = $2 AND id = ANY($3::uuid[])`,
      [row.id, input.tenantId, input.groupIds],
    );
    // La que se acaba de reemplazar podía traer proyectos: pasan a la nueva. now() es el de esta transacción.
    await tx.query(
      `INSERT INTO project_invitations (invitation_id, project_id, role, from_project)
       SELECT DISTINCT ON (pi.project_id) $1::uuid, pi.project_id, pi.role, false
         FROM project_invitations pi JOIN invitations i ON i.id = pi.invitation_id
        WHERE i.tenant_id = $2 AND i.email = $3 AND i.accepted_at IS NULL AND i.revoked_at = now()`,
      [row.id, input.tenantId, email],
    );
    return { id: row.id as string, token, expiresAt: row.expiresAt as Date, email };
  }

  /** Envía el correo y anota el resultado. Nunca lanza: si falla, la invitación existe y se puede reenviar. */
  async deliver(invitationId: string, token: string): Promise<boolean> {
    const sent = await this.sendMail(invitationId, token);
    await this.dataSource
      .query(`INSERT INTO invitation_events (invitation_id, type) VALUES ($1, $2)`, [invitationId, sent ? 'sent' : 'failed'])
      .catch((e) => this.logger.warn(`No se anotó el envío de ${invitationId}: ${e instanceof Error ? e.message : e}`));
    return sent;
  }

  private async sendMail(invitationId: string, token: string): Promise<boolean> {
    try {
      const [d] = await this.dataSource.query(
        `SELECT i.email, i.track_id AS "trackId", t.name AS "tenantName", ${invitationGroupNamesSql('i.id')} AS "groupNames",
                COALESCE(NULLIF(trim(u.first_name || ' ' || u.last_name), ''), 'Un administrador') AS "inviterName"
           FROM invitations i
           JOIN tenants t ON t.id = i.tenant_id
           LEFT JOIN users u ON u.id = i.invited_by
          WHERE i.id = $1`,
        [invitationId],
      );
      if (!d) return false;
      return await this.mail.sendInvitation(d.email, {
        tenantName: d.tenantName, inviterName: d.inviterName, groupNames: d.groupNames ?? 'Sin grupo',
        link: `${this.appUrl}/accept-invitation#token=${token}`, // el token va en el fragmento
        ttlDays: this.ttlDays,
        openPixelUrl: this.apiUrl ? `${this.apiUrl}/api/auth/invitations/open/${d.trackId}.gif` : undefined,
      });
    } catch (e) {
      this.logger.error(`No se pudo enviar la invitación ${invitationId}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  // ---------- panel del tenant ----------

  async invite(
    tenantId: string, dto: InviteUserDto, actor: AuthUser, ip: string | null, project?: InvitationProject,
  ) {
    const inv = await this.dataSource.transaction(async (tx) => {
      // El proyecto se bloquea antes que el tenant, como en la aceptación: así no se cruzan.
      if (project) await this.lockProject(tx, tenantId, project.id);
      const { ids: groupIds, names } = await this.policy.resolveGroups(tx, tenantId, dto.groupIds);
      this.policy.assertCanAssign(await this.policy.requireActor(tx, tenantId, actor.userId), groupIds);

      const created = await this.create(tx, { tenantId, email: dto.email, groupIds, invitedBy: actor.userId });
      if (project) await this.linkProject(tx, created.id, project, true);
      await this.audit.log({
        action: 'invitation.created', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: created.id, ip,
        metadata: { email: created.email, groups: names, ...(project && { projectId: project.id }) },
      }, tx);
      return created;
    });

    const emailSent = await this.deliver(inv.id, inv.token);
    return { id: inv.id, email: inv.email, expiresAt: inv.expiresAt, emailSent };
  }

  /**
   * Suma el proyecto a la invitación vigente de ese correo, sin enviar otra.
   * Devuelve `false` si no hay ninguna.
   */
  addProjectToPending(tenantId: string, email: string, project: InvitationProject): Promise<boolean> {
    return this.dataSource.transaction(async (tx) => {
      await this.lockProject(tx, tenantId, project.id);
      const [pending] = await tx.query(
        `SELECT id FROM invitations
          WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          FOR UPDATE`,
        [tenantId, email],
      );
      if (!pending) return false;
      await this.linkProject(tx, pending.id, project, false);
      return true;
    });
  }

  list(tenantId: string) {
    return this.dataSource.query(
      `SELECT i.id, i.email, i.created_at AS "createdAt", i.expires_at AS "expiresAt",
              (i.expires_at <= now()) AS expired, i.last_sent_at AS "lastSentAt",
              COALESCE(${invitationGroupNamesSql('i.id')}, 'Sin grupo') AS "groupNames",
              COALESCE(NULLIF(trim(u.first_name || ' ' || u.last_name), ''), u.email) AS "invitedBy"
         FROM invitations i
         LEFT JOIN users u ON u.id = i.invited_by
        WHERE i.tenant_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
        ORDER BY i.created_at DESC
        LIMIT 200`,
      [tenantId],
    );
  }

  /** Todas, con lo que se sabe de cada una: envío, apertura, visita al enlace y aceptación. */
  async tracking(tenantId: string, viewer: AuthUser) {
    const emailAvailable = await this.mail.available();
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM invitations WHERE tenant_id = $1`, [tenantId],
    );
    const items = await this.dataSource.query(
      `SELECT i.id, i.email, i.created_at AS "createdAt", i.expires_at AS "expiresAt",
              i.last_sent_at AS "lastSentAt", i.accepted_at AS "acceptedAt", i.revoked_at AS "revokedAt",
              ${invitationGroupNamesSql('i.id')} AS "groupNames",
              COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), u.email) AS "invitedBy",
              NULLIF(trim(concat(a.first_name, ' ', a.last_name)), '') AS "acceptedBy",
              e.sends, e.link_at AS "linkAt", e.opened AS "openedAt", e.visited AS "visitedAt",
              (i.accepted_at IS NULL AND i.revoked_at IS NULL
                AND (NOT $3::boolean OR e.last_delivery IN ('failed', 'link'))) AS "canCopyLink",
              CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted'
                   WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                   WHEN i.expires_at <= now() THEN 'expired'
                   WHEN e.visited IS NOT NULL THEN 'visited'
                   WHEN e.opened IS NOT NULL THEN 'opened'
                   WHEN e.last_delivery IN ('failed', 'link') THEN e.last_delivery
                   ELSE 'sent' END AS status,
              COALESCE((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'position', pi.role) ORDER BY p.name)
                          FROM project_invitations pi JOIN projects p ON p.id = pi.project_id
                         WHERE pi.invitation_id = i.id AND ($2::uuid[] IS NULL OR p.id = ANY($2))), '[]') AS projects
         FROM invitations i
         LEFT JOIN users u ON u.id = i.invited_by
         LEFT JOIN users a ON a.id = i.accepted_by
         LEFT JOIN LATERAL (
           SELECT count(*) FILTER (WHERE type = 'sent')::int AS sends,
                  max(created_at) FILTER (WHERE type = 'link') AS link_at,
                  min(created_at) FILTER (WHERE type = 'opened') AS opened,
                  min(created_at) FILTER (WHERE type = 'visited') AS visited,
                  (array_agg(type ORDER BY created_at DESC) FILTER (WHERE type IN ('sent', 'failed', 'link')))[1] AS last_delivery
             FROM invitation_events WHERE invitation_id = i.id
         ) e ON true
        WHERE i.tenant_id = $1
        ORDER BY i.created_at DESC
        LIMIT ${TRACKING_LIMIT}`,
      [tenantId, await this.access.visibleProjects(viewer), emailAvailable],
    );
    return { items, total, emailAvailable };
  }

  async recordOpened(trackId: string): Promise<void> {
    if (UUID.test(trackId)) await this.recordOnce('opened', 'i.track_id = $1', trackId);
  }

  /** Una vez por envío y solo mientras está pendiente: recargar no suma. */
  private async recordOnce(type: 'opened' | 'visited', match: 'i.track_id = $1' | 'i.id = $1', value: string) {
    await this.dataSource.query(
      `INSERT INTO invitation_events (invitation_id, type)
       SELECT i.id, $2::varchar FROM invitations i
        WHERE ${match} AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM invitation_events e
                           WHERE e.invitation_id = i.id AND e.type = $2::varchar AND e.created_at >= i.last_sent_at)`,
      [value, type],
    );
  }

  async resend(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    const out = await this.dataSource.transaction(async (tx) => {
      const member = await this.policy.requireActor(tx, tenantId, actor.userId);
      await this.policy.lockActiveTenant(tx, tenantId);

      const [inv] = await tx.query(
        `SELECT ${GROUP_IDS} AS "groupIds", (expires_at <= now()) AS expired,
                (last_sent_at > now() - interval '60 seconds') AS cooling
           FROM invitations
          WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [id, tenantId],
      );
      if (!inv) throw new NotFoundException('Invitación no encontrada');
      this.policy.assertCanAssign(member, inv.groupIds);
      if (inv.cooling) {
        throw new HttpException(
          { message: 'Espera un minuto antes de reenviar', code: 'RESEND_COOLDOWN' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const renewed = await this.renew(tx, tenantId, id, inv.expired, true);
      await this.audit.log({
        action: 'invitation.resent', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: id, ip,
      }, tx);
      return renewed;
    });

    const emailSent = await this.deliver(id, out.token);
    return { id, expiresAt: out.expiresAt, emailSent };
  }

  /**
   * Enlace para entregarlo a mano mientras no hay correo, o si el de esta invitación no salió. En la base
   * solo hay un resumen del token, así que se genera otro y el anterior deja de servir. Quien lo tenga
   * entra con los permisos de la invitación: lo obtiene solo quien puede invitar a esos grupos.
   */
  async createLink(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    const emailAvailable = await this.mail.available();
    return this.dataSource.transaction(async (tx) => {
      const member = await this.policy.requireActor(tx, tenantId, actor.userId);
      await this.policy.lockActiveTenant(tx, tenantId);
      const [inv] = await tx.query(
        `SELECT ${GROUP_IDS} AS "groupIds", (expires_at <= now()) AS expired,
                (SELECT e.type FROM invitation_events e
                  WHERE e.invitation_id = invitations.id AND e.type IN ('sent', 'failed', 'link')
                  ORDER BY e.created_at DESC LIMIT 1) AS "lastDelivery"
           FROM invitations
          WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [id, tenantId],
      );
      if (!inv) throw new NotFoundException('Invitación no encontrada');
      this.policy.assertCanAssign(member, inv.groupIds);
      if (emailAvailable && inv.lastDelivery === 'sent') {
        throw new ConflictException({ message: 'Esta invitación ya llega por correo: usa Reenviar', code: 'EMAIL_AVAILABLE' });
      }

      const { token, expiresAt } = await this.renew(tx, tenantId, id, inv.expired, false);
      await tx.query(`INSERT INTO invitation_events (invitation_id, type) VALUES ($1, 'link')`, [id]);
      await this.audit.log({
        action: 'invitation.link_created', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: id, ip,
      }, tx);
      // La web arma la dirección con la suya: así nunca apunta a otro sitio.
      return { path: `/accept-invitation#token=${token}`, expiresAt };
    });
  }

  /** Token y vencimiento nuevos; el enlace anterior deja de servir. */
  private async renew(tx: EntityManager, tenantId: string, id: string, expired: boolean, byMail: boolean) {
    if (expired) await this.policy.assertSeatAvailable(tx, tenantId, true); // las vencidas no ocupaban cupo
    const token = randomBytes(32).toString('base64url');
    // En UPDATE ... RETURNING el driver devuelve `[filas, cantidad]`.
    const [[row]]: [{ expiresAt: Date }[], number] = await tx.query(
      `UPDATE invitations
          SET token_hash = $2, expires_at = now() + interval '1 day' * $3::int,
              last_sent_at = CASE WHEN $4::boolean THEN now() ELSE last_sent_at END
        WHERE id = $1 RETURNING expires_at AS "expiresAt"`,
      [id, sha256(token), this.ttlDays, byMail],
    );
    return { token, expiresAt: row.expiresAt };
  }

  /** Vuelve a invitar a quien se le anuló: crea otra con los mismos grupos y los mismos proyectos. */
  async inviteAgain(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    const inv = await this.dataSource.transaction(async (tx) => {
      const member = await this.policy.requireActor(tx, tenantId, actor.userId);
      const [old] = await tx.query(
        `SELECT email, ${GROUP_IDS} AS "groupIds" FROM invitations
          WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NOT NULL`,
        [id, tenantId],
      );
      if (!old) throw new NotFoundException('Invitación no encontrada');
      // Si sus grupos ya no existen, entra por el grupo por defecto.
      const groupIds = old.groupIds.length ? old.groupIds : (await this.policy.resolveGroups(tx, tenantId)).ids;
      this.policy.assertCanAssign(member, groupIds);

      const created = await this.create(tx, { tenantId, email: old.email, groupIds, invitedBy: actor.userId });
      await tx.query(
        `INSERT INTO project_invitations (invitation_id, project_id, role, from_project)
         SELECT $1::uuid, pi.project_id, pi.role, pi.from_project
           FROM project_invitations pi JOIN projects p ON p.id = pi.project_id
          WHERE pi.invitation_id = $2 AND p.archived_at IS NULL
         ON CONFLICT DO NOTHING`,
        [created.id, id],
      );
      await this.audit.log({
        action: 'invitation.created', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: created.id, ip, metadata: { email: created.email, again: id },
      }, tx);
      return created;
    });

    const emailSent = await this.deliver(inv.id, inv.token);
    return { id: inv.id, expiresAt: inv.expiresAt, emailSent };
  }

  async revoke(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      const member = await this.policy.requireActor(tx, tenantId, actor.userId);
      const [inv] = await tx.query(
        `SELECT ${GROUP_IDS} AS "groupIds" FROM invitations
          WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [id, tenantId],
      );
      if (!inv) throw new NotFoundException('Invitación no encontrada');
      this.policy.assertCanAssign(member, inv.groupIds);

      await tx.query(`UPDATE invitations SET revoked_at = now() WHERE id = $1`, [id]);
      await this.audit.log({
        action: 'invitation.revoked', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: id, ip,
      }, tx);
    });
  }

  // ---------- panel de plataforma ----------

  /** Invita (o reemplaza la invitación vigente) de un administrador para un tenant. */
  async inviteTenantAdmin(tenantId: string, email: string, actor: AuthUser, ip: string | null) {
    const inv = await this.dataSource.transaction(async (tx) => {
      const group = await this.policy.adminGroup(tx, tenantId);
      const created = await this.create(tx, {
        tenantId, email, groupIds: [group.id], invitedBy: actor.userId, replacePending: true,
      });
      await this.audit.log({
        action: 'invitation.created', actorId: actor.userId, tenantId,
        entityType: 'invitation', entityId: created.id, ip,
        metadata: { email: created.email, groups: [group.name], viaPlatform: true },
      }, tx);
      return created;
    });

    const emailSent = await this.deliver(inv.id, inv.token);
    return { id: inv.id, email: inv.email, expiresAt: inv.expiresAt, emailSent };
  }

  // ---------- aceptación (los llama el módulo auth) ----------

  async preview(token: string) {
    const inv = await this.findPending(this.dataSource, token);
    if (!inv) throw invalid();
    await this.recordOnce('visited', 'i.id = $1', inv.id);
    return {
      email: inv.email, tenantName: inv.tenantName, groupNames: inv.groupNames,
      userExists: inv.userExists, expiresAt: inv.expiresAt,
    };
  }

  /** Correo sin cuenta: crea el usuario y lo une al tenant. */
  async acceptNew(p: { token: string; password: string; firstName: string; lastName: string }, ip: string | null) {
    const pre = await this.findPending(this.dataSource, p.token);
    if (!pre) throw invalid();
    if (pre.userExists) throw this.accountExists();

    // Validaciones baratas y hash fuera de la transacción: no mantiene bloqueos mientras calcula
    assertPasswordPolicy(checkPasswordPolicy(p.password, pre.email));
    const hash = await argon2.hash(p.password);

    try {
      return await this.dataSource.transaction(async (tx) => {
        await this.lockInvitedProjects(tx, pre.id);
        await this.policy.lockActiveTenant(tx, pre.tenantId);
        const inv = await this.findPending(tx, p.token, true);
        if (!inv) throw invalid();
        await this.policy.assertSeatAvailable(tx, inv.tenantId, false);

        const [u] = await tx.query(
          `INSERT INTO users (email, password_hash, first_name, last_name)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [inv.email, hash, p.firstName.trim(), p.lastName.trim()],
        );
        await this.addMember(tx, inv, u.id, ip);
        return { userId: u.id as string };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'email')) throw this.accountExists();
      throw e;
    }
  }

  /** Correo con cuenta: el usuario ya autenticado reclama la invitación. */
  async claim(actor: AuthUser, token: string, ip: string | null) {
    const pre = await this.findPending(this.dataSource, token);
    if (!pre) throw invalid();

    const [user] = await this.dataSource.query(`SELECT email, status FROM users WHERE id = $1`, [actor.userId]);
    if (!user || user.status !== 'active') throw new UnauthorizedException();
    if (String(user.email).toLowerCase() !== pre.email.toLowerCase()) {
      throw new ForbiddenException({ message: 'Esta invitación es para otra cuenta', code: 'INVITATION_EMAIL_MISMATCH' });
    }

    return this.dataSource.transaction(async (tx) => {
      await this.lockInvitedProjects(tx, pre.id);
      await this.policy.lockActiveTenant(tx, pre.tenantId);
      const inv = await this.findPending(tx, token, true);
      if (!inv) throw invalid();

      const [exists] = await tx.query(
        `SELECT 1 FROM tenant_users WHERE tenant_id = $1 AND user_id = $2`, [inv.tenantId, actor.userId],
      );
      if (exists) throw new ConflictException({ message: 'Ya perteneces a este tenant', code: 'ALREADY_MEMBER' });

      await this.policy.assertSeatAvailable(tx, inv.tenantId, false);
      await this.addMember(tx, inv, actor.userId, ip);
      return { tenantId: inv.tenantId, tenantName: inv.tenantName };
    });
  }

  // ---------- internos ----------

  private async findPending(db: Db, token: string, forUpdate = false): Promise<PendingInvitation | null> {
    const [inv] = await db.query(
      `SELECT i.id, i.tenant_id AS "tenantId", i.email, ${GROUP_IDS_OF('i.id')} AS "groupIds",
              t.name AS "tenantName", COALESCE(${invitationGroupNamesSql('i.id')}, 'Sin grupo') AS "groupNames", i.expires_at AS "expiresAt",
              EXISTS (SELECT 1 FROM users u WHERE u.email = i.email) AS "userExists"
         FROM invitations i
         JOIN tenants t ON t.id = i.tenant_id AND t.status = 'active'
        WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
        ${forUpdate ? 'FOR UPDATE OF i' : ''}`,
      [sha256(token)],
    );
    return inv ?? null;
  }

  private async addMember(tx: EntityManager, inv: PendingInvitation, userId: string, ip: string | null) {
    await tx.query(
      `WITH member AS (
         INSERT INTO tenant_users (tenant_id, user_id, status) VALUES ($1, $2, 'active') RETURNING id, tenant_id
       )
       INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id)
       SELECT g, member.id, member.tenant_id FROM member CROSS JOIN unnest($3::uuid[]) g`,
      [inv.tenantId, userId, inv.groupIds],
    );
    await tx.query(`UPDATE invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1`, [inv.id, userId]);
    const linkedTeamMembers = await this.linkTeamNames(tx, inv, userId);
    await this.joinProjects(tx, inv, userId);
    await this.audit.log({
      action: 'invitation.accepted', actorId: userId, tenantId: inv.tenantId,
      entityType: 'invitation', entityId: inv.id, ip,
      ...(linkedTeamMembers.length && { metadata: { linkedTeamMembers } }),
    }, tx);
  }

  /**
   * Quien ya estaba en el equipo solo como nombre conserva ese puesto, con sus actividades. Se une
   * únicamente si no hay duda: nombre y apellido iguales, uno solo con ese nombre en el proyecto y
   * nadie más con esa cuenta en la empresa. Si la hay, entra aparte y se resuelve a mano.
   */
  private async linkTeamNames(tx: EntityManager, inv: PendingInvitation, userId: string): Promise<string[]> {
    const [rows]: [{ id: string }[], number] = await tx.query(
      `WITH me AS (
         SELECT ${sameName(`concat(u.first_name, ' ', u.last_name)`)} AS name FROM users u
          WHERE u.id = $2 AND trim(u.first_name) <> '' AND trim(u.last_name) <> ''
       ), target AS (
         SELECT (array_agg(m.id))[1] AS id
           FROM me JOIN project_team m ON ${sameName('m.name')} = me.name AND m.user_id IS NULL
           JOIN project_invitations pi ON pi.project_id = m.project_id AND pi.invitation_id = $1
           JOIN projects p ON p.id = m.project_id AND p.archived_at IS NULL
          WHERE NOT EXISTS (SELECT 1 FROM project_team t WHERE t.project_id = m.project_id AND t.user_id = $2)
            AND NOT EXISTS (SELECT 1 FROM tenant_users tu JOIN users o ON o.id = tu.user_id
                             WHERE tu.tenant_id = $3 AND o.id <> $2
                               AND ${sameName(`concat(o.first_name, ' ', o.last_name)`)} = me.name)
          GROUP BY m.project_id HAVING count(*) = 1
       )
       UPDATE project_team SET user_id = $2 WHERE id IN (SELECT id FROM target) RETURNING id`,
      [inv.id, userId, inv.tenantId],
    );
    return rows.map(({ id }) => id);
  }

  /** Al aceptar entra al equipo de cada proyecto, puede verlo y queda anotado en su actividad. */
  private async joinProjects(tx: EntityManager, inv: PendingInvitation, userId: string) {
    const joined = `
      FROM project_invitations pi
      JOIN projects p ON p.id = pi.project_id AND p.archived_at IS NULL
      JOIN users u ON u.id = $2
     WHERE pi.invitation_id = $1`;
    const name = `left(COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), u.email), 160)`;
    await tx.query(
      `INSERT INTO project_team (tenant_id, project_id, user_id, name, role, created_at)
       SELECT p.tenant_id, p.id, u.id, ${name}, pi.role, clock_timestamp() ${joined}
       ON CONFLICT (project_id, user_id) WHERE user_id IS NOT NULL
       DO UPDATE SET role = EXCLUDED.role, active = true`,
      [inv.id, userId],
    );
    await tx.query(
      `INSERT INTO project_members (project_id, user_id, tenant_id)
       SELECT p.id, u.id, p.tenant_id ${joined} ON CONFLICT (project_id, user_id) DO NOTHING`,
      [inv.id, userId],
    );
    await tx.query(
      `INSERT INTO project_activity (tenant_id, project_id, actor_id, type, title, detail)
       SELECT p.tenant_id, p.id, u.id, 'assignment',
              ${name} || ' aceptó la invitación y se unió al equipo', pi.role ${joined}`,
      [inv.id, userId],
    );
  }

  private async linkProject(tx: EntityManager, invitationId: string, project: InvitationProject, fromProject: boolean) {
    await tx.query(
      `INSERT INTO project_invitations (invitation_id, project_id, role, from_project) VALUES ($1, $2, $3, $4)
       ON CONFLICT (invitation_id, project_id) DO UPDATE SET role = EXCLUDED.role`,
      [invitationId, project.id, project.role, fromProject],
    );
  }

  private async lockProject(tx: EntityManager, tenantId: string, projectId: string) {
    const [project] = await tx.query(
      `SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL FOR SHARE`,
      [projectId, tenantId],
    );
    if (!project) throw new NotFoundException('Proyecto no encontrado');
  }

  private async lockInvitedProjects(tx: EntityManager, invitationId: string) {
    await tx.query(
      `SELECT p.id FROM projects p JOIN project_invitations pi ON pi.project_id = p.id
        WHERE pi.invitation_id = $1 ORDER BY p.id FOR SHARE OF p`,
      [invitationId],
    );
  }

  private accountExists() {
    return new ConflictException({
      message: 'Ya existe una cuenta con ese correo. Inicia sesión para aceptar la invitación.',
      code: 'ACCOUNT_EXISTS',
    });
  }
}