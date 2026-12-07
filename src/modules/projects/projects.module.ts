import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from '../access-control/access-control.module';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { ProjectEntity } from './entities/project.entity';
import { ProjectPhotosController } from './project-photos.controller';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';

@Module({
  imports: [TypeOrmModule.forFeature([ProjectEntity]), AccessControlModule, AuditModule, FilesModule],
  controllers: [ProjectsController, ProjectPhotosController],
  providers: [ProjectsRepository, ProjectsService],
})
export class ProjectsModule {}
