import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { isUniqueViolation } from '../../common/db-utils';
import { AccessService } from '../access-control/access.service';
import { CATALOG } from '../access-control/catalog';
import type { AnyModuleDef } from '../access-control/define-module';
import { gives, reachOf, type Grants } from '../access-control/project-reach';
import { AuditService } from '../audit/audit.service';
import type { ChangeGroupMembersDto, CreateGroupDto, UpdateGroupDto } from './dto';
import { type ActorMembership, type Db, MembershipPolicyService } from './membership-policy.service';

/** Quien lo tiene configura grupos: solo un administrador lo concede o lo retira. */
const MANAGE_GROUPS = 'users:manage-groups';
/** Tienen permisos en el catálogo, pero ninguna pantalla los usa todavía. */
const HIDDEN_MODULES = ['analytics', 'feedback'];
/** Se deduce del alcance del grupo, no se marca. */
const DERIVED = 'projects:read-all';
/** Orden de lectura del catálogo: primero ver, después crear y editar. */
const ORDER = (CATALOG as readonly AnyModuleDef[]).flatMap((m) => m.permissions.map((p) => p.code as string));

interface GroupRow {
  id: string;
  name: string;
  description: string;
  isAdmin: boolean;
  isDefault: boolean;
  permissions: string[];
  allProjects: boolean;
  projectIds: string[];
  assignableGroupIds: string[];
  memberIds: string[];
  pendingInvitations: number;
}

interface CatalogRow {
  module: string;
  moduleName: string;
  moduleDescription: string | null;
  code: string;
  name: string;
  inPlan: boolean;
}

type Actor = ActorMembership & { grants: Grants };
type Reaching = Pick<GroupRow, 'permissions' | 'isAdmin' | 'allProjects' | 'projectIds'>;

/** Grupos de permisos de una empresa: qué puede hacer cada uno y quién está en él. */
@Injectable()
export class GroupsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly policy: MembershipPolicyService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, user: AuthUser) {
    const [actor, groups, catalog, projects] = await Promise.all([
      this.actor(this.dataSource, tenantId, user),
      this.rows(this.dataSource, tenantId),
      this.catalog(this.dataSource, tenantId),
      this.projects(tenantId, user),
    ]);
    const visible = catalog
      .filter((p) => !HIDDEN_MODULES.includes(p.module) && p.code !== DERIVED)
      .sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code));
    const canManage = actor.permissions.includes(MANAGE_GROUPS);
    return {
      modules: [...new Set(visible.map((p) => p.module))].map((code) => {
        const own = visible.filter((p) => p.module === code);
        return {
          code,
          name: own[0]!.moduleName,
          description: own[0]!.moduleDescription ?? '',
          inPlan: own[0]!.inPlan,
          permissions: own.map((p) => ({ code: p.code, name: p.name, grantable: this.canGrant(actor, p.code) })),
        };
      }),
      groups: groups.map((group) => ({
        ...group,
        permissions: group.isAdmin ? catalog.map((p) => p.code) : group.permissions,
        editable: canManage && !group.isAdmin && this.covers(actor, group),
        assignable: this.policy.canAssign(actor, [group.id]),
      })),
      /** Los que quien configura puede ofrecer a un grupo. */
      projects,
      canCreate: canManage,
    };
  }

  async create(tenantId: string, dto: CreateGroupDto, user: AuthUser, ip: string | null) {
    await this.write(tenantId, user, async (tx, actor) => {
      const permissions = await this.checkPermissions(tx, tenantId, dto.permissions);
      const allProjects = dto.allProjects ?? false;
      const projectIds = allProjects ? [] : (dto.projectIds ?? []);
      this.assertCovers(actor, { permissions, isAdmin: false, allProjects, projectIds });
      const [group] = await tx.query(
        `INSERT INTO permission_groups (tenant_id, name, description, permissions, all_projects)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenantId, dto.name, dto.description ?? '', permissions, allProjects],
      );
      await this.setProjects(tx, tenantId, group.id, projectIds);
      await this.setAssignables(tx, tenantId, actor, group.id, dto.assignableGroupIds ?? []);
      if (dto.isDefault) await this.makeDefault(tx, tenantId, group.id);
      await this.log(tx, 'group.created', tenantId, group.id, user, ip, {
        name: dto.name, permissions, allProjects, projectIds,
      });
    });
    return this.list(tenantId, user);
  }

  async update(tenantId: string, id: string, dto: UpdateGroupDto, user: AuthUser, ip: string | null) {
    await this.write(tenantId, user, async (tx, actor) => {
      const group = await this.editable(tx, tenantId, id, actor);
      const permissions = dto.permissions && (await this.checkPermissions(tx, tenantId, dto.permissions));
      const allProjects = dto.allProjects ?? group.allProjects;
      const projectIds = allProjects ? [] : (dto.projectIds ?? group.projectIds);
      this.assertCovers(actor, { permissions: permissions ?? group.permissions, isAdmin: false, allProjects, projectIds });
      if (dto.isDefault === false && group.isDefault) {
        throw new BadRequestException('Marca otro grupo para las invitaciones de proyecto en lugar de quitar este');
      }
      await tx.query(
        `UPDATE permission_groups SET name = coalesce($2, name), description = coalesce($3, description),
                permissions = coalesce($4::text[], permissions), all_projects = $5, updated_at = now() WHERE id = $1`,
        [id, dto.name ?? null, dto.description ?? null, permissions ?? null, allProjects],
      );
      await this.setProjects(tx, tenantId, id, projectIds);
      if (dto.assignableGroupIds) await this.setAssignables(tx, tenantId, actor, id, dto.assignableGroupIds);
      if (dto.isDefault) await this.makeDefault(tx, tenantId, id);
      const before = new Set(group.permissions);
      await this.log(tx, 'group.updated', tenantId, id, user, ip, {
        name: dto.name ?? group.name,
        ...(permissions && {
          added: permissions.filter((code) => !before.has(code)),
          removed: group.permissions.filter((code) => !permissions.includes(code)),
        }),
        ...(allProjects !== group.allProjects && { allProjects }),
        ...(!allProjects && {
          projectsAdded: projectIds.filter((p) => !group.projectIds.includes(p)),
          projectsRemoved: group.projectIds.filter((p) => !projectIds.includes(p)),
        }),
      });
    });
    return this.list(tenantId, user);
  }

  async remove(tenantId: string, id: string, user: AuthUser, ip: string | null) {
    await this.write(tenantId, user, async (tx, actor) => {
      const group = await this.editable(tx, tenantId, id, actor);
      if (group.isDefault) {
        throw new ConflictException({
          message: 'Este grupo recibe a quienes se invitan desde un proyecto. Marca otro antes de eliminarlo.',
          code: 'GROUP_IS_DEFAULT',
        });
      }
      if (group.memberIds.length || group.pendingInvitations) {
        throw new ConflictException({
          message: 'El grupo tiene personas o invitaciones pendientes. Pásalas a otro grupo antes de eliminarlo.',
          code: 'GROUP_NOT_EMPTY',
        });
      }
      await tx.query(`DELETE FROM permission_groups WHERE id = $1`, [id]);
      await this.log(tx, 'group.deleted', tenantId, id, user, ip, { name: group.name });
    });
  }

  /** Agrega y quita personas de un grupo de una sola vez. */
  async changeMembers(tenantId: string, id: string, dto: ChangeGroupMembersDto, user: AuthUser, ip: string | null) {
    const add = dto.add ?? [];
    const remove = dto.remove ?? [];
    await this.write(tenantId, user, async (tx, actor) => {
      const group = await this.find(tx, tenantId, id);
      this.policy.assertCanAssign(actor, [id]);
      if ([...add, ...remove].includes(user.userId)) {
        throw new ForbiddenException({ message: 'No puedes cambiar tus propios grupos', code: 'CANNOT_MODIFY_SELF' });
      }
      const people: { userId: string; memberId: string }[] = await tx.query(
        `SELECT user_id AS "userId", id AS "memberId" FROM tenant_users WHERE tenant_id = $1 AND user_id = ANY($2::uuid[])`,
        [tenantId, [...add, ...remove]],
      );
      const memberOf = new Map(people.map((p) => [p.userId, p.memberId]));
      if ([...add, ...remove].some((userId) => !memberOf.has(userId))) {
        throw new NotFoundException('Alguna de las personas no pertenece a esta empresa');
      }
      await tx.query(`DELETE FROM permission_group_members WHERE group_id = $1 AND tenant_user_id = ANY($2::uuid[])`, [
        id,
        remove.map((userId) => memberOf.get(userId)),
      ]);
      await tx.query(
        `INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id)
         SELECT $1, m, $3 FROM unnest($2::uuid[]) m ON CONFLICT DO NOTHING`,
        [id, add.map((userId) => memberOf.get(userId)), tenantId],
      );
      if (group.isAdmin) await this.policy.assertHasAdmin(tx, tenantId);
      await this.log(tx, 'group.members_changed', tenantId, id, user, ip, { name: group.name, add, remove });
    });
    return this.list(tenantId, user);
  }

  // ---------- internos ----------

  /** Todo cambio va con la empresa bloqueada y deja sin efecto los permisos en caché. */
  private async write(tenantId: string, user: AuthUser, work: (tx: EntityManager, actor: Actor) => Promise<void>) {
    try {
      await this.dataSource.transaction(async (tx) => {
        await this.policy.lockActiveTenant(tx, tenantId);
        await work(tx, await this.actor(tx, tenantId, user));
      });
    } catch (e) {
      if (isUniqueViolation(e, 'name')) {
        throw new ConflictException({ message: 'Ya hay un grupo con ese nombre', code: 'GROUP_NAME_TAKEN' });
      }
      throw e;
    }
    this.access.invalidateTenant(tenantId);
  }

  private async actor(db: Db, tenantId: string, user: AuthUser): Promise<Actor> {
    const membership = await this.policy.requireActor(db, tenantId, user.userId);
    return { ...membership, grants: await this.access.grants(user, db) };
  }

  private async projects(tenantId: string, user: AuthUser): Promise<{ id: string; code: string; name: string }[]> {
    return this.dataSource.query(
      `SELECT id, code, name FROM projects
        WHERE tenant_id = $1 AND archived_at IS NULL AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY lower(name)`,
      [tenantId, await this.access.visibleProjects(user)],
    );
  }

  private rows(db: Db, tenantId: string, id?: string): Promise<GroupRow[]> {
    return db.query(
      `SELECT g.id, g.name, g.description, g.is_admin AS "isAdmin", g.is_default AS "isDefault", g.permissions,
              g.all_projects AS "allProjects",
              ARRAY(SELECT x.project_id FROM permission_group_projects x JOIN projects p ON p.id = x.project_id
                     WHERE x.group_id = g.id AND p.archived_at IS NULL) AS "projectIds",
              ARRAY(SELECT a.target_group_id FROM permission_group_assignables a WHERE a.group_id = g.id) AS "assignableGroupIds",
              ARRAY(SELECT tu.user_id FROM permission_group_members m JOIN tenant_users tu ON tu.id = m.tenant_user_id
                     WHERE m.group_id = g.id) AS "memberIds",
              (SELECT count(*)::int FROM invitation_groups ig JOIN invitations i ON i.id = ig.invitation_id
                WHERE ig.group_id = g.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL
                  AND i.expires_at > now()) AS "pendingInvitations"
         FROM permission_groups g
        WHERE g.tenant_id = $1 AND ($2::uuid IS NULL OR g.id = $2)
        ORDER BY g.is_admin DESC, lower(g.name)`,
      [tenantId, id ?? null],
    );
  }

  private async find(db: Db, tenantId: string, id: string): Promise<GroupRow> {
    const [group] = await this.rows(db, tenantId, id);
    if (!group) throw new NotFoundException('Grupo no encontrado');
    return group;
  }

  private async editable(tx: EntityManager, tenantId: string, id: string, actor: Actor): Promise<GroupRow> {
    const group = await this.find(tx, tenantId, id);
    if (group.isAdmin) throw new BadRequestException('El grupo de administradores conserva todos los permisos');
    if (!this.covers(actor, group)) throw this.beyondActor();
    return group;
  }

  /** Quien no es administrador no toca un grupo que puede más que él ni uno que configura grupos. */
  private covers(actor: Actor, group: Reaching): boolean {
    return actor.isAdmin || (!group.isAdmin && group.permissions.every((code) => {
      if (!this.canGrant(actor, code)) return false;
      // Tampoco lleva un permiso a proyectos donde él no lo tiene.
      const reach = reachOf(actor.grants, (g) => gives(g, code));
      return reach === null || (!group.allProjects && group.projectIds.every((id) => reach.includes(id)));
    }));
  }

  private canGrant(actor: ActorMembership, code: string): boolean {
    return actor.isAdmin || (code !== MANAGE_GROUPS && actor.permissions.includes(code));
  }

  private assertCovers(actor: Actor, group: Reaching) {
    if (!this.covers(actor, group)) throw this.beyondActor();
  }

  private beyondActor() {
    return new ForbiddenException({
      message: 'Solo un administrador puede dar permisos o proyectos que tú no tienes',
      code: 'PERMISSION_NOT_GRANTABLE',
    });
  }

  private async setProjects(tx: EntityManager, tenantId: string, id: string, projectIds: string[]) {
    await tx.query(`DELETE FROM permission_group_projects WHERE group_id = $1`, [id]);
    const rows: unknown[] = await tx.query(
      `INSERT INTO permission_group_projects (group_id, project_id, tenant_id)
       SELECT $1, id, $3 FROM projects WHERE id = ANY($2::uuid[]) AND tenant_id = $3 AND archived_at IS NULL
       RETURNING project_id`,
      [id, projectIds, tenantId],
    );
    if (rows.length !== projectIds.length) {
      throw new BadRequestException({ message: 'Alguno de los proyectos ya no existe', code: 'PROJECT_NOT_FOUND' });
    }
  }

  private async setAssignables(tx: EntityManager, tenantId: string, actor: Actor, id: string, targets: string[]) {
    const groups = await this.rows(tx, tenantId);
    const current = groups.find((g) => g.id === id)?.assignableGroupIds ?? [];
    for (const target of targets) {
      const group = groups.find((g) => g.id === target);
      if (!group) throw new BadRequestException({ message: 'Alguno de los grupos no existe en esta empresa', code: 'GROUP_NOT_FOUND' });
      if (group.isAdmin) throw new BadRequestException('Solo un administrador suma personas al grupo de administradores');
      if (!current.includes(target) && !this.covers(actor, group)) throw this.beyondActor();
    }
    await tx.query(`DELETE FROM permission_group_assignables WHERE group_id = $1`, [id]);
    await tx.query(
      `INSERT INTO permission_group_assignables (group_id, target_group_id, tenant_id)
       SELECT $1, t, $3 FROM unnest($2::uuid[]) t`,
      [id, [...new Set(targets)], tenantId],
    );
  }

  private async makeDefault(tx: EntityManager, tenantId: string, id: string) {
    await tx.query(`UPDATE permission_groups SET is_default = false WHERE tenant_id = $1 AND is_default AND id <> $2`, [tenantId, id]);
    await tx.query(`UPDATE permission_groups SET is_default = true WHERE id = $1`, [id]);
  }

  private async checkPermissions(db: Db, tenantId: string, codes: string[]): Promise<string[]> {
    const known = new Set((await this.catalog(db, tenantId)).map((p) => p.code));
    if (codes.some((code) => !known.has(code))) throw new BadRequestException('Hay permisos que no existen');
    return [...new Set(codes)].filter((code) => code !== DERIVED).sort();
  }

  private catalog(db: Db, tenantId: string): Promise<CatalogRow[]> {
    return db.query(
      `SELECT m.code AS module, m.name AS "moduleName", m.description AS "moduleDescription", p.code, p.name,
              (NOT EXISTS (SELECT 1 FROM permissions a WHERE a.module_id = m.id AND a.type = 'module_access' AND a.is_active)
               OR EXISTS (SELECT 1 FROM plan_modules pm JOIN tenants t ON t.plan_id = pm.plan_id
                           WHERE t.id = $1 AND pm.module_id = m.id)) AS "inPlan"
         FROM permissions p JOIN modules m ON m.id = p.module_id AND m.is_active
        WHERE p.is_active AND p.scope = 'tenant' AND p.type = 'action'
        ORDER BY m.name, p.code NOT LIKE '%:read', p.code NOT LIKE '%:read-all', p.name`,
      [tenantId],
    );
  }

  private log(
    tx: EntityManager, action: string, tenantId: string, id: string, user: AuthUser, ip: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: user.userId, tenantId, entityType: 'permission_group', entityId: id, ip, metadata }, tx,
    );
  }
}
