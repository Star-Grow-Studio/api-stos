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

  /** Todas las del tenant: quien las muestra decide cuáles puede ver el usuario. */
  watch(tenantId: string): Observable<AssignmentEvent> {
    return this.events.pipe(filter((e) => e.tenantId === tenantId));
  }

  onModuleDestroy(): void {
    this.events.complete();
  }
}
