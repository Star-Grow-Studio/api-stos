import { canSql } from '../access-control/groups.sql';
import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';

import { PushService } from './push.service';
import { TIME_ZONE, TODAY_SQL } from './today';

/** Resumen de los lunes: la empresa completa para quien la dirige, lo propio para los demás. */
@Injectable()
export class WeeklyDigest {
  constructor(
    private readonly dataSource: DataSource,
    private readonly push: PushService,
  ) {}

  @Cron('0 7 * * 1', { timeZone: TIME_ZONE })
  async send(): Promise<number> {
    const rows: { userId: string; tenantId: string; completed: number; open: number; overdue: number }[] =
      await this.dataSource.query(
        `SELECT tu.user_id AS "userId",
                tu.tenant_id AS "tenantId",
                count(*) FILTER (WHERE a.completed_at > now() - interval '7 days')::int AS completed,
                count(*) FILTER (WHERE a.status IN ('pending', 'in_progress'))::int AS open,
                count(*) FILTER (WHERE a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL})::int AS overdue
           FROM tenant_users tu
           JOIN tenants t ON t.id = tu.tenant_id AND t.status = 'active'
           JOIN assignments a ON a.tenant_id = tu.tenant_id
            AND (${canSql('tu.id', 'assignments:read-all')} OR a.assignee_id = tu.user_id)
          WHERE tu.status = 'active'
          GROUP BY tu.tenant_id, tu.user_id`,
      );
    const active = rows.filter((r) => r.completed + r.open > 0);
    for (const row of active) {
      await this.push.send(row.userId, row.tenantId, {
        category: 'weekly',
        title: 'Tu resumen semanal',
        body: `${row.completed} completada(s), ${row.open} abierta(s) y ${row.overdue} vencida(s).`,
        url: '/app/assignments',
      });
    }
    return active.length;
  }
}
