import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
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
