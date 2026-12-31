import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { AccessService } from '../access-control/access.service';
import type { PermissionCode } from '../access-control/catalog';
import { includes, type Reach } from '../access-control/project-reach';

/** Qué proyectos alcanza un usuario dentro de su tenant y cuáles puede cambiar. */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly access: AccessService) {}

  visible(user: AuthUser): Promise<Reach> {
    return this.access.visibleProjects(user);
  }

  /** Un proyecto ajeno responde 404: no se revela que existe. */
  async assertVisible(user: AuthUser, projectId: string): Promise<void> {
    if (!includes(await this.visible(user), projectId)) throw new NotFoundException('Proyecto no encontrado');
  }

  /** Lo que puede hacer en el proyecto. */
  async actions(user: AuthUser, projectId: string): Promise<string[]> {
    return (await this.access.actionsBy(user, 'projects'))(projectId);
  }

  async assertCan(user: AuthUser, projectId: string, permission: PermissionCode = 'projects:update'): Promise<void> {
    await this.assertVisible(user, projectId);
    await this.access.assertCanOn(user, permission, projectId);
  }
}
