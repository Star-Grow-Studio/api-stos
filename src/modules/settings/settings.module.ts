import { Module } from '@nestjs/common';

import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { PermissionsService } from './permissions.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  imports: [AccessControlModule, AuditModule],
  controllers: [SettingsController],
  providers: [SettingsService, PermissionsService],
})
export class SettingsModule {}
