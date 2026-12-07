import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { isUniqueViolation } from '../../common/db-utils';
import { AuditService } from '../audit/audit.service';
import type { CreateProjectDto, ListProjectsDto, UpdateProjectDto } from './dto';
import { ProjectsRepository } from './projects.repository';
import { assertDateRange, diffProject, mergeProject } from './projects.rules';
import type { Page, ProjectFields, ProjectsFacets, ProjectsSummary, ProjectView } from './projects.types';

const DUPLICATE_CODE = 'Ya existe un proyecto con ese código en este tenant';

/** Casos de uso de proyectos: valida reglas, abre la transacción y deja auditoría. */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: ProjectsRepository,
    private readonly audit: AuditService,
  ) {}

  list(tenantId: string, query: ListProjectsDto): Promise<Page<ProjectView>> {
    return this.repository.list(tenantId, query);
  }

  summary(tenantId: string): Promise<ProjectsSummary> {
    return this.repository.summary(tenantId);
  }

  facets(tenantId: string): Promise<ProjectsFacets> {
    return this.repository.facets(tenantId);
  }

  async get(tenantId: string, id: string): Promise<ProjectView> {
    const project = await this.repository.findById(tenantId, id);
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    return project;
  }

  async create(
    tenantId: string,
    dto: CreateProjectDto,
    actor: AuthUser,
    ip: string | null,
  ): Promise<ProjectView> {
    assertDateRange(dto.startDate, dto.endDate);
    const fields: ProjectFields = {
      code: dto.code,
      name: dto.name,
      client: dto.client,
      owner: dto.owner,
      ownerEmail: dto.ownerEmail ?? null,
      status: dto.status ?? 'in_progress',
      progress: dto.progress ?? 0,
      startDate: dto.startDate,
      endDate: dto.endDate,
      description: dto.description ?? null,
    };

    try {
      const id = await this.dataSource.transaction(async (tx) => {
        const tenant = await this.repository.lockTenantWithPlanLimit(tx, tenantId);
        if (!tenant || tenant.status !== 'active') {
          throw new ForbiddenException('El tenant no está activo');
        }
        if ((await this.repository.countActive(tx, tenantId)) >= tenant.maxProjects) {
          throw new ConflictException('Se alcanzó el límite de proyectos de este plan');
        }

        const projectId = await this.repository.insert(tx, tenantId, fields);
        await this.audit.log(
          {
            action: 'project.created',
            actorId: actor.userId,
            tenantId,
            entityType: 'project',
            entityId: projectId,
            ip,
            metadata: { code: fields.code, name: fields.name },
          },
          tx,
        );
        return projectId;
      });
      return await this.get(tenantId, id);
    } catch (error) {
      if (isUniqueViolation(error, 'code')) throw new ConflictException(DUPLICATE_CODE);
      throw error;
    }
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateProjectDto,
    actor: AuthUser,
    ip: string | null,
  ): Promise<ProjectView> {
    try {
      await this.dataSource.transaction(async (tx) => {
        const current = await this.repository.lockById(tx, tenantId, id);
        if (!current) throw new NotFoundException('Proyecto no encontrado');

        const next = mergeProject(current, dto);
        assertDateRange(next.startDate, next.endDate);
        const changes = diffProject(current, next);
        if (!Object.keys(changes).length) return;

        await this.repository.update(tx, tenantId, id, changes);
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
      return await this.get(tenantId, id);
    } catch (error) {
      if (isUniqueViolation(error, 'code')) throw new ConflictException(DUPLICATE_CODE);
      throw error;
    }
  }

  /** "Eliminar" = archivar: el proyecto deja de listarse pero conserva su historial. */
  archive(tenantId: string, id: string, actor: AuthUser, ip: string | null) {
    return this.dataSource.transaction(async (tx) => {
      if (!(await this.repository.lockById(tx, tenantId, id))) {
        throw new NotFoundException('Proyecto no encontrado');
      }
      const archivedAt = await this.repository.archive(tx, tenantId, id);
      await this.audit.log(
        { action: 'project.archived', actorId: actor.userId, tenantId, entityType: 'project', entityId: id, ip },
        tx,
      );
      return { id, archivedAt };
    });
  }
}
