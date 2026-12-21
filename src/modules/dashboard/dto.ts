import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Un solo valor en la URL llega como texto, no como lista. */
const list = () => Transform(({ value }) => (value === undefined ? undefined : [value].flat()));

export class DashboardQueryDto {
  @IsOptional() @Matches(DAY) from?: string;
  @IsOptional() @Matches(DAY) to?: string;
  @IsOptional() @list() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) projectIds?: string[];
  @IsOptional() @list() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) employeeIds?: string[];
  /** Títulos de asignación. */
  @IsOptional() @list() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(200, { each: true })
  activities?: string[];
  @IsOptional() @list() @IsArray() @IsIn(['in_progress', 'completed', 'not_started', 'cancelled'], { each: true })
  projectStatuses?: string[];
  @IsOptional() @list() @IsArray() @IsIn(['pending', 'in_progress', 'completed', 'cancelled', 'stand_by'], { each: true })
  assignmentStatuses?: string[];
}
