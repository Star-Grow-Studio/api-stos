import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import { AreasRepository, type AreaView } from './areas.repository';
import type { CreateAreaDto, UpdateAreaDto } from './dto/area.dto';
import { ProjectsRepository } from './projects.repository';

/**
 * Casos de uso de áreas y subáreas. Las escrituras bloquean el proyecto, de modo que un
 * área no puede recibir subáreas mientras se elimina.
 */
@Injectable()
export class AreasService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: AreasRepository,
    private readonly projects: ProjectsRepository,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, projectId: string): Promise<AreaView[]> {
    if (!(await this.projects.findById(tenantId, projectId))) {
      throw new NotFoundException('Proyecto no encontrado');
    }
    return this.repository.list(tenantId, projectId);
  }

  /** Para quienes referencian un área (p. ej. las fotos). */
  async assertBelongs(tenantId: string, projectId: string, areaId: string): Promise<void> {
    if (!(await this.repository.findById(tenantId, projectId, areaId))) {
      throw new BadRequestException('El área no existe en este proyecto');
    }
  }

  create(tenantId: string, projectId: string, dto: CreateAreaDto, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const parentId = dto.parentId ?? null;
      if (parentId) {
        const parent = await this.repository.findById(tenantId, projectId, parentId, tx);
        if (!parent) throw new BadRequestException('El área principal no existe en este proyecto');
        if (parent.parentId) throw new BadRequestException('Una subárea no puede tener subáreas');
      }
      const id = await this.repository.insert(tx, tenantId, projectId, {
        name: dto.name,
        description: dto.description || null,
        parentId,
      });
      await this.log(tx, 'area.created', tenantId, id, actor, ip, { projectId, parentId, name: dto.name });
      return (await this.repository.findById(tenantId, projectId, id, tx))!;
    });
  }

  update(tenantId: string, projectId: string, id: string, dto: UpdateAreaDto, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const current = await this.require(tx, tenantId, projectId, id);
      const name = dto.name ?? current.name;
      const description = dto.description === undefined ? current.description : dto.description || null;
      if (name === current.name && description === current.description) return current;

      await this.repository.update(tx, id, name, description);
      await this.log(tx, 'area.updated', tenantId, id, actor, ip, { projectId, name });
      return (await this.repository.findById(tenantId, projectId, id, tx))!;
    });
  }

  remove(tenantId: string, projectId: string, id: string, actor: AuthUser, ip: string | null): Promise<void> {
    return this.inProject(tenantId, projectId, async (tx) => {
      const current = await this.require(tx, tenantId, projectId, id);
      const children = await this.repository.countChildren(tx, id);
      if (children > 0) {
        throw new ConflictException(`No es posible eliminar el área: tiene ${children} subárea(s)`);
      }
      await this.repository.unlinkPhotos(tx, tenantId, projectId, id);
      await this.repository.remove(tx, id);
      await this.log(tx, 'area.deleted', tenantId, id, actor, ip, { projectId, name: current.name });
    });
  }

  private inProject<T>(tenantId: string, projectId: string, work: (tx: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (tx) => {
      if (!(await this.projects.lockById(tx, tenantId, projectId))) {
        throw new NotFoundException('Proyecto no encontrado');
      }
      return work(tx);
    });
  }

  private async require(tx: EntityManager, tenantId: string, projectId: string, id: string): Promise<AreaView> {
    const area = await this.repository.findById(tenantId, projectId, id, tx);
    if (!area) throw new NotFoundException('Área no encontrada');
    return area;
  }

  private log(
    tx: EntityManager,
    action: string,
    tenantId: string,
    areaId: string,
    actor: AuthUser,
    ip: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: actor.userId, tenantId, entityType: 'area', entityId: areaId, ip, metadata },
      tx,
    );
  }
}
