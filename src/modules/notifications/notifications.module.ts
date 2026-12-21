import { Module } from '@nestjs/common';

import { NotificationsController } from './notifications.controller';

/** Bandeja in-app de notificaciones: la alta la hace PushService.send. */
@Module({
  controllers: [NotificationsController],
})
export class NotificationsModule {}
