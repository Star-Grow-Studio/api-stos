import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { validateEnv } from './config/env.validation';
import { dataSourceOptions } from './database/data-source';
import { AccessControlModule } from './modules/access-control/access-control.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TenantsModule } from './modules/tenants/tenants.module';
import { PlansModule } from './modules/plans/plans.module';
import { AuthModule } from './modules/auth/auth.module';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { AccessGuard } from './modules/access-control/access.guard';
import { UsersModule } from './modules/users/users.module';
import { DemoController } from './demo/demo.controller';
import { AuditModule } from './modules/audit/audit.module';
import { ScheduleModule } from '@nestjs/schedule';
import { MembersModule } from './modules/members/members.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { AssignmentsModule } from './modules/assignments/assignments.module';
import { RequestsModule } from './modules/requests/requests.module';
import { ReportsModule } from './modules/reports/reports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { SettingsModule } from './modules/settings/settings.module';
import { NotificationsModule } from './modules/notifications/notifications.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    TypeOrmModule.forRoot({
      ...dataSourceOptions,
      autoLoadEntities: true,
      // En producción aplica lo pendiente antes de atender. Si algo falla no arranca, y sigue la versión anterior.
      migrationsRun: process.env.NODE_ENV === 'production',
      migrationsTransactionMode: 'all',
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    AccessControlModule, UsersModule, TenantsModule, PlansModule, AuthModule, AuditModule, MembersModule, ProjectsModule, AssignmentsModule, RequestsModule,
    SettingsModule,
    NotificationsModule,
    DashboardModule, ReportsModule,
    ScheduleModule.forRoot()
  ],
  controllers: [DemoController], // temporal: bórralo cuando haya módulos reales
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class AppModule {}
