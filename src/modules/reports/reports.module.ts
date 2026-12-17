import { Module } from '@nestjs/common';

import { AccessControlModule } from '../access-control/access-control.module';
import { AssignmentsModule } from '../assignments/assignments.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { ReportScheduler } from './report-scheduler.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [AccessControlModule, AssignmentsModule, AuditModule, FilesModule],
  controllers: [ReportsController],
  providers: [ReportsService, ReportScheduler],
})
export class ReportsModule {}
