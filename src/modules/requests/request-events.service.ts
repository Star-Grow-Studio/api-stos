import { Injectable, MessageEvent, OnModuleDestroy } from '@nestjs/common';
import { Observable, Subject, filter, interval, map, merge, startWith, takeUntil, timer } from 'rxjs';

export interface RequestEvent {
  tenantId: string;
  requestId: string;
  /** Responsables actual y anterior: quien solo ve lo suyo también se entera de que se lo quitaron. */
  userIds: (string | null)[];
  /** Falso en lo que el solicitante no puede saber, como una nota interna. */
  isPublic: boolean;
}

/**
 * Cambios en vivo. En memoria: con varias instancias del backend habría que publicar
 * por un canal compartido (p. ej. `LISTEN/NOTIFY` de Postgres).
 */
@Injectable()
export class RequestEvents implements OnModuleDestroy {
  private readonly events = new Subject<RequestEvent>();
  private readonly closed = new Subject<void>();

  publish(event: RequestEvent): void {
    this.events.next(event);
  }

  /** `userId` limita a sus solicitudes; `null` = todas las del tenant. */
  watch(tenantId: string, userId: string | null): Observable<MessageEvent> {
    return this.stream(
      (e) => e.tenantId === tenantId && (userId === null || e.userIds.includes(userId)),
      (e) => ({ type: 'updated', requestId: e.requestId }),
    );
  }

  /** Para el solicitante: solo avisa que hay algo nuevo, sin datos. */
  watchPublic(requestId: string): Observable<MessageEvent> {
    // La conexión anónima caduca; el navegador vuelve a abrirla si sigue en la página.
    return this.stream(
      (e) => e.requestId === requestId && e.isPublic,
      () => ({ type: 'updated' }),
    ).pipe(takeUntil(timer(30 * 60_000)));
  }

  onModuleDestroy(): void {
    this.closed.next();
    this.events.complete();
  }

  private stream(matches: (e: RequestEvent) => boolean, data: (e: RequestEvent) => object) {
    const changes = this.events.pipe(
      filter(matches),
      map((e): MessageEvent => ({ data: data(e) })),
    );
    const heartbeat = interval(25_000).pipe(
      startWith(0),
      map((): MessageEvent => ({ data: { type: 'ping' } })),
    );
    return merge(changes, heartbeat).pipe(takeUntil(this.closed));
  }
}
