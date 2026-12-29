import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { CollaboratorsController } from './collaborators.controller';
import { CollaboratorsService } from './collaborators.service';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { MembershipPolicyService } from './membership-policy.service';

@Module({
  imports: [AuditModule, AccessControlModule, MailModule],
  controllers: [MembersController, InvitationsController, CollaboratorsController, GroupsController],
  providers: [MembershipPolicyService, MembersService, InvitationsService, CollaboratorsService, GroupsService],
  exports: [InvitationsService],
})
export class MembersModule {}