import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CATEGORY_IDS } from './categories';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const email = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() || undefined : value;

export const STATUSES = [
  'RECEIVED', 'IN_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_REQUESTER', 'RESOLVED', 'CLOSED', 'REJECTED',
] as const;

/** Llega como `multipart/form-data` desde el portal público. */
export class CreateRequestDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) requesterName!: string;
  @Transform(email) @IsOptional() @IsEmail() @MaxLength(254) requesterEmail?: string;
  @Transform(trim) @IsOptional() @IsString() @MaxLength(40) requesterPhone?: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(160) spaceLocation!: string;
  @IsIn(CATEGORY_IDS) category!: string;
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(2000) description!: string;
}

/** Observación del solicitante; el texto puede faltar si envía fotos. */
export class ObservationDto {
  @Transform(trim) @IsOptional() @IsString() @MaxLength(2000) content?: string;
}

export class RequestCodeDto {
  @Transform(email) @IsEmail() @MaxLength(254) email!: string;
}

export class VerifyCodeDto extends RequestCodeDto {
  @Transform(trim) @Matches(/^\d{6}$/) code!: string;
}

export class ChangeStatusDto {
  @IsIn(STATUSES) status!: (typeof STATUSES)[number];
  /** Motivo de rechazo, solución o comentario, según el estado. */
  @Transform(trim) @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class AssignRequestDto {
  @IsUUID() employeeId!: string;
}

export class ActivityDto {
  @IsIn(['public_response', 'internal_note']) type!: 'public_response' | 'internal_note';
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(2000) content!: string;
}

export class ConvertDto {
  @IsUUID() assigneeId!: string;
  @IsOptional() @IsUUID() areaId?: string;
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate!: string;
  @IsOptional() @IsInt() @Min(1) @Max(10080) estimatedMinutes?: number;
}

class CategoryDto {
  @IsIn(CATEGORY_IDS) id!: string;
  @IsString() @MaxLength(80) label!: string;
  @IsString() @MaxLength(200) description!: string;
  @IsBoolean() isEnabled!: boolean;
  @IsInt() order!: number;
}

export class PortalDto {
  @IsOptional() @IsBoolean() isEnabled?: boolean;
  @IsOptional() @IsBoolean() isReceptionEnabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(6) @ValidateNested({ each: true }) @Type(() => CategoryDto)
  categories?: CategoryDto[];
}
