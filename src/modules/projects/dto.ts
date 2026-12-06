import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationDto } from '../../common/pagination.dto';
import type { ProjectStatus } from './entities/project.entity';

const PROJECT_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROJECT_STATUSES: ProjectStatus[] = ['in_progress', 'completed', 'not_started', 'cancelled'];

export class CreateProjectDto {
  @IsString() @Matches(PROJECT_CODE) code!: string;
  @IsString() @MinLength(2) @MaxLength(200) name!: string;
  @IsString() @MinLength(1) @MaxLength(200) client!: string;
  @IsString() @MinLength(1) @MaxLength(200) owner!: string;
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;
  @IsOptional() @IsInt() @Min(0) @Max(100) progress?: number;
  @IsString() @Matches(ISO_DATE) startDate!: string;
  @IsString() @Matches(ISO_DATE) endDate!: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string;
}

export class UpdateProjectDto {
  @IsOptional() @IsString() @Matches(PROJECT_CODE) code?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) client?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) owner?: string;
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;
  @IsOptional() @IsInt() @Min(0) @Max(100) progress?: number;
  @IsOptional() @IsString() @Matches(ISO_DATE) startDate?: string;
  @IsOptional() @IsString() @Matches(ISO_DATE) endDate?: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string | null;
}

export class ListProjectsDto extends PaginationDto {
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}
