import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateAssignmentDto {
  @IsUUID() projectId!: string;
  @IsOptional() @IsUUID() areaId?: string;
  @IsUUID() assigneeId!: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsIn(['Alta', 'Media', 'Baja']) priority!: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) startDate?: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate!: string;
  @IsOptional() @IsInt() @Min(1) @Max(10080) estimatedMinutes?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(200, { each: true })
  tasks?: string[];
}

export class ToggleTaskDto {
  @IsBoolean() completed!: boolean;
}

/** Posición del dispositivo; solo se exige si la empresa lo configura. */
export class LocationDto {
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
  @IsOptional() @IsNumber() @Min(0) accuracy?: number;
}

/** Cierre de la asignación: exige la constancia del colaborador en observaciones. */
export class CompleteDto {
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
  @IsOptional() @IsNumber() @Min(0) accuracy?: number;
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Agrega una observación para finalizar' })
  @MaxLength(2000)
  comment!: string;
}

/** Llega como `multipart/form-data`: los números vienen en texto. */
export class EvidenceDto {
  @Type(() => Number) @IsLatitude() latitude!: number;
  @Type(() => Number) @IsLongitude() longitude!: number;
  @Type(() => Number) @IsNumber() @Min(0) accuracy!: number;
}

class PushKeysDto {
  @IsString() @MaxLength(200) p256dh!: string;
  @IsString() @MaxLength(100) auth!: string;
}

export class PushSubscriptionDto {
  @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(1000) endpoint!: string;
  @ValidateNested() @Type(() => PushKeysDto) keys!: PushKeysDto;
  @IsOptional() expirationTime?: number | null;
}

export class ReplyDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

export class FeedbackDto extends ReplyDto {
  @IsIn(['novedad', 'acceso', 'comentario']) category!: string;
}

export class NonComplianceDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(2000) description!: string;
  @IsIn(['plazo', 'calidad', 'seguridad', 'materiales', 'otro']) type!: string;
  @IsIn(['baja', 'media', 'alta', 'critica']) severity!: string;
  @IsOptional() @IsString() @MaxLength(2000) correctiveAction?: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate?: string;
}

export class ReopenDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(2000) reason!: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate!: string;
  @IsOptional() @IsInt() @Min(1) @Max(10080) estimatedMinutes?: number;
}

export class UpdateAssignmentDto {
  @IsUUID() assigneeId!: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsIn(['Alta', 'Media', 'Baja']) priority!: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) startDate?: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate!: string;
  @IsOptional() @IsInt() @Min(1) @Max(10080) estimatedMinutes?: number;
}

export class CancelDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(2000) reason!: string;
}

export class TaskDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) title!: string;
}

export class RecurrentTaskDto {
  @IsUUID() projectId!: string;
  @IsOptional() @IsUUID() areaId?: string;
  @IsUUID() assigneeId!: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(180) title!: string;
  @IsOptional() @IsString() @MaxLength(400) description?: string;
  @IsInt() @Min(5) @Max(10080) estimatedMinutes!: number;
  @IsIn(['daily', 'weekly', 'monthly']) frequency!: string;
  /** 0 = domingo. */
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  daysOfWeek?: number[];
  @IsOptional() @IsInt() @Min(1) @Max(28) dayOfMonth?: number;
  @IsBoolean() isActive!: boolean;
}

export class RecurrentTaskStatusDto {
  @IsBoolean() isActive!: boolean;
}

export class CorrectionsDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(2000) reason!: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate?: string;
}

export class EvidenceCommentDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(1000) content!: string;
}
