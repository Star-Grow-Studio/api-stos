import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { AccessService } from '../access-control/access.service';
import { includes, type Reach } from '../access-control/project-reach';

/** Qué proyectos alcanza un usuario dentro de su tenant y cuáles puede cambiar. */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly access: AccessService) {}

  visible(user: AuthUser): Promise<Reach> {
    return this.access.visibleProjects(user);
  }

  /** Un proyecto ajeno responde 404: no se revela que existe. Devuelve si puede cambiarlo. */
  async assertVisible(user: AuthUser, projectId: string): Promise<boolean> {
    if (!includes(await this.visible(user), projectId)) throw new NotFoundException('Proyecto no encontrado');
    return includes(await this.access.reach(user, 'projects:update'), projectId);
  }

  async assertManageable(user: AuthUser, projectId: string): Promise<void> {
    if (!(await this.assertVisible(user, projectId))) {
      throw new ForbiddenException('Solo puedes consultar este proyecto');
    }
  }

  async assertArchivable(user: AuthUser, projectId: string): Promise<void> {
    await this.assertVisible(user, projectId);
    await this.access.assertCanOn(user, 'projects:archive', projectId);
  }
}
