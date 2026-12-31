import { Injectable, MessageEvent, OnModuleDestroy } from '@nestjs/common';
import { EMPTY, Observable, Subject, auditTime, concatMap, filter, interval, map, merge, mergeMap, startWith, takeUntil, timer } from 'rxjs';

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

  /** `canSee` decide qué solicitudes del tenant alcanza quien escucha. */
  watch(tenantId: string, canSee: (event: RequestEvent) => Promise<boolean>): Observable<MessageEvent> {
    return this.live(
      this.events.pipe(
        filter((e) => e.tenantId === tenantId),
        concatMap(async (e) => ((await canSee(e)) ? [{ type: 'updated', requestId: e.requestId }] : [])),
        mergeMap((updates) => updates),
      ),
    );
  }

  /**
   * Para el solicitante: solo avisa que hay algo nuevo, sin datos. `progress` suma los avances
   * del trabajo que atiende la solicitud.
   */
  watchPublic(requestId: string, progress: Observable<unknown> = EMPTY): Observable<MessageEvent> {
    const own = this.events.pipe(filter((e) => e.requestId === requestId && e.isPublic));
    // Una misma acción puede avisar por ambos lados: se junta en un solo aviso.
    const changes = merge(own, progress).pipe(auditTime(100), map(() => ({ type: 'updated' })));
    // La conexión anónima caduca; el navegador vuelve a abrirla si sigue en la página.
    return this.live(changes).pipe(takeUntil(timer(30 * 60_000)));
  }

  onModuleDestroy(): void {
    this.closed.next();
    this.events.complete();
  }

  private live(updates: Observable<object>): Observable<MessageEvent> {
    const changes = updates.pipe(map((data): MessageEvent => ({ data })));
    const heartbeat = interval(25_000).pipe(
      startWith(0),
      map((): MessageEvent => ({ data: { type: 'ping' } })),
    );
    return merge(changes, heartbeat).pipe(takeUntil(this.closed));
  }
}
