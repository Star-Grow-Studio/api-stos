import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { escapeLike, isUniqueViolation, WhereBuilder } from '../../common/db-utils';
import { AuditService } from '../audit/audit.service';
import { CreateProjectDto, ListProjectsDto, UpdateProjectDto } from './dto';
import type { ProjectStatus } from './entities/project.entity';

interface ProjectRow {
  id: string;
  code: string;
  name: string;
  client: string;
  owner: string;
  status: ProjectStatus;
  progress: number;
  startDate: string;
  endDate: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

type ProjectFields = Pick<
  ProjectRow,
  'code' | 'name' | 'client' | 'owner' | 'status' | 'progress' | 'startDate' | 'endDate' | 'description'
>;

const FIELD_COLUMNS: Record<keyof ProjectFields, string> = {
  code: 'code',
  name: 'name',
  client: 'client',
  owner: 'owner',
  status: 'status',
  progress: 'progress',
  startDate: 'start_date',
  endDate: 'end_date',
  description: 'description',
};

@Injectable()
export class ProjectsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: ListProjectsDto) {
    const count = new WhereBuilder();
    this.addFilters(count, tenantId, query);
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM projects p ${count.sql}`,
      count.params,
    );

    const where = new WhereBuilder();
    this.addFilters(where, tenantId, query);
    const limit = where.push(query.limit);
    const offset = where.push(query.offset);
    const items: ProjectRow[] = await this.dataSource.query(
      `SELECT p.id, p.code, p.name, p.client, p.owner, p.status, p.progress,
              p.start_date AS "startDate", p.end_date AS "endDate", p.description,
              p.created_at AS "createdAt", p.updated_at AS "updatedAt"
         FROM projects p
         ${where.sql}
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT ${limit} OFFSET ${offset}`,
      where.params,
    );
    return { items, total, limit: query.limit, offset: query.offset };
  }

  async get(tenantId: string, id: string) {
    const [project] = await this.dataSource.query(
      `SELECT p.id, p.code, p.name, p.client, p.owner, p.status, p.progress,
              p.start_date AS "startDate", p.end_date AS "endDate", p.description,
              p.created_at AS "createdAt", p.updated_at AS "updatedAt"
         FROM projects p
        WHERE p.id = $1 AND p.tenant_id = $2 AND p.archived_at IS NULL`,
      [id, tenantId],
    );
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    return project;
  }

  async create(tenantId: string, dto: CreateProjectDto, actor: AuthUser, ip: string | null) {
    this.assertDateRange(dto.startDate, dto.endDate);
    try {
      const id = await this.dataSource.transaction(async (tx) => {
        await this.lockActiveTenant(tx, tenantId);
        const [{ total }] = await tx.query(
          `SELECT count(*)::int AS total FROM projects WHERE tenant_id = $1 AND archived_at IS NULL`,
          [tenantId],
        );
        const [{ maxProjects }] = await tx.query(
          `SELECT p.max_projects AS "maxProjects"
             FROM tenants t JOIN plans p ON p.id = t.plan_id
            WHERE t.id = $1`,
          [tenantId],
        );
        if (total >= maxProjects) {
          throw new ConflictException('Se alcanzó el límite de proyectos de este plan');
        }

        const [project] = await tx.query(
          `INSERT INTO projects
             (tenant_id, code, name, client, owner, status, progress, start_date, end_date, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            tenantId,
            dto.code,
            dto.name,
            dto.client,
            dto.owner,
            dto.status ?? 'in_progress',
            dto.progress ?? 0,
            dto.startDate,
            dto.endDate,
            dto.description ?? null,
          ],
        );
        await this.audit.log(
          {
            action: 'project.created',
            actorId: actor.userId,
            tenantId,
            entityType: 'project',
            entityId: project.id,
            ip,
            metadata: { code: dto.code, name: dto.name },
          },
          tx,
        );
        return project.id as string;
      });
      return this.get(tenantId, id);
    } catch (error) {
      if (isUniqueViolation(error, 'code')) {
        throw new ConflictException('Ya existe un proyecto con ese código en este tenant');
      }
      throw error;
    }
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateProjectDto,
    actor: AuthUser,
    ip: string | null,
  ) {
    try {
      await this.dataSource.transaction(async (tx) => {
        const current = await this.lockProject(tx, tenantId, id);
        const next: ProjectFields = {
          code: dto.code ?? current.code,
          name: dto.name ?? current.name,
          client: dto.client ?? current.client,
          owner: dto.owner ?? current.owner,
          status: dto.status ?? current.status,
          progress: dto.progress ?? current.progress,
          startDate: dto.startDate ?? current.startDate,
          endDate: dto.endDate ?? current.endDate,
          description: dto.description === undefined ? current.description : dto.description,
        };
        this.assertDateRange(next.startDate, next.endDate);

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const assignments: string[] = [];
        const values: unknown[] = [];
        for (const key of Object.keys(FIELD_COLUMNS) as (keyof ProjectFields)[]) {
          if (next[key] === current[key]) continue;
          changes[key] = { from: current[key], to: next[key] };
          values.push(next[key]);
          assignments.push(`${FIELD_COLUMNS[key]} = $${values.length}`);
        }
        if (!assignments.length) return;

        values.push(id, tenantId);
        await tx.query(
          `UPDATE projects SET ${assignments.join(', ')}, updated_at = now()
            WHERE id = $${values.length - 1} AND tenant_id = $${values.length}`,
          values,
        );
        await this.audit.log(
          {
            action: 'project.updated',
            actorId: actor.userId,
            tenantId,
            entityType: 'project',
            entityId: id,
            ip,
            metadata: { changes },
          },
          tx,
        );
      });
      return this.get(tenantId, id);
    } catch (error) {
      if (isUniqueViolation(error, 'code')) {
        throw new ConflictException('Ya existe un proyecto con ese código en este tenant');
      }
      throw error;
    }
  }

  async archive(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    return this.dataSource.transaction(async (tx) => {
      await this.lockProject(tx, tenantId, id);
      const [{ archivedAt }] = await tx.query(
        `UPDATE projects SET archived_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL
          RETURNING archived_at AS "archivedAt"`,
        [id, tenantId],
      );
      await this.audit.log(
        {
          action: 'project.archived',
          actorId: actor.userId,
          tenantId,
          entityType: 'project',
          entityId: id,
          ip,
        },
        tx,
      );
      return { id, archivedAt };
    });
  }

  private addFilters(where: WhereBuilder, tenantId: string, query: ListProjectsDto) {
    where.add((p) => `(p.tenant_id = ${p} AND p.archived_at IS NULL)`, tenantId);
    if (query.status) where.add((p) => `p.status = ${p}`, query.status);
    if (query.search?.trim()) {
      const pattern = `%${escapeLike(query.search.trim())}%`;
      where.add(
        (p) => `(p.code ILIKE ${p} ESCAPE '\\'
                 OR p.name ILIKE ${p} ESCAPE '\\'
                 OR p.client ILIKE ${p} ESCAPE '\\')`,
        pattern,
      );
    }
  }

  private async lockActiveTenant(tx: EntityManager, tenantId: string) {
    const [tenant] = await tx.query(
      `SELECT id, status FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId],
    );
    if (!tenant || tenant.status !== 'active') {
      throw new ForbiddenException('El tenant no está activo');
    }
  }

  private async lockProject(tx: EntityManager, tenantId: string, id: string): Promise<ProjectRow> {
    const [project] = await tx.query(
      `SELECT id, code, name, client, owner, status, progress,
              start_date AS "startDate", end_date AS "endDate", description,
              created_at AS "createdAt", updated_at AS "updatedAt"
         FROM projects
        WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL
        FOR UPDATE`,
      [id, tenantId],
    );
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    return project;
  }

  private assertDateRange(startDate: string, endDate: string) {
    if (!this.isValidDate(startDate) || !this.isValidDate(endDate)) {
      throw new BadRequestException('Las fechas deben tener formato YYYY-MM-DD y ser válidas');
    }
    if (endDate < startDate) {
      throw new BadRequestException('La fecha de fin no puede ser anterior a la fecha de inicio');
    }
  }

  private isValidDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
}
