import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationDto } from '../../../common/pagination.dto';
import {
  PROJECT_SORT_FIELDS,
  PROJECT_STATUSES,
  type ProjectSortField,
  type ProjectStatus,
} from '../constants/project.constants';

export class ListProjectsDto extends PaginationDto {
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;
  /** Coincidencia parcial en código, nombre o cliente. */
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  /** Coincidencia exacta (sin distinguir mayúsculas). */
  @IsOptional() @IsString() @MaxLength(200) client?: string;
  @IsOptional() @IsString() @MaxLength(200) owner?: string;
  @IsOptional() @IsIn(PROJECT_SORT_FIELDS) sortBy: ProjectSortField = 'createdAt';
  @IsOptional() @IsIn(['asc', 'desc']) sortDir: 'asc' | 'desc' = 'desc';
}
