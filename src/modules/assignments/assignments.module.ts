import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentFeedbackService } from './assignment-feedback.service';
import { AssignmentsController, PushController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AssignmentManagementService } from './assignment-management.service';
import { RecurrentTasksController } from './recurrent-tasks.controller';
import { RecurrentTasksService } from './recurrent-tasks.service';
import { NonComplianceService } from './non-compliance.service';
import { PushService } from './push.service';

@Module({
  imports: [AccessControlModule, AuditModule, FilesModule],
  controllers: [AssignmentsController, PushController, RecurrentTasksController],
  providers: [AssignmentsService, AssignmentFeedbackService, NonComplianceService, AssignmentManagementService, RecurrentTasksService, AssignmentEvents, PushService],
})
export class AssignmentsModule {}
