import { canSql } from '../access-control/groups.sql';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';

import { PushService } from '../assignments/push.service';
import { TIME_ZONE, today } from '../assignments/today';
import { loadReportOptions, REPORT_TYPES, type ReportType } from '../settings/report-options';
import { ReportsService } from './reports.service';
import { duePeriod, type Period } from './schedule-period';

/** Antes de esta hora local no se genera: el aviso llegaría de madrugada. */
const FIRST_HOUR = 6;

/** Genera los informes programados por cada empresa y avisa a sus administradores. */
@Injectable()
export class ReportScheduler {
  private readonly logger = new Logger(ReportScheduler.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reports: ReportsService,
    private readonly push: PushService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { timeZone: TIME_ZONE })
  async tick(): Promise<void> {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit' }).format(new Date()));
    if (hour >= FIRST_HOUR) await this.run(today());
  }

  /** Repetirlo el mismo día no duplica: cada informe queda anotado. */
  async run(day: string): Promise<number> {
    const tenants: { id: string }[] = await this.dataSource.query(
      `SELECT t.id FROM tenants t JOIN tenant_settings ts ON ts.tenant_id = t.id
        WHERE t.status = 'active' AND ts.reports ? 'schedules'`,
    );
    let total = 0;
    for (const { id } of tenants) {
      try {
        total += await this.runTenant(id, day);
      } catch (error) {
        // Una empresa que falle no debe detener las demás.
        this.logger.error(`No se programaron los informes de ${id}`, (error as Error).stack);
      }
    }
    if (total) this.logger.log(`${total} informe(s) programados generados`);
    return total;
  }

  private async runTenant(tenantId: string, day: string): Promise<number> {
    const { schedules } = await loadReportOptions(this.dataSource, tenantId);
    const due = REPORT_TYPES.flatMap((type) => {
      const period = duePeriod(schedules[type], day);
      return period ? [{ type, period, schedule: schedules[type] }] : [];
    });
    if (!due.length) return 0;

    const admins: { id: string }[] = await this.dataSource.query(
      `SELECT u.id FROM tenant_users tu
         JOIN users u ON u.id = tu.user_id AND u.status = 'active'
        WHERE tu.tenant_id = $1 AND tu.status = 'active' AND ${canSql('tu.id', 'reports:export')} ORDER BY u.created_at, u.id`,
      [tenantId],
    );
    if (!admins[0]) return 0;

    const ready: string[] = [];
    for (const { type, period, schedule } of due) {
      for (const projectId of await this.targets(tenantId, schedule.perProject)) {
        if (!(await this.claim(tenantId, type, period, projectId))) continue;
        const title = await this.reports.createScheduled(tenantId, admins[0].id, {
          type,
          projectId,
          format: schedule.format,
          ...period,
        });
        if (title) ready.push(title);
      }
    }

    if (ready.length) {
      const message = {
        category: 'reports' as const,
        title: ready.length === 1 ? 'Informe listo' : `${ready.length} informes listos`,
        body: ready.length === 1 ? ready[0]! : 'Ya puedes revisarlos y descargarlos.',
        url: '/app/reports',
      };
      await Promise.all(admins.map(({ id }) => this.push.send(id, tenantId, message)));
    }
    return ready.length;
  }

  /** `null` = un solo consolidado; si no, un informe por proyecto en curso. */
  private async targets(tenantId: string, perProject: boolean): Promise<(string | null)[]> {
    if (!perProject) return [null];
    const rows: { id: string }[] = await this.dataSource.query(
      `SELECT id FROM projects WHERE tenant_id = $1 AND archived_at IS NULL AND status = 'in_progress' ORDER BY name`,
      [tenantId],
    );
    return rows.map((r) => r.id);
  }

  private async claim(tenantId: string, type: ReportType, period: Period, projectId: string | null): Promise<boolean> {
    const key = `${type}:${period.periodStart}:${period.periodEnd}:${projectId ?? 'all'}`;
    const rows = await this.dataSource.query(
      `INSERT INTO report_schedule_runs (tenant_id, run_key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING run_key`,
      [tenantId, key],
    );
    return rows.length > 0;
  }
}
