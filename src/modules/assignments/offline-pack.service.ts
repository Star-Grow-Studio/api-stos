import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AreasService } from '../projects/areas.service';
import { ListProjectsDto } from '../projects/dto';
import { ProjectsService } from '../projects/projects.service';
import { AssignmentFeedbackService } from './assignment-feedback.service';
import { AssignmentsService } from './assignments.service';
import { NonComplianceService } from './non-compliance.service';

const OPEN = ['pending', 'in_progress', 'stand_by'];
const MAX_DETAILS = 30;

/**
 * Todo lo que un colaborador necesita para consultar su trabajo sin conexión, en una sola
 * respuesta: pedirlo por partes agotaría el límite de peticiones. Cada bloque tiene la misma
 * forma que su endpoint, para que el cliente lo guarde como si lo hubiera consultado.
 */
@Injectable()
export class OfflinePackService {
  constructor(
    private readonly assignments: AssignmentsService,
    private readonly feedback: AssignmentFeedbackService,
    private readonly nonCompliance: NonComplianceService,
    private readonly projects: ProjectsService,
    private readonly areas: AreasService,
    private readonly dataSource: DataSource,
  ) {}

  async build(user: AuthUser) {
    const [assignments, quickComments] = await Promise.all([
      this.assignments.list(user),
      this.assignments.quickComments(tenantOf(user)),
    ]);
    const mine = assignments
      .filter((a) => a.assigneeId === user.userId && OPEN.includes(a.status))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, MAX_DETAILS);

    const details: Awaited<ReturnType<OfflinePackService['detail']>>[] = [];
    // De una en una: no debe acaparar las conexiones a la base de datos.
    for (const { id } of mine) details.push(await this.detail(user, id));
    return { assignments, quickComments, details };
  }

  /** Proyectos (los mismos 100 que ofrece el formulario), con su ubicación y áreas, y a quién se puede asignar. */
  async planning(user: AuthUser) {
    const tenantId = tenantOf(user);
    const [projects, assignees] = await Promise.all([
      this.projects.list(user, Object.assign(new ListProjectsDto(), { limit: 100 })),
      this.assignments.assignees(tenantId),
    ]);
    const ids = projects.items.map(({ id }) => id);
    const locations: { id: string }[] = await this.dataSource.query(
      `SELECT id, latitude, longitude, geofence_radius_m AS "radiusMeters" FROM projects WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    const places: { projectId: string; location: object; areas: Awaited<ReturnType<AreasService['list']>> }[] = [];
    for (const { id, ...location } of locations) {
      places.push({ projectId: id, location, areas: await this.areas.list(tenantId, id) });
    }
    return { projects, assignees, places };
  }

  private async detail(user: AuthUser, id: string) {
    const [assignment, evidences, requestPhotos, feedback, history] = await Promise.all([
      this.assignments.get(user, id),
      this.assignments.evidences(user, id),
      this.assignments.requestPhotos(user, id),
      this.feedback.list(user, id),
      this.nonCompliance.history(user, id),
    ]);
    return { assignment, evidences, requestPhotos, feedback, history };
  }
}
