import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { AreasController } from './areas.controller';
import { AreasRepository } from './areas.repository';
import { AreasService } from './areas.service';
import { AreaEntity } from './entities/area.entity';
import { ProjectEntity } from './entities/project.entity';
import { ProjectAccessService } from './project-access.service';
import { ProjectLocationController } from './project-location.controller';
import { ProjectMembersController } from './project-members.controller';
import { ProjectMembersService } from './project-members.service';
import { ProjectPhotosController } from './project-photos.controller';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';

@Module({
  imports: [TypeOrmModule.forFeature([ProjectEntity, AreaEntity]), AccessControlModule, AuditModule, FilesModule],
  controllers: [ProjectsController, ProjectPhotosController, AreasController, ProjectMembersController, ProjectLocationController],
  providers: [ProjectsRepository, ProjectsService, AreasRepository, AreasService, ProjectAccessService, ProjectMembersService],
  exports: [ProjectsService, AreasService],
})
export class ProjectsModule {}
