import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const trimName = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;
const trimText = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const sent = (_: unknown, value: unknown) => value !== undefined;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const TASK_STATUSES = ['pending', 'in_progress', 'completed'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/** Un integrante: el que ya está (`id`), un usuario de la empresa (`userId`) o alguien externo (`name`). */
export class TeamMemberDto {
  @IsOptional() @IsUUID() id?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @Transform(trimName) @IsString() @MinLength(1) @MaxLength(160) name?: string;
  @Transform(trimName) @IsString() @MinLength(1) @MaxLength(80) role!: string;
}

export class SetTeamDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TeamMemberDto)
  members!: TeamMemberDto[];
}

/** Persona sin cuenta en la empresa: recibe un correo y entra al equipo cuando acepta. */
export class InviteToTeamDto {
  @Transform(trimText) @IsEmail() @MaxLength(320) email!: string;
  @Transform(trimName) @IsString() @MinLength(1) @MaxLength(80) role!: string;
}

export class CreateTaskDto {
  @Transform(trimName) @IsString() @MinLength(1) @MaxLength(180) name!: string;
  /** Integrante del equipo. */
  @IsOptional() @IsUUID() memberId?: string | null;
  /** Usuario de la empresa que aún no está en el equipo: se incorpora al asignarle la tarea. */
  @IsOptional() @IsUUID() userId?: string | null;
  @IsOptional() @IsUUID() areaId?: string | null;
  @Matches(DAY) @IsISO8601({ strict: true }) dueDate!: string;
  @IsOptional() @IsIn(TASK_STATUSES) status?: TaskStatus;
  @IsOptional() @IsIn(TASK_PRIORITIES) priority?: TaskPriority;
  @IsOptional() @Transform(trimText) @IsString() @MaxLength(5000) description?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(100000) estimatedMinutes?: number | null;
}

export class CreateTasksDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateTaskDto)
  tasks!: CreateTaskDto[];
}

/** Equipo y tareas que versiones anteriores guardaban en el navegador. El responsable va por nombre. */
export class ImportTaskDto {
  @Transform(trimName) @IsString() @MinLength(1) @MaxLength(180) name!: string;
  @IsOptional() @Transform(trimName) @IsString() @MaxLength(160) assignee?: string;
  @IsOptional() @IsUUID() areaId?: string;
  @Matches(DAY) @IsISO8601({ strict: true }) dueDate!: string;
  @IsIn(TASK_STATUSES) status!: TaskStatus;
  @IsOptional() @IsIn(TASK_PRIORITIES) priority?: TaskPriority;
  @IsOptional() @Transform(trimText) @IsString() @MaxLength(5000) description?: string;
}

export class ImportWorkDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TeamMemberDto)
  members!: TeamMemberDto[];

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportTaskDto)
  tasks!: ImportTaskDto[];
}

/** Lo no enviado no cambia. */
export class UpdateTaskDto {
  @ValidateIf(sent) @Transform(trimName) @IsString() @MinLength(1) @MaxLength(180) name?: string;
  @IsOptional() @IsUUID() memberId?: string | null;
  @IsOptional() @IsUUID() userId?: string | null;
  @IsOptional() @IsUUID() areaId?: string | null;
  @ValidateIf(sent) @Matches(DAY) @IsISO8601({ strict: true }) dueDate?: string;
  @ValidateIf(sent) @IsIn(TASK_STATUSES) status?: TaskStatus;
  @ValidateIf(sent) @IsIn(TASK_PRIORITIES) priority?: TaskPriority;
  @IsOptional() @Transform(trimText) @IsString() @MaxLength(5000) description?: string | null;
}

export class CreateProjectRoleDto {
  @Transform(trimName) @IsString() @MinLength(1) @MaxLength(80) name!: string;
}

export class UpdateProjectRoleDto {
  @ValidateIf(sent) @Transform(trimName) @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @ValidateIf(sent) @IsBoolean() active?: boolean;
}
