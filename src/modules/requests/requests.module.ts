import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { AssignmentsModule } from '../assignments/assignments.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { MailModule } from '../mail/mail.module';
import { PortalsService } from './portals.service';
import { PublicRequestsController } from './public-requests.controller';
import { PublicRequestsService } from './public-requests.service';
import { RequestLinkModule } from './request-link.module';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';

@Module({
  imports: [RequestLinkModule, AccessControlModule, AssignmentsModule, AuditModule, FilesModule, MailModule],
  controllers: [RequestsController, PublicRequestsController],
  providers: [RequestsService, PublicRequestsService, PortalsService],
})
export class RequestsModule {}
