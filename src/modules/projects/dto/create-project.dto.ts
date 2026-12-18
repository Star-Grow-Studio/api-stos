import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import {
  ISO_DATE_PATTERN,
  PROJECT_CODE_PATTERN,
  PROJECT_STATUSES,
  type ProjectStatus,
} from '../constants/project.constants';

/** Los correos se guardan sin espacios y en minúsculas para poder compararlos y enviarlos. */
export const normalizeEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreateProjectDto {
  @IsString() @Matches(PROJECT_CODE_PATTERN) code!: string;
  @IsString() @MinLength(2) @MaxLength(200) name!: string;
  @IsString() @MinLength(1) @MaxLength(200) client!: string;
  @IsString() @MinLength(1) @MaxLength(200) owner!: string;
  /** Correo del responsable: destino de las notificaciones. Opcional. */
  @IsOptional() @Transform(normalizeEmail) @IsEmail() @MaxLength(254) ownerEmail?: string;
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;
  @IsOptional() @IsInt() @Min(0) @Max(100) progress?: number;
  @IsString() @Matches(ISO_DATE_PATTERN) startDate!: string;
  @IsString() @Matches(ISO_DATE_PATTERN) endDate!: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string;
}
