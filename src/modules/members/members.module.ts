import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { MembershipPolicyService } from './membership-policy.service';

@Module({
  imports: [AuditModule, AccessControlModule, MailModule],
  controllers: [MembersController, InvitationsController],
  providers: [MembershipPolicyService, MembersService, InvitationsService],
  exports: [InvitationsService],
})
export class MembersModule {}