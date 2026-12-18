import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Observable, Subject, filter } from 'rxjs';

export interface AssignmentEvent {
  tenantId: string;
  assigneeId: string;
  assignmentId: string;
  type: 'created' | 'updated';
}

/**
 * Cambios en vivo. En memoria: con varias instancias del backend habría que publicar
 * por un canal compartido (p. ej. `LISTEN/NOTIFY` de Postgres).
 */
@Injectable()
export class AssignmentEvents implements OnModuleDestroy {
  private readonly events = new Subject<AssignmentEvent>();

  publish(event: AssignmentEvent): void {
    this.events.next(event);
  }

  /** `userId` limita a sus asignaciones; `null` = todas las del tenant. */
  watch(tenantId: string, userId: string | null): Observable<AssignmentEvent> {
    return this.events.pipe(
      filter((e) => e.tenantId === tenantId && (userId === null || e.assigneeId === userId)),
    );
  }

  onModuleDestroy(): void {
    this.events.complete();
  }
}
