import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';

interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  url: string;
  readAt: Date | null;
  createdAt: Date;
}

/** Tono del feed por categoría: así lo presenta el frontend. */
const TONE_BY_CATEGORY: Record<string, string> = {
  assignments: 'info',
  requests: 'info',
  evidence: 'success',
  reports: 'info',
  alerts: 'warning',
  weekly: 'info',
};

/**
 * Bandeja personal que llena la campana del navbar. Cada quien ve solo lo
 * suyo dentro del tenant del token; el alta ocurre en PushService.send, que
 * es el punto por el que pasa todo el aviso del sistema.
 */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly dataSource: DataSource) {}

  /** Más recientes primero; el contador de no leídas lo calcula el cliente. */
  @AuthOnly()
  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const rows: NotificationRow[] = await this.dataSource.query(
      `SELECT id, category, title, body, url, read_at AS "readAt", created_at AS "createdAt"
         FROM notifications
        WHERE tenant_id = $1 AND user_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 100`,
      [tenantId, user.userId],
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.body,
      occurredAt: new Date(row.createdAt).toISOString(),
      tone: TONE_BY_CATEGORY[row.category] ?? 'info',
      read: row.readAt != null,
      route: row.url,
    }));
  }

  /** Marca una como leída (idempotente); una ajena o inexistente da 404. */
  @AuthOnly()
  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAsRead(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const [, affected] = await this.dataSource.query(
      `UPDATE notifications SET read_at = COALESCE(read_at, now())
        WHERE id = $1 AND tenant_id = $2 AND user_id = $3`,
      [id, tenantId, user.userId],
    );
    if (!affected) throw new NotFoundException('Notificación no encontrada');
  }

  /** Cierra todas las del usuario en el tenant; no toca las ya leídas. */
  @AuthOnly()
  @Post('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAllAsRead(@CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    await this.dataSource.query(
      `UPDATE notifications SET read_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`,
      [tenantId, user.userId],
    );
  }
}
