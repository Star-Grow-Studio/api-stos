import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { MailModule } from '../mail/mail.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentFeedbackService } from './assignment-feedback.service';
import { AssignmentsController, PushController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AssignmentManagementService } from './assignment-management.service';
import { RecurrentTasksController } from './recurrent-tasks.controller';
import { RecurrentTasksService } from './recurrent-tasks.service';
import { EvidenceController } from './evidence.controller';
import { EvidenceService } from './evidence.service';
import { NonComplianceService } from './non-compliance.service';
import { OfflinePackService } from './offline-pack.service';
import { PushService } from './push.service';
import { WeeklyDigest } from './weekly-digest.service';
import { ProjectsModule } from '../projects/projects.module';
import { RequestLinkModule } from '../requests/request-link.module';

@Module({
  imports: [RequestLinkModule, AccessControlModule, AuditModule, FilesModule, MailModule, ProjectsModule],
  exports: [AssignmentsService, AssignmentEvents, PushService],
  controllers: [AssignmentsController, PushController, RecurrentTasksController, EvidenceController],
  providers: [AssignmentsService, AssignmentFeedbackService, OfflinePackService, NonComplianceService, AssignmentManagementService, RecurrentTasksService, AssignmentEvents, PushService, EvidenceService, WeeklyDigest],
})
export class AssignmentsModule {}
